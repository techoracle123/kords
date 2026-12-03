"use client";

import React from "react";
import { Repeat, Volume2, Download } from "lucide-react";
import { ChordSegment, KeyAnalysis, PracticeSettings } from "@/lib/types";
import { formatSeconds, generateClientMidiBlob } from "@/lib/musicTheory";
import { studioSynth } from "@/lib/synthPiano";

interface ChordExplorerPanelProps {
  chords: ChordSegment[];
  activeChord: ChordSegment | null;
  nextChord: ChordSegment | null;
  keyInfo: KeyAnalysis;
  bpm: number;
  title: string;
  practice: PracticeSettings;
  onSeek: (sec: number) => void;
  onLoopChord: (chord: ChordSegment) => void;
  onChangeDisplayMode: (mode: PracticeSettings["chordDisplayMode"]) => void;
}

const FUNCTION_LABEL: Record<ChordSegment["function"], { label: string; badge: string }> = {
  tonic: { label: "Tonic", badge: "bg-cyan-500/15 text-cyan-300 border-cyan-400/30" },
  subdominant: {
    label: "Predominant",
    badge: "bg-emerald-500/15 text-emerald-300 border-emerald-400/30",
  },
  dominant: { label: "Dominant", badge: "bg-amber-500/15 text-amber-300 border-amber-400/30" },
  secondary: {
    label: "Secondary Dom",
    badge: "bg-rose-500/15 text-rose-300 border-rose-400/30",
  },
  other: { label: "Color / Modal", badge: "bg-slate-700/40 text-slate-300 border-slate-600" },
};

