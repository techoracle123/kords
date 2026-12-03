import { describe, expect, it } from "vitest";
import { analyze } from "../src/lib/analysis";
import { onsetEnvelope } from "../src/lib/analysis/tempo";

const SR = 22050;
const HZ: Record<string, number> = {
  C3: 130.81, F3: 174.61, G3: 196.0, A3: 220.0, B3: 246.94,
  C4: 261.63, D4: 293.66, E4: 329.63, F4: 349.23, G4: 392.0, A4: 440.0,
};

/**
 * Voice a chord the way an instrument actually sounds: a strong fundamental with
 * harmonics decaying in amplitude. Using pure sines here was what initially made the
 * detector's own leakage dominate the chroma.
 */
function voice(freqs: number[], length: number): Float32Array {
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const t = i / SR;
    let v = 0;
    for (const f of freqs) {
      for (let h = 1; h <= 6; h++) v += (0.5 / h) * Math.sin(2 * Math.PI * f * h * t);
    }
    out[i] = v / freqs.length;
  }
  return out;
}

interface SynthOptions {
  chords: string[][];
  bpm: number;
  secondsPerChord: number;
  seconds: number;
}

function synth(opts: SynthOptions) {
  const n = Math.floor(SR * opts.seconds);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  const beat = 60 / opts.bpm;

  for (let c = 0; c * opts.secondsPerChord < opts.seconds; c++) {
    const chord = opts.chords[c % opts.chords.length].map((n) => HZ[n]);
    const from = Math.floor(c * opts.secondsPerChord * SR);
    const to = Math.min(n, Math.floor((c + 1) * opts.secondsPerChord * SR));
    const v = voice(chord, to - from);
    left.set(v.subarray(0, to - from), from);
  }
  right.set(left);

  // Percussive layer: broadband noise burst per beat, spatially separate from the harmony.
  for (let b = 0; b * beat < opts.seconds; b++) {
    const start = Math.floor(b * beat * SR);
    for (let k = 0; k < 220; k++) {
      const i = start + k;
      if (i >= n) break;
      const decay = Math.exp(-k / 45);
      let noise = 0;
      // deterministic pseudo-noise so the test never flakes
      let seed = (i * 1103515245 + 12345) & 0x7fffffff;
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      noise = (seed / 0x7fffffff) * 2 - 1;
      left[i] += noise * decay * 0.12;
      right[i] += noise * decay * 0.12;
    }
  }
  return { left, right };
}

describe("key detection", () => {
  const cases: { name: string; chords: string[][]; root: string; scale: "major" | "minor" }[] = [
    { name: "C major", chords: [["C4", "E4", "G4"]], root: "C", scale: "major" },
    { name: "A minor", chords: [["A3", "C4", "E4"]], root: "A", scale: "minor" },
    { name: "F major", chords: [["F3", "A3", "C4"]], root: "F", scale: "major" },
    {
      name: "G major (triad in a progression)",
      chords: [["G3", "B3", "D4"], ["C4", "E4", "G4"], ["D4", "F#4", "A4"]],
      root: "G",
      scale: "major",
    },
    {
      name: "C-G-Am-F (I-V-vi-IV)",
      chords: [
        ["C4", "E4", "G4"],
        ["G3", "B3", "D4"],
        ["A3", "C4", "E4"],
        ["F3", "A3", "C4"],
      ],
      root: "C",
      scale: "major",
    },
  ];

  for (const testCase of cases) {
    it(`identifies ${testCase.name}`, () => {
      const { left, right } = synth({
        chords: testCase.chords,
        bpm: 110,
        secondsPerChord: 2,
        seconds: 16,
      });
      const result = analyze({ sampleRate: SR, left, right });
      expect(result.key.root).toBe(testCase.root);
      expect(result.key.scale).toBe(testCase.scale);
    });
  }

  it("reports honest confidence and alternatives", () => {
    const { left, right } = synth({ chords: [["C4", "E4", "G4"]], bpm: 100, secondsPerChord: 4, seconds: 8 });
    const r = analyze({ sampleRate: SR, left, right });
    expect(r.key.confidence).toBeGreaterThan(0.35);
    expect(r.key.confidence).toBeLessThanOrEqual(0.99);
    expect(r.key.alternatives).toHaveLength(3);
    expect(r.key.camelot).toMatch(/^\d{1,2}[AB]$/);
  });
});

describe("tempo detection", () => {
  for (const bpm of [90, 120, 140]) {
    it(`recovers ${bpm} BPM within 2`, () => {
      const { left, right } = synth({
        chords: [["C4", "E4", "G4"], ["F3", "A3", "C4"]],
        bpm,
        secondsPerChord: 2,
        seconds: 12,
      });
      const r = analyze({ sampleRate: SR, left, right });
      expect(Math.abs(r.bpm - bpm)).toBeLessThanOrEqual(2);
    });
  }

  it("produces a beat grid covering the track", () => {
    const { left, right } = synth({ chords: [["C4", "E4", "G4"]], bpm: 128, secondsPerChord: 4, seconds: 10 });
    const r = analyze({ sampleRate: SR, left, right });
    expect(r.beats.length).toBeGreaterThan(10);
    expect(r.beats[0]).toBeLessThan(1);
    expect(r.beats[r.beats.length - 1]).toBeGreaterThan(8);
  });
});

describe("chord detection", () => {
  it("finds the chords of a I-V-vi-IV loop", () => {
    const { left, right } = synth({
      chords: [
        ["C4", "E4", "G4"],
        ["G3", "B3", "D4"],
        ["A3", "C4", "E4"],
        ["F3", "A3", "C4"],
      ],
      bpm: 120,
      secondsPerChord: 2,
      seconds: 24,
    });
    const r = analyze({ sampleRate: SR, left, right });
    const labels = new Set(r.chords.map((c) => c.label));
    expect(labels.has("C")).toBe(true);
    expect(labels.has("G")).toBe(true);
    expect(labels.has("Am")).toBe(true);
    expect(labels.has("F")).toBe(true);
  });

  it("produces contiguous segments that cover the whole track", () => {
    const { left, right } = synth({ chords: [["C4", "E4", "G4"]], bpm: 110, secondsPerChord: 4, seconds: 12 });
    const r = analyze({ sampleRate: SR, left, right });
    expect(r.chords[0].start).toBe(0);
    for (let i = 1; i < r.chords.length; i++) {
      expect(r.chords[i].start).toBeCloseTo(r.chords[i - 1].end, 5);
    }
    expect(r.chords[r.chords.length - 1].end).toBeCloseTo(12, 1);
  });

  it("gives every chord playable piano voicings", () => {
    const { left, right } = synth({ chords: [["C4", "E4", "G4"], ["F3", "A3", "C4"]], bpm: 120, secondsPerChord: 2, seconds: 8 });
    const r = analyze({ sampleRate: SR, left, right });
    for (const chord of r.chords) {
      expect(chord.midiNotes.length).toBeGreaterThanOrEqual(3);
      for (const midi of chord.midiNotes) {
        expect(midi).toBeGreaterThanOrEqual(48);
        expect(midi).toBeLessThanOrEqual(84);
      }
    }
  });
});

describe("onset envelope", () => {
  it("normalises to 0..1", () => {
    const { left } = synth({ chords: [["C4", "E4", "G4"]], bpm: 120, secondsPerChord: 2, seconds: 6 });
    const env = onsetEnvelope(left, SR);
    expect(Math.max(...env)).toBeLessThanOrEqual(1.0001);
    expect(Math.max(...env)).toBeGreaterThan(0);
  });
});
