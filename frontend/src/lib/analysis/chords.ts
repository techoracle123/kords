/**
 * Chord detection.
 *
 * Ported from the Python engine's design: 120 normalised chord templates (12 roots ×
 * 10 qualities), scored per analysis window, then smoothed with a transition penalty so
 * the progression does not flicker on every frame.
 *
 * The smoothing is a Viterbi pass over a small state space. That is a deliberate
 * difference from the previous engine's greedy pass: it is cheap and it removes the
 * single-frame misdetections that make a chord chart look unreliable.
 */

import { timeToFrame, ANALYSIS_HOP } from "./chroma";

export interface ChordQuality {
  suffix: string;
  simple: string;
  offsets: number[];
  weights: number[];
  intervals: string[];
  penalty: number;
}

export const CHORD_QUALITIES: ChordQuality[] = [
  { suffix: "", simple: "", offsets: [0, 4, 7], weights: [1, 0.9, 0.85], intervals: ["1", "3", "5"], penalty: 0 },
  { suffix: "m", simple: "m", offsets: [0, 3, 7], weights: [1, 0.92, 0.85], intervals: ["1", "b3", "5"], penalty: 0 },
  { suffix: "7", simple: "", offsets: [0, 4, 7, 10], weights: [1, 0.88, 0.8, 0.86], intervals: ["1", "3", "5", "b7"], penalty: 0.038 },
  { suffix: "maj7", simple: "", offsets: [0, 4, 7, 11], weights: [1, 0.88, 0.8, 0.86], intervals: ["1", "3", "5", "7"], penalty: 0.042 },
  { suffix: "m7", simple: "m", offsets: [0, 3, 7, 10], weights: [1, 0.9, 0.8, 0.85], intervals: ["1", "b3", "5", "b7"], penalty: 0.036 },
  { suffix: "dim", simple: "dim", offsets: [0, 3, 6], weights: [1, 0.9, 0.9], intervals: ["1", "b3", "b5"], penalty: 0.05 },
  { suffix: "m7b5", simple: "dim", offsets: [0, 3, 6, 10], weights: [1, 0.88, 0.88, 0.82], intervals: ["1", "b3", "b5", "b7"], penalty: 0.06 },
  { suffix: "aug", simple: "aug", offsets: [0, 4, 8], weights: [1, 0.9, 0.9], intervals: ["1", "3", "#5"], penalty: 0.065 },
  { suffix: "sus4", simple: "sus4", offsets: [0, 5, 7], weights: [1, 0.92, 0.85], intervals: ["1", "4", "5"], penalty: 0.048 },
  { suffix: "sus2", simple: "sus2", offsets: [0, 2, 7], weights: [1, 0.92, 0.85], intervals: ["1", "2", "5"], penalty: 0.052 },
];

const SHARP_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const FLAT_NAMES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];

export interface ChordSegment {
  start: number;
  end: number;
  /** Display label, e.g. "F#m7". */
  label: string;
  rootPc: number;
  quality: string;
  /** MIDI notes for a keyboard voicing (root position, octave 4 by default). */
  midiNotes: number[];
  /** Bass note MIDI when it differs from the root (slash chords). */
  bassMidi: number | null;
  confidence: number;
}

export interface ChordOptions {
  /** Key context used for spelling and a gentle diatonic bonus. */
  keyPc?: number;
  scale?: "major" | "minor";
  useFlats?: boolean;
  /** Minimum segment length in seconds. */
  minSegment?: number;
}

interface Template {
  rootPc: number;
  quality: ChordQuality;
  vec: Float32Array;
  penalty: number;
}

function buildTemplates(keyPc?: number, scale?: "major" | "minor"): Template[] {
  const diatonicOffsets = scale === "minor" ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
  const diatonic =
    keyPc === undefined
      ? null
      : new Set(diatonicOffsets.map((o) => (keyPc + o) % 12));

  const templates: Template[] = [];
  for (let rootPc = 0; rootPc < 12; rootPc++) {
    for (const quality of CHORD_QUALITIES) {
      const vec = new Float32Array(12);
      const chordPcs = quality.offsets.map((o) => (rootPc + o) % 12);
      chordPcs.forEach((pc, i) => {
        vec[pc] = quality.weights[i];
      });
      let norm = 0;
      for (let i = 0; i < 12; i++) norm += vec[i] * vec[i];
      norm = Math.sqrt(norm) + 1e-12;
      for (let i = 0; i < 12; i++) vec[i] /= norm;
      // Chords whose every tone belongs to the detected key get a small bonus, which is
      // exactly what stops a passing tone from being labelled as a chromatic chord.
      const bonus = diatonic && chordPcs.every((p) => diatonic.has(p)) ? 0.022 : 0;
      templates.push({ rootPc, quality, vec, penalty: Math.max(0, quality.penalty - bonus) });
    }
  }
  return templates;
}

/**
 * Detect chords over beat-aligned windows.
 *
 * `chroma` is 12 × frames at the analysis hop; `gridTimes` are the window boundaries in
 * seconds (usually beat or two-beat boundaries).
 */
