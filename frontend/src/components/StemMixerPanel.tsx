"use client";

import React from "react";
import { resolveBackendUrl } from "@/lib/apiBase";
import { Download, Disc3, Mic2, Drum, Waves, Music2, RotateCcw } from "lucide-react";
import {
  MixableStemName,
  PracticeSettings,
  StemChannelState,
  StemName,
  StemTrackInfo,
} from "@/lib/types";

interface StemMixerPanelProps {
  stems: Record<StemName, StemTrackInfo>;
  practice: PracticeSettings;
  stemLevels: Record<MixableStemName, number>;
  usingVirtualSynthFallback: boolean;
  onChangePractice: (updater: (prev: PracticeSettings) => PracticeSettings) => void;
}

const STEM_META: {
  key: MixableStemName;
  title: string;
  subtitle: string;
  accentText: string;
  accentBg: string;
  accentBar: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  {
    key: "vocals",
    title: "Vocals",
    subtitle: "Lead & Backing Voice",
    accentText: "text-rose-300",
    accentBg: "bg-rose-500/15 border-rose-500/30",
    accentBar: "bg-rose-400",
    icon: Mic2,
  },
  {
    key: "drums",
    title: "Drums",
    subtitle: "Kick, Snare & Percussion",
    accentText: "text-amber-300",
    accentBg: "bg-amber-500/15 border-amber-500/30",
    accentBar: "bg-amber-400",
    icon: Drum,
  },
  {
    key: "bass",
    title: "Bass",
    subtitle: "Low-End Harmonic Groove",
    accentText: "text-violet-300",
    accentBg: "bg-violet-500/15 border-violet-500/30",
    accentBar: "bg-violet-400",
    icon: Waves,
  },
  {
    key: "other",
    title: "Other",
    subtitle: "Keys, Guitars & Strings",
    accentText: "text-cyan-300",
    accentBg: "bg-cyan-500/15 border-cyan-500/30",
    accentBar: "bg-cyan-400",
    icon: Music2,
  },
];

