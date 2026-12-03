/**
 * SeparationClient — main-thread facade over the separation worker.
 *
 * Responsibilities:
 *  - capability detection that reflects reality (no hardcoded "available")
 *  - decode/encode audio at the page level (the worker only sees Float32 audio)
 *  - honest progress: relayed straight from the worker's real work counters
 *  - result objects that the player and the export path can both consume
 */

import { MODELS } from "./modelBundle";

export type Backend = "webgpu" | "wasm" | "unknown";

export interface Capabilities {
  webgpu: boolean;
  simd: boolean;
  threads: boolean;
  sharedMemory: boolean;
  storageQuotaMb: number | null;
  backend: Backend;
  /** Reason text shown in the UI when separation is not possible. */
  blockedReason: string | null;
  /** Not a failure: something that makes the job slower or more limited. */
  caveat: string | null;
}

export interface SeparationProgress {
  stage: string;
  done: number;
  total: number;
  downloadLoaded?: number;
  downloadTotal?: number;
}

export interface StemAudio {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
}

export type StemName = "drums" | "bass" | "other" | "vocals" | "guitar" | "piano";

export const STEM_LABELS: Record<string, string> = {
  vocals: "Vocals",
  drums: "Drums",
  bass: "Bass",
  other: "Other",
  guitar: "Guitar",
  piano: "Piano",
};

export async function detectCapabilities(): Promise<Capabilities> {
  let webgpu = false;
  let backend: Backend = "unknown";
  if (typeof navigator !== "undefined" && "gpu" in navigator) {
    try {
      const adapter = await (navigator as unknown as { gpu: { requestAdapter(): Promise<unknown> } }).gpu.requestAdapter();
      webgpu = Boolean(adapter);
      backend = webgpu ? "webgpu" : "wasm";
    } catch {
      backend = "wasm";
    }
  } else {
    backend = "wasm";
  }

  const simd = typeof WebAssembly !== "undefined" && supportsSimd();
  const sharedMemory = typeof SharedArrayBuffer !== "undefined";
  const threads =
    sharedMemory &&
    typeof navigator !== "undefined" &&
    (navigator.hardwareConcurrency ?? 1) > 1;

  let storageQuotaMb: number | null = null;
  try {
    const estimate = await navigator.storage?.estimate?.();
    if (estimate?.quota) storageQuotaMb = Math.round(estimate.quota / 1e6);
  } catch {
    storageQuotaMb = null;
  }

  // `blockedReason` means separation cannot run at all. Missing cross-origin isolation is
  // *not* one of those cases: it costs about 1.7x speed, and the job still completes. It is
  // reported separately as a caveat so the button stays usable.
  const blockedReason = !simd
    ? "This browser lacks WebAssembly SIMD, required for separation."
    : null;
  const caveat = !simd
    ? null
    : !sharedMemory
      ? "Running single-threaded: this page is not cross-origin isolated, so separation is around 1.7x slower than it could be."
      : null;

  return { webgpu, simd, threads, sharedMemory, storageQuotaMb, backend, blockedReason, caveat };
}

function supportsSimd(): boolean {
  try {
    // Minimal module that uses a SIMD instruction. Validates both decode support and SIMD.
    const bytes = new Uint8Array([
      0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65,
      0, 253, 15, 253, 98, 11,
    ]);
    return WebAssembly.validate(bytes);
  } catch {
    return false;
  }
}

export class SeparationClient {
  private worker: Worker | null = null;
  private downloadProgress: ((loaded: number, total: number) => void) | null = null;
  private progress: ((p: SeparationProgress) => void) | null = null;
  private resolveReady: (() => void) | null = null;
  private rejectReady: ((err: Error) => void) | null = null;
  private resolveJob: ((stems: Record<string, StemAudio>) => void) | null = null;
  private rejectJob: ((err: Error) => void) | null = null;
  private readyInfo: { backend: string; pieces: number; detail?: string } | null = null;
  modelId = "htdemucs-6s-pieces";

  get model() {
    return MODELS[this.modelId];
  }

  get isReady() {
    return this.readyInfo !== null;
  }

