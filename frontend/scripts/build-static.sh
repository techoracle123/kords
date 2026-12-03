#!/usr/bin/env bash
# Build the fully static Soundbirdy site for Cloudflare Pages / Netlify / GitHub Pages.
#
# There is no server and no API route: every request is for a file that was written at
# build time. `out/` is deleted first so a stale chunk from a previous build can never be
# served alongside the new one — that failure mode is silent and very confusing.
set -euo pipefail

cd "$(dirname "$0")/.."

rm -rf out
STATIC_EXPORT=1 npx next build
