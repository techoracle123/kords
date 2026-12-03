/**
 * stretch.ts — pitch-preserving time scaling for practice loops.
 *
 * A practice tempo that also drops the pitch ("tape mode") is close to useless: you cannot
 * hear the harmony you are meant to be practising. Real practice tools keep the pitch. The
 * cheap correct-enough way to do that in a browser without a worklet is WSOLA — waveform
 * similarity overlap-add — which is what this implements.
 *
 * It is *offline*: callers stretch a loop region once when the loop or tempo changes and
 * then play the result at its natural rate. That keeps the real-time graph trivial and
 * makes the quality measurable, which a live granular shifter would not be.
 *
 * Algorithm: fixed synthesis hop, analysis hop = hop·rate, and for each frame the analysis
 * offset is shifted within ±search samples to the position best correlated with what has
 * already been output (so successive grains continue each other instead of phasing). The
 * same offset is applied to every channel, which preserves the stereo image.
 */

export interface StretchOptions {
  /** Frame length in samples. 1024 at 44.1 kHz is a 23 ms grain. */
  frame?: number;
  /** Synthesis hop, in output samples. frame/4 keeps the Hann windows summing flat. */
  hop?: number;
  /** ± search range in samples, coarse-then-fine. */
  search?: number;
}

/** Return input unchanged when no stretching is needed. */
function copyChannels(channels: Float32Array[]): Float32Array[] {
  return channels.map((c) => new Float32Array(c));
}

/**
 * Stretch each channel by `1/rate` in time. `rate` < 1 slows down, > 1 speeds up.
 * Channels must be the same length. Output length is `round(input.length / rate)`.
 */
export function wsola(
  channels: Float32Array[],
  rate: number,
  options: StretchOptions = {}
): Float32Array[] {
  const sampleCount = channels[0]?.length ?? 0;
  if (channels.length === 0 || sampleCount === 0) return channels.map(() => new Float32Array(0));
  if (!Number.isFinite(rate) || rate <= 0) throw new Error(`wsola: invalid rate ${rate}`);
  for (const c of channels) {
    if (c.length !== sampleCount) throw new Error("wsola: channels must be the same length");
  }
  if (Math.abs(rate - 1) < 1e-6) return copyChannels(channels);

  const frame = options.frame ?? 1024;
  const hop = Math.min(options.hop ?? frame / 4, frame / 2);
  const search = options.search ?? 192;
  if (frame < 64 || hop < 1 || frame <= hop) throw new Error("wsola: invalid frame/hop");

  const analysisHop = hop * rate;
  const outLength = Math.max(1, Math.round(sampleCount / rate));
  const overlap = frame - hop;

  const out = channels.map(() => new Float32Array(outLength + frame));
  const weight = new Float32Array(outLength + frame);
  // Hann window, periodic form, so hop = frame/4 sums to a constant.
  const window = new Float32Array(frame);
  for (let i = 0; i < frame; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / frame);

  // Mono mix used only for the similarity search, so the channels move together.
  const mono = new Float32Array(sampleCount);
  const inv = 1 / channels.length;
  for (const c of channels) for (let i = 0; i < sampleCount; i++) mono[i] += c[i] * inv;

  const frameCount = Math.ceil(outLength / hop);
  for (let m = 0; m < frameCount; m++) {
    const target = m * hop;
    const nominal = m * analysisHop;

    let bestPos = Math.round(nominal);
    if (m > 0 && overlap > 0) {
      const lo = Math.max(0, Math.round(nominal) - search);
      const hi = Math.min(sampleCount - frame, Math.round(nominal) + search);
      let bestScore = -Infinity;
      // Coarse pass in steps of 8, then refine around the winner.
      const coarse = Math.max(8, Math.floor(search / 24));
      for (let pos = lo; pos <= hi; pos += coarse) {
        const score = correlation(mono, out[0], pos, target, Math.min(overlap, 256));
        if (score > bestScore) {
          bestScore = score;
          bestPos = pos;
        }
      }
      const fineLo = Math.max(lo, bestPos - coarse);
      const fineHi = Math.min(hi, bestPos + coarse);
      bestScore = -Infinity;
      for (let pos = fineLo; pos <= fineHi; pos++) {
        const score = correlation(mono, out[0], pos, target, Math.min(overlap, 256));
        if (score > bestScore) {
          bestScore = score;
          bestPos = pos;
        }
      }
    }

    bestPos = Math.max(0, Math.min(sampleCount - 1, bestPos));
    const available = Math.min(frame, sampleCount - bestPos);
    for (let i = 0; i < available; i++) {
      const w = window[i];
      const o = target + i;
      if (o >= out[0].length) break;
      weight[o] += w;
      const src = bestPos + i;
      for (let ch = 0; ch < channels.length; ch++) out[ch][o] += channels[ch][src] * w;
    }
  }

  // Normalise by the accumulated window so the gain is flat despite edge frames, then trim
  // the tail that the last frame wrote past the requested length.
  const result = out.map((buf) => {
    for (let i = 0; i < outLength; i++) {
      const w = weight[i];
      if (w > 1e-4) buf[i] /= w;
    }
    return buf.slice(0, outLength);
  });
  // Fade the final 64 samples to avoid a click when the loop wraps.
  const fade = Math.min(64, outLength);
  for (const buf of result) {
    for (let i = 0; i < fade; i++) buf[outLength - fade + i] *= 1 - i / fade;
  }
  return result;
}

/** Dot product of in[pos..pos+n] against already-written out[target..target+n]. */
function correlation(
  input: Float32Array,
  output: Float32Array,
  pos: number,
  target: number,
  n: number
): number {
  let sum = 0;
  const end = Math.min(pos + n, input.length);
  for (let i = pos; i < end; i++) sum += input[i] * output[target + (i - pos)];
  return sum;
}
