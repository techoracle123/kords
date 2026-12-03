"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { AnalysisClient } from "@/lib/analysis/client";
import type { AnalysisInput, AnalysisResult } from "@/lib/analysis";
import { SeparationClient } from "@/lib/separation/client";
import { PianoStudio } from "@/components/instrument/PianoStudio";

/**
 * AnalysisPoC — analyse a local file, then play its chords on the sampled piano.
 *
 * This is the first place the three engines meet: decode → (optional) separate →
 * analyse → piano. It is deliberately a bench, not the final workspace.
 */

interface Timings {
  decode: number;
  analyse: number;
  seconds: number;
}

export function AnalysisPoC() {
  const [fileName, setFileName] = useState("");
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [timings, setTimings] = useState<Timings | null>(null);
  const [stage, setStage] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [useStems, setUseStems] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const audioRef = useRef<{ left: Float32Array; right: Float32Array; sampleRate: number } | null>(null);
  const analysisRef = useRef<AnalysisClient | null>(null);
  const separationRef = useRef<SeparationClient | null>(null);
  const timerRef = useRef<number | null>(null);
  const startRef = useRef<number>(0);

  useEffect(() => {
    analysisRef.current = new AnalysisClient();
    return () => {
      analysisRef.current?.dispose();
      separationRef.current?.dispose();
      if (timerRef.current) window.clearInterval(timerRef.current);
    };
  }, []);

  const onFile = useCallback(
    async (file: File) => {
      setError(null);
      setResult(null);
      setTimings(null);
      setFileName(file.name);
      setStage("Decoding");
      try {
        const t0 = performance.now();
        const decoded = await SeparationClient.decode(file);
        const decodeMs = performance.now() - t0;
        audioRef.current = decoded;

        let stems: AnalysisInput["stems"] | undefined;
        if (useStems) {
          setStage("Separating stems (this is the slow part)");
          const separation = separationRef.current ?? new SeparationClient();
          separationRef.current = separation;
          if (!separation.isReady) {
            await separation.prepare(undefined, (p) =>
              setStage(`Model: ${p.stage} ${p.total > 1000 ? `${(p.done / 1e6).toFixed(0)}/${(p.total / 1e6).toFixed(0)} MB` : `${p.done}/${p.total}`}`)
            );
          }
          const separated = await separation.separate(decoded, ["drums", "bass", "other", "vocals"], (p) =>
            setStage(`Separating: ${p.stage}`)
          );
          stems = {
            drums: { left: separated.drums.left, right: separated.drums.right },
            bass: { left: separated.bass.left, right: separated.bass.right },
            other: { left: separated.other.left, right: separated.other.right },
            vocals: { left: separated.vocals.left, right: separated.vocals.right },
          };
        }

        setStage("Analysing harmony");
        const t1 = performance.now();
        const analysis = await analysisRef.current!.run(
          { sampleRate: decoded.sampleRate, left: decoded.left, right: decoded.right, stems },
          (s) => setStage(`Analysing: ${s}`)
        );
        const analyseMs = performance.now() - t1;
        setResult(analysis);
        setTimings({
          decode: decodeMs,
          analyse: analyseMs,
          seconds: decoded.left.length / decoded.sampleRate,
        });
        setStage("");
        setActiveIndex(0);
      } catch (err) {
        setError(String((err as Error).message));
        setStage("");
      }
    },
    [useStems]
  );

  const activeChord = result?.chords[Math.min(activeIndex, result.chords.length - 1)] ?? null;

  // Follow the chord chart in real time.
  const togglePlay = () => {
    if (playing) {
      if (timerRef.current) window.clearInterval(timerRef.current);
      setPlaying(false);
      return;
    }
    if (!result) return;
    startRef.current = performance.now();
    setPlaying(true);
    timerRef.current = window.setInterval(() => {
      const elapsed = (performance.now() - startRef.current) / 1000;
      const idx = result.chords.findIndex((c) => elapsed >= c.start && elapsed < c.end);
      if (idx >= 0) setActiveIndex(idx);
      if (elapsed > result.duration) {
        if (timerRef.current) window.clearInterval(timerRef.current);
        setPlaying(false);
      }
    }, 60);
  };

  return (
    <main className="mx-auto max-w-6xl px-4 py-10">
      <header className="mb-6">
        <h1 className="text-lg font-semibold text-paper">Analysis bench</h1>
        <p className="mt-1 text-sm text-paper-muted">
          Local file → BPM, key, beat grid and chords → straight onto the sampled piano.
        </p>
      </header>

      <section className="panel mb-5 p-4">
        <input
          type="file"
          accept="audio/*,video/*"
          onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])}
          className="block w-full text-sm text-paper-muted file:mr-3 file:rounded-md file:border-0 file:bg-ink-700 file:px-3 file:py-1.5 file:text-sm file:text-paper"
        />
        <label className="mt-3 flex items-center gap-2 text-xs text-paper-muted">
          <input
            type="checkbox"
            checked={useStems}
            onChange={(e) => setUseStems(e.target.checked)}
            className="accent-accent"
          />
          Analyse separated stems instead of the mix (much more accurate, much slower —
          runs the separation model first)
        </label>
        {stage && <p className="mt-3 text-xs text-accent-bright">{stage}</p>}
        {error && (
          <p className="mt-3 rounded-md border border-red-900/50 bg-red-950/30 px-3 py-2 text-xs text-red-300">
            {error}
          </p>
        )}
      </section>

      {result && (
        <section className="panel mb-5 p-4">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Stat label="Tempo" value={`${result.bpm}`} unit="BPM" />
            <Stat label="Key" value={result.key.name} unit={result.key.camelot} />
            <Stat label="Chords" value={`${result.chords.length}`} unit="segments" />
            <Stat
              label="Analysed"
              value={result.basis === "stems" ? "stems" : "mix"}
              unit={timings ? `${(timings.analyse / 1000).toFixed(1)} s` : undefined}
            />
          </div>
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-2xs text-paper-faint">
            <span>Key confidence {(result.key.confidence * 100).toFixed(0)}%</span>
            <span>Alternatives: {result.key.alternatives.map((a) => a.name).join(", ")}</span>
            {timings && (
              <span>
                Decoded in {timings.decode.toFixed(0)} ms · analysed{" "}
                {(timings.seconds / (timings.analyse / 1000)).toFixed(0)}× faster than real time
              </span>
            )}
          </div>

          <div className="mt-4 flex items-center gap-3">
            <button type="button" onClick={togglePlay} className="btn-ghost text-2xs">
              {playing ? "Stop" : "Follow chords"}
            </button>
            <div className="flex-1 overflow-x-auto">
              <div className="flex gap-1">
                {result.chords.map((c, i) => (
                  <button
                    key={`${c.start}-${i}`}
                    type="button"
                    onClick={() => setActiveIndex(i)}
                    className={`shrink-0 rounded border px-2 py-1 text-2xs tabular transition ${
                      i === activeIndex
                        ? "border-accent/60 bg-accent/10 text-accent-bright"
                        : "border-line-soft text-paper-faint hover:text-paper-muted"
                    }`}
                    title={`${c.start.toFixed(2)}s – ${c.end.toFixed(2)}s`}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </section>
      )}

      <PianoStudio
        chordNotes={activeChord?.midiNotes ?? []}
        rootNote={activeChord ? 60 + (activeChord.rootPc % 12) : null}
        chordLabel={activeChord?.label ?? null}
        preferFlats={result?.key.root.includes("b") ?? false}
      />
    </main>
  );
}

function Stat({ label, value, unit }: { label: string; value: string; unit?: string }) {
  return (
    <div>
      <div className="label-engraved text-[10px]">{label}</div>
      <div className="mt-0.5 flex items-baseline gap-1.5">
        <span className="tabular text-lg font-semibold text-paper">{value}</span>
        {unit && <span className="text-2xs text-paper-faint">{unit}</span>}
      </div>
    </div>
  );
}

export default AnalysisPoC;
