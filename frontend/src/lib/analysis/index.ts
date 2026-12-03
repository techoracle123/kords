/**
 * Browser analysis pipeline.
 *
 * Takes decoded audio (and, when available, separated stems) and produces the BPM, key,
 * beat grid and chord progression that the workspace displays. Runs entirely locally.
 *
 * Pipeline mirrors the Python engine it replaces:
 *   harmonic material = vocals + bass + other (drums excluded so chords stay clean)
 *   bass chroma       = bass + 0.25 * harmonic
 *   windows           = beat-aligned, two beats when the tempo is fast
 */

import { ANALYSIS_HOP, chromagram, CHROMA_SR, mono, resampleTo } from "./chroma";
import { detectKey, type KeyAnalysis } from "./key";
import { detectTempo, onsetEnvelope, type TempoAnalysis } from "./tempo";
import { detectChords, type ChordSegment } from "./chords";

export interface AnalysisInput {
  sampleRate: number;
  /** Full mix, planar stereo. */
  left: Float32Array;
  right: Float32Array;
  /** Optional stems; when present they sharpen chords, key and tempo. */
  stems?: {
    vocals?: { left: Float32Array; right: Float32Array };
    bass?: { left: Float32Array; right: Float32Array };
    other?: { left: Float32Array; right: Float32Array };
    drums?: { left: Float32Array; right: Float32Array };
  };
}

export interface AnalysisResult {
  bpm: number;
  beatConfidence: number;
  beats: number[];
  key: KeyAnalysis;
  chords: ChordSegment[];
  duration: number;
  /** Which material was actually analysed, so the UI can be specific. */
  basis: "stems" | "mix";
}

export interface AnalysisProgress {
  stage: string;
  done: number;
  total: number;
}

// Chroma floor. C2 (65 Hz) was too high for bass-register roots: a G2 chord's fundamental
// sits at 98 Hz but its bass line often goes to G1 (49 Hz), and anything below the floor
// is simply invisible to the pitch-class detector. C1 covers the whole bass range a
// four-stem separation produces.
const FMIN_HARMONIC = 32.7; // C1
const FMIN_BASS = 32.7; // C1

function sumInto(target: Float32Array, src: Float32Array) {
  const n = Math.min(target.length, src.length);
  for (let i = 0; i < n; i++) target[i] += src[i];
}

export function analyze(
  input: AnalysisInput,
  onProgress?: (p: AnalysisProgress) => void
): AnalysisResult {
  const duration = input.left.length / input.sampleRate;
  const progress = (stage: string, done: number, total: number) =>
    onProgress?.({ stage, done, total });

  progress("Preparing audio", 0, 6);
  const full = mono(input.left, input.right);
  const stems = input.stems;
  const haveStems = Boolean(stems?.vocals || stems?.other || stems?.bass);

  let harmonic: Float32Array;
  let bass: Float32Array;
  let percussive: Float32Array;
  if (haveStems) {
    const length = Math.max(
      stems!.vocals?.left.length ?? 0,
      stems!.other?.left.length ?? 0,
      stems!.bass?.left.length ?? 0
    );
    harmonic = new Float32Array(length);
    for (const stem of [stems!.vocals, stems!.bass, stems!.other]) {
      if (stem) sumInto(harmonic, mono(stem.left, stem.right));
    }
    bass = stems!.bass ? mono(stems!.bass.left, stems!.bass.right) : new Float32Array(length);
    percussive = stems!.drums
      ? mono(stems!.drums.left, stems!.drums.right)
      : new Float32Array(length);
  } else {
    harmonic = full;
    bass = full;
    percussive = full;
  }

  progress("Resampling", 1, 6);
  const harmonic22 = resampleTo(harmonic, input.sampleRate, CHROMA_SR);
  const bass22 = resampleTo(bass, input.sampleRate, CHROMA_SR);
  const full22 = resampleTo(full, input.sampleRate, CHROMA_SR);
  const percussive22 = haveStems
    ? resampleTo(percussive, input.sampleRate, CHROMA_SR)
    : full22;

  progress("Tempo", 2, 6);
  // Tempo is measured on the percussive material when stems exist: kick and snare carry
  // the beat, sustained pads smear the onset envelope.
  const envelope = onsetEnvelope(percussive22, CHROMA_SR);
  const tempo: TempoAnalysis = detectTempo(envelope);

  progress("Chroma", 3, 6);
  const harmonicChroma = chromagram(harmonic22, CHROMA_SR, FMIN_HARMONIC, 6);
  progress("Chroma (bass)", 4, 6);
  const bassSource = bass22.length ? bass22 : harmonic22;
  const bassMixed = new Float32Array(bassSource.length);
  for (let i = 0; i < bassSource.length; i++) {
    bassMixed[i] = bassSource[i] + 0.25 * (harmonic22[i] ?? 0);
  }
  const bassChroma = chromagram(bassMixed, CHROMA_SR, FMIN_BASS, 2);

  progress("Key", 5, 6);
  const key = detectKey(harmonicChroma.data, harmonicChroma.frames);

  progress("Chords", 6, 6);
  // Beat-aligned windows: two beats when the tempo is fast, otherwise one.
  const stride = tempo.bpm >= 104 && tempo.beats.length >= 8 ? 2 : 1;
  const gridTimes = [
    0,
    ...tempo.beats.filter((t) => t > 0.12 && t < duration - 0.12).filter((_, i) => i % stride === 0),
    duration,
  ];
  const chords = detectChords(harmonicChroma.data, harmonicChroma.frames, gridTimes, duration, {
    keyPc: undefined,
    scale: key.scale,
    useFlats: key.root.includes("b"),
    minSegment: 0.12,
  });

  // No chord segment may extend past the track.
  for (const segment of chords) segment.end = Math.min(segment.end, Math.round(duration * 1000) / 1000);

  return {
    bpm: tempo.bpm,
    beatConfidence: tempo.confidence,
    beats: tempo.beats,
    key,
    chords,
    duration,
    basis: haveStems ? "stems" : "mix",
  };
}

/** Tempo of a beat grid in seconds, for the UI's readout. */
export function bpmFromBeats(beats: number[]): number {
  if (beats.length < 2) return 0;
  const gaps: number[] = [];
  for (let i = 1; i < beats.length; i++) gaps.push(beats[i] - beats[i - 1]);
  gaps.sort((a, b) => a - b);
  const median = gaps[Math.floor(gaps.length / 2)];
  return median > 0 ? Math.round((60 / median) * 10) / 10 : 0;
}

export type { KeyAnalysis, ChordSegment };
export { ANALYSIS_HOP };
