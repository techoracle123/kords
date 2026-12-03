"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { AnalysisClient } from "@/lib/analysis/client";
import type { AnalysisInput, AnalysisResult } from "@/lib/analysis";
import { SeparationClient, detectCapabilities, type Capabilities } from "@/lib/separation/client";
import { PianoStudio } from "@/components/instrument/PianoStudio";
import { StemConsole } from "./StemConsole";
import { LyricsPanel, type LyricLine } from "./LyricsPanel";
import { buildMidiFile } from "@/lib/export/midi";
import { createBackup, downloadBlob, readBackup, safeFilename } from "@/lib/export/backup";
import {
  deleteProject,
  listProjects,
  loadProject,
  requestPersistence,
  saveLyrics,
  saveProject,
  storageUsage,
  type ProjectSummary,
} from "@/lib/storage/projects";

/**
 * StudioWorkspace — the whole product on one page, browser-only.
 *
 * Flow: pick a local file → (optionally) separate stems → analyse → play stems
 * synchronised with the chord chart driving the piano.
 */

type Phase = "empty" | "decoding" | "ready" | "separating" | "analysing" | "done" | "error";

export function StudioWorkspace() {
  const [phase, setPhase] = useState<Phase>("empty");
  const [status, setStatus] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisResult | null>(null);
  const [stems, setStems] = useState<Record<string, { left: Float32Array; right: Float32Array }> | null>(null);
  /** The decoded audio, mirrored into state so the transport can render without stems. */
  const [mix, setMix] = useState<{ left: Float32Array; right: Float32Array } | null>(null);
  const [sampleRate, setSampleRate] = useState(44100);
  const [chordIndex, setChordIndex] = useState(0);
  const [fileName, setFileName] = useState("");
  const [timings, setTimings] = useState<{ decode: number; separate: number; analyse: number } | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** Chord clicked in the studio, forwarded to practice mode in the stem console. */
  const [loopRequest, setLoopRequest] = useState<{ index: number; nonce: number } | null>(null);
  const [lyrics, setLyrics] = useState<LyricLine[]>([]);
  const [lyricsRaw, setLyricsRaw] = useState("");
  const [lyricsSource, setLyricsSource] = useState<"none" | "lrc" | "text">("none");
  const [playhead, setPlayhead] = useState(0);
  const [followChords, setFollowChords] = useState(false);

  const analysisRef = useRef<AnalysisClient | null>(null);
  const separationRef = useRef<SeparationClient | null>(null);
  const audioRef = useRef<{ left: Float32Array; right: Float32Array; sampleRate: number } | null>(null);

  useEffect(() => {
    analysisRef.current = new AnalysisClient();
    void detectCapabilities().then(setCaps);
    void listProjects().then(setProjects).catch(() => setProjects([]));
    void requestPersistence().then(setPersisted).catch(() => setPersisted(false));
    return () => {
      analysisRef.current?.dispose();
      separationRef.current?.dispose();
    };
  }, []);

  const runPipeline = useCallback(async (file: File, separate: boolean) => {
    setError(null);
    setAnalysis(null);
    setStems(null);
    setMix(null);
    setFileName(file.name);
    try {
      setPhase("decoding");
      setStatus("Decoding audio on this device");
      const t0 = performance.now();
      let decoded = await SeparationClient.decode(file);
      // Analysis and separation both want 44.1 kHz material; keep channels in step.
      const decodeMs = performance.now() - t0;
      audioRef.current = decoded;
      setMix({ left: decoded.left, right: decoded.right });
      setSampleRate(decoded.sampleRate);
      setProjectId(null);

      let stemInput: AnalysisInput["stems"] | undefined;
      let separateMs = 0;

      if (separate) {
        setPhase("separating");
        const client = separationRef.current ?? new SeparationClient();
        separationRef.current = client;
        if (!client.isReady) {
          await client.prepare(undefined, (p) =>
            setStatus(
              p.downloadTotal
                ? `Downloading model ${(p.downloadLoaded! / 1e6).toFixed(0)} of ${(p.downloadTotal / 1e6).toFixed(0)} MB`
                : p.stage
            )
          );
        }
        const t1 = performance.now();
        const separated = await client.separate(decoded, ["drums", "bass", "other", "vocals"], (p) => {
          const pct = p.total > 0 ? Math.round((p.done / p.total) * 100) : 0;
          setStatus(`Separating · ${p.stage} · ${pct}%`);
        });
        separateMs = performance.now() - t1;
        const toStem = (s: { left: Float32Array; right: Float32Array }) => ({ left: s.left, right: s.right });
        setStems({
          vocals: toStem(separated.vocals),
          drums: toStem(separated.drums),
          bass: toStem(separated.bass),
          other: toStem(separated.other),
        });
        stemInput = {
          vocals: toStem(separated.vocals),
          drums: toStem(separated.drums),
          bass: toStem(separated.bass),
          other: toStem(separated.other),
        };
      }

      setPhase("analysing");
      setStatus("Analysing tempo, key and chords");
      const t2 = performance.now();
      const analysisRequest = {
        sampleRate: decoded.sampleRate,
        left: decoded.left,
        right: decoded.right,
        stems: stemInput,
      };
      // Diagnostics hook for the automated browser tests: lets a test inspect exactly the
      // audio the analyser received. Contains no user identifiers.
      (window as unknown as { __analysisInput?: unknown }).__analysisInput = analysisRequest;
      const result = await analysisRef.current!.run(analysisRequest, (stage) =>
        setStatus(`Analysing · ${stage}`)
      );
      setTimings({ decode: decodeMs, separate: separateMs, analyse: performance.now() - t2 });
      setAnalysis(result);
      setChordIndex(0);
      setStatus("");
      setPhase("done");

      // Persist locally so a reload does not lose the work. Failure here must not break
      // the session: the UI keeps working and the notice explains what happened.
      try {
        const summary = await saveProject({
          name: file.name.replace(/\.[^.]+$/, "") || "Untitled",
          audio: { left: decoded.left, right: decoded.right, sampleRate: decoded.sampleRate },
          analysis: {
            bpm: result.bpm,
            keyName: result.key.name,
            chordCount: result.chords.length,
            duration: result.duration,
            result,
          },
          stems: stemInput ?? undefined,
          lyrics: lyrics.length ? { lines: lyrics, raw: lyricsRaw, source: lyricsSource } : undefined,
        });
        setProjectId(summary.id);
        setProjects(await listProjects());
      } catch (err) {
        setNotice(`Saved in this tab only — local storage failed: ${String((err as Error).message)}`);
      }
    } catch (err) {
      setError(String((err as Error).message));
      setPhase("error");
      setStatus("");
    }
  }, []);

  const openProject = useCallback(async (id: string) => {
    setError(null);
    setPhase("analysing");
    setStatus("Opening project from this device");
    try {
      const stored = await loadProject(id);
      if (!stored.audio) throw new Error("This project's audio is missing from storage.");
      const audio = {
        left: stored.audio.left,
        right: stored.audio.right,
        sampleRate: stored.audio.sampleRate,
      };
      audioRef.current = audio;
      setMix({ left: audio.left, right: audio.right });
      setSampleRate(audio.sampleRate);
      setProjectId(id);
      if (stored.analysis?.result) {
        setAnalysis(stored.analysis.result as AnalysisResult);
        setChordIndex(0);
      }
      setStems(stored.stems ?? null);
      if (stored.lyrics) {
        setLyrics(stored.lyrics.lines ?? []);
        setLyricsRaw(stored.lyrics.raw ?? "");
        setLyricsSource((stored.lyrics.source as "none" | "lrc" | "text") ?? "none");
      } else {
        setLyrics([]);
        setLyricsRaw("");
        setLyricsSource("none");
      }
      setPhase("done");
      setStatus("");
    } catch (err) {
      setError(String((err as Error).message));
      setPhase("error");
      setStatus("");
    }
  }, []);

  const removeProject = useCallback(async (id: string) => {
    await deleteProject(id);
    setProjects(await listProjects());
    if (projectId === id) setProjectId(null);
  }, [projectId]);

  const exportMidi = useCallback(() => {
    if (!analysis) return;
    const blob = buildMidiFile({
      bpm: analysis.bpm,
      duration: analysis.duration,
      chords: analysis.chords.map((c) => ({ start: c.start, end: c.end, notes: c.midiNotes })),
    });
    downloadBlob(blob, `${safeFilename(fileName.replace(/\.[^.]+$/, "") || "chords")}.mid`);
  }, [analysis, fileName]);

  const exportBackup = useCallback(async () => {
    const audio = audioRef.current;
    if (!audio) return;
    const blob = createBackup({
      name: fileName || "Untitled",
      audio,
      analysis,
      stems,
      lyrics: lyrics.length ? { lines: lyrics, raw: lyricsRaw, source: lyricsSource } : null,
    });
    downloadBlob(blob, `${safeFilename(fileName || "project")}.soundbirdy.json`);
  }, [analysis, fileName, stems]);

  const importBackup = useCallback(async (file: File) => {
    setError(null);
    try {
      const restored = await readBackup(file);
      audioRef.current = restored.audio;
      setMix({ left: restored.audio.left, right: restored.audio.right });
      setSampleRate(restored.audio.sampleRate);
      setFileName(restored.name);
      setStems(restored.stems);
      setLyrics(restored.lyrics?.lines ?? []);
      setLyricsRaw(restored.lyrics?.raw ?? "");
      setLyricsSource((restored.lyrics?.source as "none" | "lrc" | "text") ?? "none");
      if (restored.analysis) setAnalysis(restored.analysis);
      setChordIndex(0);
      const summary = await saveProject({
        name: restored.name,
        audio: restored.audio,
        analysis: restored.analysis
          ? {
              bpm: restored.analysis.bpm,
              keyName: restored.analysis.key.name,
              chordCount: restored.analysis.chords.length,
              duration: restored.analysis.duration,
              result: restored.analysis,
            }
          : undefined,
        stems: restored.stems ?? undefined,
      });
      setProjectId(summary.id);
      setProjects(await listProjects());
      setPhase("done");
      setNotice(`Restored "${restored.name}"`);
    } catch (err) {
      setError(String((err as Error).message));
    }
  }, []);

  const chord = analysis?.chords[Math.min(chordIndex, analysis.chords.length - 1)] ?? null;
  const busy = phase === "decoding" || phase === "separating" || phase === "analysing";

  return (
    <main className="mx-auto max-w-6xl px-4 py-8">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[22px] font-semibold tracking-tight text-paper">Studio</h1>
          <p className="mt-1 text-sm text-paper-muted">
            Everything runs in this tab. Your audio is never uploaded.
          </p>
        </div>
        <div className="flex items-center gap-2 text-2xs text-paper-faint">
          {caps && (
            <>
              {/* The GPU build is not shipped, so an available adapter is not a usable
                  backend. Report the one that will actually run. */}
              <Chip
                ok
                label={caps.threads ? "WASM · threaded" : "WASM · single thread"}
              />
              <Chip ok={caps.threads} label={caps.threads ? `${navigator.hardwareConcurrency} threads` : "single thread"} />
              {caps.storageQuotaMb && <Chip ok label={`${(caps.storageQuotaMb / 1000).toFixed(0)} GB storage`} />}
            </>
          )}
        </div>
      </header>

      {/* ------------------------------------------------ import */}
      <section className="panel mb-5 p-4">
        {phase === "empty" || phase === "error" ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-line-strong bg-ink-950/40 px-4 py-8 text-center transition hover:border-accent/50">
              <span className="text-sm font-medium text-paper">Analyse a song</span>
              <span className="text-2xs text-paper-faint">Audio or video · tempo, key, chords, piano</span>
              <input
                type="file"
                accept="audio/*,video/*"
                className="hidden"
                onChange={(e) => e.target.files?.[0] && runPipeline(e.target.files[0], false)}
              />
            </label>
            <label
              className={`flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-line-strong bg-ink-950/40 px-4 py-8 text-center transition ${
                caps?.blockedReason ? "cursor-not-allowed opacity-50" : "cursor-pointer hover:border-accent/50"
              }`}
            >
              <span className="text-sm font-medium text-paper">Split into stems, then analyse</span>
              <span className="text-2xs text-paper-faint">
                HT-Demucs 6-stem · 143 MB model · downloads once
              </span>
              <input
                type="file"
                accept="audio/*,video/*"
                className="hidden"
                disabled={Boolean(caps?.blockedReason)}
                onChange={(e) => e.target.files?.[0] && runPipeline(e.target.files[0], true)}
              />
            </label>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="truncate text-sm font-medium text-paper">{fileName}</div>
              <div className="mt-0.5 text-2xs text-paper-faint">
                {analysis
                  ? `${analysis.duration.toFixed(1)} s · decoded ${timings?.decode.toFixed(0)} ms`
                  : status || "Working…"}
              </div>
            </div>
            <div className="flex items-center gap-2">
              {busy && (
                <span className="h-2 w-2 animate-pulse rounded-full bg-accent" aria-hidden />
              )}
              <label className="btn-ghost cursor-pointer text-2xs">
                Change file
                <input
                  type="file"
                  accept="audio/*,video/*"
                  className="hidden"
                  onChange={(e) => e.target.files?.[0] && runPipeline(e.target.files[0], Boolean(stems))}
                />
              </label>
            </div>
          </div>
        )}
        {busy && status && (
          <p className="mt-3 text-xs text-accent-bright">{status}</p>
        )}
        {error && (
          <p className="mt-3 rounded-md border border-red-900/50 bg-red-950/30 px-3 py-2 text-xs text-red-300">
            {error}
          </p>
        )}
        {caps?.blockedReason && (
          <p className="mt-3 text-2xs text-paper-faint">{caps.blockedReason}</p>
        )}
        {!caps?.blockedReason && caps?.caveat && (
          <p className="mt-3 text-2xs text-paper-faint">{caps.caveat}</p>
        )}
        {notice && (
          <p className="mt-3 rounded-md border border-line-soft bg-ink-950/60 px-3 py-2 text-2xs text-paper-muted">
            {notice}
          </p>
        )}
      </section>

      {/* ------------------------------------------------ projects */}
      <section className="panel mb-5 p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="label-engraved">On this device</div>
            <div className="mt-0.5 text-2xs text-paper-faint">
              {projects.length === 0
                ? "No saved projects yet"
                : `${projects.length} project${projects.length === 1 ? "" : "s"} · ${(
                    projects.reduce((n, p) => n + p.audioBytes, 0) / 1e6
                  ).toFixed(0)} MB`}
              {persisted === false && " · storage is best-effort, export a backup"}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="btn-ghost cursor-pointer text-2xs">
              Import backup
              <input
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={(e) => e.target.files?.[0] && importBackup(e.target.files[0])}
              />
            </label>
            <button
              type="button"
              onClick={exportBackup}
              disabled={!audioRef.current}
              className="btn-ghost text-2xs disabled:opacity-40"
            >
              Export backup
            </button>
            <button
              type="button"
              onClick={exportMidi}
              disabled={!analysis}
              className="btn-ghost text-2xs disabled:opacity-40"
            >
              Export MIDI
            </button>
          </div>
        </div>
        {projects.length > 0 && (
          <ul className="divide-y divide-line-soft">
            {projects.map((project) => (
              <li key={project.id} className="flex items-center gap-3 py-2">
                <button
                  type="button"
                  onClick={() => openProject(project.id)}
                  className="min-w-0 flex-1 text-left"
                >
                  <div
                    className={`truncate text-sm ${
                      project.id === projectId ? "text-accent-bright" : "text-paper"
                    }`}
                  >
                    {project.name}
                  </div>
                  <div className="mt-0.5 flex flex-wrap gap-x-3 text-[10px] text-paper-faint tabular">
                    <span>{(project.duration / 60).toFixed(1)} min</span>
                    {project.bpm && <span>{project.bpm} BPM</span>}
                    {project.keyName && <span>{project.keyName}</span>}
                    {project.chordCount > 0 && <span>{project.chordCount} chords</span>}
                    {project.hasStems && <span>stems</span>}
                    <span>{(project.audioBytes / 1e6).toFixed(0)} MB</span>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => removeProject(project.id)}
                  className="text-2xs text-paper-faint transition hover:text-red-300"
                  aria-label={`Delete ${project.name}`}
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* ------------------------------------------------ analysis */}
      {analysis && (
        <section className="panel mb-5 p-4">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Stat label="Tempo" value={`${analysis.bpm}`} unit="BPM" />
            <Stat label="Key" value={analysis.key.name} unit={analysis.key.camelot} />
            <Stat label="Chords" value={`${analysis.chords.length}`} unit="segments" />
            <Stat
              label="Time"
              value={`${(analysis.duration / 60).toFixed(1)}`}
              unit={`min · analysed ${((timings?.analyse ?? 0) / 1000).toFixed(1)} s`}
            />
          </div>
          <div className="mt-4">
            <div className="label-engraved mb-2">Progression</div>
            <div className="flex flex-wrap gap-1">
              {analysis.chords.map((c, i) => (
                <button
                  key={`${c.start}-${i}`}
                  type="button"
                  onClick={() => {
                    setChordIndex(i);
                    setLoopRequest({ index: i, nonce: Date.now() });
                  }}
                  className={`rounded border px-2 py-1 text-2xs tabular transition ${
                    i === chordIndex
                      ? "border-accent/60 bg-accent/10 text-accent-bright"
                      : "border-line-soft text-paper-faint hover:text-paper-muted"
                  }`}
                >
                  {c.label}
                </button>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* ------------------------------------------------ stems */}
      {analysis && (stems || mix) && (
        <div className="mb-5">
          <StemConsole
            stems={stems ?? (mix ? { mix } : {})}
            mixer={Boolean(stems)}
            sampleRate={sampleRate}
            bpm={analysis.bpm}
            chords={analysis.chords.map((c) => ({ start: c.start, end: c.end, label: c.label }))}
            onChordChange={setChordIndex}
            onPosition={setPlayhead}
            loopRequest={loopRequest}
          />
        </div>
      )}

      {/* ------------------------------------------------ lyrics */}
      {analysis && (
        <div className="mb-5">
          <LyricsPanel
            bpm={analysis.bpm}
            beatsPerBar={4}
            duration={analysis.duration}
            position={stems || mix ? playhead : null}
            loop={null}
            lyrics={lyrics}
            raw={lyricsRaw}
            source={lyricsSource}
            onChange={(next) => {
              setLyrics(next.lines);
              setLyricsRaw(next.raw);
              setLyricsSource(next.source);
              // Persist immediately: losing words someone just typed is unacceptable.
              if (projectId && next.lines.length) {
                void saveLyrics(projectId, {
                  lines: next.lines,
                  raw: next.raw,
                  source: next.source,
                }).catch(() => setNotice("Lyrics are in this tab only — local storage failed."));
              }
            }}
          />
        </div>
      )}

      {/* ------------------------------------------------ instrument */}
      <PianoStudio
        chordNotes={chord?.midiNotes ?? []}
        rootNote={chord ? 60 + (chord.rootPc % 12) : null}
        chordLabel={chord?.label ?? null}
        followChords={followChords}
        onFollowChange={setFollowChords}
        preferFlats={analysis?.key.root.includes("b") ?? false}
      />
    </main>
  );
}

function Chip({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded border px-2 py-1 ${
        ok ? "border-line bg-ink-850 text-paper-muted" : "border-line-soft text-paper-faint"
      }`}
    >
      <span
        className="h-1.5 w-1.5 rounded-full"
        style={{ background: ok ? "#d8a657" : "#3a404b" }}
      />
      {label}
    </span>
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

export default StudioWorkspace;
