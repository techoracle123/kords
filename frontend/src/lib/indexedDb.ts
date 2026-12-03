import {
  LocalSavedProject,
  MixableStemName,
  PracticeSettings,
  StemName,
} from "./types";

const DB_NAME = "soundbirdy_v1_local";
const DB_VERSION = 1;
const STORE_PROJECTS = "projects";
const STORE_AUDIO = "audio_blobs";

export function createDefaultPracticeSettings(duration = 16): PracticeSettings {
  const defaultStem = { volume: 1.0, pan: 0, muted: false, solo: false };
  const mix: Record<MixableStemName, typeof defaultStem> = {
    vocals: { ...defaultStem },
    drums: { ...defaultStem },
    bass: { ...defaultStem },
    other: { ...defaultStem },
  };
  return {
    playbackRate: 1.0,
    transposeSemitones: 0,
    loopEnabled: false,
    loopStart: 0,
    loopEnd: Math.min(duration, Math.max(4, Number((duration * 0.25).toFixed(2)))),
    metronomeEnabled: false,
    chordDisplayMode: "extended",
    listenSource: "stems",
    stemMix: mix,
  };
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === "undefined" || !window.indexedDB) {
      reject(new Error("IndexedDB is not available in this browser."));
      return;
    }
    const req = window.indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
        const store = db.createObjectStore(STORE_PROJECTS, { keyPath: "id" });
        store.createIndex("updatedAt", "updatedAt", { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_AUDIO)) {
        db.createObjectStore(STORE_AUDIO, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Failed to open IndexedDB"));
  });
}

export async function listLocalProjects(): Promise<LocalSavedProject[]> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PROJECTS, "readonly");
    const req = tx.objectStore(STORE_PROJECTS).getAll();
    req.onsuccess = () => {
      const items = (req.result as LocalSavedProject[]) || [];
      items.sort((a, b) => b.updatedAt - a.updatedAt);
      resolve(items);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function getLocalProject(id: string): Promise<LocalSavedProject | null> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PROJECTS, "readonly");
    const req = tx.objectStore(STORE_PROJECTS).get(id);
    req.onsuccess = () => resolve((req.result as LocalSavedProject) || null);
    req.onerror = () => reject(req.error);
  });
}

export async function saveLocalProject(project: LocalSavedProject): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PROJECTS, "readwrite");
    tx.objectStore(STORE_PROJECTS).put(project);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function renameLocalProject(id: string, newName: string): Promise<LocalSavedProject | null> {
  const existing = await getLocalProject(id);
  if (!existing) return null;
  const trimmed = newName.trim() || "Untitled Song";
  const updated: LocalSavedProject = {
    ...existing,
    name: trimmed,
    updatedAt: Date.now(),
    analysis: {
      ...existing.analysis,
      title: trimmed,
    },
  };
  await saveLocalProject(updated);
  return updated;
}

export async function deleteLocalProject(id: string): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_PROJECTS, STORE_AUDIO], "readwrite");
    tx.objectStore(STORE_PROJECTS).delete(id);
    tx.objectStore(STORE_AUDIO).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export interface CachedStemBlobsRecord {
  id: string;
  savedAt: number;
  blobs: Partial<Record<StemName, Blob>>;
}

export async function cacheProjectAudioBlobs(
  projectId: string,
  blobs: Partial<Record<StemName, Blob>>
): Promise<boolean> {
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const est = await navigator.storage.estimate();
      const totalBytes = Object.values(blobs).reduce((acc, b) => acc + (b?.size || 0), 0);
      if (est.quota && est.usage !== undefined && est.quota - est.usage < totalBytes + 20 * 1024 * 1024) {
        return false;
      }
    }
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_AUDIO, "readwrite");
      const record: CachedStemBlobsRecord = {
        id: projectId,
        savedAt: Date.now(),
        blobs,
      };
      tx.objectStore(STORE_AUDIO).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    const proj = await getLocalProject(projectId);
    if (proj && !proj.hasCachedAudio) {
      await saveLocalProject({ ...proj, hasCachedAudio: true });
    }
    return true;
  } catch {
    return false;
  }
}

export async function getCachedAudioBlobs(
  projectId: string
): Promise<Partial<Record<StemName, Blob>> | null> {
  try {
    const db = await openDatabase();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_AUDIO, "readonly");
      const req = tx.objectStore(STORE_AUDIO).get(projectId);
      req.onsuccess = () => {
        const rec = req.result as CachedStemBlobsRecord | undefined;
        resolve(rec?.blobs ?? null);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function clearCachedAudioBlobs(projectId: string): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_AUDIO, "readwrite");
    tx.objectStore(STORE_AUDIO).delete(projectId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  const proj = await getLocalProject(projectId);
  if (proj) {
    await saveLocalProject({ ...proj, hasCachedAudio: false, updatedAt: Date.now() });
  }
}

export async function estimateStorageUsage(): Promise<{ usageMb: number; quotaMb: number } | null> {
  if (typeof navigator === "undefined" || !navigator.storage?.estimate) return null;
  try {
    const { usage = 0, quota = 0 } = await navigator.storage.estimate();
    return {
      usageMb: Number((usage / (1024 * 1024)).toFixed(1)),
      quotaMb: Number((quota / (1024 * 1024)).toFixed(0)),
    };
  } catch {
    return null;
  }
}

export interface ExportedProjectEnvelope {
  schema: "soundbirdy.project.v1";
  exportedAt: string;
  project: LocalSavedProject;
}

export function exportProjectToJsonFile(project: LocalSavedProject): void {
  const payload: ExportedProjectEnvelope = {
    schema: "soundbirdy.project.v1",
    exportedAt: new Date().toISOString(),
    project: {
      ...project,
      hasCachedAudio: false, // JSON export carries lightweight metadata, chords, lyrics, key, BPM & stem envelopes
    },
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const slug = project.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "project";
  const a = document.createElement("a");
  a.href = url;
  a.download = `${slug}.soundbirdy.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export async function importProjectFromJsonFile(file: File): Promise<LocalSavedProject> {
  const raw = await file.text();
  const parsed = JSON.parse(raw);
  const candidate: LocalSavedProject | undefined =
    parsed?.schema === "soundbirdy.project.v1" ? parsed.project : parsed?.analysis ? parsed : undefined;

  if (!candidate || !candidate.analysis || !Array.isArray(candidate.analysis.chords)) {
    throw new Error("Invalid Soundbirdy project JSON file.");
  }

  const now = Date.now();
  const restored: LocalSavedProject = {
    ...candidate,
    id: candidate.id || `proj_${now}`,
    name: candidate.name || candidate.analysis.title || "Imported Project",
    createdAt: candidate.createdAt || now,
    updatedAt: now,
    hasCachedAudio: false,
    practice: candidate.practice || createDefaultPracticeSettings(candidate.analysis.duration_seconds),
  };

  await saveLocalProject(restored);
  return restored;
}