export const ChordExplorerPanel: React.FC<ChordExplorerPanelProps> = ({
  chords,
  activeChord,
  nextChord,
  keyInfo,
  bpm,
  title,
  practice,
  onSeek,
  onLoopChord,
  onChangeDisplayMode,
}) => {
  const formatLabel = (c: ChordSegment) => {
    if (practice.chordDisplayMode === "simple") return c.simple_symbol;
    if (practice.chordDisplayMode === "roman") return c.roman;
    return c.symbol;
  };

  const handleDownloadTransposedMidi = () => {
    const blob = generateClientMidiBlob(chords, bpm);
    const url = URL.createObjectURL(blob);
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "track";
    const suffix =
      practice.transposeSemitones !== 0
        ? `-transposed-${practice.transposeSemitones > 0 ? `+${practice.transposeSemitones}` : practice.transposeSemitones}`
        : "";
    const a = document.createElement("a");
    a.href = url;
    a.download = `${slug}${suffix}-chords.mid`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      {/* Active Chord Microscope */}
      <div className="rounded-2xl border border-slate-800 bg-studio-900/95 p-4 shadow-lg">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="flex h-20 min-w-[6.5rem] flex-col items-center justify-center rounded-2xl border border-cyan-400/40 bg-gradient-to-br from-cyan-500/20 to-indigo-500/10 px-4">
              <span className="text-3xl font-bold tracking-tight text-white">
                {activeChord ? formatLabel(activeChord) : "—"}
              </span>
              {activeChord && (
                <span className="mt-0.5 text-xs font-medium text-cyan-200">
                  {activeChord.roman} in {keyInfo.name}
                </span>
              )}
            </div>

            {activeChord ? (
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                      FUNCTION_LABEL[activeChord.function].badge
                    }`}
                  >
                    {FUNCTION_LABEL[activeChord.function].label}
                  </span>
                  {activeChord.bass !== activeChord.root && (
                    <span className="rounded-full border border-violet-400/40 bg-violet-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-violet-200">
                      Slash Bass: {activeChord.bass}
                    </span>
                  )}
                  <span className="text-xs text-slate-400">
                    Confidence {Math.round(activeChord.confidence * 100)}%
                  </span>
                </div>

                <div className="text-xs text-slate-300">
                  <span className="text-slate-500">Notes:</span>{" "}
                  <span className="font-mono font-semibold text-white">
                    {activeChord.note_names.join(" · ")}
                  </span>
                </div>
                <div className="text-xs text-slate-300">
                  <span className="text-slate-500">Intervals:</span>{" "}
                  <span className="font-mono text-cyan-300">
                    {activeChord.intervals.join(" – ")}
                  </span>
                  {nextChord && (
                    <span className="ml-4 text-slate-400">
                      Next → <strong className="text-slate-200">{formatLabel(nextChord)}</strong>
                    </span>
                  )}
                </div>
              </div>
            ) : (
              <p className="text-sm text-slate-400">Press Play or click any chord below to inspect its voicing.</p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeChord && (
              <>
                <button
                  type="button"
                  onClick={() => studioSynth.playChordPreview(activeChord.midi_notes)}
                  className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-studio-850 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-cyan-400 hover:text-white"
                >
                  <Volume2 className="h-3.5 w-3.5 text-cyan-400" />
                  Audition
                </button>
                <button
                  type="button"
                  onClick={() => onLoopChord(activeChord)}
                  className="flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/15 px-3 py-1.5 text-xs font-medium text-amber-200 transition hover:bg-amber-500/25"
                >
                  <Repeat className="h-3.5 w-3.5" />
                  Loop Chord
                </button>
              </>
            )}
            <button
              type="button"
              onClick={handleDownloadTransposedMidi}
              className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-studio-850 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-emerald-400 hover:text-emerald-200"
              title="Download chords as Standard MIDI (.mid), honoring any active Transpose setting"
            >
              <Download className="h-3.5 w-3.5 text-emerald-400" />
              Export MIDI
            </button>
          </div>
        </div>
      </div>

      {/* Full Song Chord Progression Sheet */}
      <div className="rounded-2xl border border-slate-800 bg-studio-900/95 p-4 shadow-lg">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-white">
              Chord Progression ({chords.length} changes)
            </h3>
            <p className="text-[11px] text-slate-400">
              Click any chord card to jump · Click loop icon to practise that chord
            </p>
          </div>

          <div className="inline-flex rounded-lg border border-slate-700 bg-studio-950 p-0.5 text-xs">
            {(
              [
                { id: "extended", label: "Exact / Jazz" },
                { id: "simple", label: "Simple" },
                { id: "roman", label: "Roman (I–IV–V)" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChangeDisplayMode(opt.id)}
                className={`rounded-md px-2.5 py-1 font-medium transition ${
                  practice.chordDisplayMode === opt.id
                    ? "bg-cyan-500 text-slate-950"
                    : "text-slate-300 hover:text-white"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid max-h-64 grid-cols-2 gap-2 overflow-y-auto pr-1 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6">
          {chords.map((c) => {
            const isActive = activeChord?.index === c.index;
            return (
              <div
                key={c.index}
                className={`group relative flex flex-col justify-between rounded-xl border p-2.5 transition ${
                  isActive
                    ? "border-cyan-400 bg-cyan-500/20 shadow-md ring-1 ring-cyan-400/50"
                    : "border-slate-800 bg-studio-950/90 hover:border-slate-600"
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSeek(c.start + 0.01)}
                  className="text-left"
                >
                  <div className="flex items-baseline justify-between gap-1">
                    <span className="text-base font-bold text-white">{formatLabel(c)}</span>
                    <span className="text-[10px] font-medium text-slate-400">{c.roman}</span>
                  </div>
                  <div className="mt-1 font-mono text-[10px] text-slate-500">
                    {formatSeconds(c.start)} – {formatSeconds(c.end)}
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => onLoopChord(c)}
                  title={`Loop ${c.symbol}`}
                  className="absolute right-1.5 top-1.5 hidden rounded p-1 text-slate-400 hover:bg-amber-500/20 hover:text-amber-300 group-hover:block"
                >
                  <Repeat className="h-3 w-3" />
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
