/**
 * practice.ts — the arithmetic behind practice mode, kept free of Web Audio so it can be
 * tested directly.
 *
 * Practice mode is four things:
 *   1. a loop window (usually the chord you are working on),
 *   2. a slower tempo, without changing pitch of the material,
 *   3. a count-in before the first bar,
 *   4. a click that stays on the musical grid while any of the above is active.
 *
 * All times are in *buffer seconds* (the audio's own timebase) except where a name says
 * `wall`, which is AudioContext time. The distinction matters the moment you slow anything
 * down, and getting it wrong is how loop points drift.
 */

export interface ChordSpan {
  start: number;
  end: number;
}

/** A loop window in buffer seconds. */
export interface LoopRegion {
  start: number;
  end: number;
}

export const MIN_RATE = 0.5;
export const MAX_RATE = 1.15;

/**
 * Loop the span of one or more chord segments. Chords come from the analyser already
 * contiguous, so the window is [first.start, last.end].
 */
export function loopFromChords(
  chords: ChordSpan[],
  from: number,
  to: number = from
): LoopRegion | null {
  if (chords.length === 0) return null;
  const a = Math.max(0, Math.min(from, to));
  const b = Math.min(chords.length - 1, Math.max(from, to));
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null;
  const start = chords[a].start;
  const end = chords[b].end;
  if (!(end > start)) return null;
  return { start, end };
}

/** Extend a loop window outward to the nearest bar lines so the click lines up. */
export function snapToBar(region: LoopRegion, bpm: number, beatsPerBar = 4): LoopRegion {
  if (!(bpm > 0)) return region;
  const bar = (60 / bpm) * beatsPerBar;
  const start = Math.floor(region.start / bar + 1e-6) * bar;
  const end = Math.ceil(region.end / bar - 1e-6) * bar;
  // Never collapse the window to nothing if the chord is shorter than a bar.
  if (end - start < bar * 0.5) return region;
  return { start, end };
}

/**
 * Beat times (buffer seconds) inside [from, to), aligned to the track's own grid so the
 * click does not shift when a loop starts mid-bar.
 */
export function beatGrid(from: number, to: number, bpm: number): number[] {
  if (!(bpm > 0) || !(to > from)) return [];
  const beat = 60 / bpm;
  const first = Math.ceil(from / beat - 1e-9);
  const out: number[] = [];
  for (let n = first; ; n++) {
    const t = n * beat;
    if (t >= to - 1e-9) break;
    out.push(t);
    if (out.length > 100000) break; // guard against a nonsense bpm
  }
  return out;
}

/**
 * Which beat of the bar a time falls in (0 = downbeat).
 *
 * Floors rather than rounds: this is asked "which beat am I inside right now", and at
 * 120 BPM 1.97 s is still the fourth beat, not the first of the next bar.
 */
export function beatInBar(time: number, bpm: number, beatsPerBar = 4): number {
  if (!(bpm > 0) || !(time > 0)) return 0;
  const beat = 60 / bpm;
  const n = Math.floor(time / beat + 1e-9);
  return ((n % beatsPerBar) + beatsPerBar) % beatsPerBar;
}

/** Wall-clock length of one bar at the practice tempo. */
export function barSeconds(bpm: number, rate: number, beatsPerBar = 4): number {
  if (!(bpm > 0) || !(rate > 0)) return 0;
  return (60 / bpm) * beatsPerBar / rate;
}

/** Wall-clock duration of the count-in. */
export function countInSeconds(bpm: number, rate: number, bars: number): number {
  return barSeconds(bpm, rate) * Math.max(0, bars);
}

/**
 * Position inside a looping region, in buffer seconds.
 *
 * `anchorWall` is the AudioContext time at which playback of the region began. Because the
 * material plays at `rate`, buffer time advances `rate` times faster than wall time.
 */
