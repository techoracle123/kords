"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bird,
  Upload,
  Play,
  Pause,
  SkipBack,
  FastForward,
  Rewind,
  Repeat,
  FolderHeart,
  Server,
  Download,
  Sparkles,
  Mic,
  Square,
  CheckCircle2,
  AlertTriangle,
  HardDriveDownload,
  FileJson,
  Music,
  AlignLeft,
  Link2,
} from "lucide-react";
import {
  AnalysisResult,
  ChordSegment,
  JobResponse,
  LocalSavedProject,
  LyricsAnalysis,
  PracticeSettings,
  SampleSongDescriptor,
  StemName,
  SystemCapabilitiesResponse,
} from "@/lib/types";
import {
  cacheProjectAudioBlobs,
  clearCachedAudioBlobs,
  createDefaultPracticeSettings,
  deleteLocalProject,
  estimateStorageUsage,
  exportProjectToJsonFile,
  getCachedAudioBlobs,
  importProjectFromJsonFile,
  listLocalProjects,
  renameLocalProject,
  saveLocalProject,
} from "@/lib/indexedDb";
import {
  formatSeconds,
  generateClientMidiBlob,
  transposeChordSegment,
  transposeKeyAnalysis,
} from "@/lib/musicTheory";
import { useMultiStemPlayer } from "@/lib/useMultiStemPlayer";
import { apiUrl } from "@/lib/apiBase";
import { WaveformChordTimeline } from "@/components/WaveformChordTimeline";
import { StemMixerPanel } from "@/components/StemMixerPanel";
import { VirtualPiano } from "@/components/VirtualPiano";
import { ChordExplorerPanel } from "@/components/ChordExplorerPanel";
import { LyricsPanel } from "@/components/LyricsPanel";
import { LocalProjectsModal } from "@/components/LocalProjectsModal";
import { HostingAndEnginesModal } from "@/components/HostingAndEnginesModal";

