"use client";

/**
 * usePracticeEngine — the transport behind practice mode.
 *
 * Three separate problems, solved separately:
 *
 *   1. **A/B loop.** Every loop pass is a fresh bank of BufferSourceNodes started on one
 *      shared AudioContext time, exactly like the main transport, so all stems stay
 *      sample-locked across the wrap. Passes are scheduled ahead of the clock, because a
 *      silent gap at the loop point is far more noticeable than starting 50 ms early.
 *   2. **Slower tempo, same pitch.** The loop region is stretched once with WSOLA
 *      (`stretch.ts`) whenever the rate or the region changes, then played at its natural
 *      rate. No real-time pitch shifting and no drift between passes.
 *   3. **Count-in and click.** Scheduled on the same clock as the music, one or two bars
 *      before the loop starts, and re-scheduled every pass so the click never drifts.
 *
 * Position is always read back from the audio clock, never accumulated.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { beatGrid, beatInBar, countInSeconds, regionFrames, type LoopRegion } from "@/lib/practice";
import { wsola } from "./stretch";

export interface PracticeTrack {
  id: string;
  left: Float32Array;
  right: Float32Array;
  gain: number;
  muted: boolean;
  soloed: boolean;
}

export interface PracticeSettings {
  bpm: number;
  beatsPerBar: number;
  /** 1 = original tempo, 0.5 = half speed. Pitch is preserved. */
  rate: number;
  region: LoopRegion | null;
  metronome: boolean;
  countInBars: number;
}

export interface PracticeState {
  playing: boolean;
  /** 0 while counting in, then 1, 2, … for each completed loop pass. */
  pass: number;
  /** Buffer seconds inside the loop region. */
  position: number;
  /** Which beat of the bar the playhead is on (0 = downbeat). */
  beatInBar: number;
  /** Beats still to go before the loop starts; 0 once inside the loop. */
  countInBeatsLeft: number;
}

/** How far ahead loop passes are scheduled, in wall seconds. */
const LOOKAHEAD = 0.5;
/** How often the scheduler wakes up, in milliseconds. */
const PUMP_MS = 120;
/** Hard ceiling on loop passes scheduled per wake-up, so a bad span cannot explode. */
const MAX_PASSES_PER_PUMP = 4;

interface Voiced {
  source: AudioBufferSourceNode;
  gain: GainNode;
  /** Stem this voice belongs to; undefined for click voices. */
  stemId?: string;
}

/** Short band-limited tick: reads as a woodblock stick rather than a synth beep. */
function makeClick(ctx: AudioContext, accent: boolean): AudioBuffer {
  const rate = ctx.sampleRate;
  const length = Math.floor(rate * (accent ? 0.05 : 0.035));
  const buffer = ctx.createBuffer(1, length, rate);
  const data = buffer.getChannelData(0);
  const freq = accent ? 1750 : 1150;
  const w = Math.min(0.9, (2 * Math.PI * freq) / rate);
  const decay = accent ? 48 : 70;
  let seed = accent ? 0x2f6e2b1 : 0x7f4a7c15;
  let lp1 = 0;
  let lp2 = 0;
  for (let i = 0; i < length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const noise = seed / 0x3fffffff - 1;
    lp1 += w * (noise - lp1);
    lp2 += w * (lp1 - lp2);
    data[i] = lp2 * Math.exp(-i / (rate / decay)) * (accent ? 6 : 4);
  }
  return buffer;
}

/** Copy frames [from, to) out of a channel. Frame indices, not seconds. */
function slice(channel: Float32Array, from: number, to: number): Float32Array {
  const a = Math.max(0, Math.floor(from));
  const b = Math.min(channel.length, Math.ceil(to));
  return channel.slice(a, Math.max(a, b));
}