export function loopPosition(
  anchorWall: number,
  nowWall: number,
  rate: number,
  region: LoopRegion
): number {
  const span = region.end - region.start;
  if (!(span > 0) || !(rate > 0)) return region.start;
  const elapsedBuffer = Math.max(0, nowWall - anchorWall) * rate;
  return region.start + (elapsedBuffer % span);
}

/** Number of loop passes needed before wall time `horizon`, for look-ahead scheduling. */
export function iterationsToSchedule(
  anchorWall: number,
  horizonWall: number,
  rate: number,
  region: LoopRegion
): number {
  const span = region.end - region.start;
  if (!(span > 0) || !(rate > 0) || !(horizonWall > anchorWall)) return 0;
  return Math.max(0, Math.ceil(((horizonWall - anchorWall) * rate) / span));
}

/** Chord index whose span contains `time`, clamped to the nearest end. */
export function chordAt(chords: ChordSpan[], time: number): number {
  if (chords.length === 0) return 0;
  if (time <= chords[0].start) return 0;
  const last = chords.length - 1;
  if (time >= chords[last].end) return last;
  // Binary search: progressions can be long and this runs every animation frame.
  let lo = 0;
  let hi = last;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const c = chords[mid];
    if (time < c.start) hi = mid - 1;
    else if (time >= c.end) lo = mid + 1;
    else return mid;
  }
  return Math.min(last, Math.max(0, lo));
}

/** Clamp a requested practice rate into the supported window. */
export function clampRate(rate: number): number {
  if (!Number.isFinite(rate)) return 1;
  return Math.min(MAX_RATE, Math.max(MIN_RATE, rate));
}

/** Convert a rate to the percentage shown in the UI. */
export function ratePercent(rate: number): number {
  return Math.round(clampRate(rate) * 100);
}

/**
 * Convert a loop region in seconds into the frame range it covers.
 *
 * Kept here, next to the region type, because mixing seconds and frames up produces a
 * loop a few samples long that plays silence and looks exactly like a scheduler bug.
 */
export function regionFrames(region: LoopRegion, sampleRate: number): { from: number; to: number } {
  if (!(sampleRate > 0)) throw new Error(`regionFrames: invalid sample rate ${sampleRate}`);
  return {
    from: Math.max(0, Math.floor(region.start * sampleRate)),
    to: Math.max(0, Math.ceil(region.end * sampleRate)),
  };
}

/**
 * Spread plain-text lyrics across sung material, one line per bar.
 *
 * An earlier version divided the track duration by the line count, which drifts badly:
 * a short instrumental intro pushes every line late and the error grows to the end. Bars
 * are the unit a singer actually counts, so lines snap to them.
 */
export function alignLyricsToBars(
  lines: string[],
  bpm: number,
  beatsPerBar: number,
  totalDuration: number
): { start: number; end: number; text: string }[] {
  const clean = lines.map((l) => l.trim()).filter(Boolean);
  if (clean.length === 0) return [];
  if (!(bpm > 0) || !(totalDuration > 0)) {
    return clean.map((text, i) => ({ start: i, end: i + 1, text }));
  }
  const bar = (60 / bpm) * beatsPerBar;
  const out: { start: number; end: number; text: string }[] = [];
  for (let i = 0; i < clean.length; i++) {
    const start = i * bar;
    if (start >= totalDuration) break;
    out.push({
      start: Number(start.toFixed(2)),
      end: Number(Math.min(totalDuration, start + bar).toFixed(2)),
      text: clean[i],
    });
  }
  return out;
}

/** Index of the lyric line that should be on screen at `time`; -1 before the first. */
export function lyricAt(lines: { start: number; end: number }[], time: number): number {
  if (lines.length === 0) return -1;
  if (time < lines[0].start) return -1;
  const last = lines.length - 1;
  if (time >= lines[last].end) return last;
  let lo = 0;
  let hi = last;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const l = lines[mid];
    if (time < l.start) hi = mid - 1;
    else if (time >= l.end) lo = mid + 1;
    else return mid;
  }
  return Math.min(last, Math.max(0, lo));
}
