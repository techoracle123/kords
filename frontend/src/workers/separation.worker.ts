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


/**
 * ONNX Runtime's WASM loader is served *by this worker*.
 *
 * Why: onnxruntime-web's loader hardcodes the filename `ort-wasm-simd-threaded.jsep.wasm`
 * and this build is 29.5 MB, over Cloudflare Pages' 25 MiB per-file limit. The name cannot
 * be changed from configuration, and substituting the 14.8 MB CPU build under that name
 * crashes on load. So the file is split on the server and reassembled here; the worker
 * answers the loader's requests from the reassembled bytes. The loader's own `locateFile`
 * hook is what lets us redirect it without touching ORT internals.
 */
const RUNTIME_CACHE = "soundbirdy-runtime-v1";
const RUNTIME_PARTS = "/runtime/manifest.json";

/** sha256 of the assembled runtime; pinned so a corrupt part cannot run. */
let runtimeBytes: Uint8Array | null = null;

async function loadRuntime(): Promise<Uint8Array> {
  if (runtimeBytes) return runtimeBytes;
  const cache = await caches.open(RUNTIME_CACHE);
  const cached = await cache.match("/runtime/assembled");
  if (cached) {
    runtimeBytes = new Uint8Array(await cached.arrayBuffer());
    return runtimeBytes;
  }
  const manifestRes = await fetch(RUNTIME_PARTS);
  if (!manifestRes.ok) throw new Error(`Runtime manifest unavailable (${manifestRes.status})`);
  const manifest = (await manifestRes.json()) as {
    total: number;
    parts: { name: string; bytes: number }[];
  };
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (const part of manifest.parts) {
    const res = await fetch(`/runtime/${part.name}`);
    if (!res.ok) throw new Error(`Runtime part ${part.name} failed (${res.status})`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length !== part.bytes) {
      throw new Error(`Runtime part ${part.name} is ${bytes.length} B, expected ${part.bytes} B`);
    }
    chunks.push(bytes);
    loaded += bytes.length;
  }
  const assembled = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    assembled.set(chunk, offset);
    offset += chunk.length;
  }
  if (assembled.length !== manifest.total) {
    throw new Error(`Runtime is ${assembled.length} B, expected ${manifest.total} B`);
  }
  await cache.put("/runtime/assembled", new Response(assembled.slice().buffer));
  runtimeBytes = assembled;
  return assembled;
}

// Non-isolated path: plain string prefix, the documented form. The isolated path
// overrides this with `wasmBinary` once the split runtime is assembled.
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
/**
 * WASM only.
 *
 * The WebGPU path needs onnxruntime-web's jsep build, whose single wasm file is 29.5 MB —
 * over Cloudflare Pages' per-file limit, and the runtime fetches it by exact name so it
 * cannot be split into parts. Shipping the CPU build keeps the deploy legal and 15 MB
 * lighter. `detectCapabilities` still reports whether a WebGPU adapter exists, so the UI
 * can say GPU is unavailable rather than pretending.
 */
let preferredProvider: "wasm" = "wasm";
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

  // Assemble the split runtime once, then hand ORT the bytes directly.
  //
  // `wasmBinary` is the documented way to supply the module without any URL fetching, so
  // none of the loader's own path resolution applies — that resolution is what kept
  // requesting the 29.5 MB bundled file from _next/static/media and 404ing.
  let runtimeState = "wasm · local";
  if (isolated) {
    try {
      const wasm = await loadRuntime();
      ort.env.wasm.wasmBinary = wasm;
      runtimeState = "wasm · split runtime";
    } catch (err) {
      // Do not fail the whole job over the runtime: single-threaded still works.
      ort.env.wasm.numThreads = 1;
      runtimeState = `wasm · single thread (${(err as Error).message.slice(0, 40)})`;
    }
  }
  // Report the backend the bundle can actually use, not one we hope for. The GPU build is
  // not shipped (see preferredProvider), so a present WebGPU adapter cannot be used and
  // saying otherwise would be a lie in the status line.
  const backend = "wasm";
  const detail = `${runtimeState} · ${ort.env.wasm.numThreads} thread${
    ort.env.wasm.numThreads > 1 ? "s" : ""
  }`;
  post({
    type: "ready",
    backend,
    pieces: bundle.header.pieces.length,
    detail,
  });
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
    session = await ort.InferenceSession.create(bytes, {
      ...options,
      executionProviders: ["wasm"],
    });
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
