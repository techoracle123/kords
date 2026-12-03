"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  detectCapabilities,
  SeparationClient,
  STEM_LABELS,
  type Capabilities,
  type SeparationProgress,
  type StemAudio,
} from "@/lib/separation/client";

/**
 * SeparationPoC — the proof-of-concept surface for in-browser stem separation.
 *
 * Deliberately ugly-on-purpose is not the goal: this is a measurement bench. It reports
 * only facts it can observe (capabilities, bytes, timings, peak levels) and never renders
 * a success state that was not produced by a completed run.
 */

interface RunResult {
  backend: string;
  downloadMb: number;
  prepareMs: number;
  inferMs: number;
  audioSeconds: number;
  realtimeFactor: number;
  stems: Record<string, { peak: number; rms: number; silent: boolean }>;
  peakHeapMb: number | null;
}

export function SeparationPoC() {
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [ready, setReady] = useState<{ backend: string; pieces: number; detail?: string } | null>(null);
  const [progress, setProgress] = useState<SeparationProgress | null>(null);
  const [result, setResult] = useState<RunResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [audioSeconds, setAudioSeconds] = useState<number>(0);
  const [fileName, setFileName] = useState<string>("");
  const [stems, setStems] = useState<Record<string, StemAudio> | null>(null);
  const clientRef = useRef<SeparationClient | null>(null);
  const audioRef = useRef<{ left: Float32Array; right: Float32Array; sampleRate: number } | null>(null);
  const downloadMbRef = useRef(0);

  useEffect(() => {
    void detectCapabilities().then(setCaps);
    return () => clientRef.current?.dispose();
  }, []);

  const prepare = useCallback(async () => {
    setPreparing(true);
    setError(null);
    try {
      const client = new SeparationClient();
      clientRef.current = client;
      const t0 = performance.now();
      const info = await client.prepare(
        (loaded, total) => {
          downloadMbRef.current = loaded / 1e6;
          setProgress({
            stage: "Downloading model",
            done: loaded,
            total,
            downloadLoaded: loaded,
            downloadTotal: total,
          });
        },
        setProgress
      );
      (window as any).__prepareMs = performance.now() - t0;
      setReady(info);
      setProgress(null);
    } catch (err) {
      setError(String((err as Error).message));
    } finally {
      setPreparing(false);
    }
  }, []);

  const onFile = useCallback(async (file: File) => {
    setError(null);
    setResult(null);
    setStems(null);
    setFileName(file.name);
    try {
      const decoded = await SeparationClient.decode(file);
      audioRef.current = decoded;
      setAudioSeconds(decoded.left.length / decoded.sampleRate);
    } catch (err) {
      setError(`Could not decode audio: ${String((err as Error).message)}`);
    }
  }, []);

  const run = useCallback(async () => {
    const client = clientRef.current;
    const audio = audioRef.current;
    if (!client || !audio) return;
    setError(null);
    setResult(null);
    try {
      const heapBefore = (performance as any).memory?.usedJSHeapSize ?? null;
      let peakHeap = heapBefore;
      const timer = window.setInterval(() => {
        const heap = (performance as any).memory?.usedJSHeapSize;
        if (heap && (!peakHeap || heap > peakHeap)) peakHeap = heap;
      }, 200);

      const t0 = performance.now();
      const out = await client.separate(audio, ["drums", "bass", "other", "vocals"], (p) =>
        setProgress(p)
      );
      const inferMs = performance.now() - t0;
      window.clearInterval(timer);

      const summary: RunResult["stems"] = {};
      for (const [name, stem] of Object.entries(out)) {
        let peak = 0;
        let sum = 0;
        for (let i = 0; i < stem.left.length; i++) {
          const a = Math.abs(stem.left[i]);
          if (a > peak) peak = a;
          sum += stem.left[i] * stem.left[i];
        }
        const rms = Math.sqrt(sum / stem.left.length);
        summary[name] = { peak: +peak.toFixed(4), rms: +rms.toFixed(5), silent: peak < 1e-4 };
      }

      const seconds = audio.left.length / audio.sampleRate;
      setStems(out);
      setResult({
        backend: caps?.backend === "webgpu" ? "webgpu" : "wasm",
        downloadMb: downloadMbRef.current,
        prepareMs: (window as any).__prepareMs ?? 0,
        inferMs,
        audioSeconds: seconds,
        realtimeFactor: inferMs / 1000 / seconds,
        stems: summary,
        peakHeapMb: peakHeap ? peakHeap / 1e6 : null,
      });
      setProgress(null);
    } catch (err) {
      setError(String((err as Error).message));
    }
  }, []);

  return (
    <main className="mx-auto max-w-5xl px-4 py-10">
      <header className="mb-6">
        <h1 className="text-lg font-semibold text-paper">Separation proof of concept</h1>
        <p className="mt-1 text-sm text-paper-muted">
          HT-Demucs 6-stem, running entirely on this device. Nothing is uploaded.
        </p>
      </header>

      {/* capabilities */}
      <section className="panel mb-4 p-4">
        <div className="label-engraved mb-2">This device</div>
        {caps ? (
          <dl className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-sm sm:grid-cols-4">
            <Fact label="WebGPU" value={caps.webgpu ? "available" : "not available"} ok={caps.webgpu} />
            <Fact label="WASM SIMD" value={caps.simd ? "yes" : "no"} ok={caps.simd} />
            <Fact label="Threads" value={caps.threads ? `${navigator.hardwareConcurrency} cores` : "single"} ok={caps.threads} />
            <Fact label="Shared memory" value={caps.sharedMemory ? "yes" : "no"} ok={caps.sharedMemory} />
          </dl>
        ) : (
          <p className="text-sm text-paper-faint">Probing…</p>
        )}
        {caps?.blockedReason && (
          <p className="mt-3 rounded-md border border-red-900/50 bg-red-950/30 px-3 py-2 text-xs text-red-300">
            {caps.blockedReason}
          </p>
        )}
      </section>

      {/* model */}
      <section className="panel mb-4 p-4">
        <div className="mb-2 flex items-center justify-between">
          <div className="label-engraved">Model</div>
          <span className="text-2xs text-paper-faint">143.4 MB · sha256 pinned · MIT</span>
        </div>
        {!ready ? (
          <button type="button" onClick={prepare} disabled={preparing} className="btn-primary">
            {preparing ? "Preparing…" : "Download & verify model"}
          </button>
        ) : (
          <p className="text-sm text-paper-muted">
            Verified and cached · {ready.pieces} graph pieces · backend{" "}
            <span className="text-accent-bright">{ready.detail ?? ready.backend}</span>
          </p>
        )}
        {progress?.downloadTotal ? (
          <div className="mt-3">
            <div className="mb-1 flex justify-between text-2xs text-paper-faint">
              <span>{progress.stage}</span>
              <span className="tabular">
                {(progress.downloadLoaded! / 1e6).toFixed(1)} / {(progress.downloadTotal / 1e6).toFixed(1)} MB
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-ink-700">
              <div
                className="h-full bg-accent"
                style={{ width: `${(progress.downloadLoaded! / progress.downloadTotal) * 100}%` }}
              />
            </div>
          </div>
        ) : null}
      </section>

      {/* audio */}
      <section className="panel mb-4 p-4">
        <div className="label-engraved mb-2">Audio</div>
        <input
          type="file"
          accept="audio/*,video/*"
          onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])}
          className="block w-full text-sm text-paper-muted file:mr-3 file:rounded-md file:border-0 file:bg-ink-700 file:px-3 file:py-1.5 file:text-sm file:text-paper"
        />
        {fileName && (
          <p className="mt-2 text-xs text-paper-faint">
            {fileName} · {audioSeconds.toFixed(1)} s decoded
          </p>
        )}
        <button
          type="button"
          onClick={run}
          disabled={!ready || !audioSeconds}
          className="btn-primary mt-3 disabled:opacity-40"
        >
          Separate 4 stems
        </button>
        {progress && !progress.downloadTotal && (
          <div className="mt-3">
            <div className="mb-1 flex justify-between text-2xs text-paper-faint">
              <span>{progress.stage}</span>
              <span className="tabular">
                {progress.done}/{progress.total}
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-ink-700">
              <div
                className="h-full bg-accent"
                style={{ width: `${(progress.done / Math.max(1, progress.total)) * 100}%` }}
              />
            </div>
          </div>
        )}
        {error && (
          <p className="mt-3 rounded-md border border-red-900/50 bg-red-950/30 px-3 py-2 text-xs text-red-300">
            {error}
          </p>
        )}
      </section>

      {/* result */}
      {result && (
        <section className="panel p-4">
          <div className="label-engraved mb-2">Measured result</div>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-sm sm:grid-cols-4">
            <Fact label="Audio length" value={`${result.audioSeconds.toFixed(1)} s`} />
            <Fact label="Inference" value={`${(result.inferMs / 1000).toFixed(2)} s`} />
            <Fact
              label="Real-time factor"
              value={`${result.realtimeFactor.toFixed(2)}×`}
              ok={result.realtimeFactor < 1}
            />
            <Fact
              label="Peak heap"
              value={result.peakHeapMb ? `${result.peakHeapMb.toFixed(0)} MB` : "n/a"}
            />
          </dl>
          <table className="mt-4 w-full text-sm">
            <thead className="text-2xs text-paper-faint">
              <tr className="border-b border-line-soft text-left">
                <th className="py-1.5 font-medium">Stem</th>
                <th className="py-1.5 font-medium">Peak</th>
                <th className="py-1.5 font-medium">RMS</th>
                <th className="py-1.5 font-medium">State</th>
              </tr>
            </thead>
            <tbody className="tabular text-paper-muted">
              {Object.entries(result.stems).map(([name, s]) => (
                <tr key={name} className="border-b border-line-soft/60">
                  <td className="py-1.5">{STEM_LABELS[name] ?? name}</td>
                  <td className="py-1.5">{s.peak}</td>
                  <td className="py-1.5">{s.rms}</td>
                  <td className="py-1.5">
                    {s.silent ? (
                      <span className="text-paper-faint">silent</span>
                    ) : (
                      <span className="text-accent-bright">signal</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </main>
  );
}

function Fact({ label, value, ok }: { label: string; value: string; ok?: boolean }) {
  return (
    <div>
      <dt className="label-engraved text-[10px]">{label}</dt>
      <dd
        className={`mt-0.5 font-medium ${
          ok === undefined ? "text-paper" : ok ? "text-accent-bright" : "text-paper-faint"
        }`}
      >
        {value}
      </dd>
    </div>
  );
}

export default SeparationPoC;
