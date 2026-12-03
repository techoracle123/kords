"use client";

import React from "react";
import { lyricAt, type LoopRegion } from "@/lib/practice";
import { parseLyrics, lyricsToLrc, type LyricLine } from "@/lib/lyrics";

export type { LyricLine };
export { parseLyrics, lyricsToLrc };

/**
 * LyricsPanel — lyrics you supply, time-aligned by the app.
 *
 * Deliberately not a transcriber. There is no server and no speech model in this bundle,
 * and inventing words over someone's song would be worse than useless. What this does is
 * take lyrics the user already has — an LRC file with timestamps, or plain text — and put
 * the right line on screen at the right moment against the measured tempo, with the
 * current line large enough to read while playing.
 *
 * Marked "experimental" in the interface because bar alignment is an approximation: it is
 * exact for LRC and one line per bar for pasted text.
 */

export interface LyricsPanelProps {
  bpm: number;
  beatsPerBar: number;
  duration: number;
  /** Playhead in buffer seconds; null when nothing is playing. */
  position: number | null;
  loop: LoopRegion | null;
  lyrics: LyricLine[];
  /** Raw text as typed or loaded, so it can be edited back. */
  raw: string;
  source: "none" | "lrc" | "text";
  onChange: (next: { lines: LyricLine[]; raw: string; source: "none" | "lrc" | "text" }) => void;
}

export function LyricsPanel({
  bpm,
  beatsPerBar,
  duration,
  position,
  loop,
  lyrics,
  raw,
  source,
  onChange,
}: LyricsPanelProps) {
  const [editing, setEditing] = React.useState(false);
  const [draft, setDraft] = React.useState(raw);
  const activeRef = React.useRef<HTMLLIElement | null>(null);

  React.useEffect(() => {
    if (!editing) setDraft(raw);
  }, [raw, editing]);

  const index = position === null ? -1 : lyricAt(lyrics, position);
  // Follow the singing without yanking the page around while editing.
  React.useEffect(() => {
    if (index < 0 || editing) return;
    activeRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [index, editing]);

  const apply = () => {
    const parsed = parseLyrics(draft, bpm, beatsPerBar, duration);
    onChange({ ...parsed, raw: draft });
    setEditing(false);
  };

  const importFile = async (file: File) => {
    const text = await file.text();
    setDraft(text);
    onChange({ ...parseLyrics(text, bpm, beatsPerBar, duration), raw: text });
    setEditing(false);
  };

  return (
    <section aria-label="Lyrics" className="panel p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <span className="label-engraved">Lyrics</span>
            <span className="rounded px-1.5 py-0.5 text-[9px] uppercase tracking-[0.14em] text-paper-faint ring-1 ring-inset ring-line-soft">
              experimental
            </span>
          </div>
          <p className="mt-1 text-2xs text-paper-faint">
            {source === "none"
              ? "Paste lyrics or load an .lrc file. Nothing is transcribed or uploaded."
              : source === "lrc"
                ? "Timed from the file's own timestamps."
                : `One line per bar at ${bpm} BPM. Paste an .lrc for exact timing.`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label className="btn-ghost cursor-pointer text-2xs">
            Load .lrc
            <input
              type="file"
              accept=".lrc,.txt,text/plain"
              className="hidden"
              onChange={(e) => e.target.files?.[0] && void importFile(e.target.files[0])}
            />
          </label>
          <button type="button" onClick={() => setEditing((v) => !v)} className="btn-ghost text-2xs">
            {editing ? "Cancel" : source === "none" ? "Add lyrics" : "Edit"}
          </button>
          {lyrics.length > 0 && (
            <button
              type="button"
              className="btn-ghost text-2xs"
              onClick={() => {
                const blob = new Blob([lyricsToLrc(lyrics, "Soundbirdy")], { type: "text/plain" });
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = "lyrics.lrc";
                a.click();
                URL.revokeObjectURL(url);
              }}
            >
              Export .lrc
            </button>
          )}
        </div>
      </div>

      {editing ? (
        <div className="mt-3">
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={8}
            spellCheck={false}
            placeholder={"One line per bar, or paste LRC:\n[00:04.20]First line\n[00:06.45]Second line"}
            className="w-full resize-y rounded-md border border-line bg-ink-950/70 px-3 py-2 font-mono text-xs leading-relaxed text-paper outline-none placeholder:text-paper-faint/60 focus:border-accent/50"
          />
          <div className="mt-2 flex items-center gap-2">
            <button type="button" onClick={apply} className="btn-primary text-2xs">
              Align
            </button>
            <button
              type="button"
              onClick={() => {
                setDraft("");
                onChange({ lines: [], raw: "", source: "none" });
                setEditing(false);
              }}
              className="btn-ghost text-2xs"
            >
              Clear
            </button>
          </div>
        </div>
      ) : lyrics.length > 0 ? (
        <ol className="mt-3 max-h-64 space-y-px overflow-y-auto pr-1">
          {lyrics.map((line, i) => {
            const active = i === index;
            const inLoop = loop ? line.start < loop.end && line.end > loop.start : false;
            return (
              <li
                key={`${line.start}-${i}`}
                ref={active ? activeRef : null}
                className={`rounded px-2 py-1.5 transition-colors ${
                  active ? "bg-accent/12" : ""
                } ${loop && !inLoop ? "opacity-45" : ""}`}
              >
                <div className="flex items-baseline gap-2.5">
                  <span className="tabular text-[10px] text-paper-faint">
                    {String(Math.floor(line.start / 60)).padStart(2, "0")}:
                    {(line.start % 60).toFixed(1).padStart(4, "0")}
                  </span>
                  <span
                    className={`text-sm leading-snug ${
                      active ? "font-medium text-accent-bright" : "text-paper-muted"
                    }`}
                  >
                    {line.text}
                  </span>
                </div>
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="mt-3 text-2xs text-paper-faint">
          No lyrics yet. They stay on this device with the project.
        </p>
      )}
    </section>
  );
}

export default LyricsPanel;
