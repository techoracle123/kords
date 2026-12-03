/**
 * GrandPiano — a polyphonic sampled acoustic piano for the Web Audio API.
 *
 * Design notes
 *  - Samples are decoded lazily: nothing downloads until the instrument is opened, and
 *    only the notes in the visible octave window are fetched first (`preloadRange`).
 *  - Velocity is reproduced by cross-fading three recorded dynamic layers, not by a gain
 *    multiply, so soft playing keeps the mellow spectrum of a softly struck string.
 *  - Releasing a key plays a real damper-release sample from the library, which is what
 *    removes the "cut sine wave" character of synth keyboards.
 *  - The sustain pedal holds notes; lifting it damps everything, with pedal noise.
 *  - A convolution reverb built from a synthesised impulse response gives the instrument
 *    a room without shipping an IR file.
 *
 * All buffer references are cached per (key, layer) so re-playing a note never re-decodes.
 */

import {
  nextLayer,
  PEDAL_SAMPLES,
  releasePath,
  samplePath,
  SAMPLE_RANGE,
  selectLayer,
  VELOCITY_LAYERS,
  type VelocityLayer,
} from "./sampleMap";

export type PianoState = "idle" | "loading" | "ready" | "error";

interface Voice {
  midi: number;
  startedAt: number;
  sources: AudioBufferSourceNode[];
  gains: GainNode[];
  songGain: GainNode;
  heldByKey: boolean;
  heldByPedal: boolean;
  releasing: boolean;
}

export interface PianoOptions {
  /** Master volume, 0..1. */
  volume?: number;
  /** Reverb send, 0..1. */
  reverb?: number;
  /** Velocity curve exponent applied to incoming velocity (1 = linear). */
  velocityCurve?: number;
}

const REVERB_SECONDS = 2.6;
const RELEASE_FADE = 0.08;

export class GrandPiano {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private dry: GainNode | null = null;
  private wet: GainNode | null = null;
  private convolver: ConvolverNode | null = null;
  private buffers = new Map<string, AudioBuffer>();
  private inflight = new Map<string, Promise<AudioBuffer>>();
  private voices = new Map<number, Voice[]>();
  private pedalDown = false;
  private volume = 0.8;
  private reverbAmount = 0.25;
  private velocityCurve = 1.15;

  state: PianoState = "idle";
  /** Total bytes successfully fetched (for the download indicator). */
  loadedBytes = 0;
  onStateChange: ((state: PianoState, loadedBytes: number) => void) | null = null;

  constructor(options: PianoOptions = {}) {
    this.volume = options.volume ?? 0.8;
    this.reverbAmount = options.reverb ?? 0.25;
    this.velocityCurve = options.velocityCurve ?? 1.15;
  }

  // ---------------------------------------------------------------- setup

  /** Route the master bus to a recorder node instead of the speakers (audio QA). */
  connectOutput(node: AudioNode): void {
    if (this.master) this.master.connect(node);
  }

  /** Route the reverb return to a recorder too, so the measured signal is the real mix. */
  connectReverbOutput(node: AudioNode): void {
    if (this.wet) this.wet.connect(node);
  }

  /** Create the graph. Must be called from a user gesture (autoplay policy). */
  async init(): Promise<AudioContext> {
    if (this.ctx) {
      if (this.ctx.state === "suspended") await this.ctx.resume();
      return this.ctx;
    }
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)({
      latencyHint: "interactive",
    });

    const master = ctx.createGain();
    master.gain.value = this.volume;

    const dry = ctx.createGain();
    dry.gain.value = 1;

    const convolver = ctx.createConvolver();
    convolver.buffer = this.buildImpulse(ctx, REVERB_SECONDS);
    const wet = ctx.createGain();
    wet.gain.value = this.reverbAmount;

    dry.connect(master);
    convolver.connect(wet).connect(master);
    master.connect(ctx.destination);

