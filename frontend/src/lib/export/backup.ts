/**
 * Project backup and restore.
 *
 * A backup is a self-contained JSON document with base64-encoded audio. JSON rather than a
 * zip because it needs no compression library, remains inspectable, and every field is
 * versioned. The trade-off is size: base64 adds 33%, which is stated in the UI rather than
 * hidden.
 *
 * This is the user's escape hatch from browser storage. If the origin's data is cleared,
 * the backup is the only copy — the product must never imply otherwise.
 */

import type { AnalysisResult } from "@/lib/analysis";
import type { StoredAudio } from "@/lib/storage/projects";

export const BACKUP_VERSION = 2;
export const BACKUP_MAGIC = "soundbirdy-project";

export interface ProjectBackup {
  magic: typeof BACKUP_MAGIC;
  version: number;
  exportedAt: string;
  project: {
    name: string;
    duration: number;
    bpm: number | null;
    keyName: string | null;
  };
  audio: { sampleRate: number; left: string; right: string };
  analysis: AnalysisResult | null;
  stems: Record<string, { left: string; right: string }> | null;
  /** Added in v2; absent in v1 files, which still load. */
  lyrics?: { lines: { start: number; end: number; text: string }[]; raw: string; source: string } | null;
}

function toBase64(data: Float32Array): string {
  const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  let binary = "";
  // Chunked to avoid blowing the argument limit on large buffers.
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function fromBase64(text: string): Float32Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Float32Array(bytes.buffer);
}

export function createBackup(input: {
  name: string;
  audio: StoredAudio;
  analysis: AnalysisResult | null;
  stems: Record<string, { left: Float32Array; right: Float32Array }> | null;
  lyrics?: { lines: { start: number; end: number; text: string }[]; raw: string; source: string } | null;
}): Blob {
  const backup: ProjectBackup = {
    magic: BACKUP_MAGIC,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    project: {
      name: input.name,
      duration: input.audio.left.length / input.audio.sampleRate,
      bpm: input.analysis?.bpm ?? null,
      keyName: input.analysis?.key.name ?? null,
    },
    audio: {
      sampleRate: input.audio.sampleRate,
      left: toBase64(input.audio.left),
      right: toBase64(input.audio.right),
    },
    analysis: input.analysis,
    stems: input.stems
      ? Object.fromEntries(
          Object.entries(input.stems).map(([name, stem]) => [
            name,
            { left: toBase64(stem.left), right: toBase64(stem.right) },
          ])
        )
      : null,
  };
  return new Blob([JSON.stringify(backup)], { type: "application/json" });
}

export interface RestoredProject {
  name: string;
  audio: StoredAudio;
  analysis: AnalysisResult | null;
  stems: Record<string, { left: Float32Array; right: Float32Array }> | null;
  /** Null for v1 backups, which predate lyrics. */
  lyrics: { lines: { start: number; end: number; text: string }[]; raw: string; source: string } | null;
}

/** Parse and validate a backup. Throws a specific message rather than failing obscurely. */
export async function readBackup(file: File | Blob): Promise<RestoredProject> {
  const text = await file.text();
  let parsed: ProjectBackup;
  try {
    parsed = JSON.parse(text) as ProjectBackup;
  } catch {
    throw new Error("That file is not valid JSON.");
  }
  if (parsed.magic !== BACKUP_MAGIC) {
    throw new Error("That file is not a Soundbirdy project backup.");
  }
  if (parsed.version > BACKUP_VERSION) {
    throw new Error(
      `This backup was made by a newer version (v${parsed.version}). Update the app to open it.`
    );
  }
  if (!parsed.audio?.left || !parsed.audio?.right) {
    throw new Error("This backup has no audio data.");
  }
  const left = fromBase64(parsed.audio.left);
  const right = fromBase64(parsed.audio.right);
  if (left.length !== right.length) {
    throw new Error("This backup is corrupt: channel lengths differ.");
  }
  const stems = parsed.stems
    ? Object.fromEntries(
        Object.entries(parsed.stems).map(([name, stem]) => [
          name,
          { left: fromBase64(stem.left), right: fromBase64(stem.right) },
        ])
      )
    : null;
  return {
    name: parsed.project?.name ?? "Restored project",
    audio: { left, right, sampleRate: parsed.audio.sampleRate },
    analysis: parsed.analysis ?? null,
    stems,
    // v1 files have no lyrics; that is a valid state, not an error.
    lyrics: parsed.lyrics ?? null,
  };
}

/** Trigger a browser download for a blob. */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Revoke on the next frame so Safari has time to start the download.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * A safe filename stem from a project name.
 *
 * Dots are dropped entirely rather than escaped: a name like "../../etc/passwd" must not be
 * able to produce a path fragment, and no legitimate project name needs a full stop.
 */
export function safeFilename(name: string): string {
  const cleaned = name
    .trim()
    .replace(/[^\w\- ]+/g, " ")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  return cleaned || "soundbirdy-project";
}
