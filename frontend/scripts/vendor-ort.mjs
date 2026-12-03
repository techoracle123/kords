#!/usr/bin/env node
/**
 * Copy the ONNX Runtime WASM artefacts into public/ort so the app is fully self-hosted
 * (no CDN at runtime). Run automatically by `npm run build`, or manually after a
 * dependency update.
 */
import { copyFileSync, mkdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "node_modules/onnxruntime-web/dist");
const out = join(root, "public/ort");
const files = [
  "ort-wasm-simd-threaded.mjs",
  "ort-wasm-simd-threaded.wasm",
  "ort-wasm-simd-threaded.jsep.mjs",
  "ort-wasm-simd-threaded.jsep.wasm",
];

mkdirSync(out, { recursive: true });
for (const file of files) {
  const from = join(dist, file);
  if (!existsSync(from)) {
    console.error(`missing ${file} — run npm install first`);
    process.exit(1);
  }
  copyFileSync(from, join(out, file));
}
console.log(`vendored ${files.length} ONNX Runtime files into public/ort`);
