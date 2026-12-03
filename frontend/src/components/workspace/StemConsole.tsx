"use client";

import React from "react";
import { useStemPlayer, encodeWav, type StemTrack } from "@/lib/audio/useStemPlayer";

/**
 * StemConsole — the mixer.
 *
 * Laid out like a hardware console channel strip: a transport on top, then one column per
 * stem with a fader, mute and solo. No decorative meters — the only animation is the
 * playhead and the state that actually changes.
 */

const STEM_ORDER = ["vocals", "drums", "bass", "other", "guitar", "piano"];

export interface StemConsoleProps {
  stems: Record<string, { left: Float32Array; right: Float32Array }>;
  sampleRate: number;
  /** Optional waveform per stem, 0..1 normalised, for the mini-scope. */
  onSeekRequest?: (seconds: number) => void;
}

const STEM_META: Record<string, { label: string; colour: string }> = {
  vocals: { label: "Vocals", colour: "#c98a86" },
  drums: { label: "Drums", colour: "#8fa6a0" },
  bass: { label: "Bass", colour: "#8f95c4" },
  other: { label: "Other", colour: "#a6a08a" },
  guitar: { label: "Guitar", colour: "#b29a86" },
  piano: { label: "Piano", colour: "#9aa3b8" },
};

export function StemConsole({ stems, sampleRate }: StemConsoleProps) {
  const player = useStemPlayer();
  const loadedRef = React.useRef(false);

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
    loadedRef.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stems, sampleRate]);

  const { position, duration, playing } = player.state;
  const progress = duration > 0 ? position / duration : 0;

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

      <div className="rule my-4" />

      {/* ------------------------------------------------ channel strips */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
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
