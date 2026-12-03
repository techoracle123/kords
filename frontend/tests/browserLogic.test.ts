/**
 * Soundbirdy V1 — browser-logic regression tests.
 *
 * Exercises the REAL `src/lib/indexedDb.ts` and `src/lib/musicTheory.ts` modules
 * outside a browser, using `fake-indexeddb` for the IndexedDB layer.
 *
 * Run:  cd frontend && npm run test:logic
 */
import "fake-indexeddb/auto";
import { describe, it, expect, beforeAll } from "vitest";

// --- Minimal browser shims for the module's DOM/navigator touchpoints. ---
const g = globalThis as any;
g.window = g;
if (!g.navigator) {
  Object.defineProperty(g, "navigator", { value: {}, configurable: true, writable: true });
}

let lastExported = "";
g.document = {
  createElement: () => ({ href: "", download: "", click() {}, remove() {} }),
  body: { appendChild() {} },
};
g.URL.createObjectURL = (b: Blob) => {
  void b.text().then((t) => (lastExported = t));
  return "blob:mock";
};
g.URL.revokeObjectURL = () => {};

import {
  createDefaultPracticeSettings,
  listLocalProjects,
  getLocalProject,
  saveLocalProject,
  renameLocalProject,
  deleteLocalProject,
  cacheProjectAudioBlobs,
  getCachedAudioBlobs,
  clearCachedAudioBlobs,
  exportProjectToJsonFile,
  importProjectFromJsonFile,
} from "../src/lib/indexedDb";
import {
  transposeKeyAnalysis,
  transposeChordSegment,
  camelotFor,
  parseLrcOrPlainText,
  formatLyricsAsLrc,
  formatLyricsAsSrt,
  generateClientMidiBlob,
  formatSeconds,
  noteNameToPc,
} from "../src/lib/musicTheory";

const baseKey = {
  root: "C",
  scale: "major" as const,
  name: "C major",
  relative_key: "A minor",
  camelot: "8B",
  confidence: 0.9,
  tuning_cents: 0,
};

const baseChord = {
  index: 0,
  start: 0,
  end: 2,
  symbol: "Am7",
  simple_symbol: "Am",
  root: "A",
  quality: "m7",
  bass: "A",
  roman: "vi7",
  function: "tonic" as const,
  midi_notes: [57, 60, 64, 67],
  note_names: ["A", "C", "E", "G"],
  intervals: ["1P", "3m", "5P", "7m"],
  confidence: 0.8,
};

function makeProject() {
  return {
    id: "proj_test_1",
    name: "Test Riff",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    hasCachedAudio: false,
    practice: createDefaultPracticeSettings(16),
    analysis: {
      job_id: "job_x",
      title: "Test Riff",
      original_filename: "test.wav",
      duration_seconds: 16,
      sample_rate: 44100,
      channels: 2,
      expires_at: 0,
      retention_seconds: 3600,
      key: baseKey,
      tempo: { bpm: 120, confidence: 0.9, time_signature: "4/4", beats: [0, 0.5], downbeats: [0] },
      chords: [
        { ...baseChord, symbol: "C", root: "C", quality: "maj", bass: "C", midi_notes: [48, 52, 55] },
        { ...baseChord, index: 1, symbol: "G", root: "G", quality: "maj", bass: "G", midi_notes: [43, 47, 50] },
      ],
      lyrics: { available: true, source: "lrc", lines: [{ index: 0, start: 0, end: 2, text: "hello", words: [] }] },
      stems: {},
    },
  } as any;
}

describe("IndexedDB local project lifecycle", () => {
  beforeAll(async () => {
    // Clean slate: the fake DB starts empty in this process.
    for (const p of await listLocalProjects()) {
      await deleteLocalProject(p.id);
    }
  });

  it("saves, reopens, and keeps chords / key / BPM / lyrics", async () => {
    expect(await listLocalProjects()).toHaveLength(0);

    await saveLocalProject(makeProject());
    expect(await listLocalProjects()).toHaveLength(1);

    const reopened = await getLocalProject("proj_test_1");
    expect(reopened).not.toBeNull();
    expect(reopened!.analysis.chords).toHaveLength(2);
    expect(reopened!.analysis.key.name).toBe("C major");
    expect(reopened!.analysis.tempo.bpm).toBe(120);
    expect(reopened!.analysis.lyrics.lines[0].text).toBe("hello");
  });

  it("renames and syncs the analysis title", async () => {
    const renamed = await renameLocalProject("proj_test_1", "  Renamed Take 2 ");
    expect(renamed!.name).toBe("Renamed Take 2");
    expect(renamed!.analysis.title).toBe("Renamed Take 2");
    expect((await getLocalProject("proj_test_1"))!.name).toBe("Renamed Take 2");
  });

  it("caches and clears offline stem audio", async () => {
    const blobs = { vocals: new Blob([new Uint8Array(2048)], { type: "audio/wav" }) };
    expect(await cacheProjectAudioBlobs("proj_test_1", blobs as any)).toBe(true);

    const cached = await getCachedAudioBlobs("proj_test_1");
    expect(cached!.vocals!.size).toBe(2048);
    expect((await getLocalProject("proj_test_1"))!.hasCachedAudio).toBe(true);

    await clearCachedAudioBlobs("proj_test_1");
    expect(await getCachedAudioBlobs("proj_test_1")).toBeNull();
    expect((await getLocalProject("proj_test_1"))!.hasCachedAudio).toBe(false);
  });

  it("exports a portable JSON envelope and re-imports it", async () => {
    lastExported = "";
    exportProjectToJsonFile((await getLocalProject("proj_test_1"))!);
    await new Promise((r) => setTimeout(r, 80));

    expect(lastExported.length).toBeGreaterThan(100);
    const envelope = JSON.parse(lastExported);
    expect(envelope.schema).toBe("soundbirdy.project.v1");
    expect(envelope.project.hasCachedAudio).toBe(false);

    const file = new File(
      [JSON.stringify({ ...envelope, project: { ...envelope.project, id: "proj_imported" } })],
      "x.soundbirdy.json",
      { type: "application/json" }
    );
    const imported = await importProjectFromJsonFile(file);
    expect(imported.id).toBe("proj_imported");
    expect(imported.analysis.chords).toHaveLength(2);
    expect(await listLocalProjects()).toHaveLength(2);

    await expect(
      importProjectFromJsonFile(new File([JSON.stringify({ nope: 1 })], "bad.json"))
    ).rejects.toThrow(/Invalid Soundbirdy project/i);
  });

  it("deletes a project", async () => {
    await deleteLocalProject("proj_test_1");
    expect(await getLocalProject("proj_test_1")).toBeNull();
    expect(await listLocalProjects()).toHaveLength(1);
  });
});

