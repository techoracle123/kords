#!/usr/bin/env node
/**
 * Split ONNX Runtime's WebGPU wasm into deployable parts.
 *
 * The file is 29.5 MB, over Cloudflare Pages' 25 MiB per-file limit, and onnxruntime-web
 * hardcodes that filename inside its own loader — it cannot be renamed, and the smaller
 * CPU build crashes when substituted. The worker therefore assembles the parts at runtime
 * and feeds them to ORT through `locateFile`.
 *
 * The parts live in `public/runtime/` and are produced here rather than checked in, since
 * they are pure build output of a dependency.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "node_modules/onnxruntime-web/dist");
const out = join(root, "public/runtime");
const PART_SIZE = 24 * 1024 * 1024;
const NAME = "ort-wasm-simd-threaded.jsep.wasm";

const source = join(dist, NAME);
if (!existsSync(source)) {
  console.error(`missing ${NAME} — run npm install first`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });
const buffer = readFileSync(source);
const count = Math.ceil(buffer.length / PART_SIZE);
const parts = [];
for (let i = 0; i < count; i++) {
  const slice = buffer.subarray(i * PART_SIZE, Math.min(buffer.length, (i + 1) * PART_SIZE));
  const name = `${NAME}.part${i}`;
  writeFileSync(join(out, name), slice);
  parts.push({ name, bytes: slice.length });
}
writeFileSync(join(out, "manifest.json"), JSON.stringify({ total: buffer.length, partSize: PART_SIZE, parts }, null, 1));
console.log(`runtime split into ${count} parts (${(buffer.length / 1e6).toFixed(1)} MB)`);

// The unsplittable copy must not be shipped: it is over the limit and the worker serves
// the reassembled bytes instead. Also keep the small loader .mjs beside it.
const publicOrt = join(root, "public/ort");
rmSync(join(publicOrt, NAME), { force: true });
for (const small of ["ort-wasm-simd-threaded.jsep.mjs", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"]) {
  const from = join(dist, small);
  if (existsSync(from)) copyFileSync(from, join(publicOrt, small));
}
