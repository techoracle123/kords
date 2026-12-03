import { ChordSegment, KeyAnalysis, LyricLine, LyricsAnalysis } from "./types";

const SHARP_NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const FLAT_NOTES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];

const NOTE_TO_PC: Record<string, number> = {
  C: 0,
  "B#": 0,
  "C#": 1,
  Db: 1,
  D: 2,
  "D#": 3,
  Eb: 3,
  E: 4,
  Fb: 4,
  F: 5,
  "E#": 5,
  "F#": 6,
  Gb: 6,
  G: 7,
  "G#": 8,
  Ab: 8,
  A: 9,
  "A#": 10,
  Bb: 10,
  B: 11,
  Cb: 11,
};

const FLAT_MAJOR_PCS = new Set([5, 10, 3, 8, 1, 6]);
const FLAT_MINOR_PCS = new Set([2, 7, 0, 5, 10, 3]);

// Camelot wheel indexed by pitch class (C, C#, D, D#, ... B).
const CAMELOT_MAJOR = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1];
const CAMELOT_MINOR = [5, 12, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10];

export function camelotFor(tonicPc: number, scale: "major" | "minor"): string {
  const pc = ((tonicPc % 12) + 12) % 12;
  return scale === "major" ? `${CAMELOT_MAJOR[pc]}B` : `${CAMELOT_MINOR[pc]}A`;
}

export function noteNameToPc(name: string): number {
  return NOTE_TO_PC[name] ?? 0;
}

export function pcToNoteName(pc: number, preferFlats: boolean): string {
  const norm = ((pc % 12) + 12) % 12;
  return preferFlats ? FLAT_NOTES[norm] : SHARP_NOTES[norm];
}

export function midiToNoteName(midi: number, preferFlats = false): string {
  const pc = ((midi % 12) + 12) % 12;
  const octave = Math.floor(midi / 12) - 1;
  return `${pcToNoteName(pc, preferFlats)}${octave}`;
}

export function transposeKeyAnalysis(key: KeyAnalysis, semitones: number): {
  key: KeyAnalysis;
  preferFlats: boolean;
} {
  const basePc = noteNameToPc(key.root);
  const nextPc = (((basePc + semitones) % 12) + 12) % 12;
  const preferFlats = key.scale === "major" ? FLAT_MAJOR_PCS.has(nextPc) : FLAT_MINOR_PCS.has(nextPc);

  if (semitones === 0) {
    return { key, preferFlats };
  }

  const root = pcToNoteName(nextPc, preferFlats);
  const relPc = key.scale === "major" ? (nextPc + 9) % 12 : (nextPc + 3) % 12;
  const relScale = key.scale === "major" ? "minor" : "major";

  return {
    preferFlats,
    key: {
      ...key,
      root,
      name: `${root} ${key.scale}`,
      relative_key: `${pcToNoteName(relPc, preferFlats)} ${relScale}`,
      camelot: camelotFor(nextPc, key.scale),
    },
  };
}

export function transposeChordSegment(
  chord: ChordSegment,
  semitones: number,
  preferFlats: boolean
): ChordSegment {
  if (semitones === 0) return chord;

  const rootPc = (((noteNameToPc(chord.root) + semitones) % 12) + 12) % 12;
  const bassPc = (((noteNameToPc(chord.bass) + semitones) % 12) + 12) % 12;
  const rootName = pcToNoteName(rootPc, preferFlats);
  const bassName = pcToNoteName(bassPc, preferFlats);
  const qSuffix = chord.quality === "maj" ? "" : chord.quality;
  const simpleSuffix =
    chord.quality === "m" || chord.quality === "m7"
      ? "m"
      : chord.quality === "dim" || chord.quality === "m7b5"
      ? "dim"
      : chord.quality === "aug" || chord.quality === "sus4" || chord.quality === "sus2"
      ? chord.quality
      : "";

  const baseSymbol = `${rootName}${qSuffix}`;
  const symbol = bassPc !== rootPc ? `${baseSymbol}/${bassName}` : baseSymbol;
  const simple_symbol = `${rootName}${simpleSuffix}`;
  const midi_notes = chord.midi_notes.map((n) => n + semitones);
  const note_names = midi_notes.map((n) => midiToNoteName(n, preferFlats));

  return {
    ...chord,
    symbol,
    simple_symbol,
    root: rootName,
    bass: bassName,
    midi_notes,
    note_names,
  };
}

export function formatSeconds(sec: number, includeTenths = false): string {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const mins = Math.floor(sec / 60);
  const rem = sec - mins * 60;
  if (includeTenths) {
    const whole = Math.floor(rem);
    const tenths = Math.floor((rem - whole) * 10);
    return `${String(mins).padStart(2, "0")}:${String(whole).padStart(2, "0")}.${tenths}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(Math.floor(rem)).padStart(2, "0")}`;
}

const LRC_REGEX = /^\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\](.*)$/;

