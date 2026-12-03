/**
 * Backend URL resolution for both deployment modes.
 *
 * Two ways to run Soundbirdy:
 *
 * 1. **Same-origin** (default, Docker/self-hosted): the Next.js node server streams
 *    `/api/v1/*` to the Python backend, so the browser only ever talks to one origin.
 *
 * 2. **Static build** (Cloudflare Pages, Netlify, GitHub Pages…): there is no Node
 *    server, so the browser must call the Python backend directly. Set
 *    `NEXT_PUBLIC_API_BASE_URL` at build time and every URL is resolved to absolute.
 *
 * Because analysis results already contain server-relative paths (`/api/v1/jobs/…`),
 * every such path should be passed through `resolveBackendUrl` before use.
 */

const RAW_BASE = (process.env.NEXT_PUBLIC_API_BASE_URL || "").trim().replace(/\/+$/, "");

/** True when the frontend was built to talk straight to a remote backend. */
export const IS_STATIC_DEPLOYMENT = Boolean(RAW_BASE);

/** Root of the API. Empty string means "same origin". */
export const API_BASE = RAW_BASE;

/**
 * Resolve an API path (`/api/v1/…`) or a server-relative media URL to something the
 * browser can fetch from wherever the UI happens to be hosted.
 */
export function resolveBackendUrl(pathOrUrl: string | undefined | null): string {
  if (!pathOrUrl) return "";
  if (/^https?:\/\//i.test(pathOrUrl) || pathOrUrl.startsWith("blob:") || pathOrUrl.startsWith("data:")) {
    return pathOrUrl;
  }
  if (!RAW_BASE) return pathOrUrl;
  return `${RAW_BASE}${pathOrUrl.startsWith("/") ? "" : "/"}${pathOrUrl}`;
}

/** Resolve an API path, e.g. `apiUrl("/api/v1/jobs")`. */
export const apiUrl = resolveBackendUrl;
