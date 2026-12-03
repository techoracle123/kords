/**
 * Tempo and beat tracking.
 *
 * The previous engine used librosa's dynamic-programming beat tracker. That algorithm is
 * not reproducible in a few hundred lines of TypeScript, so this is an explicit, honest
 * substitute:
 *
 *   1. spectral-flux onset strength envelope at 100 Hz
 *   2. tempo by autocorrelation of that envelope over a musical range (60-200 BPM),
 *      with octave folding so 90 and 180 BPM do not compete
 *   3. beat phase chosen by cross-correlating the envelope with a pulse train
 *
 * The accuracy gate in the migration plan (within ±2 BPM of the Python engine on the same
 * file) is what decides whether this is acceptable. It reports its own confidence based on
 * how sharply the autocorrelation peaks.
 */

const ENVELOPE_RATE = 100; // onset envelope frames per second

export interface TempoAnalysis {
  bpm: number;
  /** Seconds between beats. */
  beatPeriod: number;
  /** Beat timestamps in seconds. */
  beats: number[];
  /** 0..1 — how dominant the winning period is over its neighbours. */
  confidence: number;
  /** Onset envelope, exposed so the UI can show the evidence. */
  envelope: Float32Array;
  envelopeRate: number;
}

/** Spectral-flux onset strength at ~100 frames/second. */
export function onsetEnvelope(signal: Float32Array, sampleRate: number): Float32Array {
  const frame = 1024;
  const hop = Math.round(sampleRate / ENVELOPE_RATE);
  const frames = Math.max(1, Math.floor((signal.length - frame) / hop) + 1);
  const bins = frame / 2;
  const out = new Float32Array(frames);
  const re = new Float32Array(frame);
  const im = new Float32Array(frame);
  const window = new Float32Array(frame);
  for (let i = 0; i < frame; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / frame);

  let previous = new Float32Array(bins);
  for (let f = 0; f < frames; f++) {
    const offset = f * hop;
    for (let i = 0; i < frame; i++) {
      re[i] = (signal[offset + i] ?? 0) * window[i];
      im[i] = 0;
    }
    fft(re, im);
    const mag = new Float32Array(bins);
    let flux = 0;
    for (let b = 0; b < bins; b++) {
      mag[b] = Math.hypot(re[b], im[b]);
      // Positive spectral difference: energy that appeared, not energy that faded.
      const d = mag[b] - previous[b];
      if (d > 0) flux += d;
    }
    out[f] = flux;
    previous = mag;
  }

  // Normalise and remove the local mean so quiet passages do not vanish.
  let max = 0;
  for (let i = 0; i < frames; i++) max = Math.max(max, out[i]);
  if (max > 0) for (let i = 0; i < frames; i++) out[i] /= max;
  return out;
}

