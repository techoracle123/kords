#!/usr/bin/env node
/**
 * Assemble the deployable static bundle.
 *
 * The Next.js export and the big binary assets (ONNX Runtime WASM, the model bundle, the
 * piano samples) are built separately so they never end up duplicated inside the git tree.
 * This step copies them into `out/` and splits the model into parts Cloudflare Pages will
 * actually accept (25 MiB per file).
 */
import { copyFileSync, mkdirSync, existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "out");
if (!existsSync(out)) {
  console.error("out/ does not exist — run the Next.js export first");
  process.exit(1);
}

// 1. ONNX Runtime WASM (already vendored into public/ort, so the export carried it).
//    Nothing to do; kept as a comment so the step is obvious.

// 2. Split the model bundle into <25 MiB parts, if it is present.
const modelSource = join(root, "public/models/htdemucs_6s.pieces.bin");
if (existsSync(modelSource)) {
  const PART_SIZE = 24 * 1024 * 1024; // under Cloudflare's 25 MiB per-file limit
  const bytes = statSync(modelSource).size;
  const parts = Math.ceil(bytes / PART_SIZE);
  const modelsOut = join(out, "models");
  mkdirSync(modelsOut, { recursive: true });
  const buffer = Buffer.alloc(bytes);
  const fd = (await import("node:fs")).openSync(modelSource, "r");
  (await import("node:fs")).readSync(fd, buffer, 0, bytes, 0);
  (await import("node:fs")).closeSync(fd);
  // Remove the whole-file copy the export carried: the split parts replace it.
  const { unlinkSync } = await import("node:fs");
  unlinkSync(join(modelsOut, "htdemucs_6s.pieces.bin"));
  const manifest = { total: bytes, partSize: PART_SIZE, parts: [] };
  for (let i = 0; i < parts; i++) {
    const slice = buffer.subarray(i * PART_SIZE, Math.min(bytes, (i + 1) * PART_SIZE));
    const name = `htdemucs_6s.pieces.bin.part${i}`;
    writeFileSync(join(modelsOut, name), slice);
    manifest.parts.push({ name, bytes: slice.length });
  }
  writeFileSync(join(modelsOut, "manifest.json"), JSON.stringify(manifest, null, 1));
  console.log(`model split into ${parts} parts of up to 24 MiB`);
} else {
  console.log("no model bundle in public/models — deploy is analysis+instrument only");
}

// 3. Report the deployable size.
let total = 0;
let files = 0;
const walk = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) walk(p);
    else {
      total += statSync(p).size;
      files++;
    }
  }
};
walk(out);
console.log(`deployable: ${(total / 1e6).toFixed(0)} MB across ${files} files`);
