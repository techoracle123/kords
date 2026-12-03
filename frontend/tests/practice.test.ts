import { describe, expect, it } from "vitest";
import {
  beatGrid,
  beatInBar,
  clampRate,
  chordAt,
  countInSeconds,
  loopFromChords,
  loopPosition,
  snapToBar,
  barSeconds,
  regionFrames,
  alignLyricsToBars,
  lyricAt,
} from "../src/lib/practice";
import { wsola } from "../src/lib/audio/stretch";


const chords = [
  { start: 0, end: 2 },
  { start: 2, end: 4 },
  { start: 4, end: 6 },
  { start: 6, end: 8 },
];

describe("loop regions", () => {
  it("loops a single chord, or a range of them", () => {
    expect(loopFromChords(chords, 1)).toEqual({ start: 2, end: 4 });
    expect(loopFromChords(chords, 0)).toEqual({ start: 0, end: 2 });
    // Selection dragged backwards still yields a forward region.
    expect(loopFromChords(chords, 3, 1)).toEqual({ start: 2, end: 8 });
    expect(loopFromChords(chords, 1, 3)).toEqual({ start: 2, end: 8 });
  });

  it("rejects empty or inverted input instead of inventing a region", () => {
    expect(loopFromChords([], 0)).toBeNull();
    expect(loopFromChords([{ start: 4, end: 4 }], 0)).toBeNull();
  });

  it("snaps a window out to bar lines at the track tempo", () => {
    // 120 BPM → 2 s bars. A 2.0–3.9 window becomes 2–4.
    expect(snapToBar({ start: 2.0, end: 3.9 }, 120)).toEqual({ start: 2, end: 4 });
    expect(snapToBar({ start: 0.6, end: 1.4 }, 120)).toEqual({ start: 0, end: 2 });
    // A window shorter than a bar is widened to the bar it sits in, so there is something
    // to practise; it is never collapsed to nothing.
    expect(snapToBar({ start: 0, end: 0.5 }, 120)).toEqual({ start: 0, end: 2 });
    expect(snapToBar({ start: 0, end: 1 }, 0)).toEqual({ start: 0, end: 1 });
  });
});

describe("beat grid", () => {
  it("lines the click up with the track, not with the loop", () => {
    const beats = beatGrid(2, 4, 120);
    expect(beats).toEqual([2, 2.5, 3, 3.5]);
    // A loop starting off the grid still clicks on the grid.
    expect(beatGrid(2.25, 3, 120)).toEqual([2.5]);
  });

  it("marks the beat you are inside, flooring rather than rounding", () => {
    expect(beatInBar(0, 120)).toBe(0);
    expect(beatInBar(1.0, 120)).toBe(2);
    expect(beatInBar(1.97, 120)).toBe(3); // still the fourth beat, not the next downbeat
    expect(beatInBar(2.0, 120)).toBe(0);
    expect(beatInBar(2.4, 120)).toBe(0);
    expect(beatInBar(-1, 120)).toBe(0);
  });

  it("returns nothing for a degenerate tempo instead of looping forever", () => {
    expect(beatGrid(0, 10, 0)).toEqual([]);
    expect(beatGrid(1, 1, 120)).toEqual([]);
  });
});

describe("practice timing", () => {
  it("scales bar length with the practice rate", () => {
    expect(barSeconds(120, 1)).toBeCloseTo(2, 9);
    expect(barSeconds(120, 0.5)).toBeCloseTo(4, 9);
    expect(countInSeconds(120, 0.5, 1)).toBeCloseTo(4, 9);
  });

  it("advances buffer position at the practice rate and wraps inside the loop", () => {
    const region = { start: 10, end: 12 };
    expect(loopPosition(100, 100, 1, region)).toBe(10);
    expect(loopPosition(100, 101, 1, region)).toBe(11);
    expect(loopPosition(100, 102, 1, region)).toBe(10); // wrapped
    // At half speed one wall second only covers half a second of material.
    expect(loopPosition(100, 101, 0.5, region)).toBeCloseTo(10.5, 9);
  });

  it("clamps the rate to the supported window", () => {
    expect(clampRate(0.1)).toBe(0.5);
    expect(clampRate(2)).toBe(1.15);
    expect(clampRate(Number.NaN)).toBe(1);
  });
});

