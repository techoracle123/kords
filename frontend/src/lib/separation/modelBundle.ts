/**
 * Model bundle format and source registry.
 *
 * Large browser models are shipped as a *piece bundle*: the ONNX graph is split at module
 * boundaries into many small prototypes, which keeps peak memory low (each piece is
 * loaded, run, and released in turn). The container is:
 *
 *   "SSPC1\0\0\0" | uint32le header length | JSON header | piece payload
 *
 * The JSON header carries the graph's global input/output tensor names plus, for every
 * piece, its input names, output names, and byte offset/length inside the payload.
 *
 * Every model is pinned to a version and a sha256. Nothing is executed before the hash
 * matches; a mismatch is a hard failure, never a warning.
 */

export const BUNDLE_MAGIC = "SSPC1";

export interface ModelPiece {
  inputs: string[];
  outputs: string[];
  offset: number;
  length: number;
}

export interface BundleHeader {
  version?: number;
  input: string;
  output: string;
  pieces: ModelPiece[];
}

export interface ParsedBundle {
  header: BundleHeader;
  /** Byte offset where the piece payload begins. */
  payloadStart: number;
  bytes: Uint8Array;
}

/** Parse the container. Throws on anything that is not an intact bundle. */
export function parseBundle(bytes: Uint8Array): ParsedBundle {
  const magic = String.fromCharCode(...bytes.subarray(0, 5));
  if (magic !== BUNDLE_MAGIC) {
    throw new Error(`Not a model bundle (magic "${magic}")`);
  }
  const headerLength = new DataView(bytes.buffer, bytes.byteOffset + 8, 4).getUint32(0, true);
  const headerBytes = bytes.subarray(12, 12 + headerLength);
  const header = JSON.parse(new TextDecoder().decode(headerBytes)) as BundleHeader;
  if (!Array.isArray(header.pieces) || header.pieces.length === 0) {
    throw new Error("Model bundle has no pieces");
  }
  // Pieces must tile the payload contiguously, otherwise offsets are corrupt.
  let expected = 0;
  for (const piece of header.pieces) {
    if (piece.offset !== expected) {
      throw new Error(`Model bundle is corrupt (gap at piece offset ${piece.offset})`);
    }
    expected += piece.length;
  }
  return { header, payloadStart: 12 + headerLength, bytes };
}

/** The raw ONNX bytes for one piece, as a standalone session buffer. */
export function pieceBytes(bundle: ParsedBundle, index: number): Uint8Array {
  const piece = bundle.header.pieces[index];
  const start = bundle.payloadStart + piece.offset;
  return bundle.bytes.subarray(start, start + piece.length);
}

export interface ModelSource {
  id: string;
  name: string;
  /** Human-readable provenance, shown in the UI. */
  attribution: string;
  url: string;
  /** Fallback mirrors, tried in order. */
  mirrors?: string[];
  /**
   * When set, the model is the concatenation of `url` with the index replaced by 0..n-1.
   * Splitting is required by hosts with a per-file size limit (Cloudflare Pages: 25 MiB).
   */
  partCount?: number;
  bytes: number;
  sha256: string;
  stems: string[];
  license: string;
  /** Engine contract. */
  sampleRate: number;
  /** Samples per inference window (per channel). */
  windowSamples: number;
}

/**
 * Registered models. A model may only be used if every byte matches `sha256`.
 * Values below were verified by hashing the published artefact.
 */
export const MODELS: Record<string, ModelSource> = {
  "htdemucs-6s-pieces": {
    id: "htdemucs-6s-pieces",
    name: "HT-Demucs 6-stem (piece bundle)",
    attribution:
      "HT-Demucs by Défossez et al. (Meta AI, MIT). Piece bundle built by StemStudio.",
    // The bundle is served as <25 MiB parts so Cloudflare Pages accepts each file.
    url: "/models/htdemucs_6s.pieces.bin.part0",
    partCount: 6,
    mirrors: [],
    bytes: 143411590,
    sha256: "4df9bbbeb6c14cdd91ef7f242c0277a0098912526a9fcb8d5dbc21486d410773",
    stems: ["drums", "bass", "other", "vocals", "guitar", "piano"],
    license: "MIT",
    sampleRate: 44100,
    windowSamples: 343980,
  },
};

/** Stable identifier used in cache keys — part of the on-disk format contract. */
export function modelCacheKey(model: ModelSource): string {
  return `${model.id}@${model.sha256.slice(0, 12)}`;
}

/** sha256 of an ArrayBuffer, using the platform's own implementation. */
export async function sha256Hex(buffer: ArrayBuffer | Uint8Array): Promise<string> {
  const view =
    buffer instanceof Uint8Array
      ? buffer
      : new Uint8Array(buffer);
  // `subtle.digest` requires a fresh view without extra offset when running in some
  // workers, so copy into a plain buffer only when needed.
  const data =
    view.byteOffset === 0 && view.byteLength === view.buffer.byteLength
      ? view
      : view.slice();
  const digest = await crypto.subtle.digest("SHA-256", data as unknown as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
