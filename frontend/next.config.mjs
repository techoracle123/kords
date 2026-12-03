/** @type {import('next').NextConfig} */
const isStaticExport = process.env.STATIC_EXPORT === "1";

/**
 * Soundbirdy is a single static page: there is no server, no API route and no database.
 * `npm run build:static` emits a plain `out/` folder for Cloudflare Pages, Netlify, GitHub
 * Pages or any bucket. `npm run dev` runs the same app locally with hot reload.
 */
const nextConfig = {
  reactStrictMode: true,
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
