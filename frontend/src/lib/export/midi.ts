/**
 * Standard MIDI File writer.
 *
 * Exports the detected chord progression as a MIDI clip so it can be dropped into any DAW
 * or notation app. This is the honest way to hand a performance to another tool: MIDI
 * carries notes, not audio, and no fake "wav of the piano" is produced.
 *
 * Format 0 (single track), 480 ticks per quarter note, tempo meta event from the analysis.
 */

const TICKS_PER_QUARTER = 480;

function variableLength(value: number): number[] {
  const bytes = [value & 0x7f];
  let v = value >> 7;
  while (v > 0) {
    bytes.unshift((v & 0x7f) | 0x80);
    v >>= 7;
  }
  return bytes;
}

function u32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

function u16(value: number): number[] {
  return [(value >>> 8) & 0xff, value & 0xff];
}

export interface MidiChord {
  /** Seconds into the track. */
  start: number;
  /** Seconds. */
  end: number;
  /** MIDI note numbers. */
  notes: number[];
}

export interface MidiOptions {
  bpm: number;
  chords: MidiChord[];
  /** Seconds; used to place a final end-of-track. */
  duration: number;
  /** MIDI channel 0-15. */
  channel?: number;
}

export function buildMidiFile({ bpm, chords, duration, channel = 0 }: MidiOptions): Blob {
  const ticksPerSecond = (bpm / 60) * TICKS_PER_QUARTER;
  const track: number[] = [];

  // Tempo meta event: microseconds per quarter note.
  const microsecondsPerQuarter = Math.round(60_000_000 / bpm);
  track.push(0x00, 0xff, 0x51, 0x03);
  track.push(
    (microsecondsPerQuarter >> 16) & 0xff,
    (microsecondsPerQuarter >> 8) & 0xff,
    microsecondsPerQuarter & 0xff
  );

  // Track name.
  const name = "Soundbirdy chords";
  track.push(0x00, 0xff, 0x03, name.length, ...Array.from(name, (c) => c.charCodeAt(0)));

  // Build a sorted event list: note-on and note-off with absolute ticks, then delta-encode.
  interface Event {
    tick: number;
    data: number[];
    order: number; // note-offs before note-ons at the same tick
  }
  const events: Event[] = [];
  for (const chord of chords) {
    const startTick = Math.round(chord.start * ticksPerSecond);
    const endTick = Math.round(chord.end * ticksPerSecond);
    for (const note of chord.notes) {
      const pitch = Math.max(0, Math.min(127, Math.round(note)));
      events.push({ tick: startTick, data: [0x90 | channel, pitch, 96], order: 1 });
      events.push({ tick: endTick, data: [0x80 | channel, pitch, 0], order: 0 });
    }
  }
  events.sort((a, b) => a.tick - b.tick || a.order - b.order);

  let lastTick = 0;
  for (const event of events) {
    const delta = Math.max(0, event.tick - lastTick);
    track.push(...variableLength(delta), ...event.data);
    lastTick = event.tick;
  }

  // End of track, after the last note plus the tail of the track.
  const endTick = Math.round(duration * ticksPerSecond);
  track.push(...variableLength(Math.max(0, endTick - lastTick)), 0xff, 0x2f, 0x00);

  const header = [
    ...Array.from("MThd", (c) => c.charCodeAt(0)),
    ...u32(6), // header length
    ...u16(0), // format 0
    ...u16(1), // one track
    ...u16(TICKS_PER_QUARTER),
  ];

  const trackHeader = [
    ...Array.from("MTrk", (c) => c.charCodeAt(0)),
    ...u32(track.length),
  ];

  return new Blob([new Uint8Array([...header, ...trackHeader, ...track])], {
    type: "audio/midi",
  });
}
