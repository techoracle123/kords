import { describe, expect, it } from "vitest";
import { buildMidiFile } from "../src/lib/export/midi";
import { createBackup, readBackup, BACKUP_MAGIC, safeFilename } from "../src/lib/export/backup";

const bytes = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());
const text = (b: Uint8Array, o: number, n: number) =>
  String.fromCharCode(...b.subarray(o, o + n));

describe("MIDI export", () => {
  const chords = [
    { start: 0, end: 2, notes: [60, 64, 67] },
    { start: 2, end: 4, notes: [53, 57, 60] },
  ];

  it("writes a valid format-0 MIDI file", async () => {
    const b = await bytes(buildMidiFile({ bpm: 120, chords, duration: 4 }));
    expect(text(b, 0, 4)).toBe("MThd");
    const view = new DataView(b.buffer);
    expect(view.getUint32(4)).toBe(6); // header length
    expect(view.getUint16(8)).toBe(0); // format 0
    expect(view.getUint16(10)).toBe(1); // one track
    expect(view.getUint16(12)).toBe(480); // ticks per quarter
    expect(text(b, 14, 4)).toBe("MTrk");
    // Track length must match the remaining bytes exactly.
    expect(view.getUint32(18)).toBe(b.length - 22);
    // End of track marker present.
    expect(b[b.length - 3]).toBe(0xff);
    expect(b[b.length - 2]).toBe(0x2f);
  });

  it("encodes tempo as microseconds per quarter note", async () => {
    const b = await bytes(buildMidiFile({ bpm: 120, chords, duration: 4 }));
    // Meta event follows the track header: delta 0, FF 51 03, then 3 bytes.
    let i = 22;
    expect(b[i]).toBe(0x00);
    expect(b[i + 1]).toBe(0xff);
    expect(b[i + 2]).toBe(0x51);
    expect(b[i + 3]).toBe(0x03);
    const micros = (b[i + 4] << 16) | (b[i + 5] << 8) | b[i + 6];
    expect(micros).toBe(500000); // 120 BPM
  });

  it("contains one note-on and one note-off per chord tone", async () => {
    // Parse the track properly instead of scanning bytes: tempo and delta values can
    // contain 0x9n/0x8n at arbitrary positions, which a naive scan miscounts.
    const b = await bytes(buildMidiFile({ bpm: 120, chords, duration: 4 }));
    const trackStart = 22;
    let i = trackStart;
    const events: { type: number; note?: number }[] = [];
    const readVar = () => {
      let value = 0;
      for (;;) {
        const byte = b[i++];
        value = (value << 7) | (byte & 0x7f);
        if (!(byte & 0x80)) return value;
      }
    };
    while (i < b.length) {
      readVar(); // delta
      const status = b[i];
      if (status === 0xff) {
        i += 1;
        const metaType = b[i++];
        const len = readVar();
        i += len;
        if (metaType === 0x2f) break;
        continue;
      }
      if ((status & 0xf0) === 0x90 || (status & 0xf0) === 0x80) {
        events.push({ type: status & 0xf0, note: b[i + 1] });
        i += 3; // status + note + velocity
        continue;
      }
      // Anything else would be a running-status or unsupported event: fail loudly.
      throw new Error(`unexpected MIDI status 0x${status.toString(16)} at ${i}`);
    }
    expect(events.filter((e) => e.type === 0x90)).toHaveLength(6);
    expect(events.filter((e) => e.type === 0x80)).toHaveLength(6);
    expect(events.filter((e) => e.type === 0x90).map((e) => e.note)).toEqual([
      60, 64, 67, 53, 57, 60,
    ]);
  });

  it("clamps out-of-range notes instead of wrapping", async () => {
    const b = await bytes(
      buildMidiFile({ bpm: 100, chords: [{ start: 0, end: 1, notes: [-5, 200] }], duration: 1 })
    );
    const found: number[] = [];
    for (let i = 0; i < b.length - 2; i++) {
      if ((b[i] & 0xf0) === 0x90) found.push(b[i + 1]);
    }
    expect(found).toEqual([0, 127]);
  });
});

describe("project backup", () => {
  const audio = {
    sampleRate: 44100,
    left: new Float32Array([0, 0.5, -0.5, 0.25]),
    right: new Float32Array([0, -0.5, 0.5, -0.25]),
  };

  it("round-trips audio exactly", async () => {
    const blob = createBackup({ name: "Test", audio, analysis: null, stems: null });
    const restored = await readBackup(blob);
    expect(restored.name).toBe("Test");
    expect(Array.from(restored.audio.left)).toEqual(Array.from(audio.left));
    expect(Array.from(restored.audio.right)).toEqual(Array.from(audio.right));
    expect(restored.audio.sampleRate).toBe(44100);
  });

  it("round-trips stems", async () => {
    const blob = createBackup({
      name: "With stems",
      audio,
      analysis: null,
      stems: { vocals: { left: new Float32Array([0.1]), right: new Float32Array([0.2]) } },
    });
    const restored = await readBackup(blob);
    expect(restored.stems?.vocals.left[0]).toBeCloseTo(0.1, 6);
    expect(restored.stems?.vocals.right[0]).toBeCloseTo(0.2, 6);
  });

  it("rejects a file that is not a backup, with a clear message", async () => {
    const blob = new Blob(['{"hello":1}']);
    await expect(readBackup(blob)).rejects.toThrow(/not a Soundbirdy project backup/);
  });

  it("rejects invalid JSON", async () => {
    await expect(readBackup(new Blob(["not json"]))).rejects.toThrow(/not valid JSON/);
  });

  it("refuses a backup from a newer version", async () => {
    const payload = JSON.stringify({ magic: BACKUP_MAGIC, version: 99, audio: {} });
    await expect(readBackup(new Blob([payload]))).rejects.toThrow(/newer version/);
  });

  it("detects mismatched channel lengths", async () => {
    const blob = createBackup({ name: "x", audio, analysis: null, stems: null });
    const json = JSON.parse(await blob.text());
    const bytes = new Uint8Array(new Float32Array([0, 0]).buffer);
    json.audio.left = btoa(String.fromCharCode(...bytes));
    await expect(readBackup(new Blob([JSON.stringify(json)]))).rejects.toThrow(/corrupt/);
  });

  it("sanitises filenames", () => {
    expect(safeFilename("My Song / Take #2")).toBe("My-Song-Take-2");
    expect(safeFilename("   ")).toBe("soundbirdy-project");
    expect(safeFilename("../../etc/passwd")).toBe("etc-passwd");
  });
});
