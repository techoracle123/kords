/**
 * lyrics.ts — lyric timing, free of React and of the `@/` alias so it can be unit tested
 * directly. Nothing here transcribes audio: it places words the user already has.
 */

export interface LyricLine {
  start: number;
  end: number;
  text: string;
}

import { alignLyricsToBars } from "./practice";

/** Parse LRC timestamps; falls back to one line per bar for plain text. */
export function parseLyrics(
  raw: string,
  bpm: number,
  beatsPerBar: number,
  duration: number
): { lines: LyricLine[]; source: "none" | "lrc" | "text" } {
  const rows = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !/^\[(ti|ar|al|by|offset|re|ve):/i.test(l));
  if (rows.length === 0) return { lines: [], source: "none" };

  const timed: { start: number; text: string }[] = [];
  for (const row of rows) {
    // A line may carry several stamps — that is how repeated choruses are written:
    // [00:01.00][00:03.00]Same words. Every stamp is a real appearance of the line.
    const stamps = [...row.matchAll(/\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
    const text = row.replace(/\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g, "").trim();
    if (!text) continue;
    for (const m of stamps) {
      const frac = m[3] ? Number(m[3]) / (m[3].length === 3 ? 1000 : 100) : 0;
      timed.push({ start: Number(m[1]) * 60 + Number(m[2]) + frac, text });
    }
  }
  if (timed.length > 0) {
    timed.sort((a, b) => a.start - b.start);
    return {
      source: "lrc",
      lines: timed.map((row, i) => ({
        start: Number(row.start.toFixed(2)),
        end: Number(
          (i + 1 < timed.length ? timed[i + 1].start : Math.min(duration || row.start + 4.5, row.start + 6)).toFixed(2)
        ),
        text: row.text,
      })),
    };
  }
  return { lines: alignLyricsToBars(rows, bpm, beatsPerBar, duration), source: "text" };
}

export function lyricsToLrc(lines: LyricLine[], title: string): string {
  const stamp = (t: number) => {
    const m = Math.floor(t / 60);
    const s = t - m * 60;
    return `${String(m).padStart(2, "0")}:${s.toFixed(2).padStart(5, "0")}`;
  };
  return [`[ti:${title}]`, ...[...lines].sort((a, b) => a.start - b.start).map((l) => `[${stamp(l.start)}]${l.text}`)].join("\n") + "\n";
}
