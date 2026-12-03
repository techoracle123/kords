/**
 * Chroma extraction without librosa.
 *
 * librosa's `chroma_cqt` needs a Constant-Q transform. A very close and far cheaper
 * approximation is a log-frequency filter bank over an STFT: build triangular filters
 * centred on each semitone, then fold every bin into its pitch class. Because a piano
 * STFT has plenty of resolution at low frequencies (31 Hz at 44.1 kHz / 2048), the
 * resulting chroma is stable, and the octave folding is what chord detection actually
 * consumes.
 *
 * Everything here is plain arithmetic on Float32Array so it can run inside a worker with
 * no allocation storms on long tracks.
 */

export const CHROMA_SR = 22050;
const FRAME = 2048;
const HOP = 512;

/** Triangular log-frequency filters, one per semitone over `octaves` octaves. */
export interface FilterBank {
  /** Centres in Hz. */
  centres: Float32Array;
  /** For each filter: bin index range and weights. */
  starts: Uint16Array;
  ends: Uint16Array;
  /** Ragged weights: weights[i] applies to bin starts[i] + k. */
  weights: Float32Array[];
  bins: number;
}

export function buildFilterBank(
  sampleRate: number,
  fmin: number,
  octaves: number,
  bins = FRAME / 2 + 1
): FilterBank {
  const semitones = octaves * 12;
  const centres = new Float32Array(semitones);
  const starts = new Uint16Array(semitones);
  const ends = new Uint16Array(semitones);
  const weights: Float32Array[] = [];
  const binHz = sampleRate / FRAME;

  for (let i = 0; i < semitones; i++) {
    const f = fmin * Math.pow(2, i / 12);
    centres[i] = f;
    const lo = f * Math.pow(2, -0.5 / 12);
    const hi = f * Math.pow(2, 0.5 / 12);
    const first = Math.max(1, Math.floor(lo / binHz));
    const last = Math.min(bins - 1, Math.ceil(hi / binHz));
    starts[i] = first;
    ends[i] = last;
    const w = new Float32Array(Math.max(0, last - first + 1));
    for (let b = first; b <= last; b++) {
      const hz = b * binHz;
      // Triangular response in log-frequency: 1 at the centre, 0 at the edges.
      const dist = Math.abs(Math.log2(hz / f));
      w[b - first] = Math.max(0, 1 - dist / (0.5 / 12));
    }
    weights.push(w);
  }
  return { centres, starts, ends, weights, bins };
}

/** Downsample to the analysis rate with a simple box-average anti-alias. */
export function resampleTo(
  input: Float32Array,
  from: number,
  to: number
): Float32Array {
  if (from === to) return input;
  const ratio = from / to;
  const length = Math.floor(input.length / ratio);
  const out = new Float32Array(length);
  const step = ratio;
  // Box filter over `step` input samples per output sample.
  const width = Math.max(1, Math.round(step));
  for (let i = 0; i < length; i++) {
    const start = Math.floor(i * step);
    let sum = 0;
    let n = 0;
    for (let k = 0; k < width && start + k < input.length; k++) {
      sum += input[start + k];
      n++;
    }
    out[i] = n ? sum / n : 0;
  }
  return out;
}

/** Mono mix of two equally-weighted channels. */
export function mono(left: Float32Array, right: Float32Array): Float32Array {
  const out = new Float32Array(left.length);
  for (let i = 0; i < left.length; i++) out[i] = 0.5 * (left[i] + right[i]);
  return out;
}

/**
 * Chromagram over `octaves` octaves starting at `fmin`.
 * Returns 12 rows (pitch classes, row 0 = C) by `frames` columns.
 *
 * Two refinements over naive filter-bank folding, both aimed at a specific failure:
 *  - **Harmonic product spectrum.** A partial at 2f from any source would otherwise be
 *    counted as a note an octave up. Multiplying the spectrum by its decimated copies
 *    boosts fundamental partials and suppresses harmonics that are not themselves
 *    fundamentals, which is what a real instrument's notes are.
 *  - **Peak picking per semitone.** Only local maxima contribute, so the broad skirts of
 *    the triangular filters stop smearing energy across neighbouring semitones.
 */