describe("Key / chord transposition", () => {
  it("maps keys on the Camelot wheel correctly", () => {
    expect(camelotFor(0, "major")).toBe("8B"); // C major
    expect(camelotFor(9, "minor")).toBe("8A"); // A minor
    expect(camelotFor(7, "major")).toBe("9B"); // G major
    expect(camelotFor(2, "minor")).toBe("7A"); // D minor
  });

  it("transposes key name, relative key, and Camelot code together", () => {
    const up2 = transposeKeyAnalysis(baseKey, 2);
    expect(up2.key.name).toBe("D major");
    expect(up2.key.camelot).toBe("10B");
    expect(up2.key.relative_key).toBe("B minor");

    const down1 = transposeKeyAnalysis(baseKey, -1);
    expect(down1.key.root).toBe("B");
    expect(down1.key.scale).toBe("major");

    expect(transposeKeyAnalysis(baseKey, 12).key.root).toBe("C");
  });

  it("transposes chord symbols, slash basses, and voicings", () => {
    const up3 = transposeChordSegment(baseChord, 3, false);
    expect(up3.root).toBe("C");
    expect(up3.symbol).toBe("Cm7");
    expect(up3.midi_notes).toEqual([60, 63, 67, 70]);
    expect(up3.note_names).toEqual(["C4", "D#4", "G4", "A#4"]);

    const slash = transposeChordSegment({ ...baseChord, symbol: "C/E", bass: "E", midi_notes: [52, 60, 64, 67] }, 2, false);
    expect(slash.bass).toBe("F#");
    expect(slash.symbol).toBe("Bm7/F#");

    expect(noteNameToPc("Bb")).toBe(10);
    expect(noteNameToPc("F#")).toBe(6);
  });

  it("prefers flats when the transposed key calls for them", () => {
    const toF = transposeKeyAnalysis(baseKey, 5);
    expect(toF.key.name).toBe("F major");
    expect(toF.preferFlats).toBe(true);
    expect(transposeChordSegment(baseChord, 3, true).note_names[1]).toBe("Eb4");
  });
});

describe("Lyrics import / export", () => {
  const lrc = "[ti:Demo]\n[00:01.50]Hello world\n[00:05.25]Second line\n[00:09.00]Third line";

  it("parses timestamped LRC and plain text", () => {
    const lines = parseLrcOrPlainText(lrc, 12);
    expect(lines).toHaveLength(3);
    expect(lines[0].start).toBeCloseTo(1.5, 3);
    expect(lines[0].text).toBe("Hello world");
    expect(lines[0].end).toBeGreaterThanOrEqual(lines[0].start);

    expect(parseLrcOrPlainText("just some words\nanother line", 10)).toHaveLength(2);
  });

  it("round-trips to LRC and SRT", () => {
    const lyrics = { available: true, source: "lrc" as const, lines: parseLrcOrPlainText(lrc, 12) };
    expect(formatLyricsAsLrc(lyrics as any, "Demo")).toContain("Hello world");
    const srt = formatLyricsAsSrt(lyrics as any);
    expect(srt.startsWith("1\n00:00:01,500 --> ")).toBe(true);
    expect(srt).toContain("Hello world");
  });
});

describe("Client-side MIDI export", () => {
  it("writes a titled SMF with one note-on per chord tone", async () => {
    const chords = [
      { ...baseChord, symbol: "C", midi_notes: [48, 52, 55] },
      { ...baseChord, index: 1, start: 2, end: 4, symbol: "F", midi_notes: [53, 57, 60] },
      { ...baseChord, index: 2, start: 4, end: 6, symbol: "G7", midi_notes: [55, 59, 62, 65] },
    ];
    const buf = new Uint8Array(await generateClientMidiBlob(chords as any, 120).arrayBuffer());
    const ascii = (o: number, n: number) => String.fromCharCode(...buf.slice(o, o + n));

    expect(ascii(0, 4)).toBe("MThd");
    expect(ascii(14, 4)).toBe("MTrk");
    expect((buf[10] << 8) | buf[11]).toBe(1); // one track
    expect((buf[12] << 8) | buf[13]).toBe(480); // 480 ticks/quarter

    let noteOns = 0;
    for (let i = 0; i < buf.length - 2; i++) {
      if ((buf[i] & 0xf0) === 0x90 && buf[i + 2] > 0) noteOns++;
    }
    expect(noteOns).toBe(10); // 3 + 3 + 4 chord tones
  });
});

describe("Time formatting", () => {
  it("formats mm:ss", () => {
    expect(formatSeconds(65.4)).toBe("01:05");
    expect(formatSeconds(0)).toBe("00:00");
  });
});
