"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GrandPiano } from "@/lib/piano/GrandPiano";
import { SAMPLE_RANGE } from "@/lib/piano/sampleMap";
import { PianoKeyboard } from "./PianoKeyboard";
import { Fader, InstrumentRoom, Readout } from "./InstrumentRoom";

/**
 * PianoStudio — the playable instrument.
 *
 * Owns one GrandPiano instance for the lifetime of the panel. Input paths:
 *  - pointer (mouse/touch/multi-touch, glissando)
 *  - computer keyboard (two rows, Z/X octave, space = sustain)
 *  - external "play" calls from song playback (transpose-free, absolute MIDI)
 */

const KEY_MAP: Record<string, number> = {
  // lower row: C .. B
  z: 0, s: 1, x: 2, d: 3, c: 4, v: 5, g: 6, b: 7, h: 8, n: 9, j: 10, m: 11,
  ",": 12, l: 13, ".": 14, ";": 15, "/": 16,
  // upper row: one octave above
  q: 12, "2": 13, w: 14, "3": 15, e: 16, r: 17, "5": 18, t: 19, "6": 20, y: 21,
  "7": 22, u: 23, i: 24, "9": 25, o: 26, "0": 27, p: 28,
};

const DEFAULT_LOW = 36; // C2
const WHITE_KEYS_VISIBLE = 22;


export interface PianoStudioProps {
  /** Notes to highlight as the current chord. */
  chordNotes?: number[];
  rootNote?: number | null;
  bassNote?: number | null;
  rightHandNotes?: number[];
  leftHandNotes?: number[];
  scaleNotes?: number[];
  preferFlats?: boolean;
  /** Rendered as an illustration with no input (used in marketing/empty states). */
  compact?: boolean;
  chordLabel?: string | null;
  /** Called on first user interaction so the host can start loading samples early. */
  onFirstTouch?: () => void;
  /** Sound the chord as it changes (song playback / practice), not just light it up. */
  followChords?: boolean;
  onFollowChange?: (on: boolean) => void;
}

