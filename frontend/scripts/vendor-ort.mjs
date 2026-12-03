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
// CPU build only. The WebGPU (".jsep") build ships a 29.5 MB wasm, which exceeds
// Cloudflare Pages' 25 MiB per-file limit, and the runtime fetches that single file by
// name — it cannot be split. On this target the GPU build also never initialised (no
// WebGPU adapter in the test environment), so shipping 29.5 MB to every visitor bought
// nothing. WebGPU support needs a separate, smaller export to come back.
const files = ["ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"];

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
