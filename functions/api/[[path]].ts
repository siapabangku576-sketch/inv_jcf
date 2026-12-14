interface PagesEnv {
  API_ORIGIN?: string;
  API_PROXY_KEY?: string;
}

interface PagesContext {
  request: Request;
  env: PagesEnv;
}

const HOP_BY_HOP_HEADERS = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
];

function jsonError(status: number, error: string): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

/**
 * Cloudflare Pages Function reverse proxy for `/api/*`.
 *
 * Keeps all frontend API calls, file downloads, PDF exports, and SSE realtime
 * streams (`/api/realtime/stream`) same-origin on both `*.pages.dev` and any
 * custom subdomain (including cross-account CNAME with Proxy OFF / DNS-only).
 *
 * Configure `API_ORIGIN` in Cloudflare Pages -> Settings -> Environment variables
 * (example: `https://jcf-api.onrender.com`).
 */
export const onRequest = async (context: PagesContext): Promise<Response> => {
  const { request, env } = context;
  const rawOrigin = (env.API_ORIGIN || '').trim().replace(/\/+$/, '');

  if (!rawOrigin) {
    return jsonError(
      503,
      'Backend API_ORIGIN belum dikonfigurasi pada Cloudflare Pages Environment Variables.'
    );
  }

  let upstreamBase: URL;
  try {
    upstreamBase = new URL(rawOrigin);
    if (upstreamBase.protocol !== 'https:' && upstreamBase.protocol !== 'http:') {
      return jsonError(500, 'API_ORIGIN harus menggunakan protokol http:// atau https://.');
    }
  } catch {
    return jsonError(500, 'Format API_ORIGIN pada Cloudflare Pages tidak valid.');
  }

  const incomingUrl = new URL(request.url);
  // Prevent accidental proxy loop if API_ORIGIN points back to the same Pages host
  if (upstreamBase.host.toLowerCase() === incomingUrl.host.toLowerCase()) {
    return jsonError(500, 'API_ORIGIN tidak boleh mengarah ke domain Cloudflare Pages yang sama.');
  }

  const upstreamUrl = `${upstreamBase.origin}${incomingUrl.pathname}${incomingUrl.search}`;

  const forwardHeaders = new Headers(request.headers);
  forwardHeaders.delete('host');
  for (const h of HOP_BY_HOP_HEADERS) {
    forwardHeaders.delete(h);
  }

  // Forward client IP and original host metadata cleanly to Express (`trust proxy`)
  const clientIp = request.headers.get('cf-connecting-ip');
  if (clientIp) {
    const existingXff = request.headers.get('x-forwarded-for');
    forwardHeaders.set('x-forwarded-for', existingXff ? `${existingXff}, ${clientIp}` : clientIp);
  }
  forwardHeaders.set('x-forwarded-host', incomingUrl.host);
  forwardHeaders.set('x-forwarded-proto', incomingUrl.protocol.replace(':', ''));

  // Same-origin requests verified at the Cloudflare Pages edge (pages.dev or custom subdomain)
  // are stripped of `Origin` when proxied server-to-server so every subdomain/preview works
  // seamlessly without relaxing backend CORS for untrusted third-party origins.
  const requestOrigin = request.headers.get('origin');
  if (requestOrigin && requestOrigin.toLowerCase() === incomingUrl.origin.toLowerCase()) {
    forwardHeaders.delete('origin');
  }

  if (env.API_PROXY_KEY) {
    forwardHeaders.set('x-proxy-key', env.API_PROXY_KEY);
  }

  const method = request.method.toUpperCase();
  const hasBody = method !== 'GET' && method !== 'HEAD';

  let upstreamRes: Response;
  try {
    upstreamRes = await fetch(upstreamUrl, {
      method,
      headers: forwardHeaders,
      body: hasBody ? request.body : undefined,
      redirect: 'manual',
    });
  } catch {
    return jsonError(
      502,
      'Tidak dapat terhubung ke server backend API. Periksa status backend atau nilai API_ORIGIN.'
    );
  }

  const responseHeaders = new Headers(upstreamRes.headers);
  for (const h of HOP_BY_HOP_HEADERS) {
    responseHeaders.delete(h);
  }

  const contentType = responseHeaders.get('content-type') || '';
  if (contentType.includes('text/event-stream')) {
    responseHeaders.set('cache-control', 'no-cache, no-transform');
    responseHeaders.set('x-accel-buffering', 'no');
  }

  return new Response(upstreamRes.body, {
    status: upstreamRes.status,
    statusText: upstreamRes.statusText,
    headers: responseHeaders,
  });
};
