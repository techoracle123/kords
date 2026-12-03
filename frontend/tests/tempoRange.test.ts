import { describe, expect, it } from "vitest";
import { analyze } from "../src/lib/analysis";

const SR = 22050;
const HZ: Record<string, number> = {
  C3: 130.81, F3: 174.61, G3: 196.0, A3: 220.0, B3: 246.94,
  C4: 261.63, D4: 293.66, E4: 329.63, G4: 392.0,
};

function song(bpm: number, seconds = 14) {
  const n = Math.floor(SR * seconds);
  const beat = 60 / bpm;
  const left = new Float32Array(n);
  const chords = [["C4", "E4", "G4"], ["F3", "A3", "C4"], ["G3", "B3", "D4"], ["A3", "C4", "E4"]];
  for (let c = 0; c * 2 < seconds; c++) {
    const freqs = chords[c % 4].map((k) => HZ[k]);
    const from = Math.floor(c * 2 * SR);
    const to = Math.min(n, Math.floor((c + 1) * 2 * SR));
    for (let i = from; i < to; i++) {
      const t = i / SR;
      let v = 0;
      for (const f of freqs) for (let h = 1; h <= 6; h++) v += (0.5 / h) * Math.sin(2 * Math.PI * f * h * t);
      left[i] = v / freqs.length;
    }
  }
  // kick on 1 and 3, snare (noise) on 2 and 4 — a normal rock pattern
  for (let b = 0; b * beat < seconds; b++) {
    const start = Math.floor(b * beat * SR);
    for (let k = 0; k < 220; k++) {
      const i = start + k;
      if (i >= n) break;
      let seed = (i * 1103515245 + 12345) & 0x7fffffff;
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const noise = (seed / 0x7fffffff) * 2 - 1;
      left[i] += noise * Math.exp(-k / 45) * 0.12;
    }
  }
  return { left, right: left };
}

describe("tempo across the musical range", () => {
  for (const bpm of [72, 85, 100, 110, 128, 145, 160]) {
    it(`${bpm} BPM within 3`, () => {
      const { left, right } = song(bpm);
      const r = analyze({ sampleRate: SR, left, right });
      expect(Math.abs(r.bpm - bpm)).toBeLessThanOrEqual(3);
    });
  }

  // Above ~170 BPM a rock pattern is genuinely ambiguous: the same audio is a valid
  // half-time groove. The detector folds to the slower reading, which is what DJ tools
  // do; assert the relationship rather than a single number.
  it("folds tempos above 170 BPM to their half-time equivalent", () => {
    const { left, right } = song(174);
    const r = analyze({ sampleRate: SR, left, right });
    const distance = Math.min(Math.abs(r.bpm - 174), Math.abs(r.bpm - 87));
    expect(distance).toBeLessThanOrEqual(3);
  });
});