export function usePracticeEngine() {
  const ctxRef = useRef<AudioContext | null>(null);
  const masterRef = useRef<GainNode | null>(null);
  const tracksRef = useRef<PracticeTrack[]>([]);
  const voicesRef = useRef<Voiced[]>([]);
  const clickRef = useRef<{ accent: AudioBuffer; plain: AudioBuffer } | null>(null);

  const settingsRef = useRef<PracticeSettings>({
    bpm: 120,
    beatsPerBar: 4,
    rate: 1,
    region: null,
    metronome: true,
    countInBars: 0,
  });

  /** Stretched loop material for the current region/rate; null when stale. */
  const materialRef = useRef<{
    key: string;
    sampleRate: number;
    tracks: { id: string; left: Float32Array; right: Float32Array }[];
  } | null>(null);

  const anchorRef = useRef(0); // wall time of pass 0
  const nextPassRef = useRef(0); // index of the next pass to schedule
  const rafRef = useRef<number | null>(null);

  const [tracks, setTracks] = useState<PracticeTrack[]>([]);
  const [state, setState] = useState<PracticeState>({
    playing: false,
    pass: 0,
    position: 0,
    beatInBar: 0,
    countInBeatsLeft: 0,
  });
  const [volume, setVolumeState] = useState(0.9);
  const [preparing, setPreparing] = useState(false);

  const ensureContext = useCallback(() => {
    if (!ctxRef.current) {
      const ctx = new (window.AudioContext || (window as any).webkitAudioContext)({
        latencyHint: "interactive",
      });
      const master = ctx.createGain();
      master.gain.value = volume;
      master.connect(ctx.destination);
      ctxRef.current = ctx;
      masterRef.current = master;
      clickRef.current = { accent: makeClick(ctx, true), plain: makeClick(ctx, false) };
    }
    return ctxRef.current!;
  }, [volume]);

  const stopVoices = useCallback(() => {
    for (const voice of voicesRef.current) {
      try {
        voice.source.stop();
      } catch {
        /* already stopped */
      }
      voice.source.disconnect();
      voice.gain.disconnect();
    }
    voicesRef.current = [];
  }, []);

  const effectiveGain = useCallback((track: PracticeTrack, all: PracticeTrack[]) => {
    if (track.muted) return 0;
    const anySolo = all.some((t) => t.soloed);
    if (anySolo && !track.soloed) return 0;
    return track.gain;
  }, []);

  /**
   * Wall time of one loop pass: stretched frames ÷ the context rate they are played at.
   *
   * The divisor must be the AudioContext rate, because the stretched samples are copied
   * into a buffer created at that rate. Reading it from anything else (or falling back to
   * frames as if they were seconds) makes the pass look milliseconds long and the
   * scheduler fires thousands of times a second.
   */
  const passWall = useCallback(() => {
    const ctx = ctxRef.current;
    const material = materialRef.current;
    const frames = material?.tracks[0]?.left.length ?? 0;
    if (ctx && frames > 0) return frames / ctx.sampleRate;
    const region = settingsRef.current.region;
    if (!region) return 0;
    return (region.end - region.start) / settingsRef.current.rate;
  }, []);

  const prepareMaterial = useCallback(async () => {
    const region = settingsRef.current.region;
    const settings = settingsRef.current;
    const all = tracksRef.current;
    if (!region || all.length === 0) return null;
    const key = `${region.start.toFixed(3)}:${region.end.toFixed(3)}:${settings.rate}`;
    if (materialRef.current?.key === key) return materialRef.current;

    setPreparing(true);
    // Let the "preparing" state paint before the maths blocks the frame.
    await new Promise((resolve) => setTimeout(resolve, 16));
    // The loop region is in buffer *seconds* (it comes from the chord timeline); the
    // channels are indexed in frames.
    const rate = ctxRef.current?.sampleRate ?? 44100;
    const { from, to } = regionFrames(region, rate);
    const out: { id: string; left: Float32Array; right: Float32Array }[] = [];
    for (const track of all) {
      const left = slice(track.left, from, to);
      const right = slice(track.right, from, to);
      if (left.length === 0) continue;
      const [l, r] =
        Math.abs(settings.rate - 1) < 1e-6 ? [left, right] : wsola([left, right], settings.rate);
      out.push({ id: track.id, left: l, right: r });
    }
    materialRef.current = { key, sampleRate: ctxRef.current?.sampleRate ?? 44100, tracks: out };
    setPreparing(false);
    return materialRef.current;
  }, []);

  const toBuffer = useCallback(
    (ctx: AudioContext, source: { left: Float32Array; right: Float32Array }) => {
      const buffer = ctx.createBuffer(2, source.left.length, ctx.sampleRate);
      buffer.copyToChannel(source.left as Float32Array<ArrayBuffer>, 0);
      buffer.copyToChannel(source.right as Float32Array<ArrayBuffer>, 1);
      return buffer;
    },
    []
  );

  /** Schedule one loop pass and its clicks, starting at wall time `when`. */
  const schedulePass = useCallback(
    (when: number) => {
      const ctx = ctxRef.current;
      const master = masterRef.current;
      const material = materialRef.current;
      const settings = settingsRef.current;
      const region = settings.region;
      if (!ctx || !master || !material || !region) return;

      const all = tracksRef.current;
      for (const stem of material.tracks) {
        const track = all.find((t) => t.id === stem.id);
        if (!track) continue;
        const level = effectiveGain(track, all);
        if (level <= 0.0001) continue;
        const source = ctx.createBufferSource();
        source.buffer = toBuffer(ctx, stem);
        const gain = ctx.createGain();
        gain.gain.value = level;
        source.connect(gain).connect(master);
        source.start(when);
        voicesRef.current.push({ source, gain, stemId: stem.id });
      }

      if (settings.metronome && clickRef.current) {
        const span = material.tracks[0]?.left.length ?? 0;
        for (const beatTime of beatGrid(region.start, region.end, settings.bpm)) {
          const offset = (beatTime - region.start) / settings.rate;
          if (offset >= span / material.sampleRate) continue;
          const accent = beatInBar(beatTime, settings.bpm, settings.beatsPerBar) === 0;
          const source = ctx.createBufferSource();
          source.buffer = accent ? clickRef.current.accent : clickRef.current.plain;
          const gain = ctx.createGain();
          gain.gain.value = accent ? 0.3 : 0.18;
          source.connect(gain).connect(master);
          source.start(when + offset);
          voicesRef.current.push({ source, gain });
        }
      }
    },
    [effectiveGain, toBuffer]
  );

  const pump = useCallback(() => {
    const ctx = ctxRef.current;
    const span = passWall();
    if (!ctx || !(span > 0)) return;
    // 0.5 s of lead: schedule anything starting within 0.5 s, skip anything already gone.
    // MAX_PASSES_PER_PUMP is a hard budget: a wrong span must not be able to spawn a
    // thousand buffer sources before anyone notices.
    let budget = MAX_PASSES_PER_PUMP;
    while (
      budget-- > 0 &&
      anchorRef.current + nextPassRef.current * span < ctx.currentTime + LOOKAHEAD
    ) {
      const when = anchorRef.current + nextPassRef.current * span;
      if (when > ctx.currentTime - 0.08) schedulePass(Math.max(when, ctx.currentTime + 0.01));
      nextPassRef.current += 1;
    }
    // Drop voices that have finished so the array cannot grow without bound.
    if (voicesRef.current.length > 64) {
      voicesRef.current = voicesRef.current.filter((v) => v.source.buffer !== null);
      const keep = voicesRef.current.slice(-48);
      for (const v of voicesRef.current.slice(0, -48)) {
        try {
          v.source.stop();
        } catch {
          /* already stopped */
        }
        v.source.disconnect();
        v.gain.disconnect();
      }
      voicesRef.current = keep;
    }
  }, [passWall, schedulePass]);

  useEffect(() => {
    if (!state.playing) return;
    const id = window.setInterval(pump, PUMP_MS);
    return () => window.clearInterval(id);
  }, [state.playing, pump]);

  // Playhead and beat position come from the audio clock.
  useEffect(() => {
    if (!state.playing) return;
    const tick = () => {
      const ctx = ctxRef.current;
      const settings = settingsRef.current;
      const region = settings.region;
      const span = passWall();
      if (!ctx || !region || !(span > 0)) return;
      const elapsed = ctx.currentTime - anchorRef.current;

      if (elapsed < 0) {
        const beatWall = 60 / settings.bpm / settings.rate;
        setState((prev) => ({
          ...prev,
          pass: 0,
          position: region.start,
          beatInBar: 0,
          countInBeatsLeft: Math.max(0, Math.ceil(-elapsed / beatWall)),
        }));
        rafRef.current = requestAnimationFrame(tick);
        return;
      }
      const pass = Math.floor(elapsed / span);
      const into = elapsed - pass * span;
      const spanSeconds = region.end - region.start;
      // Wrap rather than clamp: the last frame of a pass and the first of the next are the
      // same moment, and clamping made the beat display jump back to 1 for one frame.
      const position = region.start + Math.min(spanSeconds - 1e-6, into * settings.rate);
      setState({
        playing: true,
        pass,
        position,
        beatInBar: beatInBar(into * settings.rate, settings.bpm, settings.beatsPerBar),
        countInBeatsLeft: 0,
      });
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [state.playing, passWall]);

  const play = useCallback(async () => {
    const region = settingsRef.current.region;
    if (!region || tracksRef.current.length === 0) return;
    const ctx = ensureContext();
    void ctx.resume();
    stopVoices();
    const material = await prepareMaterial();
    if (!material || material.tracks.length === 0) return;

    const settings = settingsRef.current;
    const span = passWall();
    const countIn = countInSeconds(settings.bpm, settings.rate, settings.countInBars);
    const startAt = ctx.currentTime + 0.08 + countIn;
    anchorRef.current = startAt;
    nextPassRef.current = 0;

    if (countIn > 0 && clickRef.current) {
      const beatWall = 60 / settings.bpm / settings.rate;
      const beats = Math.max(1, Math.round(countIn / beatWall));
      for (let i = 0; i < beats; i++) {
        const accent = i % settings.beatsPerBar === 0;
        const source = ctx.createBufferSource();
        source.buffer = accent ? clickRef.current.accent : clickRef.current.plain;
        const gain = ctx.createGain();
        gain.gain.value = accent ? 0.32 : 0.18;
        source.connect(gain).connect(masterRef.current!);
        source.start(startAt - (beats - i) * beatWall);
        voicesRef.current.push({ source, gain });
      }
    }

    setState({
      playing: true,
      pass: 0,
      position: region.start,
      beatInBar: 0,
      countInBeatsLeft: Math.round(countIn / (60 / settings.bpm / settings.rate)) || 0,
    });
    void span;
    // Schedule immediately; the interval takes over from here.
    pump();
    if (nextPassRef.current === 0) {
      schedulePass(startAt);
      nextPassRef.current = 1;
    }
  }, [ensureContext, passWall, prepareMaterial, pump, schedulePass, stopVoices]);

  const stop = useCallback(() => {
    stopVoices();
    nextPassRef.current = 0;
    const region = settingsRef.current.region;
    setState({
      playing: false,
      pass: 0,
      position: region?.start ?? 0,
      beatInBar: 0,
      countInBeatsLeft: 0,
    });
  }, [stopVoices]);

  const load = useCallback(
    (next: PracticeTrack[]) => {
      stopVoices();
      tracksRef.current = next;
      materialRef.current = null;
      setTracks(next);
    },
    [stopVoices]
  );

  /**
   * Apply gain/mute/solo from the mixer. Deliberately does NOT invalidate the stretched
   * loop: moving a fader while practising must change the level, not stop the music.
   */
  const syncMix = useCallback(
    (next: PracticeTrack[]) => {
      const previous = new Map(tracksRef.current.map((t) => [t.id, t]));
      tracksRef.current = next.map((t) => ({
        ...t,
        gain: previous.get(t.id)?.gain ?? t.gain,
        muted: previous.get(t.id)?.muted ?? t.muted,
        soloed: previous.get(t.id)?.soloed ?? t.soloed,
        left: previous.get(t.id)?.left ?? t.left,
        right: previous.get(t.id)?.right ?? t.right,
      }));
      const all = tracksRef.current;
      const ctx = ctxRef.current;
      if (!ctx) return;
      // Live voices: match the stem each voice belongs to. Voices are tagged with their id.
      for (const voice of voicesRef.current) {
        if (!voice.stemId) continue;
        const track = all.find((t) => t.id === voice.stemId);
        if (!track) continue;
        voice.gain.gain.setTargetAtTime(effectiveGain(track, all), ctx.currentTime, 0.01);
      }
    },
    [effectiveGain]
  );

  /** Change region, rate, tempo or click. Re-anchors if something structural changed. */
  const configure = useCallback(
    (patch: Partial<PracticeSettings>) => {
      const before = settingsRef.current;
      const next = { ...before, ...patch };
      settingsRef.current = next;
      // Compare values, not key presence: callers hand over the whole settings object on
      // every render, and toggling the click must not throw away the stretched loop.
      const structural =
        Math.abs(next.rate - before.rate) > 1e-6 ||
        next.bpm !== before.bpm ||
        !sameRegion(before.region, next.region);
      if (structural) materialRef.current = null;
      return { structural, next };
    },
    []
  );

  const setVolume = useCallback((value: number) => {
    setVolumeState(value);
    const ctx = ctxRef.current;
    if (masterRef.current && ctx) {
      masterRef.current.gain.setTargetAtTime(value, ctx.currentTime, 0.02);
    }
  }, []);

  useEffect(() => {
    return () => {
      stopVoices();
      void ctxRef.current?.close();
      ctxRef.current = null;
    };
  }, [stopVoices]);

  return {
    tracks,
    state,
    volume,
    preparing,
    load,
    play,
    stop,
    configure,
    syncMix,
    setVolume,
    passWall,
  };
}

function sameRegion(a: LoopRegion | null, b: LoopRegion | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return Math.abs(a.start - b.start) < 1e-3 && Math.abs(a.end - b.end) < 1e-3;
}
