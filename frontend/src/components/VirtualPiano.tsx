"use client";

import React, { useEffect, useMemo, useState } from "react";
import { Keyboard, Volume2 } from "lucide-react";
import { ChordSegment } from "@/lib/types";
import { midiToNoteName, noteNameToPc } from "@/lib/musicTheory";
import { studioSynth } from "@/lib/synthPiano";

interface VirtualPianoProps {
  activeChord: ChordSegment | null;
  preferFlats: boolean;
}

const START_MIDI = 36; // C2
const END_MIDI = 84; // C6 (49 keys — crisp, readable & responsive across all screens)
const BLACK_PCS = new Set([1, 3, 6, 8, 10]);

// Computer keyboard mapping (A..L white/black keys starting at C4 = 60)
const KEYBOARD_OFFSETS: Record<string, number> = {
  a: 0,
  w: 1,
  s: 2,
  e: 3,
  d: 4,
  f: 5,
  t: 6,
  g: 7,
  y: 8,
  h: 9,
  u: 10,
  j: 11,
  k: 12,
  o: 13,
  l: 14,
  p: 15,
  ";": 16,
};

export const VirtualPiano: React.FC<VirtualPianoProps> = ({ activeChord, preferFlats }) => {
  const [userPressedMidis, setUserPressedMidis] = useState<Set<number>>(new Set());
  const [keyboardEnabled, setKeyboardEnabled] = useState<boolean>(false);
  const [kbOctaveShift, setKbOctaveShift] = useState<number>(0);

  const { whiteKeys, blackKeys } = useMemo(() => {
    const whites: { midi: number; index: number }[] = [];
    const blacks: { midi: number; leftPct: number }[] = [];

    let whiteIdx = 0;
    const totalWhites = Array.from(
      { length: END_MIDI - START_MIDI + 1 },
      (_, i) => START_MIDI + i
    ).filter((m) => !BLACK_PCS.has(m % 12)).length;

    for (let m = START_MIDI; m <= END_MIDI; m++) {
      const pc = m % 12;
      if (!BLACK_PCS.has(pc)) {
        whites.push({ midi: m, index: whiteIdx });
        whiteIdx += 1;
      } else {
        const leftPct = ((whiteIdx - 0.34) / totalWhites) * 100;
        blacks.push({ midi: m, leftPct });
      }
    }
    return { whiteKeys: whites, blackKeys: blacks };
  }, []);

  // Computer keyboard playability when toggled on
  useEffect(() => {
    if (!keyboardEnabled) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;

      const k = e.key.toLowerCase();
      if (k === "z") {
        setKbOctaveShift((prev) => Math.max(-2, prev - 1));
        return;
      }
      if (k === "x") {
        setKbOctaveShift((prev) => Math.min(1, prev + 1));
        return;
      }
      if (k in KEYBOARD_OFFSETS) {
        const midi = 60 + kbOctaveShift * 12 + KEYBOARD_OFFSETS[k];
        studioSynth.noteOn(midi, 0.75);
        setUserPressedMidis((prev) => new Set(prev).add(midi));
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if (k in KEYBOARD_OFFSETS) {
        const midi = 60 + kbOctaveShift * 12 + KEYBOARD_OFFSETS[k];
        studioSynth.noteOff(midi);
        setUserPressedMidis((prev) => {
          const next = new Set(prev);
          next.delete(midi);
          return next;
        });
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [keyboardEnabled, kbOctaveShift]);

  const chordMidis = useMemo(() => new Set(activeChord?.midi_notes || []), [activeChord]);
  const rootPc = activeChord ? noteNameToPc(activeChord.root) : -1;
  const bassMidi = activeChord?.midi_notes?.[0] ?? -1;

  const pressKey = (midi: number) => {
    studioSynth.noteOn(midi, 0.75);
    setUserPressedMidis((prev) => new Set(prev).add(midi));
  };

  const releaseKey = (midi: number) => {
    studioSynth.noteOff(midi);
    setUserPressedMidis((prev) => {
      const next = new Set(prev);
      next.delete(midi);
      return next;
    });
  };

  return (
    <div className="rounded-2xl border border-slate-800 bg-studio-900/95 p-4 shadow-lg">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <h3 className="text-sm font-semibold text-white">Interactive Virtual Piano</h3>
          <div className="hidden sm:flex items-center gap-3 text-[11px] text-slate-400">
            <span className="flex items-center gap-1">
              <span className="inline-block h-2.5 w-2.5 rounded-full bg-violet-400" /> Bass
            </span>
            <span className="flex items-center gap-1">
              <span className="inline-block h-2.5 w-2.5 rounded-full bg-amber-400" /> Root
            </span>
            <span className="flex items-center gap-1">
              <span className="inline-block h-2.5 w-2.5 rounded-full bg-cyan-400" /> Chord Tone
            </span>
            <span className="flex items-center gap-1">
              <span className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-400" /> Played
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {activeChord && (
            <button
              type="button"
              onClick={() => studioSynth.playChordPreview(activeChord.midi_notes)}
              className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-studio-850 px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:border-cyan-400 hover:text-cyan-200"
            >
              <Volume2 className="h-3.5 w-3.5 text-cyan-400" />
              Sound {activeChord.symbol}
            </button>
          )}
          <button
            type="button"
            onClick={() => setKeyboardEnabled((v) => !v)}
            className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
              keyboardEnabled
                ? "border-emerald-400/60 bg-emerald-500/20 text-emerald-200"
                : "border-slate-700 bg-studio-850 text-slate-300 hover:border-slate-500"
            }`}
            title="Play notes with keys A W S E D F T G Y H U J K (Z/X shifts octave)"
          >
            <Keyboard className="h-3.5 w-3.5" />
            {keyboardEnabled ? `Laptop Keys ON (Oct ${4 + kbOctaveShift})` : "Laptop Keys"}
          </button>
        </div>
      </div>

      {/* 49-key Piano Bed (C2 – C6) */}
      <div className="relative h-36 w-full select-none overflow-hidden rounded-xl border border-slate-800 bg-studio-950 p-1.5">
        <div className="relative flex h-full w-full">
          {whiteKeys.map(({ midi }) => {
            const isUser = userPressedMidis.has(midi);
            const isChord = chordMidis.has(midi);
            const isBass = isChord && midi === bassMidi;
            const isRoot = isChord && midi % 12 === rootPc;
            const isC = midi % 12 === 0;

            let bgClass = "bg-slate-100 hover:bg-white text-slate-500";
            if (isUser) {
              bgClass = "bg-emerald-400 text-slate-950 shadow-inner";
            } else if (isBass) {
              bgClass = "bg-violet-400 text-slate-950 font-bold";
            } else if (isRoot) {
              bgClass = "bg-amber-300 text-slate-950 font-bold";
            } else if (isChord) {
              bgClass = "bg-cyan-300 text-slate-950 font-bold";
            }

            return (
              <button
                key={midi}
                type="button"
                onMouseDown={() => pressKey(midi)}
                onMouseUp={() => releaseKey(midi)}
                onMouseLeave={() => userPressedMidis.has(midi) && releaseKey(midi)}
                className={`relative flex flex-1 flex-col items-center justify-end rounded-b-md border-r border-slate-300 pb-1.5 text-[10px] transition-colors last:border-r-0 ${bgClass}`}
              >
                {(isC || isChord || isUser) && (
                  <span className="pointer-events-none leading-none">
                    {midiToNoteName(midi, preferFlats)}
                  </span>
                )}
              </button>
            );
          })}

          {/* Black keys */}
          {blackKeys.map(({ midi, leftPct }) => {
            const isUser = userPressedMidis.has(midi);
            const isChord = chordMidis.has(midi);
            const isBass = isChord && midi === bassMidi;
            const isRoot = isChord && midi % 12 === rootPc;

            let bgClass = "bg-slate-900 hover:bg-slate-800 text-slate-300 border-slate-700";
            if (isUser) {
              bgClass = "bg-emerald-400 text-slate-950 border-emerald-200 font-bold";
            } else if (isBass) {
              bgClass = "bg-violet-500 text-white border-violet-200 font-bold";
            } else if (isRoot) {
              bgClass = "bg-amber-400 text-slate-950 border-amber-200 font-bold";
            } else if (isChord) {
              bgClass = "bg-cyan-400 text-slate-950 border-cyan-200 font-bold";
            }

            return (
              <button
                key={midi}
                type="button"
                onMouseDown={(e) => {
                  e.stopPropagation();
                  pressKey(midi);
                }}
                onMouseUp={(e) => {
                  e.stopPropagation();
                  releaseKey(midi);
                }}
                onMouseLeave={() => userPressedMidis.has(midi) && releaseKey(midi)}
                style={{ left: `${leftPct}%`, width: `${(0.68 / whiteKeys.length) * 100}%` }}
                className={`absolute top-0 z-10 flex h-[62%] flex-col items-center justify-end rounded-b-md border pb-1 text-[9px] shadow-md transition-colors ${bgClass}`}
              >
                {(isChord || isUser) && (
                  <span className="pointer-events-none truncate px-0.5 leading-none">
                    {midiToNoteName(midi, preferFlats).replace(/\d+$/, "")}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
