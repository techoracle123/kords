/**
 * Local project storage.
 *
 * Projects live in IndexedDB on this device. Nothing is synced, uploaded, or shared, so
 * the schema is optimised for *reload resilience* rather than multi-device sync:
 *
 *   projects  { id, name, createdAt, updatedAt, duration, bpm, key, chordCount }
 *   audio     { projectId, name, sampleRate, left: Float32Array, right: Float32Array }
 *   analysis  { projectId, result }
 *   stems     { projectId, stems: Record<name, {left,right}> }
 *
 * Audio buffers are stored as raw Float32Array copies. IndexedDB stores typed arrays
 * structurally, so there is no base64 inflation, and a stereo minute of audio is ~21 MB —
 * a real cost that is surfaced to the user, never hidden.
 */

const DB_NAME = "soundbirdy";
const DB_VERSION = 2;

export interface ProjectSummary {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  duration: number;
  bpm: number | null;
  keyName: string | null;
  chordCount: number;
  hasStems: boolean;
  /** Approximate bytes of audio held for this project. */
  audioBytes: number;
}

export interface StoredAudio {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("projects")) {
        db.createObjectStore("projects", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("audio")) {
        db.createObjectStore("audio", { keyPath: "projectId" });
      }
      if (!db.objectStoreNames.contains("analysis")) {
        db.createObjectStore("analysis", { keyPath: "projectId" });
      }
      if (!db.objectStoreNames.contains("stems")) {
        db.createObjectStore("stems", { keyPath: "projectId" });
      }
      // v2: lyrics. Users' existing projects are untouched; the store is created empty.
      if (!db.objectStoreNames.contains("lyrics")) {
        db.createObjectStore("lyrics", { keyPath: "projectId" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB unavailable"));
  });
}

function tx<T>(
  db: IDBDatabase,
  stores: string[],
  mode: IDBTransactionMode,
  run: (tx: IDBTransaction) => IDBRequest<T> | void
): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(stores, mode);
    let request: IDBRequest<T> | void;
    try {
      request = run(transaction);
    } catch (err) {
      reject(err);
      return;
    }
    transaction.oncomplete = () =>
      resolve(request && "result" in request ? (request.result as T) : undefined);
    transaction.onerror = () => reject(transaction.error ?? new Error("Transaction failed"));
    transaction.onabort = () => reject(transaction.error ?? new Error("Transaction aborted"));
  });
}

export async function saveProject(input: {
  id?: string;
  name: string;
  audio: StoredAudio;
  analysis?: {
    bpm: number;
    keyName: string;
    chordCount: number;
    duration: number;
    result: unknown;
  };
  stems?: Record<string, { left: Float32Array; right: Float32Array }>;
  /** Timed lyric lines, plus the raw text so they can be edited again. */
  lyrics?: { lines: { start: number; end: number; text: string }[]; raw: string; source: string };
}): Promise<ProjectSummary> {
  const db = await openDb();
  const id = input.id ?? crypto.randomUUID();
  const now = Date.now();
  const duration = input.audio.left.length / input.audio.sampleRate;

  let audioBytes = (input.audio.left.byteLength + input.audio.right.byteLength);
  if (input.lyrics) {
    await tx(db, ["lyrics"], "readwrite", (t) =>
      t.objectStore("lyrics").put({ projectId: id, lyrics: input.lyrics })
    );
  }
  if (input.stems) {
    for (const stem of Object.values(input.stems)) {
      audioBytes += stem.left.byteLength + stem.right.byteLength;
    }
  }

  const summary: ProjectSummary = {
    id,
    name: input.name,
    createdAt: now,
    updatedAt: now,
    duration,
    bpm: input.analysis?.bpm ?? null,
    keyName: input.analysis?.keyName ?? null,
    chordCount: input.analysis?.chordCount ?? 0,
    hasStems: Boolean(input.stems),
    audioBytes,
  };

  await tx(db, ["projects"], "readwrite", (t) => t.objectStore("projects").put(summary));
  await tx(db, ["audio"], "readwrite", (t) =>
    t.objectStore("audio").put({
      projectId: id,
      sampleRate: input.audio.sampleRate,
      left: input.audio.left,
      right: input.audio.right,
    })
  );
  if (input.analysis) {
    await tx(db, ["analysis"], "readwrite", (t) =>
      t.objectStore("analysis").put({ projectId: id, ...input.analysis })
    );
  }
  if (input.stems) {
    await tx(db, ["stems"], "readwrite", (t) =>
      t.objectStore("stems").put({ projectId: id, stems: input.stems })
    );
  }
  db.close();
  return summary;
}