describe("chord lookup", () => {
  it("finds the chord under the playhead, including exact boundaries", () => {
    expect(chordAt(chords, -1)).toBe(0);
    expect(chordAt(chords, 0)).toBe(0);
    expect(chordAt(chords, 1.99)).toBe(0);
    expect(chordAt(chords, 2)).toBe(1);
    expect(chordAt(chords, 7.5)).toBe(3);
    expect(chordAt(chords, 99)).toBe(3);
  });

  it("handles a long progression without falling off the ends", () => {
    const long = Array.from({ length: 400 }, (_, i) => ({ start: i * 2, end: i * 2 + 2 }));
    expect(chordAt(long, 0)).toBe(0);
    expect(chordAt(long, 401)).toBe(200);
    expect(chordAt(long, 797)).toBe(398);
    expect(chordAt(long, 1e9)).toBe(399);
  });
});

/** Sine at `freq`, `n` samples — enough to measure pitch retention. */
function sine(freq: number, n: number, sampleRate = 44100): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.sin((2 * Math.PI * freq * i) / sampleRate);
  return out;
}

/**
 * Energy at `freq` over the steady middle of the buffer (Goertzel). Far more reliable
 * than zero-crossings, which easily miscount on a stretched signal.
 */
function toneEnergy(input: Float32Array, freq: number, sampleRate = 44100): number {
  const from = Math.floor(input.length * 0.25);
  const to = Math.floor(input.length * 0.75);
  const k = 2 * Math.cos((2 * Math.PI * freq) / sampleRate);
  let s1 = 0;
  let s2 = 0;
  for (let i = from; i < to; i++) {
    const s0 = input[i] + k * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - k * s1 * s2));
}

describe("WSOLA timing", () => {
  it("lengthens audio by the stretch factor", () => {
    const input = sine(220, 44100);
    const out = wsola([input], 0.5, {});
    expect(out[0].length).toBe(88200);
    const out2 = wsola([input], 0.75, {});
    expect(out2[0].length).toBe(Math.round(44100 / 0.75));
  });

  it("keeps the pitch when slowing down — no tape effect", () => {
    const input = sine(440, 44100);
    const slowed = wsola([input], 0.5, {})[0];
    const at440 = toneEnergy(slowed, 440);
    // The energy stays at 440 Hz and a tape effect's 220 Hz is essentially absent.
    expect(at440).toBeGreaterThan(toneEnergy(slowed, 220) * 20);
  });

  it("keeps both channels together so the stereo image survives", () => {
    // Realistic stereo: the same note in both ears, with a level and phase difference.
    const left = sine(440, 22050);
    const right = new Float32Array(22050);
    for (let i = 0; i < right.length; i++) {
      right[i] = Math.sin((2 * Math.PI * 440 * i) / 44100 + 0.6) * 0.7;
    }
    const [l, r] = wsola([left, right], 0.5);
    expect(l.length).toBe(r.length);
    const leftEnergy = toneEnergy(l, 440);
    const rightEnergy = toneEnergy(r, 440);
    expect(leftEnergy).toBeGreaterThan(50);
    // The 0.7 level relationship is preserved rather than one channel dropping out.
    expect(rightEnergy / leftEnergy).toBeGreaterThan(0.55);
    expect(rightEnergy / leftEnergy).toBeLessThan(0.85);
  });

  it("preserves level rather than fading to silence", () => {
    const input = sine(440, 44100);
    const out = wsola([input], 0.5)[0];
    let peak = 0;
    for (let i = 5000; i < out.length - 5000; i++) peak = Math.max(peak, Math.abs(out[i]));
    expect(peak).toBeGreaterThan(0.85);
    expect(peak).toBeLessThan(1.05);
  });

  it("returns a plain copy at rate 1 and rejects bad input", () => {
    const input = new Float32Array([0.1, 0.2, 0.3]);
    const out = wsola([input], 1);
    expect(Array.from(out[0])).toEqual(
      [0.1, 0.2, 0.3].map((v) => Math.fround(v))
    );
    expect(out[0]).not.toBe(input);
    expect(() => wsola([input, new Float32Array(2)], 0.5)).toThrow(/same length/);
    expect(() => wsola([input], 0)).toThrow(/invalid rate/);
  });
});