export function parseLrcOrPlainText(raw: string, totalDuration: number): LyricLine[] {
  const rawLines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !/^\[(ti|ar|al|by|offset):/i.test(l));

  const timed: { start: number; text: string }[] = [];
  for (const line of rawLines) {
    const m = LRC_REGEX.exec(line);
    if (m) {
      const mins = parseInt(m[1], 10);
      const secs = parseInt(m[2], 10);
      const fracRaw = m[3] || "0";
      const frac = parseInt(fracRaw, 10) / (fracRaw.length === 3 ? 1000 : 100);
      const clean = m[4].replace(/\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]/g, "").trim();
      if (clean) timed.push({ start: mins * 60 + secs + frac, text: clean });
    }
  }

  if (timed.length > 0) {
    timed.sort((a, b) => a.start - b.start);
    return timed.map((item, idx) => ({
      index: idx,
      start: Number(item.start.toFixed(2)),
      end: Number(
        (idx + 1 < timed.length ? timed[idx + 1].start : Math.min(totalDuration, item.start + 4.5)).toFixed(2)
      ),
      text: item.text,
      words: [],
    }));
  }

  // Plain text: distribute evenly across track duration
  const span = Math.max(4, totalDuration);
  const step = span / Math.max(1, rawLines.length);
  return rawLines.map((text, idx) => ({
    index: idx,
    start: Number((idx * step).toFixed(2)),
    end: Number(Math.min(totalDuration, (idx + 1) * step).toFixed(2)),
    text,
    words: [],
  }));
}

export function formatLyricsAsLrc(lyrics: LyricsAnalysis, title: string): string {
  const out = [`[ti:${title}]`, "[by:Soundbirdy V1]"];
  for (const ln of lyrics.lines) {
    const mins = Math.floor(ln.start / 60);
    const secs = (ln.start - mins * 60).toFixed(2).padStart(5, "0");
    out.push(`[${String(mins).padStart(2, "0")}:${secs}]${ln.text}`);
  }
  return out.join("\n") + "\n";
}

export function formatLyricsAsSrt(lyrics: LyricsAnalysis): string {
  const toSrtTime = (s: number) => {
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = Math.floor(s % 60);
    const ms = Math.round((s - Math.floor(s)) * 1000);
    return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")},${String(
      ms
    ).padStart(3, "0")}`;
  };
  return lyrics.lines
    .map((ln, idx) => `${idx + 1}\n${toSrtTime(ln.start)} --> ${toSrtTime(ln.end)}\n${ln.text}\n`)
    .join("\n");
}

function writeVarLen(value: number): number[] {
  let buffer = value & 0x7f;
  const bytes: number[] = [];
  while ((value >>= 7) > 0) {
    buffer <<= 8;
    buffer |= (value & 0x7f) | 0x80;
  }
  while (true) {
    bytes.push(buffer & 0xff);
    if (buffer & 0x80) buffer >>= 8;
    else break;
  }
  return bytes;
}

/**
 * Pure client-side Standard MIDI File (.mid) generator so saved IndexedDB projects
 * can always export transposed chords even offline or after temp server cleanup.
 */
export function generateClientMidiBlob(chords: ChordSegment[], bpm: number): Blob {
  const ticksPerBeat = 480;
  const usPerBeat = Math.round(60_000_000 / Math.max(30, Math.min(260, bpm)));
  const secToTicks = (sec: number) => Math.max(0, Math.round((sec * 1_000_000 * ticksPerBeat) / usPerBeat));

  type RawEvent = { tick: number; order: number; data: number[] };
  const events: RawEvent[] = [
    {
      tick: 0,
      order: 0,
      data: [0xff, 0x51, 0x03, (usPerBeat >> 16) & 0xff, (usPerBeat >> 8) & 0xff, usPerBeat & 0xff],
    },
    { tick: 0, order: 1, data: [0xc0, 0x04] }, // Electric Piano
  ];

  for (const seg of chords) {
    const t0 = secToTicks(seg.start);
    const t1 = Math.max(t0 + 60, secToTicks(seg.end) - 10);
    for (const note of seg.midi_notes) {
      const clamped = Math.max(21, Math.min(108, note));
      events.push({ tick: t0, order: 2, data: [0x90, clamped, 84] });
      events.push({ tick: t1, order: 3, data: [0x80, clamped, 0] });
    }
  }

  events.sort((a, b) => a.tick - b.tick || a.order - b.order);
  const trackBytes: number[] = [];
  let prevTick = 0;
  for (const ev of events) {
    const delta = Math.max(0, ev.tick - prevTick);
    trackBytes.push(...writeVarLen(delta), ...ev.data);
    prevTick = ev.tick;
  }
  trackBytes.push(0x00, 0xff, 0x2f, 0x00); // End of track

  const len = trackBytes.length;
  const header = [
    0x4d, 0x54, 0x68, 0x64, // MThd
    0x00, 0x00, 0x00, 0x06,
    0x00, 0x00, // format 0
    0x00, 0x01, // 1 track
    (ticksPerBeat >> 8) & 0xff, ticksPerBeat & 0xff,
    0x4d, 0x54, 0x72, 0x6b, // MTrk
    (len >> 24) & 0xff, (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff,
  ];

  return new Blob([new Uint8Array([...header, ...trackBytes])], { type: "audio/midi" });
}
