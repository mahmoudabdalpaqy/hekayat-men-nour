import crypto from 'node:crypto';
import type { RequestHandler } from 'express';
import firebaseConfig from '../firebase-applet-config.json' with { type: 'json' };

// Small in-memory fixed-window rate limiter. No dependency. One instance per process,
// which is right for the single-server setup this app runs on.
export interface RateLimitOptions {
  windowMs: number;
  max: number;
  /** Builds the bucket key. Defaults to the client IP. */
  key?: (req: Parameters<RequestHandler>[0]) => string;
  now?: () => number;
}

export function createRateLimiter(opts: RateLimitOptions): RequestHandler {
  const hits = new Map<string, { count: number; resetAt: number }>();
  const now = opts.now ?? Date.now;
  let lastSweep = now();

  return (req, res, next) => {
    const t = now();
    if (t - lastSweep > opts.windowMs) {
      for (const [k, v] of hits) if (v.resetAt <= t) hits.delete(k);
      lastSweep = t;
    }
    const key = opts.key ? opts.key(req) : req.ip || 'unknown';
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= t) {
      entry = { count: 0, resetAt: t + opts.windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;
    const remaining = Math.max(0, opts.max - entry.count);
    res.setHeader('X-RateLimit-Limit', String(opts.max));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    if (entry.count > opts.max) {
      const retryAfter = Math.max(1, Math.ceil((entry.resetAt - t) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({ error: 'طلبات كثيرة جداً. حاول بعد قليل. / Too many requests. Please try again shortly.', retryAfterSec: retryAfter });
      return;
    }
    next();
  };
}

/**
 * Content Security Policy, built from what the app actually loads (inventory in docs/V5_1_SECURITY_AUDIT.md):
 * own scripts and styles, Google sign-in (apis.google.com, accounts.google.com, the project's firebaseapp.com auth
 * handler), Firebase Auth and Firestore web APIs, Google Fonts, Wikimedia Commons thumbnails and Google profile
 * pictures. The blanket "https:" and "wss:" sources are gone. 'unsafe-inline' stays for styles only (React inline
 * style attributes); scripts allow no inline code.
 * CSP_MODE: "enforce" (default in production; report-only in development because Vite injects inline code), "report-only" (rollback: reports, blocks nothing) or "off".
 */
export function buildCsp(authDomain: string = firebaseConfig.authDomain): string {
  return [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval' https://apis.google.com https://www.gstatic.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data: blob: https://upload.wikimedia.org https://lh3.googleusercontent.com",
    "media-src 'self' blob: data: https://*.mp3quran.net",
    "connect-src 'self' https://firestore.googleapis.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://www.googleapis.com https://apis.google.com https://fonts.googleapis.com https://fonts.gstatic.com",
    `frame-src https://accounts.google.com https://${authDomain}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
    'report-uri /api/csp-report',
  ].join('; ');
}
export const CSP = buildCsp();
export const CSP_REPORT_ONLY = CSP;

/** Removes query strings and fragments from a reported URL so a media ticket (?mt=) can never reach the logs. */
export function stripUrlSecrets(u: unknown): string {
  if (typeof u !== 'string') return '';
  return u.replace(/[?#].*$/, '').slice(0, 200);
}

/** Baseline security headers. */
export const securityHeaders: RequestHandler = (_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  const mode = (process.env.CSP_MODE || (process.env.NODE_ENV === 'production' ? 'enforce' : 'report-only')).toLowerCase();
  if (mode === 'report-only') res.setHeader('Content-Security-Policy-Report-Only', CSP);
  else if (mode !== 'off') res.setHeader('Content-Security-Policy', CSP);
  next();
};

/** Shared-store health for rate limiting. Read by /readyz and /api/health so an outage is visible, never silent. */
export const rateLimitHealth = {
  degraded: false,
  since: 0,
  lastError: '',
  fallbackHits: 0,
  mark(err: unknown, t = Date.now()) {
    if (!this.degraded) { this.degraded = true; this.since = t; }
    this.lastError = (err instanceof Error ? err.message : String(err)).slice(0, 120);
    this.fallbackHits += 1;
  },
  recover() { this.degraded = false; this.since = 0; this.lastError = ''; },
  reset() { this.recover(); this.fallbackHits = 0; },
};

/**
 * Rate limit whose counters live in Firestore, so every instance shares one count. Used on the expensive routes.
 * Policy when the shared store fails (V6.3): the request is NOT waved through and NOT counted by a weaker limiter.
 * It is counted by a local limiter at `fallbackMax` (stricter than `max`), the outage is logged (once a minute),
 * recorded in `rateLimitHealth` (shown by /readyz), and every response carries `X-RateLimit-Mode: local-fallback`.
 * Documents are stored in `rateLimits/{bucket}` with an `expireAt` field (Firestore TTL policy on `expireAt`).
 */
export function createSharedRateLimiter(opts: {
  windowMs: number;
  max: number;
  /** Per-process ceiling while the shared store is down. Defaults to `max`; the app sets it lower. */
  fallbackMax?: number;
  scope: string;
  store: { isConfigured(): boolean; incrementDoc(path: string, field: string, delta: number, extra?: Record<string, never>): Promise<number> };
  now?: () => number;
  log?: (msg: string) => void;
}): RequestHandler {
  const now = opts.now ?? Date.now;
  const local = createRateLimiter({ windowMs: opts.windowMs, max: opts.fallbackMax ?? opts.max, now: opts.now });
  const log = opts.log ?? ((m: string) => console.error(m));
  let lastLog = 0;
  const viaLocal: (err?: unknown) => RequestHandler = (err) => (req, res, next) => {
    res.setHeader('X-RateLimit-Mode', 'local-fallback');
    if (err !== undefined) {
      rateLimitHealth.mark(err, now());
      if (now() - lastLog > 60_000) { lastLog = now(); log(`RATE_LIMIT_DEGRADED scope=${opts.scope}: shared store unreachable, using strict local limit (${opts.fallbackMax ?? opts.max}/${opts.windowMs}ms). ${rateLimitHealth.lastError}`); }
    }
    local(req, res, next);
  };
  return async (req, res, next) => {
    if (!opts.store.isConfigured()) return viaLocal()(req, res, next);
    try {
      const t = now();
      const windowStart = Math.floor(t / opts.windowMs) * opts.windowMs;
      const who = crypto.createHash('sha256').update(req.ip || 'unknown').digest('hex').slice(0, 24);
      const count = await opts.store.incrementDoc(`rateLimits/${opts.scope}_${who}_${windowStart}`, 'count', 1, {
        expireAt: new Date(windowStart + opts.windowMs * 2) as never,
      });
      rateLimitHealth.recover();
      res.setHeader('X-RateLimit-Limit', String(opts.max));
      res.setHeader('X-RateLimit-Remaining', String(Math.max(0, opts.max - count)));
      if (count > opts.max) {
        const retryAfter = Math.max(1, Math.ceil((windowStart + opts.windowMs - t) / 1000));
        res.setHeader('Retry-After', String(retryAfter));
        res.status(429).json({ error: 'طلبات كثيرة جداً. حاول بعد قليل. / Too many requests. Please try again shortly.', retryAfterSec: retryAfter });
        return;
      }
      next();
    } catch (err) {
      viaLocal(err)(req, res, next);
    }
  };
}

/** Per-account limiter for expensive routes: keyed by the authenticated uid, so changing IP does not reset it. */
export function createUserRateLimiter(opts: { windowMs: number; max: number; now?: () => number }): RequestHandler {
  return createRateLimiter({
    ...opts,
    key: (req) => `u:${(req as unknown as { auth?: { uid?: string } }).auth?.uid ?? req.ip ?? 'unknown'}`,
  });
}