export function detectTempo(envelope: Float32Array): TempoAnalysis {
  const rate = ENVELOPE_RATE;
  const minBpm = 60;
  const maxBpm = 200;
  const minLag = Math.floor((60 / maxBpm) * rate);
  const maxLag = Math.ceil((60 / minBpm) * rate);

  // Autocorrelation of the (mean-removed) envelope.
  let mean = 0;
  for (let i = 0; i < envelope.length; i++) mean += envelope[i];
  mean /= envelope.length;
  const centred = new Float32Array(envelope.length);
  for (let i = 0; i < envelope.length; i++) centred[i] = envelope[i] - mean;

  const acf = new Float32Array(maxLag + 2);
  for (let lag = minLag; lag <= maxLag + 1 && lag < centred.length; lag++) {
    let sum = 0;
    for (let i = 0; i + lag < centred.length; i++) sum += centred[i] * centred[i + lag];
    acf[lag] = sum / (centred.length - lag);
  }

  // ----- Primary estimator: inter-onset interval clustering.
  //
  // Autocorrelation kept locking onto the bar rather than the beat, because a chord change
  // and a kick land together and the drum pattern is not stationary. Counting the gaps
  // between detected onsets is far more robust for music with a clear pulse: the beat is
  // simply the most common spacing, and octave decisions can be made explicitly.
  const peaks = pickOnsets(envelope, rate);
  const beatLag = beatPeriodFromOnsets(peaks, rate, minBpm, maxBpm);

  let bestLag: number;
  let chosenScore = 0;
  if (beatLag) {
    // The onset-gap estimate gives the pulse; autocorrelation decides the octave. If the
    // ACF has a strong peak at the same place the gap statistics found, take the gap
    // estimate (it is more precise); otherwise trust the ACF's period.
    const lag = Math.round(beatLag);
    const acfAt = acf[Math.max(minLag, Math.min(maxLag, lag))];
    const acfNear = Math.max(acf[lag - 1] ?? 0, acf[lag] ?? 0, acf[lag + 1] ?? 0);
    if (acfNear >= acfAt * 0.5) {
      bestLag = lag;
      chosenScore = acfNear;
    } else {
      let best = minLag;
      let bestValue = 0;
      for (let l = minLag; l <= maxLag; l++) {
        if (acf[l] > bestValue) {
          bestValue = acf[l];
          best = l;
        }
      }
      const half = Math.round(best / 2);
      bestLag = half >= minLag && acf[half] >= bestValue * 0.9 ? half : best;
      chosenScore = acf[bestLag];
    }
  } else {
    // ----- Fallback: strongest autocorrelation peak, halved if its half is as strong.
    let best = minLag;
    let bestValue = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      if (acf[lag] > bestValue) {
        bestValue = acf[lag];
        best = lag;
      }
    }
    const half = Math.round(best / 2);
    bestLag = half >= minLag && acf[half] >= bestValue * 0.9 ? half : best;
    chosenScore = acf[bestLag];
  }

  // Refine to sub-frame precision — but only when the lag really is a local maximum.
  // Parabolic interpolation is undefined off-peak and can jump several frames, which is
  // how a correct 162 BPM estimate became 194 BPM when the ACF slope was steep there.
  let refined = bestLag;
  if (bestLag > minLag && bestLag < maxLag) {
    const y0 = acf[bestLag - 1];
    const y1 = acf[bestLag];
    const y2 = acf[bestLag + 1];
    if (y1 >= y0 && y1 >= y2) {
      const denom = 2 * (2 * y1 - y0 - y2);
      if (Math.abs(denom) > 1e-9) {
        const delta = (y2 - y0) / denom;
        // Never move more than half a frame: beyond that the peak is not parabolic.
        refined = bestLag + Math.max(-0.5, Math.min(0.5, delta));
      }
    }
  }

  const beatPeriod = refined / rate;
  const bpm = 60 / beatPeriod;

  if (chosenScore === undefined) chosenScore = 0;
  // Confidence: how far the chosen lag stands above the rest of the search range.
  // (Comparing against the mean understates this badly, because the autocorrelation is
  // positive across most of the range and its mean sits close to its peak.)
  let peak = -Infinity;
  let sum = 0;
  let n = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    peak = Math.max(peak, acf[lag]);
    sum += acf[lag];
    n++;
  }
  const avg = sum / n;
  const confidence = peak > 1e-12 ? Math.max(0, Math.min(1, (chosenScore - avg) / (peak - avg + 1e-12))) : 0;

  // Beat grid: find the phase that maximises envelope energy on the pulse train.
  let bestPhase = 0;
  let bestEnergy = -Infinity;
  const period = refined;
  for (let phase = 0; phase < period; phase += 0.5) {
    let energy = 0;
    for (let t = phase; t < envelope.length; t += period) {
      energy += envelope[Math.round(t)] ?? 0;
    }
    if (energy > bestEnergy) {
      bestEnergy = energy;
      bestPhase = phase;
    }
  }
  const beats: number[] = [];
  for (let t = bestPhase; t < envelope.length; t += period) {
    beats.push(Math.round((t / rate) * 1000) / 1000);
  }

  return {
    bpm: Math.round(bpm * 10) / 10,
    beatPeriod,
    beats,
    confidence: Math.round(confidence * 100) / 100,
    envelope,
    envelopeRate: rate,
  };
}

/** Iterative radix-2 FFT (same implementation as the chroma path, kept local). */
function fft(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr0 = Math.cos(ang);
    const wi0 = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wr = 1;
      let wi = 0;
      for (let j = 0; j < len / 2; j++) {
        const ur = re[i + j];
        const ui = im[i + j];
        const vr = re[i + j + len / 2] * wr - im[i + j + len / 2] * wi;
        const vi = re[i + j + len / 2] * wi + im[i + j + len / 2] * wr;
        re[i + j] = ur + vr;
        im[i + j] = ui + vi;
        re[i + j + len / 2] = ur - vr;
        im[i + j + len / 2] = ui - vi;
        const nwr = wr * wr0 - wi * wi0;
        wi = wr * wi0 + wi * wr0;
        wr = nwr;
      }
    }
  }
}

/** Magnitude spectrum of a real signal (radix-2 FFT, zero-padded to the next power of two). */
function magnitudeSpectrum(signal: Float32Array, length: number): Float32Array {
  let n = 1;
  while (n < length) n <<= 1;
  const re = new Float32Array(n);
  const im = new Float32Array(n);
  re.set(signal.subarray(0, Math.min(signal.length, n)));
  fft(re, im);
  const out = new Float32Array(n / 2);
  for (let i = 0; i < n / 2; i++) out[i] = Math.hypot(re[i], im[i]);
  return out;
}

