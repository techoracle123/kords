"use client";

import React from "react";
import { useStemPlayer, encodeWav, type StemTrack } from "@/lib/audio/useStemPlayer";
import { usePracticeEngine, type PracticeSettings } from "@/lib/audio/usePracticeEngine";
import { PracticePanel } from "./PracticePanel";
import { chordAt, loopFromChords, snapToBar } from "@/lib/practice";

/**
 * StemConsole — the mixer.
 *
 * Laid out like a hardware console channel strip: a transport on top, then one column per
 * stem with a fader, mute and solo. No decorative meters — the only animation is the
 * playhead and the state that actually changes.
 */

const STEM_ORDER = ["vocals", "drums", "bass", "other", "guitar", "piano", "mix"];

export interface StemConsoleProps {
  stems: Record<string, { left: Float32Array; right: Float32Array }>;
  sampleRate: number;
  /** Chord spans and labels, so practice mode can loop the chord you selected. */
  chords?: { start: number; end: number; label: string }[];
  bpm?: number;
  /** Called with the chord index under the playhead while practising. */
  onChordChange?: (index: number) => void;
  /** Show the fader bank. False when only the untouched mix is loaded (no separation). */
  mixer?: boolean;
  /** Reported on every transport tick with the current position in buffer seconds. */
  onPosition?: (seconds: number) => void;
  /** Loop requested from outside (e.g. a click on the chord strip); bumped to re-apply. */
  loopRequest?: { index: number; nonce: number } | null;
}

const STEM_META: Record<string, { label: string; colour: string }> = {
  vocals: { label: "Vocals", colour: "#c98a86" },
  drums: { label: "Drums", colour: "#8fa6a0" },
  bass: { label: "Bass", colour: "#8f95c4" },
  other: { label: "Other", colour: "#a6a08a" },
  mix: { label: "Mix", colour: "#a6a08a" },
  guitar: { label: "Guitar", colour: "#b29a86" },
  piano: { label: "Piano", colour: "#9aa3b8" },
};