export function PianoStudio({
  chordNotes = [],
  rootNote = null,
  bassNote = null,
  rightHandNotes = [],
  leftHandNotes = [],
  scaleNotes = [],
  preferFlats = false,
  compact = false,
  chordLabel = null,
  onFirstTouch,
  followChords = false,
  onFollowChange,
}: PianoStudioProps) {
  const pianoRef = useRef<GrandPiano | null>(null);
  const [ready, setReady] = useState(false);
  const [loadState, setLoadState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [loadedMb, setLoadedMb] = useState(0);
  const [volume, setVolume] = useState(0.8);
  const [reverb, setReverb] = useState(0.28);
  const [velocity, setVelocity] = useState(96);
  const [sustain, setSustain] = useState(false);
  const [lowMidi, setLowMidi] = useState(DEFAULT_LOW);
  const [computerKeys, setComputerKeys] = useState(false);
  const [active, setActive] = useState<Set<number>>(new Set());
  const [voices, setVoices] = useState(0);
  const keyboardOctave = useRef(0);
  const pressedKeys = useRef<Map<string, number>>(new Map());

  const highMidi = useMemo(() => {
    let count = 0;
    let m = lowMidi;
    while (count < WHITE_KEYS_VISIBLE && m < SAMPLE_RANGE.max) {
      if (![1, 3, 6, 8, 10].includes(m % 12)) count++;
      m++;
    }
    return Math.min(SAMPLE_RANGE.max, m);
  }, [lowMidi]);

  // -------------------------------------------------------------- engine
  const ensurePiano = useCallback(async () => {
    if (pianoRef.current) return pianoRef.current;
    const piano = new GrandPiano({ volume, reverb });
    piano.onStateChange = (state, bytes) => {
      setLoadState(state);
      setLoadedMb(bytes / 1e6);
    };
    pianoRef.current = piano;
    await piano.init();
    // Diagnostics hook: lets the automated audio tests (and the browser console) inspect
    // the live instrument. Contains no user data.
    if (typeof window !== "undefined") {
      (window as unknown as { __soundbirdyPiano?: GrandPiano }).__soundbirdyPiano = piano;
    }
    setReady(true);
    // Fetch only what is on screen first; the rest follows in the background.
    void piano.preloadRange(lowMidi, highMidi);
    return piano;
  }, [volume, reverb, lowMidi, highMidi]);

  useEffect(() => {
    const id = window.setInterval(() => {
      setVoices(pianoRef.current?.activeVoices ?? 0);
    }, 250);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    return () => {
      pianoRef.current?.dispose();
      pianoRef.current = null;
    };
  }, []);

  useEffect(() => {
    pianoRef.current?.setVolume(volume);
  }, [volume]);
  useEffect(() => {
    pianoRef.current?.setReverb(reverb);
  }, [reverb]);

  // Load more of the library while the player is idle with the panel open.
  useEffect(() => {
    if (!ready || !pianoRef.current) return;
    const t = window.setTimeout(() => {
      void pianoRef.current?.preloadAll();
    }, 1200);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  const markActive = useCallback((midi: number, on: boolean) => {
    setActive((prev) => {
      const next = new Set(prev);
      if (on) next.add(midi);
      else next.delete(midi);
      return next;
    });
  }, []);

  /** Same, for a whole chord. */
  const markActiveMany = useCallback((notes: Iterable<number>, on: boolean) => {
    setActive((prev) => {
      const next = new Set(prev);
      for (const midi of notes) {
        if (on) next.add(midi);
        else next.delete(midi);
      }
      return next;
    });
  }, []);

  const handleNoteOn = useCallback(
    (midi: number, vel: number) => {
      void (async () => {
        const piano = await ensurePiano();
        onFirstTouch?.();
        piano.noteOn(midi, vel);
        markActive(midi, true);
      })();
    },
    [ensurePiano, markActive, onFirstTouch]
  );

  const handleNoteOff = useCallback(
    (midi: number) => {
      pianoRef.current?.noteOff(midi);
      markActive(midi, false);
    },
    [markActive]
  );

  // ------------------------------------------------- chord follow
  // Optional by default: an instrument that plays itself is a demo, not an instrument.
  // When on, each new chord sounds and releases on its own, which is what makes playing
  // along with a loop useful.
  const lastFollowed = useRef<number[] | null>(null);
  useEffect(() => {
    if (!followChords || chordNotes.length === 0) return;
    const key = chordNotes.join(",");
    if (lastFollowed.current?.join(",") === key) return;
    lastFollowed.current = chordNotes;

    let cancelled = false;
    void (async () => {
      const piano = await ensurePiano();
      if (cancelled) return;
      piano.setSustain(true);
      for (const midi of chordNotes) piano.noteOn(midi, 78);
      markActiveMany(chordNotes, true);
    })();

    return () => {
      cancelled = true;
      // Release the previous chord when the next one arrives or the option is turned off.
      for (const midi of chordNotes) pianoRef.current?.noteOff(midi);
      pianoRef.current?.setSustain(false);
      markActiveMany(chordNotes, false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [followChords, chordNotes.join(",")]);

  // ------------------------------------------------- computer keyboard
  useEffect(() => {
    if (!computerKeys) return;
    const isTypingTarget = (el: EventTarget | null) => {
      const node = el as HTMLElement | null;
      if (!node) return false;
      const tag = node.tagName?.toLowerCase();
      return tag === "input" || tag === "textarea" || tag === "select" || node.isContentEditable;
    };

    const down = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.key.toLowerCase();

      if (key === "arrowleft" || key === "z" && e.shiftKey) {
        setLowMidi((m) => Math.max(SAMPLE_RANGE.min, m - 12));
        return;
      }
      if (key === "arrowright" || key === "x" && e.shiftKey) {
        setLowMidi((m) => Math.min(SAMPLE_RANGE.max - 24, m + 12));
        return;
      }
      if (key === "arrowdown") {
        keyboardOctave.current = Math.max(-2, keyboardOctave.current - 1);
        return;
      }
      if (key === "arrowup") {
        keyboardOctave.current = Math.min(2, keyboardOctave.current + 1);
        return;
      }
      if (key === " ") {
        e.preventDefault();
        if (!sustain) {
          setSustain(true);
          void ensurePiano().then((p) => p.setSustain(true));
        }
        return;
      }
      if (e.repeat) return;

      const offset = KEY_MAP[key];
      if (offset === undefined) return;
      e.preventDefault();
      const midi = 60 + keyboardOctave.current * 12 + offset;
      if (pressedKeys.current.has(key)) return;
      pressedKeys.current.set(key, midi);
      handleNoteOn(midi, velocity);
    };

    const up = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (key === " ") {
        setSustain(false);
        pianoRef.current?.setSustain(false);
        return;
      }
      const midi = pressedKeys.current.get(key);
      if (midi !== undefined) {
        pressedKeys.current.delete(key);
        handleNoteOff(midi);
      }
    };

    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, [computerKeys, handleNoteOn, handleNoteOff, ensurePiano, sustain, velocity]);

  const toggleSustain = () => {
    const next = !sustain;
    setSustain(next);
    void ensurePiano().then((p) => p.setSustain(next));
  };

  const shiftOctave = (dir: -1 | 1) => {
    setLowMidi((m) =>
      Math.min(SAMPLE_RANGE.max - 24, Math.max(SAMPLE_RANGE.min, m + dir * 12))
    );
  };

  const loadPct = Math.min(100, (loadedMb / 7.6) * 100);

  // The keyboard narrows its range on small screens; the readout must say what is actually
  // on screen rather than what was configured.
  const [shownRange, setShownRange] = React.useState(
    `${noteName(lowMidi, preferFlats)}–${noteName(highMidi, preferFlats)}`
  );
  React.useEffect(() => {
    const el = document.querySelector('[aria-label="Piano keyboard"]') as HTMLElement | null;
    if (!el) return;
    const read = () => {
      const [lo, hi] = (el.dataset.range ?? "").split("-").map(Number);
      if (Number.isFinite(lo) && Number.isFinite(hi)) {
        setShownRange(`${noteName(lo, preferFlats)}–${noteName(hi, preferFlats)}`);
      }
    };
    read();
    const observer = new MutationObserver(read);
    observer.observe(el, { attributes: true, attributeFilter: ["data-range"] });
    return () => observer.disconnect();
  }, [lowMidi, highMidi, preferFlats]);

  return (
    <InstrumentRoom>
      <div className="px-4 pb-4 pt-4 sm:px-6 sm:pb-6">
        {/* ---------------------------------------------------- header row */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-baseline gap-2.5">
              <h2 className="text-[15px] font-semibold tracking-tight text-paper">
                Grand Piano
              </h2>
              <span className="text-2xs text-paper-faint">Yamaha C5 · Salamander III</span>
            </div>
            <p className="mt-0.5 text-2xs text-paper-faint">
              {loadState === "ready"
                ? `Sampled instrument ready · ${loadedMb.toFixed(1)} MB cached locally`
                : loadState === "loading"
                ? `Loading samples · ${loadedMb.toFixed(1)} MB`
                : "Click a key to start the instrument"}
            </p>
          </div>

          <div className="flex items-center gap-2">
            {chordLabel && (
              <div className="rounded-md border border-accent/40 bg-accent/[0.08] px-2.5 py-1">
                <span className="tabular text-sm font-semibold text-accent-bright">
                  {chordLabel}
                </span>
              </div>
            )}
            <div className="hidden items-center gap-1.5 rounded-md border border-line-soft bg-ink-950/70 px-2 py-1 sm:flex">
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: voices > 0 ? "#d8a657" : "#3a404b" }} />
              <span className="tabular text-2xs text-paper-muted">{voices} voices</span>
            </div>
            <button
              type="button"
              onClick={() => onFollowChange?.(!followChords)}
              data-active={followChords}
              className="toggle-pill"
              aria-pressed={followChords}
              title="Play each chord on the piano as the music moves through it"
            >
              Follow
            </button>
            <button
              type="button"
              onClick={() => setComputerKeys((v) => !v)}
              data-active={computerKeys}
              className="toggle-pill"
              title="Play with your computer keyboard (Z–M, Q–U). Space = sustain."
            >
              <kbd className="rounded border border-current/30 px-1 text-[9px]">Z</kbd>
              Keyboard
            </button>
          </div>
        </div>

        {/* ---------------------------------------------------- readouts */}
        <div className="mt-4 flex flex-wrap items-stretch gap-2">
          <Readout label="Chord" value={chordLabel ?? "—"} wide />
          <Readout label="Range" value={shownRange} />
          <Readout label="Sustain" value={sustain ? "On" : "Off"} />
          <Readout label="Velocity" value={velocity} />
        </div>

        {/* ---------------------------------------------------- keyboard */}
        <div className="mt-4">
          <PianoKeyboard
            lowMidi={lowMidi}
            highMidi={highMidi}
            chordNotes={chordNotes}
            rootNote={rootNote}
            bassNote={bassNote}
            rightHandNotes={rightHandNotes}
            leftHandNotes={leftHandNotes}
            highlightScale={scaleNotes}
            preferFlats={preferFlats}
            activeNotes={active}
            onNoteOn={handleNoteOn}
            onNoteOff={handleNoteOff}
          />
        </div>

        {/* ---------------------------------------------------- controls */}
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-[auto_1fr_1fr]">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => shiftOctave(-1)}
              className="btn-ghost h-8 w-8 !px-0"
              aria-label="Octave down"
            >
              −
            </button>
            <div className="min-w-[3.5rem] text-center">
              <div className="label-engraved text-[9px]">Octave</div>
              <div className="tabular text-sm font-semibold text-paper">
                {noteName(lowMidi, preferFlats)}
              </div>
            </div>
            <button
              type="button"
              onClick={() => shiftOctave(1)}
              className="btn-ghost h-8 w-8 !px-0"
              aria-label="Octave up"
            >
              +
            </button>
            <button
              type="button"
              onClick={toggleSustain}
              data-active={sustain}
              className="toggle-pill ml-1 h-8 px-2.5"
              aria-pressed={sustain}
            >
              Pedal
            </button>
          </div>

          <Fader label="Volume" value={volume} onChange={setVolume} />
          <Fader label="Reverb" value={reverb} onChange={setReverb} />
        </div>

        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Fader
            label="Touch"
            value={velocity}
            min={20}
            max={127}
            step={1}
            format={(v) => `${v}`}
            onChange={setVelocity}
          />
          <div className="flex items-end justify-between gap-3">
            <div className="flex-1">
              <div className="flex items-baseline justify-between">
                <span className="label-engraved">Library</span>
                <span className="tabular text-2xs text-paper-muted">{loadPct.toFixed(0)}%</span>
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-ink-700">
                <div
                  className="h-full rounded-full bg-accent transition-[width] duration-500 ease-instrument"
                  style={{ width: `${loadPct}%` }}
                />
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                void ensurePiano().then((p) => p.preloadAll());
              }}
              className="btn-ghost h-8 shrink-0 text-2xs"
            >
              Load all
            </button>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-line-soft pt-3">
          <Hint keys={["Z", "M"]}>notes</Hint>
          <Hint keys={["Q", "U"]}>upper octave</Hint>
          <Hint keys={["Space"]}>sustain</Hint>
          <Hint keys={["←", "→"]}>octave</Hint>
          <span className="ml-auto text-[10px] text-paper-faint">
            Grand samples © Alexander Holm · CC BY 3.0
          </span>
        </div>
      </div>
    </InstrumentRoom>
  );
}

function Hint({ keys, children }: { keys: string[]; children: React.ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 text-[10px] text-paper-faint">
      {keys.map((k) => (
        <kbd
          key={k}
          className="rounded border border-line bg-ink-850 px-1.5 py-0.5 text-[9px] font-medium text-paper-muted"
        >
          {k}
        </kbd>
      ))}
      {children}
    </span>
  );
}

function noteName(midi: number, flats: boolean): string {
  const sharp = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const flat = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
  return `${(flats ? flat : sharp)[midi % 12]}${Math.floor(midi / 12) - 1}`;
}

export default PianoStudio;
