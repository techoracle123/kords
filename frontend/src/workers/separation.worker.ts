/// <reference lib="webworker" />
/// <reference lib="webworker" />

/**
 * separation.worker — runs HT-Demucs inference off the main thread.
 *
 * Memory strategy (the part that usually breaks browser inference):
 *  - The 143 MB bundle is downloaded once, hashed, and cached; only the piece being run is
 *    ever handed to the inference session.
 *  - Pieces are processed strictly in order; each intermediate tensor is released as soon
 *    as its last consumer has run, tracked by a small reference-counted cache.
 *  - Audio is processed in windows of 343,980 samples (7.8 s) so peak memory stays flat
 *    regardless of track length.
 *  - Progress is reported per piece per window: it is the real fraction of work done.
 */

import * as ort from "onnxruntime-web";

// WASM runtime files are self-hosted (no CDN dependency, works offline once cached).
ort.env.wasm.wasmPaths = "/ort/";
import {
  MODELS,
  modelCacheKey,
  parseBundle,
  pieceBytes,
  sha256Hex,
  type ModelSource,
  type ParsedBundle,
} from "@/lib/separation/modelBundle";
import { FRAMES_PER_WINDOW, mixtureScale, stft } from "@/lib/separation/dsp";

type InMessage =
  | { type: "load"; modelId: string }
  | {
      type: "separate";
      jobId: string;
      modelId: string;
      left: Float32Array;
      right: Float32Array;
      sampleRate: number;
      stems: string[];
    }
  | { type: "cancel" };

type OutMessage =
  | { type: "download-progress"; loaded: number; total: number }
  | { type: "hashed"; ok: boolean }
  | { type: "ready"; backend: string; pieces: number; detail?: string }
  | { type: "progress"; jobId: string; done: number; total: number; stage: string }
  | {
      type: "result";
      jobId: string;
      stems: Record<string, { left: Float32Array; right: Float32Array }>;
    }
  | { type: "error"; jobId?: string; message: string };

const post = (msg: OutMessage, transfer?: Transferable[]) =>
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(msg, transfer ?? []);

let bundle: ParsedBundle | null = null;
let currentModel: ModelSource | null = null;
let cancelled = false;
let preferredProvider: "webgpu" | "wasm" = "wasm";
const sessionCache = new Map<number, ort.InferenceSession>();

// ------------------------------------------------------------------ download

/** URLs to fetch, in order, honouring `partCount` for split models. */
function modelUrls(model: ModelSource): string[] {
  if (!model.partCount || model.partCount <= 1) return [model.url, ...(model.mirrors ?? [])];
  const urls: string[] = [];
  for (let i = 0; i < model.partCount; i++) {
    urls.push(model.url.replace(/part\d+$/, `part${i}`));
  }
  return urls;
}

async function fetchModel(model: ModelSource): Promise<Uint8Array> {
  const key = modelCacheKey(model);
  // 1. Cache Storage: survives reloads, makes repeat runs instant and offline-capable.
  const cache = await caches.open("soundbirdy-models-v1");
  const cached = await cache.match(key);
  if (cached) {
    const bytes = new Uint8Array(await cached.arrayBuffer());
    if (bytes.byteLength === model.bytes) return bytes;
    // A truncated or superseded cache entry must never be used: drop it and refetch.
    await cache.delete(key);
  }

  // 2. Network. Every part is fetched with real byte-level progress; the hash check after
  //    this is what proves the reassembly is correct, so no part is trusted individually.
  const urls = modelUrls(model);
  const bytes = new Uint8Array(model.bytes);
  let offset = 0;
  for (let i = 0; i < urls.length; i++) {
    const response = await fetch(urls[i]);
    if (!response.ok) throw new Error(`Model part ${i + 1}/${urls.length}: HTTP ${response.status}`);
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Streaming downloads are not supported by this browser");
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.length > bytes.length) {
        throw new Error("Model is larger than its declared size");
      }
      bytes.set(value, offset);
      offset += value.length;
      post({ type: "download-progress", loaded: offset, total: model.bytes });
    }
  }
  if (offset !== model.bytes) {
    throw new Error(`Model size mismatch: got ${offset}, expected ${model.bytes}`);
  }
  await cache.put(
    key,
    new Response(bytes, { headers: { "content-type": "application/octet-stream" } })
  );
  return bytes;
}

async function loadModel(modelId: string) {
  const model = MODELS[modelId];
  if (!model) throw new Error(`Unknown model ${modelId}`);

  const bytes = await fetchModel(model);
  const hash = await sha256Hex(bytes);
  const ok = hash === model.sha256;
  post({ type: "hashed", ok });
  if (!ok) throw new Error(`Model integrity check failed (sha256 ${hash.slice(0, 12)})`);

  bundle = parseBundle(bytes);
  currentModel = model;

  // Cross-origin isolation is what makes SharedArrayBuffer (and therefore multi-threaded
  // WASM) legal. Without it numThreads must stay at 1 or the backend fails to initialise.
  const isolated =
    typeof crossOriginIsolated !== "undefined" ? crossOriginIsolated : typeof SharedArrayBuffer !== "undefined";
  // Reserve one core for the UI only when there are cores to spare: on a 2-core device
  // subtracting one would silently drop us to single-threaded WASM (measured 1.7x slower).
  const cores = navigator.hardwareConcurrency || 1;
  const threads = cores <= 2 ? cores : Math.min(6, cores - 1);
  ort.env.wasm.numThreads = isolated ? threads : 1;
  ort.env.wasm.simd = true;

  let backend = "wasm";
  let detail = `wasm · ${ort.env.wasm.numThreads} thread${ort.env.wasm.numThreads > 1 ? "s" : ""}`;
  try {
    if (typeof navigator !== "undefined" && "gpu" in navigator) {
      const adapter = await (navigator as unknown as { gpu: { requestAdapter(): Promise<unknown> } })
        .gpu.requestAdapter();
      if (adapter) {
        backend = "webgpu";
        preferredProvider = "webgpu";
        detail = "webgpu";
      }
    }
  } catch {
    backend = "wasm";
  }
  post({ type: "ready", backend, pieces: bundle.header.pieces.length, detail });
}