export function detectChords(
  chroma: Float32Array,
  frames: number,
  gridTimes: number[],
  duration: number,
  options: ChordOptions = {}
): ChordSegment[] {
  const templates = buildTemplates(options.keyPc, options.scale);
  const useFlats = options.useFlats ?? false;
  const names = useFlats ? FLAT_NAMES : SHARP_NAMES;
  const minSegment = options.minSegment ?? 0.12;

  // Window boundaries -> chroma frames.
  const bounds = [...new Set(gridTimes.map((t) => Math.min(frames, Math.max(0, Math.round((t * 22050) / ANALYSIS_HOP)))))]
    .sort((a, b) => a - b);
  if (bounds.length < 2 || bounds[0] !== 0) bounds.unshift(0);
  if (bounds[bounds.length - 1] !== frames) bounds.push(frames);

  const windows = bounds.length - 1;
  if (windows <= 0) return [];

  // Score every window against every template (cosine similarity).
  const scores: Float32Array[] = [];
  for (let w = 0; w < windows; w++) {
    const from = bounds[w];
    const to = Math.max(bounds[w + 1], from + 1);
    const vec = new Float32Array(12);
    for (let pc = 0; pc < 12; pc++) {
      let sum = 0;
      for (let f = from; f < to && f < frames; f++) sum += chroma[pc * frames + f];
      vec[pc] = sum / (to - from);
    }
    let norm = 0;
    for (let i = 0; i < 12; i++) norm += vec[i] * vec[i];
    norm = Math.sqrt(norm) + 1e-12;
    for (let i = 0; i < 12; i++) vec[i] /= norm;

    const row = new Float32Array(templates.length);
    for (let t = 0; t < templates.length; t++) {
      let dot = 0;
      const tv = templates[t].vec;
      for (let i = 0; i < 12; i++) dot += vec[i] * tv[i];
      row[t] = dot - templates[t].penalty;
    }
    scores.push(row);
  }

  // Viterbi smoothing. Staying on the same chord is free; changing costs a fixed amount,
  // scaled by how confident the outgoing state was.
  const changeCost = 0.055;
  const nStates = templates.length;
  let prevCost = new Float32Array(nStates);
  const backtrack = new Int16Array(windows * nStates);
  for (let s = 0; s < nStates; s++) prevCost[s] = -scores[0][s];

  for (let w = 1; w < windows; w++) {
    // Best predecessor per state (naive O(S^2) over 120 states is still trivial).
    let bestPrev = 0;
    let bestPrevCost = Infinity;
    for (let s = 0; s < nStates; s++) {
      if (prevCost[s] < bestPrevCost) {
        bestPrevCost = prevCost[s];
        bestPrev = s;
      }
    }
    const cost = new Float32Array(nStates);
    for (let s = 0; s < nStates; s++) {
      const stay = prevCost[s];
      const move = bestPrevCost + changeCost;
      if (stay <= move) {
        cost[s] = stay - scores[w][s];
        backtrack[w * nStates + s] = s;
      } else {
        cost[s] = move - scores[w][s];
        backtrack[w * nStates + s] = bestPrev;
      }
    }
    prevCost = cost;
  }

  let last = 0;
  for (let s = 1; s < nStates; s++) if (prevCost[s] < prevCost[last]) last = s;
  const path = new Int16Array(windows);
  path[windows - 1] = last;
  for (let w = windows - 1; w > 0; w--) path[w - 1] = backtrack[w * nStates + path[w]];

  // Convert the state path into merged time segments.
  const segments: ChordSegment[] = [];
  // A chroma frame at hop h has energy from [f*h, f*h + 2048]. Map a frame boundary to the
  // *middle* of that window so segments do not drift a frame earlier on every step; the
  // last boundary is pinned to the true duration below.
  const frameToTime = (frame: number) => (frame * ANALYSIS_HOP + 1024) / 22050;
  for (let w = 0; w < windows; w++) {
    const template = templates[path[w]];
    const start = w === 0 ? 0 : Math.min(duration, frameToTime(bounds[w]));
    const end =
      w === windows - 1 ? duration : Math.min(duration, frameToTime(bounds[w + 1]));
    if (end - start < minSegment) continue;

    const label = `${names[template.rootPc]}${template.quality.suffix}`;
    const lastSegment = segments[segments.length - 1];
    if (lastSegment && lastSegment.label === label && Math.abs(lastSegment.end - start) < 1e-6) {
      lastSegment.end = end;
      continue;
    }
    const rootMidi = 48 + template.rootPc;
    segments.push({
      start: Math.round(start * 1000) / 1000,
      end: Math.round(end * 1000) / 1000,
      label,
      rootPc: template.rootPc,
      quality: template.quality.suffix,
      midiNotes: template.quality.offsets.map((o) => {
        const midi = 60 + ((template.rootPc + o) % 12);
        return midi;
      }),
      bassMidi: rootMidi,
      confidence: Math.round(Math.max(0, Math.min(1, scores[Math.min(w, windows - 1)][path[w]])) * 100) / 100,
    });
  }

  return segments;
}
