#!/usr/bin/env node
/**
 * Prepare the ONNX Runtime assets in public/, for dev as well as build.
 *
 * `npm run dev` serves public/ directly, so without this the WebGPU wasm is missing and
 * the worker's runtime assembly fails. Keeping it in one script means dev and production
 * load exactly the same files.
 */
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
for (const script of ["vendor-ort.mjs", "split-runtime.mjs", "prepare-model.mjs"]) {
  const result = spawnSync(process.execPath, [join(here, script)], { stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
