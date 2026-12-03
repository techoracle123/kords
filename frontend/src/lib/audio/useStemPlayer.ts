"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * useStemPlayer — sample-accurate multi-stem transport.
 *
 * Why this is built on AudioBufferSourceNodes rather than <audio> elements: four or six
 * separately streamed elements drift apart by tens of milliseconds over a few minutes,
 * which makes "synchronised stems" a lie. All stem buffers share one AudioContext clock
 * and one start time, so they are locked to the sample.
 *
 * Position tracking uses the audio clock (`ctx.currentTime`), not a timer, so the playhead
 * cannot drift from what the user hears.
 */

export interface StemTrack {
  /** Stable id, e.g. "vocals". */
  id: string;
  buffer: AudioBuffer;
  gain: number;
  muted: boolean;
  soloed: boolean;
}

export interface UseStemPlayerOptions {
  /** Called when playback reaches the end of the longest stem. */
  onEnded?: () => void;
}

export interface StemPlayerState {
  playing: boolean;
  /** Seconds into the track. */
  position: number;
  duration: number;
}

interface Voice {
  stemId: string;
  source: AudioBufferSourceNode;
  gain: GainNode;
  /** Offset in the buffer that this voice started from. */
  offset: number;
  startTime: number;
}

export function useStemPlayer({ onEnded }: UseStemPlayerOptions = {}) {
  const ctxRef = useRef<AudioContext | null>(null);
  const masterRef = useRef<GainNode | null>(null);
  const tracksRef = useRef<StemTrack[]>([]);
  const voicesRef = useRef<Voice[]>([]);
  const startedAtRef = useRef(0);
  const offsetRef = useRef(0);
  const rafRef = useRef<number | null>(null);

  const [tracks, setTracks] = useState<StemTrack[]>([]);
  const [state, setState] = useState<StemPlayerState>({
    playing: false,
    position: 0,
    duration: 0,
  });
  const [volume, setVolumeState] = useState(0.9);

  const duration = Math.max(0, ...tracks.map((t) => t.buffer.duration));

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
    }
    return ctxRef.current!;
  }, [volume]);

  /** Effective gain for a stem, accounting for mute and solo. */
  const effectiveGain = useCallback((track: StemTrack, all: StemTrack[]) => {
    const anySolo = all.some((t) => t.soloed);
    if (track.muted) return 0;
    if (anySolo && !track.soloed) return 0;
    return track.gain;
  }, []);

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

  const applyGains = useCallback(() => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    const all = tracksRef.current;
    for (const voice of voicesRef.current) {
      const track = all.find((t) => t.id === voice.stemId);
      if (!track) continue;
      // Short ramp avoids clicks when soloing or muting during playback.
      voice.gain.gain.setTargetAtTime(effectiveGain(track, all), ctx.currentTime, 0.008);
    }
  }, [effectiveGain]);

  const startFrom = useCallback(
    (offset: number) => {
      const ctx = ensureContext();
      stopVoices();
      const all = tracksRef.current;
      // One shared start time for every stem: this is the synchronisation guarantee.
      const startAt = ctx.currentTime + 0.03;
      for (const track of all) {
        if (offset >= track.buffer.duration) continue;
        const source = ctx.createBufferSource();
        source.buffer = track.buffer;
        const gain = ctx.createGain();
        gain.gain.value = effectiveGain(track, all);
        source.connect(gain).connect(masterRef.current!);
        source.start(startAt, offset);
        voicesRef.current.push({ stemId: track.id, source, gain, offset, startTime: startAt });
      }
      startedAtRef.current = startAt;
      offsetRef.current = offset;
      setState({ playing: true, position: offset, duration });
    },
    [duration, effectiveGain, ensureContext, stopVoices]
  );

  const play = useCallback(() => {
    if (tracksRef.current.length === 0) return;
    void ensureContext().resume();
    startFrom(offsetRef.current >= duration - 0.05 ? 0 : offsetRef.current);
  }, [duration, ensureContext, startFrom]);

  const pause = useCallback(() => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    const elapsed = ctx.currentTime - startedAtRef.current;
    offsetRef.current = Math.max(0, Math.min(duration, offsetRef.current + Math.max(0, elapsed)));
    stopVoices();
    setState({ playing: false, position: offsetRef.current, duration });
  }, [duration, stopVoices]);

  const seek = useCallback(
    (seconds: number) => {
      const clamped = Math.max(0, Math.min(duration, seconds));
      offsetRef.current = clamped;
      if (state.playing) startFrom(clamped);
      else setState({ playing: false, position: clamped, duration });
    },
    [duration, startFrom, state.playing]
  );

  // Position follows the audio clock, and end-of-track is detected from it.
  useEffect(() => {
    if (!state.playing) return;
    const tick = () => {
      const ctx = ctxRef.current;
      if (!ctx) return;
      const elapsed = ctx.currentTime - startedAtRef.current;
      const position = offsetRef.current + Math.max(0, elapsed);
      if (position >= duration) {
        stopVoices();
        offsetRef.current = duration;
        setState({ playing: false, position: duration, duration });
        onEnded?.();
        return;
      }
      setState((prev) => ({ ...prev, position }));
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [state.playing, duration, onEnded, stopVoices]);

  const load = useCallback((next: StemTrack[]) => {
    stopVoices();
    tracksRef.current = next;
    offsetRef.current = 0;
    setTracks(next);
    setState({ playing: false, position: 0, duration: Math.max(0, ...next.map((t) => t.buffer.duration)) });
  }, [stopVoices]);

  const update = useCallback(
    (stemId: string, patch: Partial<Pick<StemTrack, "gain" | "muted" | "soloed">>) => {
      const next = tracksRef.current.map((t) => (t.id === stemId ? { ...t, ...patch } : t));
      tracksRef.current = next;
      setTracks(next);
      applyGains();
    },
    [applyGains]
  );

  const setVolume = useCallback((value: number) => {
    setVolumeState(value);
    if (masterRef.current && ctxRef.current) {
      masterRef.current.gain.setTargetAtTime(value, ctxRef.current.currentTime, 0.02);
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
    state: { ...state, duration },
    volume,
    load,
    play,
    pause,
    seek,
    update,
    setVolume,
    /** Export the mixed-down stereo result at the current gains. */
    renderMix: useCallback(async (): Promise<AudioBuffer> => {
      const all = tracksRef.current;
      const length = Math.max(0, ...all.map((t) => t.buffer.length));
      const sampleRate = all[0]?.buffer.sampleRate ?? 44100;
      const offline = new OfflineAudioContext(2, length, sampleRate);
      for (const track of all) {
        const gainValue = effectiveGain(track, all);
        if (gainValue <= 0) continue;
        const source = offline.createBufferSource();
        source.buffer = track.buffer;
        const gain = offline.createGain();
        gain.gain.value = gainValue * volume;
        source.connect(gain).connect(offline.destination);
        source.start(0);
      }
      return offline.startRendering();
    }, [effectiveGain, volume]),
  };
}

/** Encode an AudioBuffer as a 16-bit PCM WAV file. */
export function encodeWav(buffer: AudioBuffer): Blob {
  const channels = Math.min(2, buffer.numberOfChannels);
  const frames = buffer.length;
  const bytesPerSample = 2;
  const blockAlign = channels * bytesPerSample;
  const dataSize = frames * blockAlign;
  const out = new ArrayBuffer(44 + dataSize);
  const view = new DataView(out);

  const writeString = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeString(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeString(36, "data");
  view.setUint32(40, dataSize, true);

  const data: Float32Array[] = [];
  for (let ch = 0; ch < channels; ch++) data.push(buffer.getChannelData(ch));
  let offset = 44;
  for (let i = 0; i < frames; i++) {
    for (let ch = 0; ch < channels; ch++) {
      const sample = Math.max(-1, Math.min(1, data[ch][i]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([out], { type: "audio/wav" });
}