  /** Start the worker and download/verify the model. Resolves only when verified. */
  async prepare(
    onDownload?: (loaded: number, total: number) => void,
    onProgress?: (p: SeparationProgress) => void
  ): Promise<{ backend: string; pieces: number; detail?: string }> {
    if (this.readyInfo) return this.readyInfo;
    this.downloadProgress = onDownload ?? null;
    this.progress = onProgress ?? null;

    this.worker = new Worker(new URL("../../workers/separation.worker.ts", import.meta.url), {
      type: "module",
    });
    this.worker.onmessage = (event: MessageEvent) => this.handle(event.data);
    this.worker.onerror = (event) => {
      const error = new Error(event.message || "Separation worker crashed");
      this.rejectReady?.(error);
      this.rejectJob?.(error);
    };

    await new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
      this.worker!.postMessage({ type: "load", modelId: this.modelId });
    });

    return this.readyInfo!;
  }

  private handle(msg: any) {
    switch (msg.type) {
      case "download-progress":
        this.downloadProgress?.(msg.loaded, msg.total);
        this.progress?.({
          stage: "Downloading model",
          done: msg.loaded,
          total: msg.total,
          downloadLoaded: msg.loaded,
          downloadTotal: msg.total,
        });
        break;
      case "hashed":
        this.progress?.({
          stage: msg.ok ? "Verified model · sha256" : "Integrity check failed",
          done: msg.ok ? 1 : 0,
          total: 1,
        });
        break;
      case "ready":
        this.progress?.({
          stage: `Loading graph into ${msg.backend}`,
          done: 1,
          total: 1,
        });
        this.readyInfo = { backend: msg.backend, pieces: msg.pieces, detail: msg.detail };
        this.resolveReady?.();
        this.resolveReady = null;
        break;
      case "progress":
        this.progress?.({ stage: msg.stage, done: msg.done, total: msg.total });
        break;
      case "result":
        this.resolveJob?.(msg.stems);
        this.resolveJob = null;
        break;
      case "error":
        this.rejectReady?.(new Error(msg.message));
        this.rejectJob?.(new Error(msg.message));
        this.resolveReady = null;
        this.resolveJob = null;
        break;
    }
  }

  /** Decode any browser-supported audio file into planar stereo floats. */
  static async decode(file: Blob): Promise<{ left: Float32Array; right: Float32Array; sampleRate: number }> {
    const ctx = new OfflineAudioContext(2, 1, 44100);
    // decodeAudioData detaches the buffer it is given, so hand it a copy and keep the
    // original intact (callers may want to retry, or read metadata afterwards).
    const bytes = (await file.arrayBuffer()).slice(0);
    const buffer = await ctx.decodeAudioData(bytes);
    const left = new Float32Array(buffer.length);
    const right = new Float32Array(buffer.length);
    left.set(buffer.getChannelData(0));
    right.set(buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : buffer.getChannelData(0));
    return { left, right, sampleRate: buffer.sampleRate };
  }

  async separate(
    audio: { left: Float32Array; right: Float32Array; sampleRate: number },
    stems: string[] = ["drums", "bass", "other", "vocals"],
    onProgress?: (p: SeparationProgress) => void
  ): Promise<Record<string, StemAudio>> {
    if (!this.worker) throw new Error("prepare() must be called first");
    this.progress = onProgress ?? null;
    // Keep the caller's buffers intact: postMessage(transfer) may detach them, which
    // would break the UI's duration readout and prevent re-runs on the same file.
    const left = audio.left.slice();
    const right = audio.right.slice();
    return new Promise((resolve, reject) => {
      this.resolveJob = resolve;
      this.rejectJob = reject;
      this.worker!.postMessage(
        {
          type: "separate",
          jobId: crypto.randomUUID(),
          modelId: this.modelId,
          left,
          right,
          sampleRate: audio.sampleRate,
          stems,
        },
        [left.buffer, right.buffer]
      );
    });
  }

  cancel() {
    this.worker?.postMessage({ type: "cancel" });
  }

  dispose() {
    this.worker?.terminate();
    this.worker = null;
    this.readyInfo = null;
  }
}

/** Convert planar Float32 stems into AudioBuffers for playback. */
export function toAudioBuffer(
  ctx: BaseAudioContext,
  stem: StemAudio
): AudioBuffer {
  const buffer = ctx.createBuffer(2, stem.left.length, stem.sampleRate);
  buffer.copyToChannel(stem.left as Float32Array<ArrayBuffer>, 0);
  buffer.copyToChannel(stem.right as Float32Array<ArrayBuffer>, 1);
  return buffer;
}