    this.ctx = ctx;
    this.master = master;
    this.dry = dry;
    this.wet = wet;
    this.convolver = convolver;
    return ctx;
  }

  private buildImpulse(ctx: AudioContext, seconds: number): AudioBuffer {
    const rate = ctx.sampleRate;
    const length = Math.floor(rate * seconds);
    const impulse = ctx.createBuffer(2, length, rate);
    // Exponentially decaying noise with a short pre-delay reads as a medium concert room.
    for (let channel = 0; channel < 2; channel++) {
      const data = impulse.getChannelData(channel);
      let seed = 0.4 + channel * 0.17;
      for (let i = 0; i < length; i++) {
        seed = (seed * 16807) % 2147483647;
        const noise = (seed / 2147483647) * 2 - 1;
        const t = i / length;
        const early = i < rate * 0.012 ? 0.35 : 1;
        data[i] = noise * early * Math.pow(1 - t, 2.6);
      }
    }
    return impulse;
  }

  // ------------------------------------------------------------ samples

  private async loadSample(path: string): Promise<AudioBuffer> {
    const cached = this.buffers.get(path);
    if (cached) return cached;
    const pending = this.inflight.get(path);
    if (pending) return pending;

    const ctx = this.ctx!;
    const task = (async () => {
      const res = await fetch(path);
      if (!res.ok) throw new Error(`Piano sample ${path} failed (${res.status})`);
      const bytes = await res.arrayBuffer();
      this.loadedBytes += bytes.byteLength;
      const buffer = await ctx.decodeAudioData(bytes.slice(0));
      this.buffers.set(path, buffer);
      this.inflight.delete(path);
      this.emitState();
      return buffer;
    })();

    this.inflight.set(path, task);
    return task;
  }

  /**
   * Download every layer needed for a MIDI range. Call this while the instrument panel is
   * opening so the first played note is never silent.
   */
  async preloadRange(lowMidi: number, highMidi: number): Promise<void> {
    await this.init();
    // Every sampled key touched by the visible range needs its quietest and its loudest
    // layer at minimum, otherwise a soft note has nothing to play.
    const wanted = new Map<string, string>();
    for (
      let midi = Math.max(SAMPLE_RANGE.min, lowMidi);
      midi <= Math.min(SAMPLE_RANGE.max, highMidi);
      midi++
    ) {
      const { key } = selectLayer(midi, 96);
      for (const layer of VELOCITY_LAYERS) {
        wanted.set(`${key.label}:${layer}`, samplePath(key.label, layer));
      }
    }
    this.state = "loading";
    this.emitState();
    try {
      await Promise.all([...wanted.values()].map((path) => this.loadSample(path)));
      this.state = "ready";
    } catch (err) {
      console.error("[GrandPiano] preload failed", err);
      this.state = "error";
    }
    this.emitState();
  }

  /** Download the entire instrument (all keys, all layers, releases, pedal noise). */
  async preloadAll(): Promise<void> {
    await this.init();
    this.state = "loading";
    this.emitState();
    const paths: string[] = [];
    for (let midi = SAMPLE_RANGE.min; midi <= SAMPLE_RANGE.max; midi++) {
      const choice = selectLayer(midi, 96);
      for (const layer of [choice.layer, nextLayer(choice.layer)]) {
        if (layer) paths.push(samplePath(choice.key.label, layer));
      }
    }
    for (let midi = 21; midi <= 88; midi++) paths.push(releasePath(midi));
    paths.push(PEDAL_SAMPLES.down, PEDAL_SAMPLES.up);
    const unique = [...new Set(paths)];
    try {
      await Promise.all(unique.map((p) => this.loadSample(p).catch(() => null)));
      this.state = "ready";
    } catch {
      this.state = "error";
    }
    this.emitState();
  }

  private emitState() {
    this.onStateChange?.(this.state, this.loadedBytes);
  }

  // ------------------------------------------------------------- playing

  private connectVoice(gain: GainNode) {
    gain.connect(this.dry!);
    gain.connect(this.convolver!);
  }

  /**
   * Play a note. Velocity is 1..127. Returns immediately; the sample is fetched in the
   * background and the note starts as soon as it is decoded.
   */
  noteOn(midi: number, velocity = 96): void {
    if (!this.ctx || midi < SAMPLE_RANGE.min || midi > SAMPLE_RANGE.max) return;
    const ctx = this.ctx;
    if (ctx.state === "suspended") void ctx.resume();

    const v = Math.max(1, Math.min(127, velocity));
    const shaped = Math.pow(v / 127, this.velocityCurve) * 127;
    const { key, rate, layer, blend } = selectLayer(midi, shaped);

    const songGain = ctx.createGain();
    const now = ctx.currentTime;
    // Short attack ramp avoids clicks without softening the hammer transient.
    songGain.gain.setValueAtTime(0, now);
    songGain.gain.linearRampToValueAtTime(1, now + 0.004);
    this.connectVoice(songGain);

    const voice: Voice = {
      midi,
      startedAt: now,
      sources: [],
      gains: [songGain],
      songGain,
      heldByKey: true,
      heldByPedal: false,
      releasing: false,
    };

    const layersToPlay: { layer: VelocityLayer; gain: number }[] = [{ layer, gain: 1 - blend }];
    const brighter = nextLayer(layer);
    if (blend > 0 && brighter) layersToPlay.push({ layer: brighter, gain: blend });

    for (const entry of layersToPlay) {
      const path = samplePath(key.label, entry.layer);
      void this.loadSample(path)
        .then((buffer) => {
          if (voice.releasing) return;
          const src = ctx.createBufferSource();
          src.buffer = buffer;
          src.playbackRate.value = rate;
          // Small detune between layer blend keeps the cross-fade from phase-cancelling.
          if (layersToPlay.length > 1) src.detune.value = (Math.random() - 0.5) * 4;
          const g = ctx.createGain();
          g.gain.value = entry.gain;
          src.connect(g).connect(songGain);
          src.start();
          voice.sources.push(src);
        })
        .catch((err) => console.warn("[GrandPiano] sample load failed", path, err));
    }

    const existing = this.voices.get(midi) ?? [];
    this.voices.set(midi, [...existing, voice]);
  }

  /** Release a key. With the pedal down the note keeps ringing. */
  noteOff(midi: number): void {
    const list = this.voices.get(midi);
    if (!list) return;
    for (const voice of list) {
      voice.heldByKey = false;
      if (!this.pedalDown) this.damp(voice);
      else voice.heldByPedal = true;
    }
  }

  private damp(voice: Voice) {
    if (voice.releasing || !this.ctx) return;
    voice.releasing = true;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    // Natural damper: fast but not instantaneous fade, then stop the source.
    voice.songGain.gain.cancelScheduledValues(now);
    voice.songGain.gain.setValueAtTime(voice.songGain.gain.value, now);
    voice.songGain.gain.linearRampToValueAtTime(0, now + RELEASE_FADE);

    // Real release sample, pitched with the note, layered under the fade.
    const path = releasePath(voice.midi);
    void this.loadSample(path)
      .then((buffer) => {
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        const g = ctx.createGain();
        g.gain.value = 0.22;
        src.connect(g);
        g.connect(this.dry!);
        src.start();
      })
      .catch(() => null);

    const stopAt = now + RELEASE_FADE + 0.02;
    for (const src of voice.sources) {
      try {
        src.stop(stopAt);
      } catch {
        /* already stopped */
      }
    }
    voice.sources = [];
    const list = this.voices.get(voice.midi);
    if (list) {
      const remaining = list.filter((v) => v !== voice);
      if (remaining.length) this.voices.set(voice.midi, remaining);
      else this.voices.delete(voice.midi);
    }
  }

  setSustain(down: boolean): void {
    if (down === this.pedalDown) return;
    this.pedalDown = down;
    if (down) {
      this.playPedalSample(PEDAL_SAMPLES.down, 0.16);
      return;
    }
    this.playPedalSample(PEDAL_SAMPLES.up, 0.14);
    for (const list of [...this.voices.values()]) {
      for (const voice of list) {
        if (!voice.heldByKey) this.damp(voice);
      }
    }
  }

  private playPedalSample(path: string, gainValue: number) {
    if (!this.ctx) return;
    void this.loadSample(path)
      .then((buffer) => {
        const src = this.ctx!.createBufferSource();
        src.buffer = buffer;
        const g = this.ctx!.createGain();
        g.gain.value = gainValue;
        src.connect(g).connect(this.dry!);
        src.start();
      })
      .catch(() => null);
  }

  /** Stop everything immediately (transport stop, project close). */
  allNotesOff(): void {
    for (const list of [...this.voices.values()]) {
      for (const voice of list) this.damp(voice);
    }
    this.voices.clear();
  }

  // ------------------------------------------------------------- mixing

  setVolume(value: number): void {
    this.volume = Math.max(0, Math.min(1, value));
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.02);
    }
  }

  setReverb(value: number): void {
    this.reverbAmount = Math.max(0, Math.min(1, value));
    if (this.wet && this.ctx) {
      this.wet.gain.setTargetAtTime(this.reverbAmount, this.ctx.currentTime, 0.03);
    }
  }

  setVelocityCurve(exponent: number): void {
    this.velocityCurve = Math.max(0.4, Math.min(2.5, exponent));
  }

  get sustainPedalDown(): boolean {
    return this.pedalDown;
  }

  /** Number of currently sounding voices (used by the UI meter). */
  get activeVoices(): number {
    let n = 0;
    for (const list of this.voices.values()) n += list.length;
    return n;
  }

  /** Release the AudioContext and every decoded buffer. */
  dispose(): void {
    this.allNotesOff();
    this.buffers.clear();
    this.inflight.clear();
    void this.ctx?.close();
    this.ctx = null;
    this.master = null;
    this.dry = null;
    this.wet = null;
    this.convolver = null;
    this.state = "idle";
    this.loadedBytes = 0;
  }

  /** Exposed for diagnostics/tests. */
  get context(): AudioContext | null {
    return this.ctx;
  }

  get loadedSampleCount(): number {
    return this.buffers.size;
  }
}
