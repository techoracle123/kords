"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";

/**
 * PianoKeyboard — visual + interactive keyboard.
 *
 * Fidelity decisions
 *  - Key proportions follow a real action: white keys are 23.5 mm wide and ~150 mm long
 *    (6.4:1), black keys are 13.7 mm wide (58%) and 60% as long.
 *  - The white keys are drawn as an ivory-plated wooden key: a bevelled front lip, a
 *    soft specular highlight, and a shadow cast by the black keys above them.
 *  - Marks are *indications*, not paint: chord tones get a thin indicator bar at the
 *    front edge plus a light wash; the primary readout is an LED rail above the keys,
 *    the way a stage instrument signals notes.
 */

const BLACK_PCS = new Set([1, 3, 6, 8, 10]);

/**
 * Horizontal position of each black key, as a fraction of a white key width from the
 * previous white key's right edge. C♯ and F♯ sit close to their left neighbour; D♯, G♯ and
 * A♯ sit further right. Even spacing is the giveaway of a drawn-on-screen keyboard.
 */
const BLACK_OFFSETS: Record<number, number> = {
  1: 0.42, // C♯
  3: 0.62, // D♯
  6: 0.41, // F♯
  8: 0.57, // G♯
  10: 0.65, // A♯
};
const NAMES_SHARP = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const NAMES_FLAT = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];

export interface PianoKeyboardProps {
  lowMidi?: number;
  highMidi?: number;
  /** Range used below `narrowWidth` px, where 88 keys would be unplayable. */
  narrowLowMidi?: number;
  narrowHighMidi?: number;
  narrowWidth?: number;
  /** Explicit range; disables the responsive behaviour. */
  rangeMidi?: [number, number];
  chordNotes?: number[];
  rootNote?: number | null;
  bassNote?: number | null;
  rightHandNotes?: number[];
  leftHandNotes?: number[];
  highlightScale?: number[];
  preferFlats?: boolean;
  activeNotes?: Set<number>;
  showOctaveLabels?: boolean;
  showNoteNames?: boolean;
  onNoteOn?: (midi: number, velocity: number) => void;
  onNoteOff?: (midi: number) => void;
  className?: string;
}

interface WhiteKey {
  midi: number;
  index: number;
  octaveStart: boolean;
}

interface BlackKey {
  midi: number;
  afterWhite: number;
}

