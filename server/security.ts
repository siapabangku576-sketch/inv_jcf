import crypto from 'node:crypto';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import type { RequestHandler } from 'express';

export function assertProductionConfig(): void {
  if (process.env.NODE_ENV !== 'production') return;

  const missing: string[] = [];
  if (!process.env.ALLOWED_ORIGINS?.trim()) missing.push('ALLOWED_ORIGINS');
  if ((process.env.STORAGE_MODE ?? 'supabase') === 'supabase') {
    if (!process.env.SUPABASE_URL?.trim()) missing.push('SUPABASE_URL');
    if (!process.env.SUPABASE_ANON_KEY?.trim()) missing.push('SUPABASE_ANON_KEY');
  } else {
    if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
      missing.push('SESSION_SECRET (min 32 chars)');
    }
  }
  if (missing.length > 0) {
    throw new Error(`Startup blocked in production. Missing required config: ${missing.join(', ')}`);
  }
}

export function buildSecurityHeaders(): RequestHandler {
  const isProd = process.env.NODE_ENV === 'production';
  return helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        imgSrc: ["'self'", 'data:', 'blob:'],
        mediaSrc: ["'self'", 'data:', 'blob:'],
        connectSrc: ["'self'", ...(process.env.SUPABASE_URL ? [process.env.SUPABASE_URL] : [])],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
      },
    },
    frameguard: { action: 'deny' },
    noSniff: true,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    hsts: isProd ? { maxAge: 31536000, includeSubDomains: true, preload: true } : false,
  });
}

export function permissionsPolicyHeader(): RequestHandler {
  return (_req, res, next) => {
    res.setHeader(
      'Permissions-Policy',
      'camera=(), microphone=(self), geolocation=(), payment=(), usb=()'
    );
    next();
  };
}

function isLocalDevOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') {
      return true;
    }
    // Allow private LAN IPs in non-production dev mode (e.g. testing across devices on Wi-Fi)
    if (
      /^192\.168\.\d{1,3}\.\d{1,3}$/.test(host) ||
      /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(host)
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function isOriginInAllowlist(origin: string, allowlist: Set<string>): boolean {
  if (allowlist.has(origin)) return true;
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    return false;
  }
  for (const entry of allowlist) {
    // Support explicit wildcard subdomain entries such as "https://*.pages.dev"
    const wildcardIdx = entry.indexOf('://*.');
    if (wildcardIdx === -1) continue;
    const expectedProto = `${entry.slice(0, wildcardIdx)}:`;
    const suffix = entry.slice(wildcardIdx + 4).toLowerCase(); // e.g. ".pages.dev"
    const originHost = parsedOrigin.hostname.toLowerCase();
    if (
      parsedOrigin.protocol === expectedProto &&
      suffix.length > 1 &&
      originHost.endsWith(suffix) &&
      originHost.length > suffix.length
    ) {
      return true;
    }
  }
  return false;
}

export function buildCorsMiddleware(): RequestHandler {
  const isProd = process.env.NODE_ENV === 'production';
  const raw =
    process.env.ALLOWED_ORIGINS ||
    'http://localhost:5173,http://127.0.0.1:5173,http://localhost:4000,http://127.0.0.1:4000';
  const allowlist = new Set(
    raw
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, ''))
      .filter(Boolean)
  );

  return cors((req, callback) => {
    const origin = req.header('Origin');
    const hostHeader = req.header('Host');

    let allowed = false;
    if (!origin) {
      // Same-origin GET / server-to-server / supertest (no Origin header)
      allowed = true;
    } else if (isOriginInAllowlist(origin, allowlist)) {
      allowed = true;
    } else if (hostHeader) {
      // Always allow exact same-origin requests (e.g. frontend served from same Express host/port)
      try {
        if (new URL(origin).host.toLowerCase() === hostHeader.toLowerCase()) {
          allowed = true;
        }
      } catch {
        // invalid URL
      }
    }

    if (!allowed && !isProd && origin && isLocalDevOrigin(origin)) {
      allowed = true;
    }

    if (allowed) {
      return callback(null, {
        origin: true,
        credentials: true,
        methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-Request-Id'],
        maxAge: 600,
      });
    }

    return callback(new Error('Origin tidak diizinkan oleh kebijakan CORS'));
  });
}

const isTest = process.env.NODE_ENV === 'test' || process.env.VITEST === 'true';

export const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isTest ? 1000 : 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Terlalu banyak percobaan autentikasi. Coba lagi nanti.' },
});

export const mutationRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: isTest ? 5000 : 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Batas permintaan mutasi tercapai. Harap tunggu sebentar.' },
});

export const exportRateLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: isTest ? 1000 : 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Batas ekspor laporan tercapai. Coba lagi dalam beberapa menit.' },
});

export function hashIp(ip: string | undefined): string | null {
  if (!ip) return null;
  const salt = process.env.SESSION_SECRET || 'cheeseops-local-salt';
  return crypto.createHash('sha256').update(`${salt}:${ip}`).digest('hex').slice(0, 16);
}

export function summarizeUserAgent(ua: string | undefined): string | null {
  if (!ua) return null;
  return ua.slice(0, 120).replace(/[\r\n]/g, ' ');
}

/**
 * Structured safe logger — explicitly omits sensitive fields (phone, address, token, password).
 */
const REDACTED_KEYS = new Set([
  'password',
  'token',
  'authorization',
  'phone',
  'address',
  'contact_name',
  'service_role',
  'secret',
]);

export function safeLog(level: 'info' | 'warn' | 'error', event: string, meta?: Record<string, unknown>): void {
  if (isTest && level === 'info') return;
  const cleanMeta: Record<string, unknown> = {};
  if (meta) {
    for (const [k, v] of Object.entries(meta)) {
      if (REDACTED_KEYS.has(k.toLowerCase())) {
        cleanMeta[k] = '[REDACTED]';
      } else {
        cleanMeta[k] = v;
      }
    }
  }
  const payload = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    event,
    ...cleanMeta,
  });
  if (level === 'error') {
    console.error(payload);
  } else if (level === 'warn') {
    console.warn(payload);
  } else {
    console.info(payload);
  }
}
