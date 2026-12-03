/** @type {import('next').NextConfig} */
const isStaticExport = process.env.STATIC_EXPORT === "1";

/**
 * Two build modes:
 *
 *  - default (`npm run build`): a Node server that streams `/api/v1/*` to the Python
 *    backend. Use for Docker / VPS / home-server deployments.
 *
 *  - `npm run build:static`: emits a plain `out/` folder of HTML/CSS/JS for Cloudflare
 *    Pages, Netlify, GitHub Pages, etc. The browser calls the Python backend directly
 *    using NEXT_PUBLIC_API_BASE_URL baked in at build time. The Next.js `/api/v1/*`
 *    proxy route is excluded, because a static host has no server to run it.
 */
const nextConfig = {
  reactStrictMode: true,
  allowedDevOrigins: ["*.e2b.app", "*.e2b.dev", "localhost", "127.0.0.1"],
  ...(isStaticExport
    ? {
        output: "export",
        trailingSlash: true,
        images: { unoptimized: true },
        // The streaming proxy is a Node feature; static hosts cannot run it.
        pageExtensions: ["tsx", "ts"],
      }
    : {}),
};

export default nextConfig;