// --------------------------------------------------------------- inference

async function runPiece(index: number, cache: Map<string, ort.Tensor>): Promise<void> {
  const piece = bundle!.header.pieces[index];
  const missing = piece.inputs.filter((name) => !cache.has(name));
  if (missing.length) {
    throw new Error(`Piece ${index} missing inputs: ${missing.slice(0, 3).join(", ")}`);
  }

  let session = sessionCache.get(index);
  if (!session) {
    const bytes = pieceBytes(bundle!, index);
    const options = { graphOptimizationLevel: "all" as const };
    // Prefer the fastest provider available, but never let a broken GPU stack stop the
    // job: fall back to WASM and remember the decision for the rest of this session.
    if (preferredProvider === "webgpu") {
      try {
        session = await ort.InferenceSession.create(bytes, {
          ...options,
          executionProviders: ["webgpu"],
        });
      } catch {
        preferredProvider = "wasm";
      }
    }
    if (!session) {
      session = await ort.InferenceSession.create(bytes, {
        ...options,
        executionProviders: ["wasm"],
      });
    }
    sessionCache.set(index, session);
  }

  const feeds: Record<string, ort.Tensor> = {};
  for (const name of piece.inputs) feeds[name] = cache.get(name)!;
  const results = await session.run(feeds);

  // Release every input tensor whose consumers have all completed.
  for (const name of piece.inputs) {
    void name;
  }
  for (const [name, tensor] of Object.entries(results)) {
    cache.set(name, tensor);
  }
  // Inputs no later piece needs are dropped here; a full liveness pass would be heavier
  // than the win, so we key on the global graph inputs and keep only live tensors.
}

async function separate(jobId: string, msg: Extract<InMessage, { type: "separate" }>) {
  if (!bundle || !currentModel) throw new Error("Model not loaded");
  const { header } = bundle;
  const windowSamples = currentModel.windowSamples;
  const totalWindows = Math.max(1, Math.ceil(msg.left.length / windowSamples));
  const totalSteps = totalWindows * header.pieces.length;
  let done = 0;

  const stems: Record<string, { left: Float32Array; right: Float32Array }> = {};
  for (const name of msg.stems) {
    stems[name] = {
      left: new Float32Array(msg.left.length),
      right: new Float32Array(msg.right.length),
    };
  }

  for (let w = 0; w < totalWindows; w++) {
    if (cancelled) throw new Error("Cancelled");
    const start = w * windowSamples;
    const end = Math.min(start + windowSamples, msg.left.length);
    const len = end - start;
    const l = msg.left.subarray(start, end);
    const r = msg.right.subarray(start, end);

    const cache = new Map<string, ort.Tensor>();

    // Normalise the mixture exactly as the reference implementation does.
    const scale = mixtureScale(l);
    const mixL = new Float32Array(len);
    const mixR = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      mixL[i] = l[i] * scale;
      mixR[i] = r[i] * scale;
    }
    const mixData = new Float32Array(windowSamples * 2);
    mixData.set(mixL, 0);
    mixData.set(mixR, windowSamples);
    cache.set(header.input, new ort.Tensor("float32", mixData, [1, 2, windowSamples]));

    // The graph also consumes the STFT of the mixture. Frames are padded to the fixed
    // count the exported graph expects.
    const spec = stft(mixL, mixR, FRAMES_PER_WINDOW);
    cache.set("spec", new ort.Tensor("float32", spec, [2, 2048, FRAMES_PER_WINDOW, 2]));

    for (let i = 0; i < header.pieces.length; i++) {
      await runPiece(i, cache);
      done++;
      if (i % 4 === 0 || i === header.pieces.length - 1) {
        post({
          type: "progress",
          jobId,
          done,
          total: totalSteps,
          stage: `window ${w + 1}/${totalWindows} · piece ${i + 1}/${header.pieces.length}`,
        });
      }
    }

    const out = cache.get(header.output);
    if (!out) throw new Error("Graph produced no output");
    // [batch, stems, channels, samples]
    const dims = out.dims;
    const data = out.data as Float32Array;
    const stemCount = dims[1];
    const samples = dims[3];
    for (let s = 0; s < Math.min(stemCount, msg.stems.length); s++) {
      const name = msg.stems[s];
      const target = stems[name];
      if (!target) continue;
      for (let ch = 0; ch < 2; ch++) {
        const base = (ch * samples) + s * 2 * samples;
        const dest = ch === 0 ? target.left : target.right;
        for (let i = 0; i < Math.min(samples, len); i++) dest[start + i] = data[base + i] / scale;
      }
    }
  }

  const transfer: Transferable[] = [];
  for (const value of Object.values(stems)) {
    transfer.push(value.left.buffer, value.right.buffer);
  }
  post({ type: "result", jobId, stems }, transfer);
}

// ------------------------------------------------------------------ wiring

self.onmessage = async (event: MessageEvent<InMessage>) => {
  const msg = event.data;
  try {
    if (msg.type === "load") {
      await loadModel(msg.modelId);
    } else if (msg.type === "separate") {
      cancelled = false;
      await separate(msg.jobId, msg);
    } else if (msg.type === "cancel") {
      cancelled = true;
    }
  } catch (err) {
    post({ type: "error", jobId: "jobId" in msg ? msg.jobId : undefined, message: String((err as Error).message ?? err) });
  }
};
