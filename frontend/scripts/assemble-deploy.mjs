#!/usr/bin/env node
/**
 * Assemble the deployable static bundle.
 *
 * The Next.js export and the big binary assets (ONNX Runtime WASM, the model bundle, the
 * piano samples) are built separately so they never end up duplicated inside the git tree.
 * This step removes duplicates, splits anything too large for Cloudflare Pages, and fails
 * the build if any file still exceeds the 25 MiB per-file limit.
 *
 * Failing the build is deliberate: a 29 MB file deploys "successfully" right up until the
 * upload rejects it, which is a much worse place to discover the problem.
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "out");
if (!existsSync(out)) {
  console.error("out/ does not exist — run the Next.js export first");
  process.exit(1);
}

/** Cloudflare Pages rejects individual files above this. */
const MAX_FILE_BYTES = 25 * 1024 * 1024;
/** Leave headroom for multipart overhead. */
const PART_SIZE = 24 * 1024 * 1024;

// ---------------------------------------------------------------- 1. ONNX Runtime

/**
 * The app serves ORT from public/ort. The Next export also copies any WASM it can see a
 * static import for, which produces a second 29 MB copy under _next/static/media. Both
 * problems are handled here: drop the duplicate, and if a file is still over the limit,
 * split it into parts and emit a manifest beside it.
 */
function splitOversize(file) {
  const bytes = statSync(file).size;
  if (bytes <= MAX_FILE_BYTES) return null;
  const buffer = readFileSync(file);
  const parts = Math.ceil(bytes / PART_SIZE);
  const names = [];
  for (let i = 0; i < parts; i++) {
    const name = `${file}.part${i}`;
    const slice = buffer.subarray(i * PART_SIZE, Math.min(bytes, (i + 1) * PART_SIZE));
    writeFileSync(name, slice);
    names.push({ name: name.slice(file.length + 1), bytes: slice.length });
  }
  writeFileSync(`${file}.json`, JSON.stringify({ total: bytes, partSize: PART_SIZE, parts: names }, null, 1));
  rmSync(file);
  return { parts, bytes };
}

const mediaDir = join(out, "_next/static/media");
const ortDir = join(out, "ort");
if (existsSync(mediaDir)) {
  for (const name of readdirSync(mediaDir)) {
    if (!name.endsWith(".wasm")) continue;
    // The canonical copy lives in /ort; this one is the export's duplicate.
    rmSync(join(mediaDir, name));
  }
}
if (existsSync(ortDir)) {
  // The 29.5 MB jsep wasm is deliberately absent: split-runtime.mjs moves it to
  // public/runtime as parts, and the worker serves the reassembled bytes.
  for (const name of readdirSync(ortDir)) {
    if (!name.endsWith(".wasm")) continue;
    const result = splitOversize(join(ortDir, name));
    if (result) {
      console.log(`split oversized ${name} (${(result.bytes / 1e6).toFixed(1)} MB) into ${result.parts} parts`);
    }
  }
}

// The runtime parts are assembled by the worker, so a stray whole file here is a bug.
for (const stray of ["ort-wasm-simd-threaded.jsep.wasm"]) {
  const p = join(ortDir, stray);
  if (existsSync(p)) {
    console.error(`${stray} must not be deployed whole — it exceeds the 25 MiB limit`);
    process.exit(1);
  }
}

// ---------------------------------------------------------------- 2. model bundle

const modelSource = join(root, "public/models/htdemucs_6s.pieces.bin");
if (existsSync(modelSource)) {
  const modelsOut = join(out, "models");
  mkdirSync(modelsOut, { recursive: true });
  const bytes = statSync(modelSource).size;
  const parts = Math.ceil(bytes / PART_SIZE);
  const buffer = readFileSync(modelSource);
  // Remove the whole-file copy the export carried: the split parts replace it, and
  // leaving both doubled the bundle to 370 MB the first time this ran.
  rmSync(join(modelsOut, "htdemucs_6s.pieces.bin"), { force: true });
  const manifest = { total: bytes, partSize: PART_SIZE, parts: [] };
  for (let i = 0; i < parts; i++) {
    const slice = buffer.subarray(i * PART_SIZE, Math.min(bytes, (i + 1) * PART_SIZE));
    const name = `htdemucs_6s.pieces.bin.part${i}`;
    writeFileSync(join(modelsOut, name), slice);
    manifest.parts.push({ name, bytes: slice.length });
  }
  writeFileSync(join(modelsOut, "manifest.json"), JSON.stringify(manifest, null, 1));
  console.log(`model split into ${parts} parts of up to ${PART_SIZE / 1024 / 1024} MiB`);
} else {
  console.log("no model bundle in public/models — deploy is analysis+instrument only");
}

// ---------------------------------------------------------------- 3. verify + report

let total = 0;
let files = 0;
const oversize = [];
const walk = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) walk(p);
    else {
      const size = statSync(p).size;
      total += size;
      files++;
      if (size > MAX_FILE_BYTES) oversize.push(`${p.slice(root.length + 1)} ${(size / 1e6).toFixed(1)} MB`);
    }
  }
};
walk(out);
console.log(`deployable: ${(total / 1e6).toFixed(0)} MB across ${files} files`);
if (oversize.length) {
  console.error("\nThese files exceed Cloudflare Pages' 25 MiB limit and would be rejected:");
  for (const line of oversize) console.error("  " + line);
  process.exit(1);
}
console.log("every file is under 25 MiB");