export function chromagram(
  signal: Float32Array,
  sampleRate: number,
  fmin: number,
  octaves: number
): { data: Float32Array; frames: number } {
  const bank = buildFilterBank(sampleRate, fmin, octaves);
  const frames = Math.max(1, Math.floor((signal.length - FRAME) / HOP) + 1);
  const out = new Float32Array(12 * frames);
  const re = new Float32Array(FRAME);
  const im = new Float32Array(FRAME);
  const window = hann(FRAME);
  const semitones = bank.centres.length;

  const mag = new Float32Array(bank.bins);
  const hps = new Float32Array(bank.bins);
  const HARMONICS = 4;

  for (let f = 0; f < frames; f++) {
    const offset = f * HOP;
    for (let i = 0; i < FRAME; i++) {
      re[i] = signal[offset + i] * window[i];
      im[i] = 0;
    }
    fftInPlace(re, im);
    for (let b = 0; b < bank.bins; b++) mag[b] = Math.hypot(re[b], im[b]);

    // Harmonic product spectrum: a bin survives only if its 2x, 3x and 4x bins also
    // carry energy. Sustained musical tones do; filter skirts and noise do not.
    hps.fill(0);
    for (let b = 1; b < Math.floor(bank.bins / HARMONICS); b++) {
      let product = mag[b];
      for (let h = 2; h <= HARMONICS; h++) {
        product *= mag[b * h] + 1e-12;
      }
      hps[b] = Math.cbrt(product);
    }

    for (let s = 0; s < semitones; s++) {
      const start = bank.starts[s];
      const w = bank.weights[s];
      let best = 0;
      let bestBin = start;
      for (let k = 0; k < w.length; k++) {
        const bin = start + k;
        if (bin >= bank.bins) break;
        const value = hps[bin] * w[k];
        if (value > best) {
          best = value;
          bestBin = bin;
        }
      }
      // A peak only counts as that semitone if it is a local maximum; otherwise the
      // energy belongs to a neighbouring partial and must not be duplicated.
      if (best > 0 && isLocalPeak(hps, bestBin)) {
        out[(s % 12) * frames + f] += best;
      }
    }
  }

  // Normalise each frame to unit L2 so loud and quiet passages contribute equally.
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (let pc = 0; pc < 12; pc++) {
      const v = out[pc * frames + f];
      sum += v * v;
    }
    const norm = Math.sqrt(sum);
    if (norm > 1e-9) {
      for (let pc = 0; pc < 12; pc++) out[pc * frames + f] /= norm;
    }
  }
  return { data: out, frames };
}

function isLocalPeak(spectrum: Float32Array, bin: number): boolean {
  if (bin <= 1 || bin >= spectrum.length - 1) return false;
  const v = spectrum[bin];
  return v >= spectrum[bin - 1] && v >= spectrum[bin + 1];
}

function hann(n: number): Float32Array {
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  return w;
}

/** Iterative radix-2 FFT over fixed-size Float32Arrays (no allocation per call). */
function fftInPlace(re: Float32Array, im: Float32Array): void {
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
    const wlenR = Math.cos(ang);
    const wlenI = Math.sin(ang);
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
        const nwr = wr * wlenR - wi * wlenI;
        wi = wr * wlenI + wi * wlenR;
        wr = nwr;
      }
    }
  }
}

/** Frame index helpers matching librosa's `time_to_frames` for our hop. */
export function timeToFrame(time: number, sampleRate: number): number {
  return Math.floor((time * sampleRate) / HOP);
}

export function frameToTime(frame: number, sampleRate: number): number {
  return (frame * HOP) / sampleRate;
}

export const ANALYSIS_HOP = HOP;
export const ANALYSIS_FRAME = FRAME;