export const StemMixerPanel: React.FC<StemMixerPanelProps> = ({
  stems,
  practice,
  stemLevels,
  usingVirtualSynthFallback,
  onChangePractice,
}) => {
  const anySolo = (Object.keys(practice.stemMix) as MixableStemName[]).some(
    (k) => practice.stemMix[k].solo
  );

  const updateChannel = (stem: MixableStemName, patch: Partial<StemChannelState>) => {
    onChangePractice((prev) => ({
      ...prev,
      listenSource: "stems",
      stemMix: {
        ...prev.stemMix,
        [stem]: { ...prev.stemMix[stem], ...patch },
      },
    }));
  };

  const applyMixPreset = (preset: "full" | "karaoke" | "acapella" | "drumless" | "bassless") => {
    onChangePractice((prev) => {
      const base = (): StemChannelState => ({ volume: 1.0, pan: 0, muted: false, solo: false });
      const next: Record<MixableStemName, StemChannelState> = {
        vocals: base(),
        drums: base(),
        bass: base(),
        other: base(),
      };
      if (preset === "karaoke") next.vocals.muted = true;
      if (preset === "acapella") next.vocals.solo = true;
      if (preset === "drumless") next.drums.muted = true;
      if (preset === "bassless") next.bass.muted = true;
      return {
        ...prev,
        listenSource: "stems",
        stemMix: next,
      };
    });
  };

  return (
    <div className="flex flex-col rounded-2xl border border-slate-800 bg-studio-900/95 p-4 shadow-lg">
      {/* Header + Stems vs Original Toggle */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-white">4-Stem Studio Mixer</h2>
          <p className="text-[11px] text-slate-400">
            Isolate, mute, solo, pan, or download individual stems
          </p>
        </div>

        <div className="inline-flex rounded-lg border border-slate-700 bg-studio-950 p-0.5 text-xs">
          <button
            type="button"
            onClick={() => onChangePractice((p) => ({ ...p, listenSource: "stems" }))}
            className={`rounded-md px-2.5 py-1 font-medium transition ${
              practice.listenSource === "stems"
                ? "bg-cyan-500 text-slate-950 shadow"
                : "text-slate-300 hover:text-white"
            }`}
          >
            Isolated Stems
          </button>
          <button
            type="button"
            onClick={() => onChangePractice((p) => ({ ...p, listenSource: "original" }))}
            className={`flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition ${
              practice.listenSource === "original"
                ? "bg-white text-slate-950 shadow"
                : "text-slate-300 hover:text-white"
            }`}
          >
            <Disc3 className="h-3.5 w-3.5" />
            Original
          </button>
        </div>
      </div>

      {/* Practice Mix Presets */}
      <div className="mb-3 flex flex-wrap gap-1.5">
        {[
          { id: "full", label: "Reset Mix" },
          { id: "karaoke", label: "Instrumental (No Vocals)" },
          { id: "acapella", label: "Vocals Only" },
          { id: "drumless", label: "No Drums" },
          { id: "bassless", label: "No Bass" },
        ].map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() =>
              applyMixPreset(item.id as "full" | "karaoke" | "acapella" | "drumless" | "bassless")
            }
            className="rounded-md border border-slate-700/80 bg-studio-850 px-2 py-1 text-[11px] font-medium text-slate-300 transition hover:border-slate-500 hover:text-white"
          >
            {item.id === "full" && <RotateCcw className="mr-1 inline h-3 w-3" />}
            {item.label}
          </button>
        ))}
      </div>

      {/* Stem Channels */}
      <div className="space-y-2.5">
        {STEM_META.map(({ key, title, subtitle, accentText, accentBg, accentBar, icon: Icon }) => {
          const ch = practice.stemMix[key];
          const info = stems[key];
          const isAudible =
            practice.listenSource === "stems" && !ch.muted && (!anySolo || ch.solo);
          const meterPct = Math.round((stemLevels[key] || 0) * 100);

          return (
            <div
              key={key}
              className={`rounded-xl border p-3 transition ${
                isAudible
                  ? "border-slate-700/90 bg-studio-850/90"
                  : "border-slate-800/70 bg-studio-950/60 opacity-65"
              }`}
            >
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className={`flex h-8 w-8 items-center justify-center rounded-lg border ${accentBg}`}>
                    <Icon className={`h-4 w-4 ${accentText}`} />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-white">{title}</span>
                      {info && (
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                          {Math.round(info.energy_ratio * 100)}% mix
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-slate-400">{subtitle}</p>
                  </div>
                </div>

                {/* Mute / Solo / Download */}
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => updateChannel(key, { muted: !ch.muted })}
                    title="Mute stem"
                    className={`h-7 w-7 rounded-md border text-xs font-bold transition ${
                      ch.muted
                        ? "border-rose-400 bg-rose-500 text-white"
                        : "border-slate-700 bg-studio-950 text-slate-300 hover:border-slate-500"
                    }`}
                  >
                    M
                  </button>
                  <button
                    type="button"
                    onClick={() => updateChannel(key, { solo: !ch.solo })}
                    title="Solo stem"
                    className={`h-7 w-7 rounded-md border text-xs font-bold transition ${
                      ch.solo
                        ? "border-amber-300 bg-amber-400 text-slate-950"
                        : "border-slate-700 bg-studio-950 text-slate-300 hover:border-slate-500"
                    }`}
                  >
                    S
                  </button>
                  {!usingVirtualSynthFallback && info?.download_url && (
                    <a
                      href={resolveBackendUrl(info.download_url)}
                      download
                      title={`Download ${title} WAV`}
                      className="flex h-7 w-7 items-center justify-center rounded-md border border-slate-700 bg-studio-950 text-slate-300 transition hover:border-cyan-400 hover:text-cyan-300"
                    >
                      <Download className="h-3.5 w-3.5" />
                    </a>
                  )}
                </div>
              </div>

              {/* Volume + Pan sliders */}
              <div className="grid grid-cols-12 items-center gap-2 text-[11px]">
                <span className="col-span-2 text-slate-400">Vol {Math.round(ch.volume * 100)}%</span>
                <input
                  type="range"
                  min={0}
                  max={1.25}
                  step={0.01}
                  value={ch.volume}
                  onChange={(e) => updateChannel(key, { volume: parseFloat(e.target.value) })}
                  aria-label={`${title} volume`}
                  className="col-span-6 h-1.5 cursor-pointer accent-cyan-400"
                />
                <span className="col-span-1 text-right text-slate-500">Pan</span>
                <input
                  type="range"
                  min={-1}
                  max={1}
                  step={0.05}
                  value={ch.pan}
                  onDoubleClick={() => updateChannel(key, { pan: 0 })}
                  onChange={(e) => updateChannel(key, { pan: parseFloat(e.target.value) })}
                  title="Stereo pan (double-click to center)"
                  aria-label={`${title} pan`}
                  className="col-span-3 h-1.5 cursor-pointer accent-slate-400"
                />
              </div>

              {/* Live Stem Level Meter */}
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-studio-950">
                <div
                  style={{ width: `${meterPct}%` }}
                  className={`h-full rounded-full transition-all duration-75 ${accentBar}`}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
