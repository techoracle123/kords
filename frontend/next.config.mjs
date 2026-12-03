/** @type {import('next').NextConfig} */
const isStaticExport = process.env.STATIC_EXPORT === "1";

/**
 * Soundbirdy is a single static page: there is no server, no API route and no database.
 * `npm run build:static` emits a plain `out/` folder for Cloudflare Pages, Netlify, GitHub
 * Pages or any bucket. `npm run dev` runs the same app locally with hot reload.
 */
const nextConfig = {
  reactStrictMode: true,
  /**
   * Cross-origin isolation, in dev too.
   *
   * It is what makes SharedArrayBuffer legal, and therefore what allows multi-threaded
   * WASM. Production gets these from public/_headers (Cloudflare) or the preview server;
   * without them in dev, separation silently runs single-threaded and looks far slower
   * than the deployed build for no visible reason.
   */
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Cross-Origin-Embedder-Policy", value: "require-corp" },
          { key: "Cross-Origin-Resource-Policy", value: "cross-origin" },
        ],
      },
    ];
  },
  allowedDevOrigins: ["*.e2b.app", "*.e2b.dev", "localhost", "127.0.0.1"],
  ...(isStaticExport
    ? {
        output: "export",
        trailingSlash: true,
        images: { unoptimized: true },
      }
    : {}),
};

export default nextConfig;
