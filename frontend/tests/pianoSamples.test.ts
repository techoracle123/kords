import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  nextLayer,
  releasePath,
  SAMPLE_RANGE,
  samplePath,
  SAMPLED_KEYS,
  selectLayer,
  VELOCITY_LAYERS,
} from "../src/lib/piano/sampleMap";

const PUBLIC = join(process.cwd(), "public");

describe("piano sample map", () => {
  it("covers A0 to C8 with minor-third spacing", () => {
    expect(SAMPLED_KEYS[0].midi).toBe(21);
    expect(SAMPLED_KEYS[SAMPLED_KEYS.length - 1].midi).toBe(108);
    expect(SAMPLE_RANGE).toEqual({ min: 21, max: 108 });
    for (let i = 1; i < SAMPLED_KEYS.length; i++) {
      expect(SAMPLED_KEYS[i].midi - SAMPLED_KEYS[i - 1].midi).toBe(3);
    }
  });

  it("never asks for a key outside the library", () => {
    for (let midi = 21; midi <= 108; midi++) {
      const { key, rate } = selectLayer(midi, 90);
      expect(key.midi).toBeGreaterThanOrEqual(21);
      expect(key.midi).toBeLessThanOrEqual(108);
      // Max distance to a sampled key is 1 semitone => rate within ±6%.
      expect(rate).toBeGreaterThan(0.94);
      expect(rate).toBeLessThan(1.061);
    }
  });

  it("maps velocity onto the three recorded layers without gaps", () => {
    const soft = selectLayer(60, 10);
    const mid = selectLayer(60, 60);
    const hard = selectLayer(60, 120);
    expect(soft.layer).toBe(VELOCITY_LAYERS[0]); // piano
    expect(mid.layer).toBe(VELOCITY_LAYERS[1]); // mezzo-forte
    expect(hard.layer).toBe(VELOCITY_LAYERS[2]); // forte
    // Every velocity lands on some real layer.
    for (let v = 1; v <= 127; v++) {
      expect(VELOCITY_LAYERS).toContain(selectLayer(60, v).layer);
    }
    // Blends only ever point at a real, brighter layer.
    for (let v = 1; v <= 127; v++) {
      const { layer, blend } = selectLayer(60, v);
      if (blend > 0) expect(nextLayer(layer)).not.toBeNull();
      expect(blend).toBeLessThanOrEqual(0.55);
    }
  });

  it("every file the engine can request exists in public/", () => {
    const missing: string[] = [];
    for (let midi = SAMPLE_RANGE.min; midi <= SAMPLE_RANGE.max; midi++) {
      const { key } = selectLayer(midi, 90);
      for (const layer of VELOCITY_LAYERS) {
        const rel = samplePath(key.label, layer).replace(/^\//, "");
        if (!existsSync(join(PUBLIC, rel))) missing.push(rel);
      }
    }
    expect(missing).toEqual([]);
  });

  it("has a release sample for every playable key in the shipped range", () => {
    // The source library ships releases for MIDI 21-88.
    const missing: string[] = [];
    for (let midi = 21; midi <= 88; midi++) {
      const rel = releasePath(midi).replace(/^\//, "");
      if (!existsSync(join(PUBLIC, rel))) missing.push(rel);
    }
    expect(missing).toEqual([]);
  });
});