export function PianoKeyboard({
  lowMidi = 21,
  highMidi = 108,
  /**
   * Narrow range shown below `narrowWidth`. 88 keys on a 390 px phone is 14 px per white
   * key — narrower than a fingertip, so the instrument becomes unusable. Three octaves
   * C3–C6 is 22 white keys, about 17 px each, which is playable.
   */
  narrowLowMidi = 48,
  narrowHighMidi = 84,
  narrowWidth = 760,
  /** Controlled range override; when set, responsiveness is bypassed. */
  rangeMidi,
  chordNotes = [],
  rootNote = null,
  bassNote = null,
  rightHandNotes = [],
  leftHandNotes = [],
  highlightScale = [],
  preferFlats = false,
  activeNotes,
  showOctaveLabels = true,
  showNoteNames = true,
  onNoteOn,
  onNoteOff,
  className = "",
}: PianoKeyboardProps) {
  const [held, setHeld] = useState<Set<number>>(new Set());
  const pointerNotes = useRef<Map<number, number>>(new Map());

  const names = preferFlats ? NAMES_FLAT : NAMES_SHARP;

  // The range follows the container, because a keyboard you cannot hit is not an instrument.
  const shellRef = useRef<HTMLDivElement | null>(null);
  // Start narrow and widen only if the space is really there. Starting wide and
  // narrowing caused a visible flash of an unusable 88-key layout on phones.
  const [narrow, setNarrow] = useState(true);
  useEffect(() => {
    const el = shellRef.current;
    if (!el) return;
    // Measure the outer element (the panel), not this wrapper: the wrapper is sized by
    // the key count, so observing it fed its own output back in and the range oscillated.
    // Measure the containing block (the instrument pane), never this wrapper: the wrapper
    // is sized by the number of keys it renders, so observing it fed its own output back.
    const target = el.parentElement ?? el;
    const measure = () => setNarrow(target.clientWidth < narrowWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(target);
    return () => observer.disconnect();
  }, [narrowWidth]);

  // If the sounding chord sits outside the narrow range, widen just enough to include it:
  // highlighting a chord on keys that are not on screen is worse than a smaller key.
  // Widen for an off-screen chord, never narrow: guard each side separately, because a
  // min/max against an absent chord silently collapses the range to the whole keyboard.
  const nLow = chordNotes.length
    ? Math.min(narrowLowMidi, Math.floor(Math.min(...chordNotes) / 12) * 12)
    : narrowLowMidi;
  const nHigh = chordNotes.length
    ? Math.max(narrowHighMidi, Math.ceil((Math.max(...chordNotes) + 1) / 12) * 12 - 1)
    : narrowHighMidi;
  const shownLow = rangeMidi ? rangeMidi[0] : narrow ? nLow : lowMidi;
  const shownHigh = rangeMidi ? rangeMidi[1] : narrow ? nHigh : highMidi;

  const { whites, blacks } = useMemo(() => {
    const w: WhiteKey[] = [];
    const b: BlackKey[] = [];
    for (let midi = shownLow; midi <= shownHigh; midi++) {
      const pc = midi % 12;
      if (!BLACK_PCS.has(pc)) w.push({ midi, index: w.length, octaveStart: pc === 0 });
      else b.push({ midi, afterWhite: w.length - 1 });
    }
    return { whites: w, blacks: b };
  }, [shownLow, shownHigh]);

  const keySet = useMemo(() => new Set(chordNotes), [chordNotes]);
  const scaleSet = useMemo(() => new Set(highlightScale), [highlightScale]);
  const rightSet = useMemo(() => new Set(rightHandNotes), [rightHandNotes]);
  const leftSet = useMemo(() => new Set(leftHandNotes), [leftHandNotes]);
  const active = activeNotes ?? held;
  const whiteCount = whites.length;

  const press = useCallback(
    (midi: number, velocity: number) => {
      setHeld((prev) => {
        if (prev.has(midi)) return prev;
        const next = new Set(prev);
        next.add(midi);
        return next;
      });
      onNoteOn?.(midi, velocity);
    },
    [onNoteOn]
  );

  const release = useCallback(
    (midi: number) => {
      setHeld((prev) => {
        if (!prev.has(midi)) return prev;
        const next = new Set(prev);
        next.delete(midi);
        return next;
      });
      onNoteOff?.(midi);
    },
    [onNoteOff]
  );

  /** Striking nearer the front of the key plays harder, like a real action. */
  const velocityFor = useCallback((clientY: number, target: HTMLElement) => {
    const rect = target.getBoundingClientRect();
    const t = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
    return Math.round(38 + t * 84);
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLElement>, midi: number) => {
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    pointerNotes.current.set(e.pointerId, midi);
    press(midi, velocityFor(e.clientY, e.currentTarget));
  };

  const handlePointerEnter = (e: React.PointerEvent<HTMLElement>, midi: number) => {
    if (e.buttons === 0) return;
    const previous = pointerNotes.current.get(e.pointerId);
    if (previous !== undefined && previous !== midi) release(previous);
    pointerNotes.current.set(e.pointerId, midi);
    press(midi, velocityFor(e.clientY, e.currentTarget));
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLElement>) => {
    const midi = pointerNotes.current.get(e.pointerId);
    if (midi !== undefined) {
      release(midi);
      pointerNotes.current.delete(e.pointerId);
    }
  };

  useEffect(() => {
    const stop = () => {
      for (const midi of pointerNotes.current.values()) release(midi);
      pointerNotes.current.clear();
    };
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    return () => {
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
  }, [release]);

  const roleOf = (midi: number) => {
    if (rootNote === midi) return "root";
    if (bassNote === midi) return "bass";
    if (keySet.has(midi)) return "tone";
    if (scaleSet.has(midi)) return "scale";
    return null;
  };

  const ledColor = (midi: number): string | null => {
    if (rootNote === midi) return "#e8bc74";
    if (bassNote === midi) return "#8f95c4";
    if (keySet.has(midi)) return "rgba(216,166,87,0.62)";
    if (rightSet.has(midi)) return "rgba(111,143,168,0.75)";
    if (leftSet.has(midi)) return "rgba(168,143,111,0.75)";
    if (scaleSet.has(midi)) return "rgba(111,118,131,0.42)";
    return null;
  };

  return (
    <div
      ref={shellRef}
      className={`select-none touch-none ${className}`}
      role="group"
      aria-label="Piano keyboard"
      data-range={`${shownLow}-${shownHigh}`}
    >
      {/* -------------------------------------------------- LED rail */}
      <div className="relative mb-1 flex h-3 w-full items-end">
        {whites.map((key) => {
          const color = ledColor(key.midi);
          return (
            <div
              key={key.midi}
              className="relative flex h-full items-end justify-center"
              style={{ width: `${100 / whiteCount}%` }}
            >
              <span
                className="mb-[1px] h-[5px] w-[5px] rounded-full transition-all duration-200 ease-instrument"
                style={{
                  background: color ?? "transparent",
                  boxShadow: color ? `0 0 6px ${color}` : "none",
                }}
              />
            </div>
          );
        })}
        {blacks.map((key) => {
          const color = ledColor(key.midi);
          if (!color) return null;
          const leftPct = ((key.afterWhite + 0.5) / whiteCount) * 100;
          return (
            <span
              key={key.midi}
              className="absolute mb-[1px] h-[5px] w-[5px] -translate-x-1/2 rounded-full transition-all duration-200 ease-instrument"
              style={{
                left: `${leftPct}%`,
                background: color,
                boxShadow: `0 0 6px ${color}`,
              }}
            />
          );
        })}
      </div>

      {/* -------------------------------------------------- action */}
      <div className="relative flex h-[188px] w-full rounded-[3px] bg-[#08090a] sm:h-[236px] lg:h-[272px]">
        {/* Felt strip along the back of the action */}
        <div className="absolute inset-x-0 top-0 z-20 h-[4px] rounded-t-[3px] bg-gradient-to-b from-[#5c3135] to-[#3d2124]" />

        <div className="relative flex h-full w-full overflow-hidden rounded-b-[3px] border border-black/80 shadow-[0_2px_0_#05060700,0_14px_28px_-12px_rgba(0,0,0,0.9)]">
          {/* White keys */}
          {whites.map((key) => {
            const role = roleOf(key.midi);
            const isDown = active.has(key.midi);
            const isRight = rightSet.has(key.midi);
            const isLeft = leftSet.has(key.midi);
            const name = names[key.midi % 12];
            const travel = isDown ? 3 : 0;

            return (
              <button
                key={key.midi}
                type="button"
                aria-label={`${name}${Math.floor(key.midi / 12) - 1}`}
                aria-pressed={isDown}
                data-note={key.midi}
                data-role={role ?? undefined}
                onPointerDown={(e) => handlePointerDown(e, key.midi)}
                onPointerEnter={(e) => handlePointerEnter(e, key.midi)}
                onPointerUp={handlePointerUp}
                onPointerLeave={handlePointerUp}
                onContextMenu={(e) => e.preventDefault()}
                style={{ width: `${100 / whiteCount}%` }}
                className="group relative h-full shrink-0 border-r border-[#0b0b0c]/85 last:border-r-0"
              >
                <span
                  className="absolute inset-x-0 top-0 bottom-0"
                  style={{
                    transform: `translateY(${travel}px)`,
                    transition: isDown
                      ? "transform 26ms cubic-bezier(0.2,0.7,0.3,1)"
                      : "transform 130ms cubic-bezier(0.22,0.61,0.36,1)",
                    background: isDown
                      ? "linear-gradient(180deg, #e7e3d8 0%, #f0ecE3 40%, #e9e5db 100%)"
                      : "linear-gradient(180deg, #fcfbf8 0%, #f8f6f1 38%, #efece4 74%, #e2ded3 100%)",
                    boxShadow: isDown
                      ? "inset 0 3px 7px rgba(0,0,0,0.28), inset 0 -1px 0 rgba(0,0,0,0.15)"
                      : "inset 0 -1px 0 rgba(255,255,255,0.7), inset 1px 0 0 rgba(255,255,255,0.55), inset -1px 0 0 rgba(0,0,0,0.05)",
                  }}
                >
                  {/* Specular sheen along the top half of the ivory */}
                  <span className="pointer-events-none absolute inset-x-[8%] top-[3%] h-[38%] rounded-[1px] bg-gradient-to-b from-white/55 to-transparent opacity-70" />

                  {/* Front lip of the key (the bevelled edge you see on a real action) */}
                  <span
                    className="pointer-events-none absolute inset-x-0 bottom-0 h-[7px]"
                    style={{
                      background: "linear-gradient(180deg, #d8d3c6 0%, #c9c4b6 55%, #b9b4a6 100%)",
                      boxShadow: "inset 0 1px 0 rgba(255,255,255,0.85)",
                    }}
                  />

                  {/* Chord tone: restrained wash + a precise indicator bar */}
                  {(role === "root" || role === "tone" || role === "bass") && (
                    <>
                      <span
                        className="pointer-events-none absolute inset-x-0 top-[46%] bottom-[7px]"
                        style={{
                          background:
                            role === "bass"
                              ? "linear-gradient(180deg, rgba(143,149,196,0) 0%, rgba(143,149,196,0.16) 100%)"
                              : `linear-gradient(180deg, rgba(216,166,87,0) 0%, rgba(216,166,87,${
                                  role === "root" ? 0.24 : 0.15
                                }) 100%)`,
                        }}
                      />
                      <span
                        className="pointer-events-none absolute inset-x-[14%] bottom-[7px] h-[3px] rounded-full"
                        style={{
                          background:
                            role === "bass"
                              ? "#8f95c4"
                              : role === "root"
                              ? "#d8a657"
                              : "rgba(216,166,87,0.6)",
                          boxShadow:
                            role === "root" ? "0 0 8px rgba(216,166,87,0.55)" : "none",
                        }}
                      />
                    </>
                  )}

                  {/* Scale tone: a whisper of a dot, never a block */}
                  {role === "scale" && (
                    <span className="pointer-events-none absolute inset-x-1/2 bottom-[10px] h-[3px] w-[3px] -translate-x-1/2 rounded-full bg-[#8b8880]/50" />
                  )}

                  {/* Hand indication: a coloured tab at the back of the key */}
                  {(isLeft || isRight) && (
                    <span
                      className="pointer-events-none absolute inset-x-[30%] top-[4px] h-[3px] rounded-full"
                      style={{ background: isRight ? "#6f8fa8" : "#a88f6f" }}
                    />
                  )}

                  {/* Note name only where it carries information */}
                  {showNoteNames && (role === "root" || role === "tone" || role === "bass") && (
                    <span
                      className="pointer-events-none absolute inset-x-0 bottom-[13px] text-center text-[10px] font-semibold tabular"
                      style={{ color: role === "bass" ? "#4d5273" : "#6d5322" }}
                    >
                      {name}
                    </span>
                  )}

                  {showOctaveLabels && key.octaveStart && (
                    <span className="pointer-events-none absolute inset-x-0 bottom-[13px] text-center text-[10px] font-medium tabular text-black/25">
                      C{Math.floor(key.midi / 12) - 1}
                    </span>
                  )}
                </span>
              </button>
            );
          })}

          {/* Black keys */}
          {blacks.map((key) => {
            const role = roleOf(key.midi);
            const isDown = active.has(key.midi);
            const name = names[key.midi % 12];
            // Real grand geometry: C♯/D♯ and F♯/G♯/A♯ are not centred on the seam between
            // white keys. Each sits toward the outer edge of its group, which is why a real
            // keyboard's black keys look slightly asymmetric. Offsets are fractions of one
            // white-key width, measured from the right edge of the white key at afterWhite.
            const offset = BLACK_OFFSETS[key.midi % 12] ?? 0.5;
            const leftPct = ((key.afterWhite + offset) / whiteCount) * 100;
            const widthPct = (100 / whiteCount) * 0.583;
            const travel = isDown ? 2.5 : 0;

            return (
              <button
                key={key.midi}
                type="button"
                aria-label={`${name}${Math.floor(key.midi / 12) - 1}`}
                aria-pressed={isDown}
                data-note={key.midi}
                data-role={role ?? undefined}
                onPointerDown={(e) => handlePointerDown(e, key.midi)}
                onPointerEnter={(e) => handlePointerEnter(e, key.midi)}
                onPointerUp={handlePointerUp}
                onPointerLeave={handlePointerUp}
                onContextMenu={(e) => e.preventDefault()}
                className="absolute top-0 z-10 h-[61%]"
                style={{ left: `calc(${leftPct}% - ${widthPct / 2}%)`, width: `${widthPct}%` }}
              >
                {/* Shadow the black key casts on the white keys beneath it */}
                <span
                  aria-hidden
                  className="pointer-events-none absolute -bottom-[10px] left-1/2 h-[10px] w-[128%] -translate-x-1/2 rounded-b-[6px] opacity-45 blur-[3px]"
                  style={{ background: "radial-gradient(ellipse at top, rgba(0,0,0,0.55), transparent 72%)" }}
                />
                <span
                  className="absolute inset-0 rounded-b-[3px]"
                  style={{
                    transform: `translateY(${travel}px)`,
                    transition: isDown
                      ? "transform 18ms cubic-bezier(0.2,0.7,0.3,1)"
                      : "transform 120ms cubic-bezier(0.22,0.61,0.36,1)",
                    background: isDown
                      ? "linear-gradient(180deg, #101215 0%, #1a1d21 46%, #23262b 100%)"
                      : "linear-gradient(180deg, #31353c 0%, #23262b 26%, #15171a 62%, #0b0d0f 96%, #1f2227 100%)",
                    boxShadow: isDown
                      ? "inset 0 2px 5px rgba(0,0,0,0.75)"
                      : "0 4px 6px rgba(0,0,0,0.55), 0 2px 2px rgba(0,0,0,0.5), inset 0 1px 0 rgba(255,255,255,0.09), inset 1px 0 0 rgba(255,255,255,0.04)",
                  }}
                >
                  {/* Gloss: a narrow highlight down the upper third */}
                  <span className="pointer-events-none absolute inset-x-[16%] top-[5%] h-[30%] rounded-[1px] bg-gradient-to-b from-white/[0.10] to-transparent" />
                  {/* Front bevel */}
                  <span
                    className="pointer-events-none absolute inset-x-0 bottom-0 h-[6px] rounded-b-[3px]"
                    style={{
                      background: "linear-gradient(180deg, #2a2e34 0%, #171a1e 60%, #0b0d0f 100%)",
                      boxShadow: "inset 0 1px 0 rgba(255,255,255,0.06)",
                    }}
                  />

                  {(role === "root" || role === "tone" || role === "bass") && (
                    <span
                      className="pointer-events-none absolute inset-x-[18%] bottom-[9px] h-[3px] rounded-full"
                      style={{
                        background:
                          role === "bass"
                            ? "#8f95c4"
                            : role === "root"
                            ? "#e8bc74"
                            : "rgba(216,166,87,0.65)",
                        boxShadow: role === "root" ? "0 0 7px rgba(216,166,87,0.6)" : "none",
                      }}
                    />
                  )}
                  {role === "scale" && (
                    <span className="pointer-events-none absolute inset-x-1/2 bottom-[11px] h-[3px] w-[3px] -translate-x-1/2 rounded-full bg-white/25" />
                  )}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export default PianoKeyboard;
