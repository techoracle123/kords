/**
 * Built-in Web Audio polyphonic electric-piano synth + beat metronome click.
 * Zero external samples required; lets users play along on the Virtual Piano,
 * audition any detected chord voicing, and run a practice metronome.
 */
class StudioSynthEngine {
  private ctx: AudioContext | null = null;
  private activeVoices = new Map<number, { stop: () => void }>();

  private ensureContext(): AudioContext | null {
    if (typeof window === "undefined") return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  public midiToFreq(midi: number): number {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  public noteOn(midi: number, velocity = 0.7): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    this.noteOff(midi);

    const now = ctx.currentTime;
    const freq = this.midiToFreq(midi);

    const masterGain = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(Math.min(6200, freq * 6.5), now);
    filter.frequency.exponentialRampToValueAtTime(Math.max(400, freq * 2.1), now + 1.4);

    // Warm Rhodes-like FM/additive blend
    const osc1 = ctx.createOscillator();
    osc1.type = "triangle";
    osc1.frequency.setValueAtTime(freq, now);

    const osc2 = ctx.createOscillator();
    osc2.type = "sine";
    osc2.frequency.setValueAtTime(freq * 2, now);

    const g2 = ctx.createGain();
    g2.gain.setValueAtTime(0.24 * velocity, now);
    g2.gain.exponentialRampToValueAtTime(0.01, now + 0.55);

    masterGain.gain.setValueAtTime(0.0001, now);
    masterGain.gain.linearRampToValueAtTime(0.16 * velocity, now + 0.012);
    masterGain.gain.exponentialRampToValueAtTime(0.055 * velocity, now + 0.45);
    masterGain.gain.exponentialRampToValueAtTime(0.001, now + 2.8);

    osc1.connect(filter);
    osc2.connect(g2);
    g2.connect(filter);
    filter.connect(masterGain);
    masterGain.connect(ctx.destination);

    osc1.start(now);
    osc2.start(now);

    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      const t = ctx.currentTime;
      masterGain.gain.cancelScheduledValues(t);
      masterGain.gain.setValueAtTime(Math.max(0.0001, masterGain.gain.value), t);
      masterGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
      osc1.stop(t + 0.11);
      osc2.stop(t + 0.11);
    };

    this.activeVoices.set(midi, { stop });
  }

  public noteOff(midi: number): void {
    const voice = this.activeVoices.get(midi);
    if (voice) {
      voice.stop();
      this.activeVoices.delete(midi);
    }
  }

  public playChordPreview(midiNotes: number[], durationMs = 950): void {
    midiNotes.forEach((m, i) => {
      setTimeout(() => {
        this.noteOn(m, i === 0 ? 0.78 : 0.62);
      }, i * 18);
    });
    setTimeout(() => {
      midiNotes.forEach((m) => this.noteOff(m));
    }, durationMs);
  }

  public playMetronomeClick(isDownbeat = false): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(isDownbeat ? 1280 : 880, now);
    osc.frequency.exponentialRampToValueAtTime(isDownbeat ? 640 : 440, now + 0.035);
    gain.gain.setValueAtTime(isDownbeat ? 0.16 : 0.09, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.045);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.05);
  }
}

export const studioSynth = new StudioSynthEngine();
