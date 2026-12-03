/**
 * Main-thread facade for the analysis worker.
 */
import type { AnalysisInput, AnalysisResult } from ".";

export class AnalysisClient {
  private worker: Worker | null = null;
  private pending = new Map<
    string,
    { resolve: (r: AnalysisResult) => void; reject: (e: Error) => void }
  >();

  private ensure(): Worker {
    if (this.worker) return this.worker;
    this.worker = new Worker(new URL("../../workers/analysis.worker.ts", import.meta.url), {
      type: "module",
    });
    this.worker.onmessage = (event) => {
      const msg = event.data;
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      if (msg.type === "result") {
        this.pending.delete(msg.id);
        entry.resolve(msg.result);
      } else if (msg.type === "error") {
        this.pending.delete(msg.id);
        entry.reject(new Error(msg.message));
      }
    };
    this.worker.onerror = (event) => {
      const error = new Error(event.message || "Analysis worker crashed");
      for (const entry of this.pending.values()) entry.reject(error);
      this.pending.clear();
    };
    return this.worker;
  }

  run(
    input: AnalysisInput,
    onProgress?: (stage: string, done: number, total: number) => void
  ): Promise<AnalysisResult> {
    const worker = this.ensure();
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      if (onProgress) {
        const listener = (event: MessageEvent) => {
          if (event.data?.type === "progress" && event.data.id === id) {
            onProgress(event.data.stage, event.data.done, event.data.total);
            if (event.data.done >= event.data.total) worker.removeEventListener("message", listener);
          }
        };
        worker.addEventListener("message", listener);
      }
      // Copy the buffers: the caller keeps its audio for playback.
      const payload: AnalysisInput = {
        sampleRate: input.sampleRate,
        left: input.left.slice(),
        right: input.right.slice(),
        stems: input.stems
          ? Object.fromEntries(
              Object.entries(input.stems).map(([k, v]) => [
                k,
                v ? { left: v.left.slice(), right: v.right.slice() } : undefined,
              ])
            )
          : undefined,
      };
      worker.postMessage({ type: "analyze", id, input: payload });
    });
  }

  dispose() {
    this.worker?.terminate();
    this.worker = null;
    this.pending.clear();
  }
}
