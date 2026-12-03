"use client";

import React, { useRef, useState } from "react";
import {
  X,
  HardDrive,
  FolderOpen,
  Trash2,
  Edit2,
  Download,
  Upload,
  Check,
  Database,
  AlertCircle,
} from "lucide-react";
import { LocalSavedProject } from "@/lib/types";
import { formatSeconds } from "@/lib/musicTheory";

interface LocalProjectsModalProps {
  isOpen: boolean;
  projects: LocalSavedProject[];
  activeProjectId: string | null;
  storageInfo: { usageMb: number; quotaMb: number } | null;
  onClose: () => void;
  onSelectProject: (project: LocalSavedProject) => void;
  onRenameProject: (id: string, newName: string) => Promise<void>;
  onDeleteProject: (id: string) => Promise<void>;
  onExportProject: (project: LocalSavedProject) => void;
  onImportProjectFile: (file: File) => Promise<void>;
  onClearCachedAudio: (id: string) => Promise<void>;
}

export const LocalProjectsModal: React.FC<LocalProjectsModalProps> = ({
  isOpen,
  projects,
  activeProjectId,
  storageInfo,
  onClose,
  onSelectProject,
  onRenameProject,
  onDeleteProject,
  onExportProject,
  onImportProjectFile,
  onClearCachedAudio,
}) => {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [importError, setImportError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  if (!isOpen) return null;

  const handleFileImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportError(null);
    try {
      await onImportProjectFile(file);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : "Failed to import JSON project.");
    } finally {
      e.target.value = "";
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="flex max-h-[88vh] w-full max-w-3xl flex-col rounded-2xl border border-slate-700 bg-studio-900 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <HardDrive className="h-5 w-5 text-cyan-400" />
            <div>
              <h2 className="text-base font-bold text-white">
                Local Browser Projects ({projects.length})
              </h2>
              <p className="text-xs text-slate-400">
                Stored privately on this browser via IndexedDB — zero accounts, zero cloud database
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Local Storage Notice + Import Backup */}
        <div className="border-b border-slate-800/80 bg-studio-950/70 px-5 py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2 text-xs text-slate-300">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <span>
                Projects live <strong>only in this browser on this device</strong>. Clearing browser site data removes local saves, and projects do not sync across devices. Use{" "}
                <strong>Export JSON</strong> anytime to back up or move projects.
              </span>
            </div>

            <div className="flex items-center gap-2">
              {storageInfo && (
                <span className="rounded-md border border-slate-800 bg-studio-900 px-2.5 py-1 font-mono text-[11px] text-slate-400">
                  <Database className="mr-1 inline h-3 w-3 text-cyan-400" />
                  {storageInfo.usageMb} MB used
                </span>
              )}
              <input
                ref={fileRef}
                type="file"
                accept=".json,application/json"
                onChange={handleFileImport}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-cyan-400"
              >
                <Upload className="h-3.5 w-3.5" />
                Import Project JSON
              </button>
            </div>
          </div>

          {importError && (
            <p className="mt-2 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs text-rose-200">
              {importError}
            </p>
          )}
        </div>

        {/* Project List */}
        <div className="flex-1 space-y-2.5 overflow-y-auto p-5">
          {projects.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 py-12 text-center">
              <p className="text-sm font-medium text-slate-300">No locally saved projects yet</p>
              <p className="mt-1 text-xs text-slate-500">
                Every song you analyse is automatically saved to IndexedDB on this browser, or you can import a `.soundbirdy.json` backup.
              </p>
            </div>
          ) : (
            projects.map((proj) => {
              const isCurrent = proj.id === activeProjectId;
              const isRenaming = renamingId === proj.id;

              return (
                <div
                  key={proj.id}
                  className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3.5 transition ${
                    isCurrent
                      ? "border-cyan-400/60 bg-cyan-500/10"
                      : "border-slate-800 bg-studio-950/90 hover:border-slate-700"
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    {isRenaming ? (
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={renameDraft}
                          onChange={(e) => setRenameDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              onRenameProject(proj.id, renameDraft).then(() => setRenamingId(null));
                            }
                          }}
                          autoFocus
                          className="rounded-lg border border-cyan-400 bg-studio-900 px-2.5 py-1 text-sm text-white focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            onRenameProject(proj.id, renameDraft).then(() => setRenamingId(null))
                          }
                          className="rounded-lg bg-cyan-500 p-1.5 text-slate-950"
                        >
                          <Check className="h-4 w-4" />
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-bold text-white">{proj.name}</span>
                        {isCurrent && (
                          <span className="rounded bg-cyan-500/25 px-1.5 py-0.5 text-[10px] font-semibold text-cyan-200">
                            Open
                          </span>
                        )}
                        {proj.hasCachedAudio && (
                          <span className="rounded border border-emerald-500/30 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                            Offline Audio Cached
                          </span>
                        )}
                      </div>
                    )}

                    <div className="mt-1 flex flex-wrap items-center gap-2.5 text-xs text-slate-400">
                      <span>{proj.analysis.key.name}</span>
                      <span>·</span>
                      <span>{proj.analysis.tempo.bpm} BPM</span>
                      <span>·</span>
                      <span>{proj.analysis.chords.length} chords</span>
                      <span>·</span>
                      <span>{formatSeconds(proj.analysis.duration_seconds)}</span>
                      <span>·</span>
                      <span className="text-slate-500">
                        Saved {new Date(proj.updatedAt).toLocaleString()}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        onSelectProject(proj);
                        onClose();
                      }}
                      className="flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-white"
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      Open
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setRenamingId(proj.id);
                        setRenameDraft(proj.name);
                      }}
                      title="Rename project"
                      className="rounded-lg border border-slate-700 bg-studio-900 p-1.5 text-slate-300 hover:border-slate-500 hover:text-white"
                    >
                      <Edit2 className="h-3.5 w-3.5" />
                    </button>

                    <button
                      type="button"
                      onClick={() => onExportProject(proj)}
                      title="Export project JSON backup"
                      className="flex items-center gap-1 rounded-lg border border-slate-700 bg-studio-900 px-2.5 py-1.5 text-xs text-slate-200 hover:border-cyan-400 hover:text-cyan-200"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Export JSON
                    </button>

                    {proj.hasCachedAudio && (
                      <button
                        type="button"
                        onClick={() => onClearCachedAudio(proj.id)}
                        title="Free cached local audio blobs while keeping chords & lyrics"
                        className="rounded-lg border border-slate-700 bg-studio-900 px-2 py-1.5 text-[11px] text-slate-400 hover:border-amber-400 hover:text-amber-200"
                      >
                        Free Audio
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => onDeleteProject(proj.id)}
                      title="Delete local project"
                      className="rounded-lg border border-slate-800 bg-studio-900 p-1.5 text-rose-400 hover:border-rose-500 hover:bg-rose-500/15"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
