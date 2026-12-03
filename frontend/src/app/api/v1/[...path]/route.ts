import { NextRequest } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BACKEND_BASE = (process.env.BACKEND_INTERNAL_URL || "http://127.0.0.1:8000").replace(/\/$/, "");

const FORWARDED_REQ_HEADERS = [
  "content-type",
  "content-length",
  "accept",
  "range",
  "if-range",
];

const FORWARDED_RES_HEADERS = [
  "content-type",
  "content-length",
  "content-range",
  "accept-ranges",
  "content-disposition",
  "cache-control",
  "etag",
  "last-modified",
];

async function proxyRequest(
  req: NextRequest,
  context: { params: Promise<{ path: string[] }> }
): Promise<Response> {
  const { path } = await context.params;
  const joinedPath = (path || []).join("/");
  const search = req.nextUrl.search || "";
  const upstreamUrl = `${BACKEND_BASE}/api/v1/${joinedPath}${search}`;

  const reqHeaders = new Headers();
  for (const h of FORWARDED_REQ_HEADERS) {
    const val = req.headers.get(h);
    if (val) reqHeaders.set(h, val);
  }

  const init: RequestInit & { duplex?: "half" } = {
    method: req.method,
    headers: reqHeaders,
  };

  if (req.method !== "GET" && req.method !== "HEAD") {
    init.body = req.body;
    init.duplex = "half";
  }

  try {
    const upstream = await fetch(upstreamUrl, init);
    const resHeaders = new Headers();
    for (const h of FORWARDED_RES_HEADERS) {
      const val = upstream.headers.get(h);
      if (val) resHeaders.set(h, val);
    }
    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: resHeaders,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Backend unreachable";
    return Response.json(
      { detail: `Soundbirdy processing backend is unreachable (${message}).` },
      { status: 502 }
    );
  }
}

export const GET = proxyRequest;
export const POST = proxyRequest;
export const PUT = proxyRequest;
export const DELETE = proxyRequest;
export const HEAD = proxyRequest;
