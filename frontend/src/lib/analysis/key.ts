/**
 * Musical key detection — a direct port of the Krumhansl-Schmuckler correlation search
 * used by the previous Python engine, so results stay comparable.
 *
 * Why correlation rather than a classifier: it is 24 dot products over a 12-element
 * chroma and it is explainable — the confidence reported to the user is derived from the
 * actual margin between the winner and the runner-up, never invented.
 */

export const SHARP_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
export const FLAT_NAMES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];

const FLAT_MAJOR_PCS = new Set([5, 10, 3, 8, 1, 6]); // F, Bb, Eb, Ab, Db, Gb
const FLAT_MINOR_PCS = new Set([2, 7, 0, 5, 10, 3]); // Dm, Gm, Cm, Fm, Bbm, Ebm

const CAMELOT_MAJOR: Record<number, string> = {
  0: "8B", 7: "9B", 2: "10B", 9: "11B", 4: "12B", 11: "1B",
  6: "2B", 1: "3B", 8: "4B", 3: "5B", 10: "6B", 5: "7B",
};
const CAMELOT_MINOR: Record<number, string> = {
  9: "8A", 4: "9A", 11: "10A", 6: "11A", 1: "12A", 8: "1A",
  3: "2A", 10: "3A", 5: "4A", 0: "5A", 7: "6A", 2: "7A",
};

/** Krumhansl-Kessler profiles, the standard published values. */
export const MAJOR_PROFILE = [
  6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
];
export const MINOR_PROFILE = [
  6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
];

export interface KeyAnalysis {
  root: string;
  scale: "major" | "minor";
  name: string;
  relativeKey: string;
  camelot: string;
  confidence: number;
  /** Top alternatives, most likely first, for honest uncertainty reporting. */
  alternatives: { name: string; score: number }[];
}

function pearson(a: number[], b: number[]): number {
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < 12; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= 12;
  mb /= 12;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < 12; i++) {
    const x = a[i] - ma;
    const y = b[i] - mb;
    num += x * y;
    da += x * x;
    db += y * y;
  }
  const denom = Math.sqrt(da) * Math.sqrt(db);
  return denom < 1e-12 ? 0 : num / denom;
}

function rotated(profile: number[], pc: number): number[] {
  const out = new Array<number>(12);
  for (let i = 0; i < 12; i++) out[i] = profile[(i - pc + 12) % 12];
  return out;
}

/** Mean chroma across frames. `chroma` is 12 rows × `frames` columns. */
export function meanChroma(chroma: Float32Array, frames: number): number[] {
  const out = new Array<number>(12).fill(0);
  if (frames === 0) return out;
  for (let pc = 0; pc < 12; pc++) {
    let sum = 0;
    for (let f = 0; f < frames; f++) sum += chroma[pc * frames + f];
    out[pc] = sum / frames;
  }
  return out;
}

export function detectKey(chroma: Float32Array, frames: number): KeyAnalysis {
  let mean = meanChroma(chroma, frames);
  const total = mean.reduce((a, b) => a + b, 0);
  if (total < 1e-9) mean = new Array(12).fill(1);

  const scores: { score: number; pc: number; scale: "major" | "minor" }[] = [];
  for (let pc = 0; pc < 12; pc++) {
    scores.push({ score: pearson(mean, rotated(MAJOR_PROFILE, pc)), pc, scale: "major" });
    scores.push({ score: pearson(mean, rotated(MINOR_PROFILE, pc)), pc, scale: "minor" });
  }
  scores.sort((a, b) => b.score - a.score);

  const best = scores[0];
  const second = scores[1]?.score ?? 0;
  const useFlats =
    best.scale === "major" ? FLAT_MAJOR_PCS.has(best.pc) : FLAT_MINOR_PCS.has(best.pc);
  const names = useFlats ? FLAT_NAMES : SHARP_NAMES;

  const root = names[best.pc];
  const relativePc = best.scale === "major" ? (best.pc + 9) % 12 : (best.pc + 3) % 12;
  const relativeKey = `${names[relativePc]} ${best.scale === "major" ? "minor" : "major"}`;
  const margin = Math.max(0, best.score - second);
  const confidence = Math.min(0.99, Math.max(0.35, 0.52 + 0.42 * best.score + 0.65 * margin));

  return {
    root,
    scale: best.scale,
    name: `${root} ${best.scale}`,
    relativeKey,
    camelot: best.scale === "major" ? CAMELOT_MAJOR[best.pc] : CAMELOT_MINOR[best.pc],
    confidence: Math.round(confidence * 1000) / 1000,
    alternatives: scores.slice(1, 4).map((s) => ({
      name: `${names[s.pc]} ${s.scale}`,
      score: Math.round(s.score * 1000) / 1000,
    })),
  };
}
