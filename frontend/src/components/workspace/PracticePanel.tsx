"use client";

import React from "react";
import type { ChordSpan } from "@/lib/practice";
import {
  MAX_RATE,
  MIN_RATE,
  clampRate,
  loopFromChords,
  ratePercent,
  snapToBar,
} from "@/lib/practice";
import type { PracticeSettings, PracticeState } from "@/lib/audio/usePracticeEngine";

/**
 * PracticePanel — the controls above the mixer.
 *
 * The rule for this panel: every control changes what you hear, and nothing is decorative.
 * Loop is anchored on the chord you have selected, which is the unit people actually
 * practise. Rate applies to the material, not the click, so the click stays a metronome.
 */

export interface PracticePanelProps {
  chords: ChordSpan[];
  labels: string[];
  bpm: number;
  selected: number;
  settings: PracticeSettings;
  state: PracticeState;
  preparing: boolean;
  onSelect: (index: number) => void;
  onChange: (patch: Partial<PracticeSettings>) => void;
  onPlay: () => void | Promise<void>;
  onStop: () => void;
}

const RATE_STEPS = [0.5, 0.6, 0.66, 0.75, 0.85, 0.92, 1];

export function PracticePanel({
  chords,
  labels,
  bpm,
  selected,
  settings,
  state,
  preparing,
  onSelect,
  onChange,
  onPlay,
  onStop,
}: PracticePanelProps) {
  const chord = chords[selected];
  const looping = Boolean(settings.region);

  const toggleLoopHere = () => {
    if (looping) {
      onChange({ region: null });
      return;
    }
    const region = loopFromChords(chords, selected);
    onChange({ region: region ? snapToBar(region, bpm) : null });
  };

  const loopLabel = (() => {
    if (!settings.region) return "Loop off";
    const from = chords.findIndex((c) => Math.abs(c.start - settings.region!.start) < 1e-3);
    const to = chords.findIndex((c) => Math.abs(c.end - settings.region!.end) < 1e-3);
    if (from >= 0 && to >= 0 && labels[from] && labels[to]) {
      return from === to ? `Loop ${labels[from]}` : `Loop ${labels[from]} – ${labels[to]}`;
    }
    return `Loop ${settings.region.start.toFixed(1)}–${settings.region.end.toFixed(1)} s`;
  })();

  const progress = settings.region
    ? (state.position - settings.region.start) / (settings.region.end - settings.region.start)
    : 0;

  return (
    // Not a panel: it lives inside the console panel, and a border inside a border reads
    // as a mistake at this density.
    <section aria-label="Practice controls">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="label-engraved">Practice</div>
          <p className="mt-1 text-2xs text-paper-faint">
            {looping
              ? `${loopLabel} · pitch kept, only time changes`
              : "Pick a chord below, then loop it at a slower tempo"}
          </p>
        </div>
        <div className="flex items-center gap-2 text-[10px] tabular text-paper-faint">
          {preparing && (
            <span className="inline-flex items-center gap-1.5 text-accent-bright">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" aria-hidden />
              Preparing loop
            </span>
          )}
          {state.playing && state.countInBeatsLeft > 0 && (
            <span className="text-accent-bright">Count-in · {state.countInBeatsLeft}</span>
          )}
          {state.playing && state.countInBeatsLeft === 0 && (
            <span>
              Pass {state.pass + 1} · beat {state.beatInBar + 1}
            </span>
          )}
        </div>
      </div>

      {/* Chord chips — the loop selection surface. */}
      <div className="mt-3 flex flex-wrap gap-1">
        {chords.slice(0, 96).map((c, i) => (
          <button
            key={`${c.start}-${i}`}
            type="button"
            onClick={() => onSelect(i)}
            className={`rounded px-2 py-1 text-2xs tabular transition ${
              i === selected
                ? "bg-accent/20 text-accent-bright ring-1 ring-inset ring-accent/60"
                : "text-paper-faint ring-1 ring-inset ring-line-soft hover:text-paper-muted hover:ring-line-strong"
            }`}
          >
            {labels[i]}
          </button>
        ))}
        {chords.length > 96 && (
          <span className="self-center px-1 text-[10px] text-paper-faint">
            +{chords.length - 96} more
          </span>
        )}
      </div>

      {chord && (
        <div className="mt-3 flex items-center gap-3">
          <div className="relative h-[3px] min-w-[6rem] flex-1 overflow-hidden rounded-full bg-ink-700">
            <div
              className="h-full bg-accent/80 transition-[width] duration-100"
              style={{ width: `${looping ? Math.max(0, Math.min(1, progress)) * 100 : 0}%` }}
            />
          </div>
          <span className="shrink-0 tabular text-[10px] text-paper-faint">
            {settings.region
              ? `${settings.region.start.toFixed(1)}–${settings.region.end.toFixed(1)} s`
              : `${chord.start.toFixed(1)}–${chord.end.toFixed(1)} s`}
          </span>
        </div>
      )}

      <div className="rule my-4" />

      <div className="grid gap-4 sm:grid-cols-[auto_1fr_auto] sm:items-center">
        {/* transport */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => (state.playing ? onStop() : void onPlay())}
            disabled={!settings.region || preparing}
            className="flex h-9 items-center gap-2 rounded-full border border-line bg-ink-800 px-4 text-2xs font-medium text-paper transition hover:border-accent/50 hover:text-accent-bright disabled:cursor-not-allowed disabled:opacity-40"
          >
            {state.playing ? (
              <>
                <span className="block h-2.5 w-2.5 rounded-[1px] bg-current" />
                Stop
              </>
            ) : (
              <>
                <span className="ml-[1px] block h-0 w-0 border-y-[4px] border-l-[7px] border-y-transparent border-l-current" />
                Practise
              </>
            )}
          </button>
          <button
            type="button"
            onClick={toggleLoopHere}
            disabled={chords.length === 0}
            aria-pressed={looping}
            className="toggle-pill text-[10px] disabled:opacity-40"
            data-active={looping}
            title="Loop the selected chord, extended to bar lines"
          >
            A–B loop
          </button>
        </div>

        {/* tempo */}
        <div className="min-w-0">
          <div className="flex items-baseline justify-between">
            <span className="label-engraved text-[9px]">Tempo</span>
            <span className="tabular text-2xs text-paper-muted">
              {ratePercent(settings.rate)}%
              <span className="ml-1.5 text-paper-faint">
                {Math.round(bpm * settings.rate)} BPM
              </span>
            </span>
          </div>
          <div className="mt-1.5 flex items-center gap-2">
            <input
              type="range"
              min={MIN_RATE * 100}
              max={MAX_RATE * 100}
              step={1}
              value={ratePercent(settings.rate)}
              onChange={(e) => onChange({ rate: clampRate(Number(e.target.value) / 100) })}
              aria-label="Practice tempo"
              className="h-1 w-full cursor-pointer appearance-none rounded-full bg-ink-700
                         [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:w-3
                         [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full
                         [&::-webkit-slider-thumb]:bg-accent"
            />
            <button
              type="button"
              onClick={() => onChange({ rate: 1 })}
              className="text-[10px] text-paper-faint transition hover:text-paper"
              title="Back to the recorded tempo"
            >
              100%
            </button>
          </div>
          <div className="mt-1 flex gap-1">
            {RATE_STEPS.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => onChange({ rate: r })}
                className={`rounded px-1.5 py-0.5 text-[10px] tabular transition ${
                  Math.abs(settings.rate - r) < 0.005
                    ? "bg-accent/15 text-accent-bright"
                    : "text-paper-faint hover:text-paper-muted"
                }`}
              >
                {Math.round(r * 100)}%
              </button>
            ))}
          </div>
        </div>

        {/* click + count-in */}
        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={() => onChange({ metronome: !settings.metronome })}
            className="toggle-pill justify-center text-[10px]"
            data-active={settings.metronome}
            aria-pressed={settings.metronome}
          >
            Click
          </button>
          <div className="flex items-center gap-1" role="group" aria-label="Count-in bars">
            {[0, 1, 2].map((bars) => (
              <button
                key={bars}
                type="button"
                onClick={() => onChange({ countInBars: bars })}
                className={`w-9 rounded px-1 py-0.5 text-[10px] tabular transition ${
                  settings.countInBars === bars
                    ? "bg-accent/20 text-accent-bright ring-1 ring-inset ring-accent/60"
                    : "text-paper-faint ring-1 ring-inset ring-line-soft hover:text-paper-muted"
                }`}
                title={bars === 0 ? "No count-in" : `${bars} bar count-in`}
              >
                {bars === 0 ? "0" : `${bars}`}
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

export default PracticePanel;
