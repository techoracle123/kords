/**
 * Signal processing for the separation engine.
 *
 * Demucs operates on a normalised mixture and an STFT with a specific window. Getting
 * these details exactly right matters more than any other part of the pipeline: a
 * mismatched normalisation produces a barely-audible result, and a mismatched STFT
 * produces separation artefacts that sound like distortion.
 *
 * Values follow the htdemucs reference implementation:
 *   - mixture normalised by its own mean absolute value, then scaled by 0.25
 *   - n_fft = 4096, hop = 1024, Hann window, centre-padded
 *   - real/imaginary stacked on a channel axis, transposed to [2, 2048, frames, 2]
 */

export const N_FFT = 4096;
export const HOP = 1024;
/** Frames needed by one 343980-sample window (7.8 s). */
export const FRAMES_PER_WINDOW = 337;

/** Periodic Hann window (matches torch.hann_window). */
export function hannWindow(n: number): Float32Array {
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  return w;
}

/** In-place iterative radix-2 FFT. Length must be a power of two. */
export class FFT {
  readonly n: number;
  private readonly rev: Uint32Array;
  private readonly cos: Float32Array;
  private readonly sin: Float32Array;

  constructor(n: number) {
    if ((n & (n - 1)) !== 0) throw new Error("FFT length must be a power of two");
    this.n = n;
    this.rev = new Uint32Array(n);
    const bits = Math.log2(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.cos = new Float32Array(n / 2);
    this.sin = new Float32Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((-2 * Math.PI * i) / n);
      this.sin[i] = Math.sin((-2 * Math.PI * i) / n);
    }
  }

  /** Forward transform. Inputs are overwritten with the spectrum. */
  forward(re: Float32Array, im: Float32Array): void {
    const { n, rev, cos, sin } = this;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const c = cos[k];
          const s = sin[k];
          const a = i + j;
          const b = a + half;
          const tre = re[b] * c - im[b] * s;
          const tim = re[b] * s + im[b] * c;
          re[b] = re[a] - tre;
          im[b] = im[a] - tim;
          re[a] += tre;
          im[a] += tim;
        }
      }
    }
  }

  /** Inverse transform (unnormalised by 1/n; caller applies the scale). */
  inverse(re: Float32Array, im: Float32Array): void {
    // Conjugate trick: forward transform with conjugated twiddles, then conjugate again.
    const { n, rev, cos, sin } = this;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const c = cos[k];
          const s = -sin[k];
          const a = i + j;
          const b = a + half;
          const tre = re[b] * c - im[b] * s;
          const tim = re[b] * s + im[b] * c;
          re[b] = re[a] - tre;
          im[b] = im[a] - tim;
          re[a] += tre;
          im[a] += tim;
        }
      }
    }
  }
}

const fft = new FFT(N_FFT);
const window = hannWindow(N_FFT);
// Window sum-of-squares, used for overlap-add normalisation.
const WINDOW_SUM_SQ = (() => {
  let total = 0;
  for (let i = 0; i < N_FFT; i++) total += window[i] * window[i];
  return total;
})();

/**
 * Demucs' mixture normalisation: divide by the mean absolute value, then scale.
 * Returns the factor that must be undone after inference.
 */
export function mixtureScale(mix: Float32Array, refine = 0.25): number {
  let sum = 0;
  for (let i = 0; i < mix.length; i++) sum += Math.abs(mix[i]);
  const mean = sum / mix.length;
  if (mean < 1e-8) return 0;
  return refine / mean;
}

/**
 * Complex STFT for one stereo window, in Demucs' expected layout.
 *
 * Returned tensor is [2, 2048, frames, 2]:
 *   axis0 = channel, axis1 = frequency bin, axis2 = frame, axis3 = (real, imaginary)
 *
 * Internally the reference model stores frequency as *2 x 2048* (positive then negative
 * frequencies); we produce the same 2048 bins per channel that the graph consumes.
 */
export function stft(
  left: Float32Array,
  right: Float32Array,
  frames: number
): Float32Array {
  const bins = N_FFT / 2;
  const out = new Float32Array(2 * bins * frames * 2);
  const re = new Float32Array(N_FFT);
  const im = new Float32Array(N_FFT);
  // Centre padding of N_FFT/2 as in torch.stft(center=True).
  const pad = N_FFT / 2;

  for (let f = 0; f < frames; f++) {
    const start = f * HOP - pad;
    for (let ch = 0; ch < 2; ch++) {
      const src = ch === 0 ? left : right;
      for (let i = 0; i < N_FFT; i++) {
        const idx = start + i;
        const sample = idx >= 0 && idx < src.length ? src[idx] : 0;
        re[i] = sample * window[i];
        im[i] = 0;
      }
      fft.forward(re, im);
      const base = ch * bins * frames * 2;
      for (let k = 0; k < bins; k++) {
        const o = base + (k * frames + f) * 2;
        out[o] = re[k];
        out[o + 1] = im[k];
      }
    }
  }
  return out;
}

/**
 * Inverse STFT with overlap-add for one channel.
 * `spec` is [bins, frames, 2] in the same layout produced by `stft`.
 */
export function istft(
  spec: Float32Array,
  frames: number,
  outputLength: number
): Float32Array {
  const bins = N_FFT / 2;
  const pad = N_FFT / 2;
  const total = frames * HOP + N_FFT;
  const acc = new Float32Array(total);
  const norm = new Float32Array(total);
  const re = new Float32Array(N_FFT);
  const im = new Float32Array(N_FFT);

  for (let f = 0; f < frames; f++) {
    re.fill(0);
    im.fill(0);
    for (let k = 0; k < bins; k++) {
      const o = (k * frames + f) * 2;
      re[k] = spec[o];
      im[k] = spec[o + 1];
      // Hermitian symmetry for the mirror bins.
      re[N_FFT - k] = spec[o];
      im[N_FFT - k] = -spec[o + 1];
    }
    fft.inverse(re, im);
    const start = f * HOP;
    for (let i = 0; i < N_FFT; i++) {
      acc[start + i] += re[i] * window[i];
      norm[start + i] += window[i] * window[i];
    }
  }

  const out = new Float32Array(outputLength);
  const scale = 1 / (N_FFT * 1);
  for (let i = 0; i < outputLength; i++) {
    const idx = i + pad;
    const n = norm[idx];
    out[i] = n > 1e-8 ? (acc[idx] / n) * scale : 0;
  }
  return out;
}