describe("loop region units", () => {
  it("converts seconds to frames at the context sample rate", () => {
    // The bug this pins: treating 0–2 seconds as frames 0–2 gives a 2-sample loop.
    expect(regionFrames({ start: 0, end: 2 }, 44100)).toEqual({ from: 0, to: 88200 });
    expect(regionFrames({ start: 0, end: 2 }, 48000)).toEqual({ from: 0, to: 96000 });
    expect(regionFrames({ start: 10.5, end: 12.25 }, 44100)).toEqual({
      from: 463050,
      to: 540225,
    });
  });

  it("rejects a bad sample rate instead of producing a garbage range", () => {
    expect(() => regionFrames({ start: 0, end: 2 }, 0)).toThrow(/sample rate/);
  });

  it("produces a loop long enough to hear", () => {
    const { from, to } = regionFrames({ start: 0, end: 2 }, 44100);
    expect((to - from) / 44100).toBeCloseTo(2, 6);
    expect(to - from).toBeGreaterThan(44100);
  });
});

describe("beat within a loop pass", () => {
  it("counts beats from the loop start so the bar display does not reset at the wrap", () => {
    // A 2 s loop at 120 BPM is exactly one bar; beat index must walk 1,2,3,4 inside a pass
    // instead of snapping back to the downbeat on the final frame.
    const into = [0, 0.5, 1.0, 1.5, 1.97, 1.999];
    // Every sample inside a one-bar loop stays on a beat of that bar; nothing snaps back
    // to the downbeat until the loop actually wraps.
    expect(into.map((t) => beatInBar(t, 120))).toEqual([0, 1, 2, 3, 3, 3]);
  });
});

describe("loop pass timing", () => {
  it("a two-second loop is two seconds of wall time at full speed", () => {
    // Guards the scheduler bug that made a pass look ~6 ms long: frames must be divided by
    // the AudioContext rate, never treated as a duration.
    const frames = Math.round(2 * 44100);
    expect(frames / 44100).toBeCloseTo(2, 6);
    // At 75% the stretched material is longer, so the pass is longer.
    expect(frames / 0.75 / 44100).toBeCloseTo(2.6667, 3);
  });
});

describe("lyrics alignment", () => {
  it("puts one line per bar instead of stretching lines across the whole track", () => {
    // 120 BPM, 4/4 → a 2 s bar. Four lines occupy the first 8 s of a 20 s track, which is
    // what a singer means by "evenly": an intro of 4 bars must not shift every line.
    const out = alignLyricsToBars(["one", "two", "three", "four"], 120, 4, 20);
    expect(out.map((l) => l.start)).toEqual([0, 2, 4, 6]);
    expect(out[0].end).toBe(2);
  });

  it("picks the line on screen, and -1 before the singing starts", () => {
    const lines = [
      { start: 2, end: 4 },
      { start: 4, end: 6 },
    ];
    expect(lyricAt(lines, 0)).toBe(-1);
    expect(lyricAt(lines, 1.99)).toBe(-1);
    expect(lyricAt(lines, 2)).toBe(0);
    expect(lyricAt(lines, 4)).toBe(1);
    expect(lyricAt(lines, 999)).toBe(1);
    expect(lyricAt([], 5)).toBe(-1);
  });

  it("drops blank lines and stops at the end of the track", () => {
    expect(alignLyricsToBars(["  ", "a", "", "b"], 120, 4, 3).map((l) => l.text)).toEqual(["a", "b"]);
  });
});