export function StemConsole({
  stems,
  sampleRate,
  chords = [],
  mixer = true,
  bpm = 120,
  onChordChange,
  onPosition,
  loopRequest = null,
}: StemConsoleProps) {
  const player = useStemPlayer();
  const practice = usePracticeEngine();
  const loadedRef = React.useRef(false);
  const practiceLoadedRef = React.useRef(false);

  const [settings, setSettings] = React.useState<PracticeSettings>({
    bpm: bpm || 120,
    beatsPerBar: 4,
    rate: 1,
    region: null,
    metronome: true,
    countInBars: 1,
  });
  const [selectedChord, setSelectedChord] = React.useState(0);

  // Tempo from analysis arrives after the panel mounts.
  React.useEffect(() => {
    if (bpm > 0) setSettings((s) => (s.bpm === bpm ? s : { ...s, bpm }));
  }, [bpm]);

  React.useEffect(() => {
    if (loadedRef.current) return;
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
    const tracks: StemTrack[] = Object.entries(stems)
      .filter(([id]) => STEM_ORDER.includes(id))
      .sort(([a], [b]) => STEM_ORDER.indexOf(a) - STEM_ORDER.indexOf(b))
      .map(([id, audio]) => {
        const buffer = ctx.createBuffer(2, audio.left.length, sampleRate);
        buffer.copyToChannel(audio.left as Float32Array<ArrayBuffer>, 0);
        buffer.copyToChannel(audio.right as Float32Array<ArrayBuffer>, 1);
        return { id, buffer, gain: 0.85, muted: false, soloed: false };
      });
    void ctx.close();
    player.load(tracks);
    practice.load(
      tracks.map((t) => ({
        id: t.id,
        left: stems[t.id].left,
        right: stems[t.id].right,
        gain: t.gain,
        muted: false,
        soloed: false,
      }))
    );
    loadedRef.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stems, sampleRate]);

  const { position, duration, playing } = player.state;
  const progress = duration > 0 ? position / duration : 0;

  // Mute/solo and levels are shared between the two transports: practising a stem focus
  // should behave exactly like muting it in the mixer.
  React.useEffect(() => {
    practice.syncMix(
      player.tracks.map((t) => ({
        id: t.id,
        left: stems[t.id].left,
        right: stems[t.id].right,
        gain: t.gain,
        muted: t.muted,
        soloed: t.soloed,
      }))
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [player.tracks]);

  const applySettings = React.useCallback(
    async (patch: Partial<PracticeSettings>) => {
      const merged = { ...settingsRef.current, ...patch };
      settingsRef.current = merged;
      setSettings(merged);
      const { structural } = practice.configure(patch);
      // A new loop or tempo mid-flight has to re-prepare its material; restart on the new
      // one rather than letting the current pass run out into silence.
      if (structural && practice.state.playing) {
        practice.stop();
        await practice.play();
      }
    },
    [practice]
  );
  const settingsRef = React.useRef(settings);
  React.useEffect(() => {
    settingsRef.current = settings;
    practice.configure(settings);
  }, [settings, practice]);

  // A chord clicked anywhere in the studio becomes the practice target.
  React.useEffect(() => {
    if (!loopRequest || chords.length === 0) return;
    const index = Math.min(loopRequest.index, chords.length - 1);
    setSelectedChord(index);
    const region = loopFromChords(chords, index);
    if (region) {
      const snapped = snapToBar(region, bpm);
      void applySettings({ region: snapped });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loopRequest?.nonce]);

  // Playing music moves the chord strip and the piano with it.
  React.useEffect(() => {
    if (!practice.state.playing || !onChordChange || chords.length === 0) return;
    const index = chordAt(chords, practice.state.position);
    setSelectedChord(index);
    onChordChange(index);
  }, [practice.state.position, practice.state.playing, chords, onChordChange]);

  React.useEffect(() => {
    practice.setVolume(player.volume);
  }, [player.volume, practice]);

  // The panel is the only thing that knows the playhead; report it so lyrics can follow.
  // While practising, the practice position is authoritative — it is the audible one.
  React.useEffect(() => {
    if (!onPosition) return;
    onPosition(practice.state.playing ? practice.state.position : position);
  }, [onPosition, practice.state.playing, practice.state.position, position]);

  const startPractice = async () => {
    player.pause();
    await practice.play();
  };

  const download = async () => {
    const mix = await player.renderMix();
    const blob = encodeWav(mix);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "soundbirdy-mix.wav";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="panel p-4">
      {/* ------------------------------------------------ practice */}
      {chords.length > 0 && (
        <div className="mb-4">
          <PracticePanel
            chords={chords}
            labels={chords.map((c) => c.label)}
            bpm={bpm}
            selected={selectedChord}
            settings={settings}
            state={practice.state}
            preparing={practice.preparing}
            onSelect={(index) => {
              setSelectedChord(index);
              const region = loopFromChords(chords, index);
              if (region) {
                const snapped = snapToBar(region, bpm);
                applySettings({ region: snapped });
              }
              onChordChange?.(index);
            }}
            onChange={applySettings}
            onPlay={startPractice}
            onStop={practice.stop}
          />
          <div className="rule mt-4" />
        </div>
      )}

      {/* ------------------------------------------------ transport */}
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={playing ? player.pause : player.play}
          className="flex h-9 w-9 items-center justify-center rounded-full border border-line bg-ink-800 text-paper transition hover:border-accent/50 hover:text-accent-bright"
          aria-label={playing ? "Pause" : "Play"}
        >
          {playing ? (
            <span className="flex gap-[3px]">
              <span className="block h-3 w-[3px] rounded-sm bg-current" />
              <span className="block h-3 w-[3px] rounded-sm bg-current" />
            </span>
          ) : (
            <span className="ml-[2px] block h-0 w-0 border-y-[5px] border-l-[8px] border-y-transparent border-l-current" />
          )}
        </button>

        <div className="tabular text-2xs text-paper-muted">
          <span className="text-paper">{formatTime(position)}</span>
          <span className="mx-1 text-paper-faint">/</span>
          <span className="text-paper-faint">{formatTime(duration)}</span>
        </div>

        {/* Scrub bar */}
        <div
          className="relative h-6 min-w-[8rem] flex-1 cursor-pointer"
          onPointerDown={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            player.seek(((e.clientX - rect.left) / rect.width) * duration);
          }}
        >
          <div className="absolute inset-x-0 top-1/2 h-[3px] -translate-y-1/2 rounded-full bg-ink-700">
            <div
              className="h-full rounded-full bg-accent/80"
              style={{ width: `${progress * 100}%` }}
            />
          </div>
          <div
            className="absolute top-1/2 h-3 w-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent-bright shadow"
            style={{ left: `${progress * 100}%` }}
          />
        </div>

        <div className="flex items-center gap-2">
          <span className="label-engraved text-[9px]">Master</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={player.volume}
            onChange={(e) => player.setVolume(Number(e.target.value))}
            className="h-1 w-20 cursor-pointer appearance-none rounded-full bg-ink-700
                       [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:w-3
                       [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full
                       [&::-webkit-slider-thumb]:bg-accent"
          />
          <button type="button" onClick={download} className="btn-ghost text-2xs">
            Export mix
          </button>
        </div>
      </div>

      {mixer && <div className="rule my-4" />}

      {/* ------------------------------------------------ channel strips */}
      <div className={`grid gap-3 ${mixer ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-1 sm:max-w-[260px]"}`}>
        {player.tracks.map((track) => {
          const meta = STEM_META[track.id] ?? { label: track.id, colour: "#8f95c4" };
          const anySolo = player.tracks.some((t) => t.soloed);
          const silenced = track.muted || (anySolo && !track.soloed);
          return (
            <div
              key={track.id}
              className={`rounded-lg border p-3 transition ${
                silenced ? "border-line-soft bg-ink-950/50" : "border-line bg-ink-850/60"
              }`}
            >
              <div className="flex items-center gap-2">
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ background: silenced ? "#2a2e36" : meta.colour }}
                />
                <span
                  className={`text-xs font-semibold ${
                    silenced ? "text-paper-faint" : "text-paper"
                  }`}
                >
                  {meta.label}
                </span>
              </div>

              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={track.gain}
                onChange={(e) => player.update(track.id, { gain: Number(e.target.value) })}
                aria-label={`${meta.label} level`}
                className="mt-3 h-1 w-full cursor-pointer appearance-none rounded-full bg-ink-700
                           [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:w-3
                           [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full
                           [&::-webkit-slider-thumb]:bg-paper"
                style={{
                  background: `linear-gradient(90deg, ${meta.colour} ${track.gain * 100}%, #262a31 ${
                    track.gain * 100
                  }%)`,
                }}
              />
              <div className="mt-2 flex justify-between text-[10px] tabular text-paper-faint">
                <span>{Math.round(track.gain * 100)}%</span>
              </div>

              <div className="mt-2 flex gap-1.5">
                <button
                  type="button"
                  onClick={() => player.update(track.id, { muted: !track.muted })}
                  data-active={track.muted}
                  className="toggle-pill flex-1 justify-center !px-1.5 !text-[10px]"
                >
                  M
                </button>
                <button
                  type="button"
                  onClick={() => player.update(track.id, { soloed: !track.soloed })}
                  data-active={track.soloed}
                  className="toggle-pill flex-1 justify-center !px-1.5 !text-[10px]"
                >
                  S
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export default StemConsole;
