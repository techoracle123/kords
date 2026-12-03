/// <reference lib="webworker" />

/**
 * analysis.worker — BPM, key, beat grid and chords off the main thread.
 *
 * Receives decoded planar audio (and optional stems) and returns the analysis. Everything
 * is local; nothing leaves the device.
 */

import { analyze, type AnalysisInput, type AnalysisResult } from "@/lib/analysis";

type InMessage = { type: "analyze"; id: string; input: AnalysisInput };
type OutMessage =
  | { type: "progress"; id: string; stage: string; done: number; total: number }
  | { type: "result"; id: string; result: AnalysisResult }
  | { type: "error"; id: string; message: string };

const post = (msg: OutMessage) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(msg);

self.onmessage = (event: MessageEvent<InMessage>) => {
  const { type, id, input } = event.data;
  if (type !== "analyze") return;
  try {
    const result = analyze(input, (p) => post({ type: "progress", id, ...p }));
    // Typed arrays are structurally cloneable; no transfer needed since the caller keeps
    // its own reference for playback.
    post({ type: "result", id, result });
  } catch (err) {
    post({ type: "error", id, message: String((err as Error).message ?? err) });
  }
};
