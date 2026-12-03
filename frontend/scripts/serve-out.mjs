#!/usr/bin/env node
/**
 * Serve `out/` exactly as Cloudflare Pages would.
 *
 * Purpose: let anyone check the *real* deployable locally. Cloudflare sends the COOP/COEP
 * headers from `public/_headers`, and those headers are what make the page cross-origin
 * isolated — the condition for threaded WASM. A plain file server omits them, so the app
 * silently runs single-threaded and it is easy to mistake that for the production bundle
 * being slow. This reproduces the header set.
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "out");
const port = Number(process.env.PORT ?? 4173);

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".bin": "application/octet-stream",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".mid": "audio/midi",
};

if (!fs.existsSync(root)) {
  console.error("out/ is missing — run `npm run build:static` first (or `npm run preview`).");
  process.exit(1);
}

const headers = {
  // Same values as public/_headers, which Cloudflare applies in production.
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "cross-origin",
  "X-Content-Type-Options": "nosniff",
};

http
  .createServer((req, res) => {
    let pathname = decodeURIComponent((req.url ?? "/").split("?")[0]);
    if (pathname.endsWith("/")) pathname += "index.html";
    let file = path.join(root, pathname);

    // Directory index, then the trailing-slash form Next emits for static export.
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
      const index = path.join(file, "index.html");
      if (fs.existsSync(index)) file = index;
    }
    if (!fs.existsSync(file) && fs.existsSync(`${file}.html`)) file = `${file}.html`;
    if (!fs.existsSync(file)) {
      // Single-page app fallback: the whole product is one route.
      const fallback = path.join(root, "index.html");
      if (fs.existsSync(fallback) && !path.extname(pathname)) file = fallback;
      else {
        res.writeHead(404, { ...headers, "Content-Type": "text/plain" });
        res.end("not found");
        return;
      }
    }

    const stat = fs.statSync(file);
    res.writeHead(200, {
      ...headers,
      "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream",
      "Content-Length": stat.size,
      ...(pathname.startsWith("/_next/static/") || pathname.startsWith("/models/")
        ? { "Cache-Control": "public, max-age=31536000, immutable" }
        : {}),
    });
    fs.createReadStream(file).pipe(res);
  })
  .listen(port, "0.0.0.0", () => {
    console.log(`\n  Soundbirdy preview:  http://localhost:${port}`);
    console.log(`  Cross-origin isolated (threaded WASM available), as in production.\n`);
  });