export async function listProjects(): Promise<ProjectSummary[]> {
  const db = await openDb();
  const all = (await tx<ProjectSummary[]>(db, ["projects"], "readonly", (t) =>
    t.objectStore("projects").getAll()
  )) ?? [];
  db.close();
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function loadProject(id: string) {
  const db = await openDb();
  const audio = (await tx<any>(db, ["audio"], "readonly", (t) =>
    t.objectStore("audio").get(id)
  )) as { left: Float32Array; right: Float32Array; sampleRate: number } | undefined;
  const analysis = await tx<any>(db, ["analysis"], "readonly", (t) =>
    t.objectStore("analysis").get(id)
  );
  const stems = await tx<any>(db, ["stems"], "readonly", (t) =>
    t.objectStore("stems").get(id)
  );
  const lyrics = await tx<any>(db, ["lyrics"], "readonly", (t) =>
    t.objectStore("lyrics").get(id)
  );
  db.close();
  return { audio, analysis, stems: stems?.stems, lyrics: lyrics?.lyrics };
}

export async function deleteProject(id: string): Promise<void> {
  const db = await openDb();
  for (const store of ["projects", "audio", "analysis", "stems", "lyrics"]) {
    await tx(db, [store], "readwrite", (t) => t.objectStore(store).delete(id));
  }
  db.close();
}

/** Rename without rewriting audio. */
export async function renameProject(id: string, name: string): Promise<void> {
  const db = await openDb();
  const summary = (await tx<ProjectSummary>(db, ["projects"], "readonly", (t) =>
    t.objectStore("projects").get(id)
  )) as ProjectSummary | undefined;
  if (summary) {
    summary.name = name;
    summary.updatedAt = Date.now();
    await tx(db, ["projects"], "readwrite", (t) => t.objectStore("projects").put(summary));
  }
  db.close();
}

/** Usage statistics for the storage panel. */
export async function storageUsage(): Promise<{
  quotaMb: number | null;
  usageMb: number | null;
  projectMb: number;
  projectCount: number;
}> {
  const projects = await listProjects();
  const projectMb = projects.reduce((sum, p) => sum + p.audioBytes, 0) / 1e6;
  let quotaMb: number | null = null;
  let usageMb: number | null = null;
  try {
    const estimate = await navigator.storage?.estimate?.();
    if (estimate?.quota) quotaMb = Math.round(estimate.quota / 1e6);
    if (estimate?.usage) usageMb = Math.round(estimate.usage / 1e6);
  } catch {
    /* estimates are optional */
  }
  return { quotaMb, usageMb, projectMb, projectCount: projects.length };
}

/**
 * Ask the browser to keep this origin's data. Without this, a storage-pressured browser
 * may evict projects, which would be a silent data loss.
 */
export async function requestPersistence(): Promise<boolean> {
  try {
    if (!navigator.storage?.persist) return false;
    if (await navigator.storage.persisted()) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

/** Save only the lyrics for an existing project; leaves audio and analysis untouched. */
export async function saveLyrics(
  projectId: string,
  lyrics: { lines: { start: number; end: number; text: string }[]; raw: string; source: string }
): Promise<void> {
  const db = await openDb();
  await tx(db, ["lyrics"], "readwrite", (t) =>
    t.objectStore("lyrics").put({ projectId, lyrics })
  );
  db.close();
}
