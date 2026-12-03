"use client";

import React, { useEffect, useRef, useState } from "react";
import { Edit3, Upload, Download, Check, Clock, Info } from "lucide-react";
import { LyricsAnalysis } from "@/lib/types";
import {
  formatLyricsAsLrc,
  formatLyricsAsSrt,
  formatSeconds,
  parseLrcOrPlainText,
} from "@/lib/musicTheory";

interface LyricsPanelProps {
  lyrics: LyricsAnalysis;
  currentTime: number;
  duration: number;
  title: string;
  onSeek: (sec: number) => void;
  onUpdateLyrics: (updated: LyricsAnalysis) => void;
}

export const LyricsPanel: React.FC<LyricsPanelProps> = ({
  lyrics,
  currentTime,
  duration,
  title,
  onSeek,
  onUpdateLyrics,
}) => {
  const [editing, setEditing] = useState(false);
  const [draftText, setDraftText] = useState("");
  const activeLineRef = useRef<HTMLButtonElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const activeIdx = lyrics.lines.findIndex(
    (ln) => currentTime >= ln.start && currentTime < ln.end
  );

  useEffect(() => {
    if (!editing && activeLineRef.current) {
      activeLineRef.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [activeIdx, editing]);

  const startEditing = () => {
    const initial =
      lyrics.lines.length > 0
        ? lyrics.lines
            .map((ln) => {
              const m = Math.floor(ln.start / 60);
              const s = (ln.start - m * 60).toFixed(2).padStart(5, "0");
              return `[${String(m).padStart(2, "0")}:${s}]${ln.text}`;
            })
            .join("\n")
        : "";
    setDraftText(initial);
    setEditing(true);
  };

  const saveEdits = () => {
    const parsed = parseLrcOrPlainText(draftText, duration);
    onUpdateLyrics({
      available: parsed.length > 0,
      is_instrumental: parsed.length === 0,
      source: "user_edited",
      engine_label: "User Synchronized / Imported Lyrics",
      note: "Saved locally in this project's IndexedDB workspace.",
      language: lyrics.language || "en",
      lines: parsed,
    });
    setEditing(false);
  };

  const stampCurrentPlayheadLine = () => {
    const mins = Math.floor(currentTime / 60);
    const secs = (currentTime - mins * 60).toFixed(2).padStart(5, "0");
    const tag = `[${String(mins).padStart(2, "0")}:${secs}]`;
    setDraftText((prev) => {
      const lines = prev.split("\n");
      // Find first untimed non-empty line and prefix it with current timestamp
      const idx = lines.findIndex((l) => l.trim().length > 0 && !/^\[\d{1,2}:\d{2}/.test(l.trim()));
      if (idx !== -1) {
        lines[idx] = `${tag}${lines[idx].trim()}`;
        return lines.join("\n");
      }
      return prev ? `${prev}\n${tag}` : tag;
    });
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const raw = await file.text();
    const parsed = parseLrcOrPlainText(raw, duration);
    onUpdateLyrics({
      available: parsed.length > 0,
      is_instrumental: false,
      source: "user_edited",
      engine_label: `Imported (${file.name})`,
      note: "Imported directly into your local browser project.",
      language: "en",
      lines: parsed,
    });
    setEditing(false);
    e.target.value = "";
  };

  const downloadFile = (content: string, ext: string) => {
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "lyrics";
    const a = document.createElement("a");
    a.href = url;
    a.download = `${slug}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="rounded-2xl border border-slate-800 bg-studio-900/95 p-4 shadow-lg">
      {/* Header & Provenance */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-white">Synchronized Lyrics</h3>
            <span className="rounded-full border border-slate-700 bg-studio-950 px-2.5 py-0.5 text-[10px] font-medium text-cyan-300">
              {lyrics.engine_label}
            </span>
          </div>
          {lyrics.note && (
            <p className="mt-1 flex items-start gap-1 text-[11px] text-slate-400">
              <Info className="mt-0.5 h-3 w-3 shrink-0 text-slate-500" />
              <span>{lyrics.note}</span>
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <input
            ref={fileInputRef}
            type="file"
            accept=".lrc,.txt"
            onChange={handleImportFile}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center gap-1 rounded-lg border border-slate-700 bg-studio-850 px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:border-slate-500"
          >
            <Upload className="h-3.5 w-3.5" />
            Import .LRC / .TXT
          </button>

          {!editing ? (
            <button
              type="button"
              onClick={startEditing}
              className="flex items-center gap-1 rounded-lg border border-slate-700 bg-studio-850 px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:border-cyan-400"
            >
              <Edit3 className="h-3.5 w-3.5" />
              Edit / Sync
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={stampCurrentPlayheadLine}
                className="flex items-center gap-1 rounded-lg border border-amber-400/50 bg-amber-500/15 px-2.5 py-1 text-xs font-medium text-amber-200 hover:bg-amber-500/25"
                title="Prefix the next untimed lyric line with the current playback timestamp"
              >
                <Clock className="h-3.5 w-3.5" />
                Stamp {formatSeconds(currentTime, true)}
              </button>
              <button
                type="button"
                onClick={saveEdits}
                className="flex items-center gap-1 rounded-lg bg-cyan-500 px-2.5 py-1 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
              >
                <Check className="h-3.5 w-3.5" />
                Save Lyrics
              </button>
            </>
          )}

          {lyrics.lines.length > 0 && !editing && (
            <>
              <button
                type="button"
                onClick={() => downloadFile(formatLyricsAsLrc(lyrics, title), "lrc")}
                className="flex items-center gap-1 rounded-lg border border-slate-700 bg-studio-850 px-2 py-1 text-xs text-slate-300 hover:border-emerald-400 hover:text-emerald-200"
              >
                <Download className="h-3 w-3" />
                .LRC
              </button>
              <button
                type="button"
                onClick={() => downloadFile(formatLyricsAsSrt(lyrics), "srt")}
                className="flex items-center gap-1 rounded-lg border border-slate-700 bg-studio-850 px-2 py-1 text-xs text-slate-300 hover:border-emerald-400 hover:text-emerald-200"
              >
                <Download className="h-3 w-3" />
                .SRT
              </button>
            </>
          )}
        </div>
      </div>

      {/* Editor or Synchronized Reader */}
      {editing ? (
        <div className="space-y-2">
          <p className="text-xs text-slate-400">
            Paste plain lyrics or LRC lines (`[mm:ss.xx]lyric`). Press Play and click{" "}
            <strong className="text-amber-300">Stamp</strong> to tag each line live!
          </p>
          <textarea
            value={draftText}
            onChange={(e) => setDraftText(e.target.value)}
            rows={10}
            placeholder="[00:04.20]First line of the song&#10;[00:08.50]Second line of the song"
            className="w-full rounded-xl border border-slate-700 bg-studio-950 p-3 font-mono text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
          />
        </div>
      ) : lyrics.lines.length > 0 ? (
        <div className="max-h-72 space-y-1.5 overflow-y-auto rounded-xl border border-slate-800/80 bg-studio-950/90 p-3">
          {lyrics.lines.map((ln, idx) => {
            const isCurrent = idx === activeIdx;
            const isPast = currentTime >= ln.end;
            return (
              <button
                key={ln.index}
                ref={isCurrent ? activeLineRef : null}
                type="button"
                onClick={() => onSeek(ln.start + 0.01)}
                className={`flex w-full items-baseline gap-3 rounded-lg px-3 py-2 text-left transition ${
                  isCurrent
                    ? "bg-cyan-500/20 text-white ring-1 ring-cyan-400/50"
                    : isPast
                    ? "text-slate-400 hover:bg-slate-800/50 hover:text-slate-200"
                    : "text-slate-300 hover:bg-slate-800/50 hover:text-white"
                }`}
              >
                <span className="shrink-0 font-mono text-[11px] text-slate-500">
                  {formatSeconds(ln.start)}
                </span>
                <span className={`text-sm ${isCurrent ? "font-semibold text-cyan-100" : ""}`}>
                  {ln.words && ln.words.length > 0 && isCurrent
                    ? ln.words.map((w, wIdx) => {
                        const wordLit = currentTime >= w.start && currentTime <= w.end + 0.12;
                        return (
                          <span
                            key={wIdx}
                            className={wordLit ? "text-amber-300 underline decoration-amber-400/60" : ""}
                          >
                            {w.word}{" "}
                          </span>
                        );
                      })
                    : ln.text}
                </span>
              </button>
            );
          })}
        </div>
      ) : (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 bg-studio-950/60 py-10 text-center">
          <p className="text-sm font-medium text-slate-300">
            {lyrics.is_instrumental
              ? "Instrumental track — no vocal lyrics detected"
              : "No synchronized lyrics attached yet"}
          </p>
          <p className="mt-1 max-w-md text-xs text-slate-400">
            Import an `.lrc` file or click <strong>Edit / Sync</strong> to paste lyrics and stamp timestamps while listening.
          </p>
        </div>
      )}
    </div>
  );
};