export default function SoundbirdyWorkspacePage() {
  // Server capabilities & built-in demos
  const [capabilities, setCapabilities] = useState<SystemCapabilitiesResponse | null>(null);
  const [samples, setSamples] = useState<SampleSongDescriptor[]>([]);

  // Active job / analysis state
  const [activeJob, setActiveJob] = useState<JobResponse | null>(null);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisResult | null>(null);
  const [practice, setPractice] = useState<PracticeSettings>(() => createDefaultPracticeSettings(16));
  const [cachedBlobs, setCachedBlobs] = useState<Partial<Record<StemName, Blob>> | null>(null);
  const [cachingOfflineAudio, setCachingOfflineAudio] = useState(false);

  // Local IndexedDB projects
  const [savedProjects, setSavedProjects] = useState<LocalSavedProject[]>([]);
  const [storageInfo, setStorageInfo] = useState<{ usageMb: number; quotaMb: number } | null>(null);
  const [projectsModalOpen, setProjectsModalOpen] = useState(false);
  const [enginesModalOpen, setEnginesModalOpen] = useState(false);

  // UI state
  const [isDragging, setIsDragging] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [rightTab, setRightTab] = useState<"chords" | "lyrics" | "both">("both");
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");

  // Microphone live recording
  const [isRecordingMic, setIsRecordingMic] = useState(false);
  const [micSeconds, setMicSeconds] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const micTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const relinkInputRef = useRef<HTMLInputElement | null>(null);

  const refreshLocalProjects = useCallback(async () => {
    try {
      const [items, est] = await Promise.all([listLocalProjects(), estimateStorageUsage()]);
      setSavedProjects(items);
      setStorageInfo(est);
    } catch {
      // IndexedDB unavailable in private/restricted context
    }
  }, []);

  useEffect(() => {
    refreshLocalProjects();
    fetch(apiUrl("/api/v1/capabilities"))
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => data && setCapabilities(data))
      .catch(() => {});

    fetch(apiUrl("/api/v1/samples"))
      .then((r) => (r.ok ? r.json() : []))
      .then((data) => Array.isArray(data) && setSamples(data))
      .catch(() => {});
  }, [refreshLocalProjects]);

  // Transposed Key & Chords memoized
  const { transposedKey, preferFlats, transposedChords } = useMemo(() => {
    if (!analysis) {
      return {
        transposedKey: null,
        preferFlats: false,
        transposedChords: [] as ChordSegment[],
      };
    }
    const { key, preferFlats: pf } = transposeKeyAnalysis(
      analysis.key,
      practice.transposeSemitones
    );
    const chords = analysis.chords.map((c) =>
      transposeChordSegment(c, practice.transposeSemitones, pf)
    );
    return { transposedKey: key, preferFlats: pf, transposedChords: chords };
  }, [analysis, practice.transposeSemitones]);

  const chordMidiMap = useMemo(
    () =>
      transposedChords.map((c) => ({
        start: c.start,
        end: c.end,
        midis: c.midi_notes,
      })),
    [transposedChords]
  );

  const player = useMultiStemPlayer(analysis, practice, cachedBlobs, chordMidiMap);

  const activeChordIndex = useMemo(() => {
    if (!transposedChords.length) return -1;
    const idx = transposedChords.findIndex(
      (c) => player.currentTime >= c.start && player.currentTime < c.end
    );
    return idx === -1 ? 0 : idx;
  }, [transposedChords, player.currentTime]);

  const activeChord = activeChordIndex >= 0 ? transposedChords[activeChordIndex] : null;
  const nextChord =
    activeChordIndex >= 0 && activeChordIndex + 1 < transposedChords.length
      ? transposedChords[activeChordIndex + 1]
      : null;

  // Poll active backend job until completed or failed
  useEffect(() => {
    if (!activeJob || activeJob.status === "completed" || activeJob.status === "failed") {
      return;
    }

    let cancelled = false;
    const timer = setInterval(async () => {
      try {
        const res = await fetch(apiUrl(`/api/v1/jobs/${activeJob.job_id}`));
        if (!res.ok) throw new Error("Lost connection to analysis job.");
        const updated: JobResponse = await res.json();
        if (cancelled) return;
        setActiveJob(updated);

        if (updated.status === "completed" && updated.result) {
          clearInterval(timer);
          const resultData = updated.result;
          const newPractice = createDefaultPracticeSettings(resultData.duration_seconds);
          const projId = `proj_${resultData.job_id}`;
          const now = Date.now();

          const localProj: LocalSavedProject = {
            id: projId,
            name: resultData.title,
            createdAt: now,
            updatedAt: now,
            hasCachedAudio: false,
            analysis: resultData,
            practice: newPractice,
          };

          await saveLocalProject(localProj);
          await refreshLocalProjects();

          setCachedBlobs(null);
          setActiveProjectId(projId);
          setPractice(newPractice);
          setAnalysis(resultData);
          setActiveJob(null);
        } else if (updated.status === "failed") {
          clearInterval(timer);
          setErrorBanner(updated.error || "Audio analysis failed.");
          setActiveJob(null);
        }
      } catch (err) {
        if (!cancelled) {
          setErrorBanner(err instanceof Error ? err.message : "Polling error");
          setActiveJob(null);
        }
      }
    }, 650);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [activeJob, refreshLocalProjects]);

  // Persist practice or lyric updates automatically to IndexedDB
  useEffect(() => {
    if (!activeProjectId || !analysis) return;
    const timeout = setTimeout(async () => {
      try {
        const existingList = await listLocalProjects();
        const found = existingList.find((p) => p.id === activeProjectId);
        const now = Date.now();
        await saveLocalProject({
          id: activeProjectId,
          name: analysis.title,
          createdAt: found?.createdAt || now,
          updatedAt: now,
          hasCachedAudio: found?.hasCachedAudio || Boolean(cachedBlobs),
          analysis,
          practice,
        });
        refreshLocalProjects();
      } catch {
        // ignore transient IDB lock
      }
    }, 500);
    return () => clearTimeout(timeout);
  }, [activeProjectId, analysis, practice, cachedBlobs, refreshLocalProjects]);

  // Spacebar play/pause + Left/Right seek shortcuts
  useEffect(() => {
    if (!analysis) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")) {
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        player.togglePlay();
      } else if (e.code === "ArrowLeft") {
        e.preventDefault();
        player.seek(player.currentTime - 5);
      } else if (e.code === "ArrowRight") {
        e.preventDefault();
        player.seek(player.currentTime + 5);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [analysis, player]);

  const handleUploadFile = async (file: File) => {
    setErrorBanner(null);
    player.pause();

    const formData = new FormData();
    formData.append("file", file);

    try {
      const res = await fetch(apiUrl("/api/v1/jobs"), {
        method: "POST",
        body: formData,
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.detail || `Upload failed (HTTP ${res.status})`);
      }
      const queued: JobResponse = await res.json();
      setActiveJob(queued);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Upload failed");
    }
  };

  const handleLaunchSample = async (sampleId: string) => {
    setErrorBanner(null);
    player.pause();
    try {
      const res = await fetch(apiUrl(`/api/v1/samples/${sampleId}`), { method: "POST" });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.detail || "Could not start sample song");
      }
      const queued: JobResponse = await res.json();
      setActiveJob(queued);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to load demo song");
    }
  };

  const handleToggleMicRecord = async () => {
    if (isRecordingMic && mediaRecorderRef.current) {
      mediaRecorderRef.current.stop();
      setIsRecordingMic(false);
      if (micTimerRef.current) clearInterval(micTimerRef.current);
      return;
    }

    setErrorBanner(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chunks: BlobPart[] = [];
      const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : "audio/webm";
      const recorder = new MediaRecorder(stream, { mimeType });
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunks, { type: mimeType });
        const file = new File([blob], `mic-recording-${Date.now()}.webm`, { type: mimeType });
        handleUploadFile(file);
      };

      setMicSeconds(0);
      setIsRecordingMic(true);
      recorder.start();
      micTimerRef.current = setInterval(() => {
        setMicSeconds((s) => s + 1);
      }, 1000);
    } catch {
      setErrorBanner("Microphone permission was denied or no microphone is available.");
    }
  };

  const handleOpenSavedProject = async (proj: LocalSavedProject) => {
    player.pause();
    setErrorBanner(null);
    const blobs = await getCachedAudioBlobs(proj.id);
    setCachedBlobs(blobs);
    setActiveProjectId(proj.id);
    setPractice(proj.practice || createDefaultPracticeSettings(proj.analysis.duration_seconds));
    setAnalysis(proj.analysis);
  };

  const handleCacheAudioLocally = async () => {
    if (!analysis || !activeProjectId) return;
    setCachingOfflineAudio(true);
    try {
      const tracks: StemName[] = ["original", "vocals", "drums", "bass", "other"];
      const fetched: Partial<Record<StemName, Blob>> = {};
      for (const t of tracks) {
        const res = await fetch(apiUrl(analysis.stems[t].url));
        if (!res.ok) throw new Error(`Server audio for '${t}' has already expired.`);
        fetched[t] = await res.blob();
      }
      const ok = await cacheProjectAudioBlobs(activeProjectId, fetched);
      if (!ok) {
        throw new Error("Insufficient browser IndexedDB quota to cache full WAV stems.");
      }
      setCachedBlobs(fetched);
      await refreshLocalProjects();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Could not cache stems locally.");
    } finally {
      setCachingOfflineAudio(false);
    }
  };

  const handleLoopChord = useCallback(
    (chord: ChordSegment) => {
      setPractice((prev) => ({
        ...prev,
        loopEnabled: true,
        loopStart: chord.start,
        loopEnd: Math.max(chord.start + 0.4, chord.end),
      }));
      player.seek(chord.start + 0.01);
      if (!player.isPlaying) {
        player.play();
      }
    },
    [player]
  );

  const handleLoopFourBars = () => {
    if (!analysis) return;
    const barDur = (60 / Math.max(40, analysis.tempo.bpm)) * 4;
    const start = player.currentTime;
    const end = Math.min(analysis.duration_seconds, start + barDur * 4);
    if (end - start < 0.5) return;
    setPractice((prev) => ({
      ...prev,
      loopEnabled: true,
      loopStart: Number(start.toFixed(2)),
      loopEnd: Number(end.toFixed(2)),
    }));
  };

  const handleSaveInlineTitle = async () => {
    setEditingTitle(false);
    const clean = titleDraft.trim();
    if (!clean || !analysis) return;
    setAnalysis((prev) => (prev ? { ...prev, title: clean } : prev));
    if (activeProjectId) {
      await renameLocalProject(activeProjectId, clean);
      await refreshLocalProjects();
    }
  };

  const handleUpdateLyrics = (updatedLyrics: LyricsAnalysis) => {
    setAnalysis((prev) => (prev ? { ...prev, lyrics: updatedLyrics } : prev));
  };

  const activeSavedProj = savedProjects.find((p) => p.id === activeProjectId);

  return (
    <div className="flex min-h-screen flex-col">
      {/* Top Studio Bar — Zero Sign-In, Zero Paywalls */}
      <header className="sticky top-0 z-30 border-b border-slate-800/90 bg-studio-950/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1480px] flex-wrap items-center justify-between gap-3 px-4 py-3">
          {/* Brand */}
          <button
            type="button"
            onClick={() => {
              player.pause();
              setAnalysis(null);
              setActiveProjectId(null);
            }}
            className="flex items-center gap-2.5 text-left"
          >
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-cyan-400 to-indigo-500 text-slate-950 shadow-md">
              <Bird className="h-5 w-5 stroke-[2.2]" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-base font-extrabold tracking-tight text-white">
                  Soundbirdy
                </span>
                <span className="rounded-full border border-emerald-400/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-emerald-300">
                  Free · No Login
                </span>
              </div>
              <p className="hidden text-[11px] text-slate-400 sm:block">
                Open-Source Stems, Chords, Key/BPM & Lyrics Workstation
              </p>
            </div>
          </button>

          {/* Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={uploadInputRef}
              type="file"
              accept=".mp3,.wav,.flac,.ogg,.opus,.m4a,.aac,.aiff,.mp4,.m4v,.mov,.webm,.mkv,audio/*,video/*"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleUploadFile(f);
                e.target.value = "";
              }}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => uploadInputRef.current?.click()}
              className="flex items-center gap-1.5 rounded-xl bg-cyan-500 px-3.5 py-2 text-xs font-bold text-slate-950 shadow transition hover:bg-cyan-400"
            >
              <Upload className="h-3.5 w-3.5" />
              Upload Audio / Video
            </button>

            <button
              type="button"
              onClick={handleToggleMicRecord}
              className={`flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                isRecordingMic
                  ? "animate-pulse border-rose-400 bg-rose-500 text-white"
                  : "border-slate-700 bg-studio-900 text-slate-200 hover:border-slate-500"
              }`}
            >
              {isRecordingMic ? (
                <>
                  <Square className="h-3.5 w-3.5 fill-current" />
                  Stop Mic ({formatSeconds(micSeconds)})
                </>
              ) : (
                <>
                  <Mic className="h-3.5 w-3.5 text-rose-400" />
                  Record Mic
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => setProjectsModalOpen(true)}
              className="flex items-center gap-1.5 rounded-xl border border-slate-700 bg-studio-900 px-3 py-2 text-xs font-semibold text-slate-200 transition hover:border-cyan-400 hover:text-white"
            >
              <FolderHeart className="h-3.5 w-3.5 text-cyan-400" />
              Local Projects
              <span className="rounded-full bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300">
                {savedProjects.length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setEnginesModalOpen(true)}
              className="flex items-center gap-1.5 rounded-xl border border-slate-700 bg-studio-900 px-3 py-2 text-xs font-semibold text-slate-300 transition hover:border-slate-500 hover:text-white"
              title="Inspect open-source AI/DSP engines & self-hosting requirements"
            >
              <Server className="h-3.5 w-3.5 text-amber-400" />
              <span className="hidden md:inline">Engines & Hosting</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto w-full max-w-[1480px] flex-1 px-4 py-5">
        {errorBanner && (
          <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-500/15 px-4 py-3 text-xs text-rose-100">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
              <span>{errorBanner}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorBanner(null)}
              className="text-rose-300 underline hover:text-white"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Active Processing View */}
        {activeJob && (
          <div className="mx-auto my-12 max-w-xl rounded-3xl border border-slate-800 bg-studio-900/95 p-8 text-center shadow-2xl">
            <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-cyan-500/15 text-cyan-400">
              <Sparkles className="h-7 w-7 animate-spin" />
            </div>
            <h2 className="text-lg font-bold text-white">Analysing “{activeJob.filename}”</h2>
            <p className="mt-1 text-sm text-cyan-300">{activeJob.stage}…</p>
            <div className="mt-5 h-2.5 w-full overflow-hidden rounded-full bg-studio-950">
              <div
                style={{ width: `${activeJob.progress}%` }}
                className="h-full rounded-full bg-gradient-to-r from-cyan-400 to-indigo-400 transition-all duration-300"
              />
            </div>
            <p className="mt-2 font-mono text-xs text-slate-400">{activeJob.progress}% complete</p>
            <p className="mt-4 text-[11px] text-slate-500">
              Separating 4 stems · Detecting tuned CQT chords & slash inversions · Estimating Key & BPM · Aligning lyrics
            </p>
          </div>
        )}

        {/* Landing / Upload / Instant Demo Workspace */}
        {!activeJob && !analysis && (
          <div className="space-y-8 py-4">
            {/* Hero Dropzone */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                const f = e.dataTransfer.files?.[0];
                if (f) handleUploadFile(f);
              }}
              className={`relative overflow-hidden rounded-3xl border-2 border-dashed p-8 text-center transition sm:p-12 ${
                isDragging
                  ? "border-cyan-400 bg-cyan-500/10"
                  : "border-slate-700/90 bg-gradient-to-b from-studio-900 to-studio-950 hover:border-slate-600"
              }`}
            >
              <div className="mx-auto max-w-2xl space-y-4">
                <div className="inline-flex items-center gap-2 rounded-full border border-cyan-400/30 bg-cyan-500/10 px-3.5 py-1 text-xs font-semibold text-cyan-200">
                  100% Free Public Music Intelligence · Zero Accounts · Local IndexedDB Storage
                </div>
                <h1 className="text-3xl font-extrabold tracking-tight text-white sm:text-4xl">
                  Drop any song or video. Separate stems, read chords, and practise immediately.
                </h1>
                <p className="text-sm text-slate-300 sm:text-base">
                  Isolate <strong>Vocals, Drums, Bass & Accompaniment</strong>, inspect{" "}
                  <strong>Chords, Key & BPM</strong> on an interactive{" "}
                  <strong>Virtual Piano</strong>, follow <strong>Synchronized Lyrics</strong>, and save projects privately in your browser.
                </p>

                <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => uploadInputRef.current?.click()}
                    className="flex items-center gap-2 rounded-2xl bg-cyan-500 px-6 py-3.5 text-sm font-bold text-slate-950 shadow-lg shadow-cyan-500/20 transition hover:bg-cyan-400"
                  >
                    <Upload className="h-4 w-4" />
                    Choose Audio or Video File
                  </button>
                  <button
                    type="button"
                    onClick={handleToggleMicRecord}
                    className="flex items-center gap-2 rounded-2xl border border-slate-700 bg-studio-850 px-5 py-3.5 text-sm font-semibold text-slate-200 transition hover:border-rose-400 hover:text-white"
                  >
                    <Mic className="h-4 w-4 text-rose-400" />
                    {isRecordingMic ? `Stop Recording (${formatSeconds(micSeconds)})` : "Record Live Audio"}
                  </button>
                </div>

                <p className="text-xs text-slate-500">
                  Supports MP3, WAV, FLAC, OGG, M4A, AAC, MP4, MOV, WEBM, MKV (up to{" "}
                  {capabilities?.max_upload_mb || 100} MB) · Temporary server files auto-delete after{" "}
                  {Math.round((capabilities?.retention_seconds || 3600) / 60)} min
                </p>
              </div>
            </div>

            {/* Instant 1-Click Demo Songs */}
            {samples.length > 0 && (
              <div>
                <div className="mb-3 flex items-center justify-between">
                  <div>
                    <h2 className="text-sm font-bold uppercase tracking-wider text-slate-300">
                      Try an Instant Demo Song (Runs Real Pipeline)
                    </h2>
                    <p className="text-xs text-slate-400">
                      Synthesizes a stereo multi-track recording and runs it live through FFmpeg, 4-stem separation, chord/key/BPM detection & lyric sync
                    </p>
                  </div>
                </div>

                <div className="grid gap-3.5 md:grid-cols-3">
                  {samples.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => handleLaunchSample(s.id)}
                      className="group flex flex-col justify-between rounded-2xl border border-slate-800 bg-studio-900/90 p-4 text-left transition hover:border-cyan-400/60 hover:bg-studio-850"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-base font-bold text-white group-hover:text-cyan-200">
                            {s.title}
                          </span>
                          <span className="rounded-full bg-cyan-500/15 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-cyan-300">
                            {s.bpm} BPM · {s.key_hint}
                          </span>
                        </div>
                        <p className="mt-0.5 text-xs font-medium text-slate-300">{s.subtitle}</p>
                        <p className="mt-2 text-xs text-slate-400">{s.description}</p>
                      </div>
                      <div className="mt-4 flex items-center gap-1.5 text-xs font-semibold text-cyan-400">
                        <Play className="h-3.5 w-3.5 fill-current" />
                        Analyse & Open in Studio →
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Recent Local Projects in IndexedDB */}
            {savedProjects.length > 0 && (
              <div>
                <div className="mb-3 flex items-center justify-between">
                  <div>
                    <h2 className="text-sm font-bold uppercase tracking-wider text-slate-300">
                      Your Local Browser Projects (IndexedDB)
                    </h2>
                    <p className="text-xs text-slate-400">
                      Saved locally on this device and browser only — no cloud sync or account required
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setProjectsModalOpen(true)}
                    className="text-xs font-semibold text-cyan-400 hover:text-cyan-300"
                  >
                    Manage / Export / Import →
                  </button>
                </div>

                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {savedProjects.slice(0, 6).map((proj) => (
                    <button
                      key={proj.id}
                      type="button"
                      onClick={() => handleOpenSavedProject(proj)}
                      className="flex items-center justify-between rounded-2xl border border-slate-800 bg-studio-900/90 p-3.5 text-left transition hover:border-cyan-400/60"
                    >
                      <div className="min-w-0 pr-2">
                        <div className="truncate text-sm font-bold text-white">{proj.name}</div>
                        <div className="mt-1 text-xs text-slate-400">
                          {proj.analysis.key.name} · {proj.analysis.tempo.bpm} BPM ·{" "}
                          {proj.analysis.chords.length} chords
                        </div>
                      </div>
                      <span className="shrink-0 rounded-lg bg-studio-850 px-2.5 py-1 text-xs font-semibold text-cyan-300">
                        Reopen
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Active Interactive Music Workstation */}
        {!activeJob && analysis && transposedKey && (
          <div className="space-y-4">
            {/* Offline / Expired Server Audio Notice with Relink Option */}
            {player.audioUnavailableReason && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-400/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-100">
                <span>{player.audioUnavailableReason}</span>
                <div>
                  <input
                    ref={relinkInputRef}
                    type="file"
                    accept="audio/*,video/*"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) player.relinkLocalOriginalFile(f);
                      e.target.value = "";
                    }}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => relinkInputRef.current?.click()}
                    className="flex items-center gap-1.5 rounded-lg bg-amber-400 px-3 py-1 font-semibold text-slate-950 hover:bg-amber-300"
                  >
                    <Link2 className="h-3.5 w-3.5" />
                    Relink Local Audio File
                  </button>
                </div>
              </div>
            )}

            {/* Master Transport, Key/BPM Telemetry & Practice Bar */}
            <div className="rounded-2xl border border-slate-800 bg-studio-900/95 p-4 shadow-lg">
              <div className="flex flex-wrap items-center justify-between gap-4">
                {/* Transport + Song Title */}
                <div className="flex flex-wrap items-center gap-3">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => player.seek(0)}
                      title="Restart (0:00)"
                      className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-700 bg-studio-950 text-slate-300 hover:border-slate-500 hover:text-white"
                    >
                      <SkipBack className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => player.seek(player.currentTime - 5)}
                      title="Back 5 seconds (←)"
                      className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-700 bg-studio-950 text-slate-300 hover:border-slate-500 hover:text-white"
                    >
                      <Rewind className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={player.togglePlay}
                      disabled={!player.audioReady}
                      title="Play / Pause (Space)"
                      className="flex h-11 w-11 items-center justify-center rounded-2xl bg-cyan-500 text-slate-950 shadow-lg shadow-cyan-500/20 transition hover:bg-cyan-400 disabled:opacity-50"
                    >
                      {player.isPlaying ? (
                        <Pause className="h-5 w-5 fill-current" />
                      ) : (
                        <Play className="ml-0.5 h-5 w-5 fill-current" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => player.seek(player.currentTime + 5)}
                      title="Forward 5 seconds (→)"
                      className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-700 bg-studio-950 text-slate-300 hover:border-slate-500 hover:text-white"
                    >
                      <FastForward className="h-4 w-4" />
                    </button>
                  </div>

                  {/* Editable Local Project Name */}
                  <div>
                    {editingTitle ? (
                      <input
                        type="text"
                        value={titleDraft}
                        onChange={(e) => setTitleDraft(e.target.value)}
                        onBlur={handleSaveInlineTitle}
                        onKeyDown={(e) => e.key === "Enter" && handleSaveInlineTitle()}
                        autoFocus
                        className="rounded-lg border border-cyan-400 bg-studio-950 px-2.5 py-1 text-base font-bold text-white focus:outline-none"
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setTitleDraft(analysis.title);
                          setEditingTitle(true);
                        }}
                        title="Click to rename local project"
                        className="text-left text-base font-bold text-white hover:text-cyan-300"
                      >
                        {analysis.title}
                      </button>
                    )}
                    <div className="flex items-center gap-2 text-[11px] text-slate-400">
                      <span className="flex items-center gap-1 text-emerald-300">
                        <CheckCircle2 className="h-3 w-3" />
                        Saved locally in IndexedDB
                      </span>
                      <span>·</span>
                      <span>Processed in {analysis.provenance.processing_seconds}s</span>
                    </div>
                  </div>
                </div>

                {/* Key & BPM Telemetry Badges */}
                <div className="flex flex-wrap items-center gap-2">
                  <div className="rounded-xl border border-slate-700/80 bg-studio-950 px-3 py-1.5">
                    <div className="text-[10px] uppercase tracking-wider text-slate-400">Key</div>
                    <div className="text-sm font-bold text-cyan-300">
                      {transposedKey.name}{" "}
                      <span className="font-normal text-xs text-slate-400">
                        ({transposedKey.camelot} · Rel {transposedKey.relative_key})
                      </span>
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-700/80 bg-studio-950 px-3 py-1.5">
                    <div className="text-[10px] uppercase tracking-wider text-slate-400">Tempo</div>
                    <div className="text-sm font-bold text-amber-300">
                      {(analysis.tempo.bpm * practice.playbackRate).toFixed(1)} BPM{" "}
                      <span className="font-normal text-xs text-slate-400">
                        ({analysis.tempo.time_signature})
                      </span>
                    </div>
                  </div>
                </div>

                {/* Practice Speed, Transpose & Loop Controls */}
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  {/* Speed */}
                  <label className="flex items-center gap-1.5 rounded-xl border border-slate-700 bg-studio-950 px-2.5 py-1.5">
                    <span className="text-slate-400">Speed</span>
                    <select
                      value={practice.playbackRate}
                      onChange={(e) =>
                        setPractice((p) => ({ ...p, playbackRate: parseFloat(e.target.value) }))
                      }
                      className="bg-transparent font-semibold text-white focus:outline-none"
                    >
                      {[0.5, 0.65, 0.75, 0.85, 1.0, 1.15, 1.25, 1.5].map((r) => (
                        <option key={r} value={r} className="bg-studio-900">
                          {r}×
                        </option>
                      ))}
                    </select>
                  </label>

                  {/* Transpose */}
                  <div className="flex items-center gap-1 rounded-xl border border-slate-700 bg-studio-950 px-2.5 py-1.5">
                    <span className="text-slate-400">Transpose</span>
                    <button
                      type="button"
                      onClick={() =>
                        setPractice((p) => ({
                          ...p,
                          transposeSemitones: Math.max(-6, p.transposeSemitones - 1),
                        }))
                      }
                      className="rounded bg-slate-800 px-1.5 font-bold text-white hover:bg-slate-700"
                    >
                      −
                    </button>
                    <span className="w-7 text-center font-mono font-bold text-cyan-300">
                      {practice.transposeSemitones > 0
                        ? `+${practice.transposeSemitones}`
                        : practice.transposeSemitones}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setPractice((p) => ({
                          ...p,
                          transposeSemitones: Math.min(6, p.transposeSemitones + 1),
                        }))
                      }
                      className="rounded bg-slate-800 px-1.5 font-bold text-white hover:bg-slate-700"
                    >
                      +
                    </button>
                  </div>

                  {/* Section A-B Loop Controls */}
                  <div className="flex items-center gap-1 rounded-xl border border-slate-700 bg-studio-950 px-2 py-1">
                    <button
                      type="button"
                      onClick={() =>
                        setPractice((p) => ({
                          ...p,
                          loopStart: Number(player.currentTime.toFixed(2)),
                          loopEnd: Math.max(
                            Number((player.currentTime + 2).toFixed(2)),
                            p.loopEnd
                          ),
                          loopEnabled: true,
                        }))
                      }
                      className="rounded px-1.5 py-0.5 text-[11px] font-semibold text-slate-300 hover:bg-slate-800 hover:text-white"
                      title="Set loop start point A at playhead"
                    >
                      Set A
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setPractice((p) => ({
                          ...p,
                          loopEnd: Math.max(
                            p.loopStart + 0.4,
                            Number(player.currentTime.toFixed(2))
                          ),
                          loopEnabled: true,
                        }))
                      }
                      className="rounded px-1.5 py-0.5 text-[11px] font-semibold text-slate-300 hover:bg-slate-800 hover:text-white"
                      title="Set loop end point B at playhead"
                    >
                      Set B
                    </button>
                    <button
                      type="button"
                      onClick={handleLoopFourBars}
                      className="rounded px-1.5 py-0.5 text-[11px] font-semibold text-slate-300 hover:bg-slate-800 hover:text-white"
                      title="Loop 4 bars starting from playhead"
                    >
                      4 Bars
                    </button>
                    <button
                      type="button"
                      onClick={() => setPractice((p) => ({ ...p, loopEnabled: !p.loopEnabled }))}
                      className={`flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-bold transition ${
                        practice.loopEnabled
                          ? "bg-amber-400 text-slate-950"
                          : "text-slate-400 hover:text-white"
                      }`}
                    >
                      <Repeat className="h-3 w-3" />
                      Loop
                    </button>
                  </div>

                  {/* Beat Metronome */}
                  <button
                    type="button"
                    onClick={() =>
                      setPractice((p) => ({ ...p, metronomeEnabled: !p.metronomeEnabled }))
                    }
                    className={`rounded-xl border px-2.5 py-1.5 font-semibold transition ${
                      practice.metronomeEnabled
                        ? "border-emerald-400 bg-emerald-500/20 text-emerald-200"
                        : "border-slate-700 bg-studio-950 text-slate-300 hover:border-slate-500"
                    }`}
                  >
                    Click {practice.metronomeEnabled ? "ON" : "OFF"}
                  </button>
                </div>
              </div>
            </div>

            {/* Waveform + Chord Progression Timeline */}
            <WaveformChordTimeline
              peaks={analysis.stems.original.peaks}
              duration={analysis.duration_seconds}
              currentTime={player.currentTime}
              beats={analysis.tempo.beats}
              downbeats={analysis.tempo.downbeats}
              chords={transposedChords}
              practice={practice}
              onSeek={player.seek}
              onLoopChord={handleLoopChord}
            />

            {/* Main 2-Column Studio Grid */}
            <div className="grid gap-4 lg:grid-cols-12">
              {/* Left Column: 4-Stem Mixer + Downloads & Offline Backup */}
              <div className="space-y-4 lg:col-span-4">
                <StemMixerPanel
                  stems={analysis.stems}
                  practice={practice}
                  stemLevels={player.stemLevels}
                  usingVirtualSynthFallback={player.usingVirtualSynthFallback}
                  onChangePractice={setPractice}
                />

                {/* Downloads, Exports & Local Browser Storage Card */}
                <div className="rounded-2xl border border-slate-800 bg-studio-900/95 p-4 shadow-lg">
                  <h3 className="text-sm font-semibold text-white">Download & Local Backup</h3>
                  <p className="mt-0.5 text-[11px] text-slate-400">
                    No account needed — download stems, MIDI, lyrics, or save offline
                  </p>

                  <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
                    {!player.usingVirtualSynthFallback && (
                      <a
                        href={apiUrl(analysis.bundle_export_url)}
                        download
                        className="col-span-2 flex items-center justify-center gap-2 rounded-xl bg-cyan-500 px-3 py-2.5 font-bold text-slate-950 transition hover:bg-cyan-400"
                      >
                        <Download className="h-4 w-4" />
                        Download All Stems + MIDI + Lyrics (.ZIP)
                      </a>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        const blob = generateClientMidiBlob(transposedChords, analysis.tempo.bpm);
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement("a");
                        a.href = url;
                        a.download = `${analysis.title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-chords.mid`;
                        document.body.appendChild(a);
                        a.click();
                        a.remove();
                        URL.revokeObjectURL(url);
                      }}
                      className="flex items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-studio-850 px-3 py-2 font-medium text-slate-200 hover:border-cyan-400 hover:text-white"
                    >
                      <Music className="h-3.5 w-3.5 text-cyan-400" />
                      Chords (.MID)
                    </button>

                    {activeSavedProj && (
                      <button
                        type="button"
                        onClick={() => exportProjectToJsonFile(activeSavedProj)}
                        className="flex items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-studio-850 px-3 py-2 font-medium text-slate-200 hover:border-cyan-400 hover:text-white"
                      >
                        <FileJson className="h-3.5 w-3.5 text-amber-400" />
                        Backup (.JSON)
                      </button>
                    )}

                    {!player.usingVirtualSynthFallback && !activeSavedProj?.hasCachedAudio && (
                      <button
                        type="button"
                        disabled={cachingOfflineAudio}
                        onClick={handleCacheAudioLocally}
                        className="col-span-2 flex items-center justify-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 font-semibold text-emerald-200 transition hover:bg-emerald-500/20 disabled:opacity-50"
                      >
                        <HardDriveDownload className="h-3.5 w-3.5" />
                        {cachingOfflineAudio
                          ? "Caching WAV stems into IndexedDB…"
                          : "Keep Stems Offline in Browser (IndexedDB)"}
                      </button>
                    )}
                  </div>

                  {/* Engine Provenance Footer */}
                  <div className="mt-3 rounded-xl border border-slate-800/80 bg-studio-950 p-2.5 text-[11px] text-slate-400">
                    <div>
                      <strong className="text-slate-300">Stems:</strong>{" "}
                      {analysis.provenance.stem_engine}
                    </div>
                    <p className="mt-0.5 text-[10px] text-slate-500">
                      {analysis.provenance.stem_note}
                    </p>
                  </div>
                </div>
              </div>

              {/* Right Column: Interactive Virtual Piano + Chords & Synchronized Lyrics */}
              <div className="space-y-4 lg:col-span-8">
                <VirtualPiano activeChord={activeChord} preferFlats={preferFlats} />

                {/* View Mode Tabs */}
                <div className="flex items-center justify-between">
                  <div className="inline-flex rounded-xl border border-slate-800 bg-studio-900 p-1 text-xs">
                    {[
                      { id: "both", label: "Chords + Lyrics" },
                      { id: "chords", label: "Chords Focus" },
                      { id: "lyrics", label: "Lyrics Focus" },
                    ].map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setRightTab(t.id as "chords" | "lyrics" | "both")}
                        className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold transition ${
                          rightTab === t.id
                            ? "bg-cyan-500 text-slate-950"
                            : "text-slate-300 hover:text-white"
                        }`}
                      >
                        {t.id === "lyrics" && <AlignLeft className="h-3.5 w-3.5" />}
                        {t.label}
                      </button>
                    ))}
                  </div>
                </div>

                {(rightTab === "chords" || rightTab === "both") && (
                  <ChordExplorerPanel
                    chords={transposedChords}
                    activeChord={activeChord}
                    nextChord={nextChord}
                    keyInfo={transposedKey}
                    bpm={analysis.tempo.bpm}
                    title={analysis.title}
                    practice={practice}
                    onSeek={player.seek}
                    onLoopChord={handleLoopChord}
                    onChangeDisplayMode={(mode) =>
                      setPractice((p) => ({ ...p, chordDisplayMode: mode }))
                    }
                  />
                )}

                {(rightTab === "lyrics" || rightTab === "both") && (
                  <LyricsPanel
                    lyrics={analysis.lyrics}
                    currentTime={player.currentTime}
                    duration={analysis.duration_seconds}
                    title={analysis.title}
                    onSeek={player.seek}
                    onUpdateLyrics={handleUpdateLyrics}
                  />
                )}
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Modals */}
      <LocalProjectsModal
        isOpen={projectsModalOpen}
        projects={savedProjects}
        activeProjectId={activeProjectId}
        storageInfo={storageInfo}
        onClose={() => setProjectsModalOpen(false)}
        onSelectProject={handleOpenSavedProject}
        onRenameProject={async (id, newName) => {
          const updated = await renameLocalProject(id, newName);
          if (updated && id === activeProjectId) {
            setAnalysis(updated.analysis);
          }
          await refreshLocalProjects();
        }}
        onDeleteProject={async (id) => {
          await deleteLocalProject(id);
          if (id === activeProjectId) {
            player.pause();
            setAnalysis(null);
            setActiveProjectId(null);
          }
          await refreshLocalProjects();
        }}
        onExportProject={exportProjectToJsonFile}
        onImportProjectFile={async (file) => {
          const imported = await importProjectFromJsonFile(file);
          await refreshLocalProjects();
          await handleOpenSavedProject(imported);
          setProjectsModalOpen(false);
        }}
        onClearCachedAudio={async (id) => {
          await clearCachedAudioBlobs(id);
          if (id === activeProjectId) {
            setCachedBlobs(null);
          }
          await refreshLocalProjects();
        }}
      />

      <HostingAndEnginesModal
        isOpen={enginesModalOpen}
        capabilities={capabilities}
        onClose={() => setEnginesModalOpen(false)}
      />
    </div>
  );
}