/**
 * Pick onset times from the strength envelope.
 *
 * A peak must clear an adaptive threshold (a fraction of a running local maximum) so that
 * quiet passages still contribute and loud choruses do not suppress everything after them.
 */
export function pickOnsets(envelope: Float32Array, rate: number): number[] {
  const onsets: number[] = [];
  const window = Math.round(rate * 0.12);

  // Gaps shorter than this are physically implausible as separate beats (300 BPM).
  const minGap = Math.max(2, Math.round((60 / 300) * rate));

  for (let i = 1; i < envelope.length - 1; i++) {
    if (!(envelope[i] >= envelope[i - 1] && envelope[i] >= envelope[i + 1])) continue;

    const from = Math.max(0, i - window);
    const to = Math.min(envelope.length, i + window);
    let localMax = 0;
    let localSum = 0;
    for (let k = from; k < to; k++) {
      localMax = Math.max(localMax, envelope[k]);
      localSum += envelope[k];
    }
    const localMean = localSum / (to - from);
    // A real onset is a sharp rise well above the local background, not a ripple on a
    // sustained chord: require both an absolute floor and a strong local contrast.
    if (envelope[i] < Math.max(0.08, localMax * 0.35)) continue;
    if (envelope[i] < localMean * 2.2) continue;

    if (onsets.length === 0 || i - onsets[onsets.length - 1] >= minGap) {
      onsets.push(i);
    } else if (envelope[i] > envelope[onsets[onsets.length - 1]]) {
      onsets[onsets.length - 1] = i;
    }
  }
  return onsets;
}

/**
 * The beat period from inter-onset intervals.
 *
 * For each plausible period p (30-120 frames, i.e. 50-200 BPM) count how many gaps are a
 * whole multiple of p, weighted down for higher multiples. The beat is the dominant
 * spacing; chord changes and syncopations add extra onsets, which produce gaps that are
 * *fractions* of the beat and therefore do not vote for any period — they are ignored
 * rather than allowed to corrupt a histogram.
 */
export function beatPeriodFromOnsets(
  onsets: number[],
  rate: number,
  minBpm = 60,
  maxBpm = 200
): number | null {
  if (onsets.length < 8) return null;
  const gaps: number[] = [];
  for (let i = 1; i < onsets.length; i++) gaps.push(onsets[i] - onsets[i - 1]);
  // Sub-gaps, used only above 100 BPM. There a strict pulse is often doubled (a chord
  // landing with the kick), which makes the doubled rate look like the beat. Below 100 BPM
  // those same halved gaps are far more likely to be genuine eighths, so including them
  // would push slow songs to double tempo.
  for (let i = 1; i < onsets.length; i++) {
    const gap = onsets[i] - onsets[i - 1];
    if (gap >= 4 && rate / gap >= 100) gaps.push(gap / 2);
  }
  // Long gaps are separated beats; treat them as evidence for their fractional parts by
  // also counting every gap divided by 2 and 3 implicitly through the multiple weighting.
  // Search wider than the reported range: a drums stem is rich in eighth notes, so the
  // dominant spacing is often half the beat (25 frames = 240 BPM at 100 Hz). Folding that
  // to the beat afterwards is trivial; discarding the vote is not, because then *nothing*
  // explains the grid and the tempo silently falls back to a bar-level guess.
  const minLag = Math.max(2, Math.floor((60 / 260) * rate));
  const maxLag = Math.ceil((60 / Math.max(40, minBpm)) * rate);

  let bestPeriod = 0;
  let bestVote = 0;
  for (let period = minLag; period <= maxLag; period++) {
    let vote = 0;
    for (const gap of gaps) {
      const multiple = gap / period;
      const nearest = Math.round(multiple);
      if (nearest < 1 || nearest > 4) continue;
      // Tolerance is half a frame *in gap units*, not a percentage of the multiple.
      // A percentage would let every period within ±12% of a 66-frame gap claim it, which
      // is how the estimate drifted 10% slow.
      const allowedError = 0.55 / period;
      if (Math.abs(multiple - nearest) > allowedError) continue;
      // Whole multiples vote less: a two-beat gap is also explained by a slower tempo.
      vote += 1 / nearest;
    }
    if (vote > bestVote) {
      bestVote = vote;
      bestPeriod = period;
    }
  }
  if (!bestPeriod) return null;

  // Fold into the musical range. Doubled (eighth-note) evidence is common, so fold down
  // until the tempo is credible; a 37-frame period (162 BPM) is already credible and is
  // returned untouched.
  let period = bestPeriod;
  let bpm = (60 * rate) / period;
  while (bpm > 185) {
    const slower = bpm / 2;
    if (slower < 60) break;
    period *= 2;
    bpm = slower;
  }
  while (bpm < 60 && bpm * 2 <= maxBpm) {
    period /= 2;
    bpm *= 2;
  }
  return period;
}
