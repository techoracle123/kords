#!/usr/bin/env bash
# Build a fully static Soundbirdy frontend for Cloudflare Pages / Netlify / GitHub Pages.
#
# The Next.js `/api/v1/*` route is a streaming proxy that needs a Node server, so it is
# temporarily moved aside for the duration of the export and always restored.
set -euo pipefail

cd "$(dirname "$0")/.."
ROUTE_DIR="src/app/api"
STASH_DIR=".static-export-stash"

restore() {
  if [ -d "$STASH_DIR" ]; then
    mkdir -p "$(dirname "$ROUTE_DIR")"
    rm -rf "$ROUTE_DIR"
    mv "$STASH_DIR" "$ROUTE_DIR"
  fi
}
trap restore EXIT

if [ -d "$ROUTE_DIR" ]; then
  mv "$ROUTE_DIR" "$STASH_DIR"
fi

STATIC_EXPORT=1 npx next build
