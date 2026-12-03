"use client";

import React, { useRef } from "react";
import { ChordSegment, PracticeSettings } from "@/lib/types";
import { formatSeconds } from "@/lib/musicTheory";

interface WaveformChordTimelineProps {
  peaks: number[];
  duration: number;
  currentTime: number;
  beats: number[];
  downbeats: number[];
  chords: ChordSegment[];
  practice: PracticeSettings;
  onSeek: (sec: number) => void;
  onLoopChord: (chord: ChordSegment) => void;
}

const FUNCTION_COLORS: Record<ChordSegment["function"], string> = {
  tonic: "bg-cyan-500/20 border-cyan-400/40 text-cyan-100",
  subdominant: "bg-emerald-500/20 border-emerald-400/40 text-emerald-100",
  dominant: "bg-amber-500/20 border-amber-400/40 text-amber-100",
  secondary: "bg-rose-500/20 border-rose-400/40 text-rose-100",
  other: "bg-slate-600/25 border-slate-500/40 text-slate-200",
};

export const WaveformChordTimeline: React.FC<WaveformChordTimelineProps> = ({
  peaks,
  duration,
  currentTime,
  downbeats,
  chords,
  practice,
  onSeek,
  onLoopChord,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);

  const handlePointerSeek = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!containerRef.current || duration <= 0) return;
    const rect = containerRef.current.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onSeek(ratio * duration);
  };

  const playheadPct = duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0;
  const loopStartPct = duration > 0 ? (practice.loopStart / duration) * 100 : 0;
  const loopWidthPct =
    duration > 0 ? Math.max(0.5, ((practice.loopEnd - practice.loopStart) / duration) * 100) : 0;

  const displaySymbol = (c: ChordSegment) => {
    if (practice.chordDisplayMode === "simple") return c.simple_symbol;
    if (practice.chordDisplayMode === "roman") return c.roman;
    return c.symbol;
  };

  return (
    <div className="rounded-2xl border border-slate-800 bg-studio-900/95 p-3.5 shadow-lg">
      {/* Time ruler & loop badge */}
      <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-slate-400">
        <div className="flex items-center gap-3">
          <span className="font-mono text-slate-200">
            {formatSeconds(currentTime, true)} <span className="text-slate-500">/</span>{" "}
            {formatSeconds(duration, true)}
          </span>
          {practice.loopEnabled && (
            <span className="rounded-full border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
              A–B Loop: {formatSeconds(practice.loopStart, true)} → {formatSeconds(practice.loopEnd, true)}
            </span>
          )}
        </div>
        <span className="hidden sm:inline text-slate-500">
          Click waveform to scrub · Shift+Click any chord block to loop it
        </span>
      </div>

      {/* Scrubbable Waveform */}
      <div
        ref={containerRef}
        onClick={handlePointerSeek}
        className="relative h-20 w-full cursor-pointer select-none overflow-hidden rounded-xl border border-slate-800/90 bg-studio-950"
        title="Click anywhere to seek"
      >
        {/* Downbeat vertical grid lines */}
        {duration > 0 &&
          downbeats.slice(0, 120).map((db, idx) => (
            <div
              key={idx}
              style={{ left: `${(db / duration) * 100}%` }}
              className="pointer-events-none absolute inset-y-0 w-px bg-slate-800/70"
            />
          ))}

        {/* Practice A-B Loop Highlight */}
        {practice.loopEnabled && duration > 0 && (
          <div
            style={{ left: `${loopStartPct}%`, width: `${loopWidthPct}%` }}
            className="pointer-events-none absolute inset-y-0 border-x-2 border-amber-400 bg-amber-400/15"
          />
        )}

        {/* Waveform bars */}
        <div className="pointer-events-none absolute inset-0 flex items-center gap-[1px] px-1">
          {peaks.map((pk, idx) => {
            const pct = (idx / Math.max(1, peaks.length)) * 100;
            const passed = pct <= playheadPct;
            const heightPct = Math.max(8, Math.round(pk * 88));
            return (
              <div
                key={idx}
                style={{ height: `${heightPct}%` }}
                className={`flex-1 rounded-full transition-colors duration-75 ${
                  passed ? "bg-cyan-400" : "bg-slate-600/75"
                }`}
              />
            );
          })}
        </div>

        {/* Playhead needle */}
        <div
          style={{ left: `${playheadPct}%` }}
          className="pointer-events-none absolute inset-y-0 z-20 w-0.5 bg-white shadow-[0_0_10px_rgba(255,255,255,0.9)]"
        >
          <div className=" -ml-[5px] h-2.5 w-2.5 rounded-full bg-white shadow" />
        </div>
      </div>

      {/* Synchronized Chord Ribbon */}
      <div className="relative mt-2 h-9 w-full overflow-hidden rounded-lg border border-slate-800/90 bg-studio-950">
        {duration > 0 &&
          chords.map((chord) => {
            const leftPct = (chord.start / duration) * 100;
            const widthPct = Math.max(0.4, ((chord.end - chord.start) / duration) * 100);
            const isActive = currentTime >= chord.start && currentTime < chord.end;
            return (
              <button
                key={chord.index}
                type="button"
                onClick={(e) => {
                  if (e.shiftKey) {
                    onLoopChord(chord);
                  } else {
                    onSeek(chord.start + 0.01);
                  }
                }}
                style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                title={`${chord.symbol} (${chord.roman}) · ${formatSeconds(chord.start)}–${formatSeconds(
                  chord.end
                )} · Shift+Click to loop`}
                className={`absolute inset-y-0.5 flex items-center justify-center overflow-hidden rounded border px-1 text-xs font-semibold transition-all ${
                  isActive
                    ? "z-10 border-white bg-cyan-500/35 text-white shadow-sm ring-1 ring-white/60"
                    : `${FUNCTION_COLORS[chord.function]} hover:brightness-125`
                }`}
              >
                {widthPct > 2.2 && <span className="truncate">{displaySymbol(chord)}</span>}
              </button>
            );
          })}
        {/* Playhead marker on chord ribbon */}
        <div
          style={{ left: `${playheadPct}%` }}
          className="pointer-events-none absolute inset-y-0 z-20 w-0.5 bg-white/80"
        />
      </div>
    </div>
  );
};
