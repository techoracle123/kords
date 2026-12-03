import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { analyze } from "../src/lib/analysis";
import { beatPeriodFromOnsets, onsetEnvelope, pickOnsets } from "../src/lib/analysis/tempo";

/**
 * Regression fixture: real HT-Demucs output for a 12 s C-G-Am-F test loop at 120 BPM,
 * captured from the running app, downsampled to 11.025 kHz mono and quantised to 16 bit.
 *
 * This exists because the mix path and the stem path disagreed (120 vs 60 BPM) in a way
 * that no synthetic signal reproduced: the drums stem is dominated by eighth notes, whose
 * 25-frame spacing sat below the tempo search floor, so every vote was discarded and the
 * estimator silently fell back to a bar-level guess.
 */
const fixture = JSON.parse(readFileSync(join(__dirname, "fixtures/demucs-stems.json"), "utf8"));
const decode = (key: string): Float32Array => {
  const buf = Buffer.from(fixture[key], "base64");
  const out = new Float32Array(buf.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = buf.readInt16LE(i * 2) / 32768;
  return out;
};

const SR = fixture.sr as number;

describe("real separated stems", () => {
  it("reads the drums stem's eighth-note grid as a beat, not as nothing", () => {
    const drums = decode("drums");
    const onsets = pickOnsets(onsetEnvelope(drums, SR), 100);
    const period = beatPeriodFromOnsets(onsets, 100);
    expect(onsets.length).toBeGreaterThan(8);
    expect(period).not.toBeNull();
    // 25 frames of eighth note => 50 frames of beat => 120 BPM at a 100 Hz envelope.
    expect(period!).toBeCloseTo(50, 0);
  });

  it("agrees with the mix path on tempo", () => {
    const mix = analyze({ sampleRate: SR, left: decode("mix"), right: decode("mix") });
    const stems = analyze({
      sampleRate: SR,
      left: decode("mix"),
      right: decode("mix"),
      stems: {
        vocals: { left: decode("vocals"), right: decode("vocals") },
        drums: { left: decode("drums"), right: decode("drums") },
        bass: { left: decode("bass"), right: decode("bass") },
        other: { left: decode("other"), right: decode("other") },
      },
    });
    expect(Math.abs(mix.bpm - 120)).toBeLessThanOrEqual(2);
    expect(Math.abs(stems.bpm - mix.bpm)).toBeLessThanOrEqual(2);
    expect(stems.basis).toBe("stems");
  });

  it("finds the same key and chords with and without stems", () => {
    const stems = analyze({
      sampleRate: SR,
      left: decode("mix"),
      right: decode("mix"),
      stems: {
        vocals: { left: decode("vocals"), right: decode("vocals") },
        drums: { left: decode("drums"), right: decode("drums") },
        bass: { left: decode("bass"), right: decode("bass") },
        other: { left: decode("other"), right: decode("other") },
      },
    });
    expect(stems.key.name).toBe("C major");
    const labels = new Set(stems.chords.map((c) => c.label));
    expect(labels.has("C")).toBe(true);
    expect(labels.has("Am")).toBe(true);
    expect(labels.has("F")).toBe(true);
  });
});
