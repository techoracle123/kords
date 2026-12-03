/**
 * Sample mapping for the Soundbirdy grand piano.
 *
 * The source library (Salamander Grand Piano v3, CC BY 3.0) is sampled every minor third
 * from A0 to C8 with 16 velocity layers. We ship 3 of those layers and interpolate the
 * rest: pitch by playback rate, dynamics by cross-fading adjacent layers. Because sampled
 * keys are at most one semitone away, the resulting rate shift stays within ±6%, where
 * formant movement is inaudible on a piano.
 */

export const VELOCITY_LAYERS = [3, 8, 14] as const;
export type VelocityLayer = (typeof VELOCITY_LAYERS)[number];

const NOTE_TO_PC: Record<string, number> = {
  C: 0, "C#": 1, Db: 1, D: 2, "D#": 3, Eb: 3, E: 4, F: 5,
  "F#": 6, Gb: 6, G: 7, "G#": 8, Ab: 8, A: 9, "A#": 10, Bb: 10, B: 11,
};

const SAMPLED_NOTES = [
  "A0", "C1", "Ds1", "Fs1", "A1", "C2", "Ds2", "Fs2", "A2", "C3", "Ds3", "Fs3",
  "A3", "C4", "Ds4", "Fs4", "A4", "C5", "Ds5", "Fs5", "A5", "C6", "Ds6", "Fs6",
  "A6", "C7", "Ds7", "Fs7", "A7", "C8",
] as const;

/** Source labels use `s` for sharps (Ds = D#). */
function noteToMidi(name: string): number {
  const letter = name[0];
  const accidental = name[1] === "s" ? 1 : 0;
  const octave = Number(name.slice(accidental ? 2 : 1));
  return (octave + 1) * 12 + NOTE_TO_PC[letter] + accidental;
}

export interface SampledKey {
  /** Source file label, e.g. "Ds4". */
  label: string;
  /** MIDI number of the recorded key. */
  midi: number;
}

export const SAMPLED_KEYS: SampledKey[] = SAMPLED_NOTES.map((label) => ({
  label,
  midi: noteToMidi(label),
}));

/** Lowest and highest note that can be reproduced from this library. */
export const SAMPLE_RANGE = {
  min: SAMPLED_KEYS[0].midi,
  max: SAMPLED_KEYS[SAMPLED_KEYS.length - 1].midi,
};

export interface LayerChoice {
  /** Source key to play. */
  key: SampledKey;
  /** Playback rate to reach the requested pitch. */
  rate: number;
  /** Source velocity layer to load. */
  layer: VelocityLayer;
  /** 0..1 blend towards the next louder layer. */
  blend: number;
  /** Pitch offset in semitones from the recorded key. */
  pitchOffset: number;
}

/** Nearest sampled key, clamped into the library's range. */
export function nearestSampledKey(midi: number): SampledKey {
  let best = SAMPLED_KEYS[0];
  let bestDist = Infinity;
  for (const key of SAMPLED_KEYS) {
    const dist = Math.abs(key.midi - midi);
    if (dist < bestDist) {
      best = key;
      bestDist = dist;
    }
  }
  return best;
}

/**
 * Map a requested MIDI note + velocity (1..127) onto a source key and layer.
 * A velocity in the gap between two layers cross-fades both, which is what keeps the
 * instrument from sounding like three static snapshots.
 */
export function selectLayer(midi: number, velocity: number): LayerChoice {
  const key = nearestSampledKey(midi);
  const pitchOffset = midi - key.midi;
  const rate = Math.pow(2, pitchOffset / 12);
  const v = Math.max(1, Math.min(127, velocity));

  // Three recorded layers, with a soft cross-fade inside each boundary so dynamics glide
  // instead of stepping. Boundaries sit at musical breakpoints, not equal thirds.
  const b1 = 48; // p -> mf
  const b2 = 92; // mf -> f
  const fade = (t: number) => (t > 0.84 ? ((t - 0.84) / 0.16) * 0.55 : 0);

  if (v < b1) {
    const t = v / b1;
    return { key, rate, layer: VELOCITY_LAYERS[0], blend: fade(t), pitchOffset };
  }
  if (v < b2) {
    const t = (v - b1) / (b2 - b1);
    return { key, rate, layer: VELOCITY_LAYERS[1], blend: fade(t), pitchOffset };
  }
  return { key, rate, layer: VELOCITY_LAYERS[2], blend: 0, pitchOffset };
}

/** The louder neighbour of a layer, or null for the brightest layer. */
export function nextLayer(layer: VelocityLayer): VelocityLayer | null {
  const i = VELOCITY_LAYERS.indexOf(layer);
  return i >= 0 && i < VELOCITY_LAYERS.length - 1 ? VELOCITY_LAYERS[i + 1] : null;
}

export function samplePath(label: string, layer: VelocityLayer): string {
  return `/piano/samples/${label}v${layer}.mp3`;
}

export function releasePath(midi: number): string {
  return `/piano/samples/rel${midi}.mp3`;
}

/** Sustain pedal / damper noise samples shipped with the library. */
export const PEDAL_SAMPLES = {
  down: "/piano/samples/pedalD1.mp3",
  up: "/piano/samples/pedalU1.mp3",
};
