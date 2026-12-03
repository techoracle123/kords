#!/usr/bin/env node
/**
 * Make the stem-separation model available under public/models as the parts the app
 * requests.
 *
 * The app fetches `/models/htdemucs_6s.pieces.bin.part0..5` (Cloudflare's 25 MiB limit is
 * why it is split at all). Dev serves public/ directly, so without this script separation
 * 404s in `npm run dev` even though the build is fine — which is confusing, and exactly
 * what happened the first time this was tested.
 *
 * Sources, in order:
 *   1. public/models/htdemucs_6s.pieces.bin — the whole bundle, if you already have it
 *   2. the published upstream parts, downloaded once (~143 MB) and verified by sha256
 *
 * Skipped entirely with SKIP_MODEL=1, for working on the UI without the big download.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const modelsDir = join(root, "public/models");
const WHOLE = join(modelsDir, "htdemucs_6s.pieces.bin");
const PART_SIZE = 24 * 1024 * 1024;
const PARTS = 6;
const EXPECT_BYTES = 143411590;
const EXPECT_SHA = "4df9bbbeb6c14cdd91ef7f242c0277a0098912526a9fcb8d5dbc21486d410773";
const UPSTREAM =
  "https://codeload.github.com/aruiki/stemstudio-htdemucs6-pieces/tar.gz/refs/heads/main";

if (process.env.SKIP_MODEL === "1") {
  console.log("SKIP_MODEL=1 — not preparing the separation model");
  process.exit(0);
}

mkdirSync(modelsDir, { recursive: true });
const partNames = Array.from({ length: PARTS }, (_, i) => `htdemucs_6s.pieces.bin.part${i}`);
const alreadySplit = partNames.every((name) => existsSync(join(modelsDir, name)));
if (alreadySplit) {
  console.log("model parts already present");
  process.exit(0);
}

let bundle = existsSync(WHOLE) ? readFileSync(WHOLE) : null;

if (!bundle) {
  console.log("model bundle missing — downloading once (~143 MB, this takes a while)…");
  try {
    const res = await fetch(UPSTREAM);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const tar = Buffer.from(await res.arrayBuffer());
    // Minimal tar reader: the GitHub tarball is plain ustar, no compression needed for
    // the member we want once gunzipped — but codeload returns .tar.gz, so shell out.
    const { gunzipSync } = await import("node:zlib");
    const { execFileSync } = await import("node:child_process");
    const tmp = join(modelsDir, ".download.tar.gz");
    writeFileSync(tmp, tar);
    const tarPath = join(modelsDir, ".download.tar");
    writeFileSync(tarPath, gunzipSync(tar));
    const members = execFileSync("tar", ["-tf", tarPath], { encoding: "utf8" }).split("\n");
    const want = members.filter((m) => m.endsWith("htdemucs_6s.pieces.bin"));
    if (want.length === 0) throw new Error("model not found in the upstream archive");
    const extracted = join(modelsDir, ".extracted");
    mkdirSync(extracted, { recursive: true });
    execFileSync("tar", ["-xf", tarPath, "-C", extracted, want[0]]);
    bundle = readFileSync(join(extracted, want[0]));
    rmSync(tmp, { force: true });
    rmSync(tarPath, { force: true });
    rmSync(extracted, { recursive: true, force: true });
    writeFileSync(WHOLE, bundle);
  } catch (err) {
    console.error(`\nCould not fetch the model: ${err.message}`);
    console.error("Separation will not work until it is present. Everything else will.");
    console.error("Retry with `npm run prepare:model`, or set SKIP_MODEL=1 to silence this.\n");
    process.exit(0); // not fatal: analysis, piano, practice and lyrics all work
  }
}

const hash = createHash("sha256").update(bundle).digest("hex");
if (bundle.length !== EXPECT_BYTES || hash !== EXPECT_SHA) {
  console.error(`model failed verification (${bundle.length} B, sha256 ${hash.slice(0, 12)}…)`);
  console.error(`expected ${EXPECT_BYTES} B, sha256 ${EXPECT_SHA.slice(0, 12)}…`);
  process.exit(1);
}

for (let i = 0; i < PARTS; i++) {
  const slice = bundle.subarray(i * PART_SIZE, Math.min(bundle.length, (i + 1) * PART_SIZE));
  writeFileSync(join(modelsDir, partNames[i]), slice);
}
const manifest = {
  total: bundle.length,
  partSize: PART_SIZE,
  parts: partNames.map((name) => ({ name, bytes: readFileSync(join(modelsDir, name)).length })),
};
writeFileSync(join(modelsDir, "manifest.json"), JSON.stringify(manifest, null, 1));
console.log(`model verified (sha256 ${hash.slice(0, 12)}…) and split into ${PARTS} parts`);
