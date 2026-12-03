import type { FsValue } from './firestoreServer.ts';

/**
 * Protects the Gemini image scan (the expensive, quota-limited call behind image approval).
 *
 *  1. Per-UID request rate (per minute), applied to every approval request (before any decoding), cache hit or not.
 *  2. Daily budget of real scans per UID and for the whole app (the free Gemini quota is shared by everyone).
 *  3. Concurrency cap per UID and overall (per process).
 *  4. The same image bytes (sha256) are never scanned twice inside the cache window: a verdict is remembered
 *     (in memory, and in Firestore so every instance sees it). Concurrent identical requests share one scan.
 *  5. Counters live in Firestore when it is configured (shared by all instances); if it is not, or it errors,
 *     per-process counters are used, so an outage lowers protection but never lets an unscanned image through.
 *  6. A scan that errors or times out is never approved and its failure is never cached as a verdict.
 * Every real scan, cache hit and block is reported through `record` (the operational log).
 */
export interface ScanStore {
  isConfigured(): boolean;
  getDoc(path: string): Promise<Record<string, unknown> | null>;
  setDoc(path: string, fields: Record<string, FsValue>): Promise<void>;
  incrementDoc(path: string, field: string, delta: number, extra?: Record<string, FsValue>): Promise<number>;
}

export interface ScanGuardLimits {
  perMinutePerUid: number;
  dailyPerUid: number;
  dailyGlobal: number;
  maxConcurrentGlobal: number;
  maxConcurrentPerUid: number;
  passedTtlMs: number;
  failedTtlMs: number;
  scanTimeoutMs: number;
}

export const DEFAULT_SCAN_LIMITS: ScanGuardLimits = {
  perMinutePerUid: 20,
  dailyPerUid: 150,
  dailyGlobal: 1500,
  maxConcurrentGlobal: 4,
  maxConcurrentPerUid: 2,
  passedTtlMs: 60 * 60 * 1000,
  failedTtlMs: 10 * 60 * 1000,
  scanTimeoutMs: 45_000,
};

export type ScanEventKind = 'image_scan' | 'image_scan_cached' | 'image_scan_blocked';
export type Scanner = (image: Buffer, mime: string) => Promise<{ ok: boolean; reason: string }>;

export class ScanGuardError extends Error {
  constructor(public status: number, message: string, public code: 'SCAN_RATE_LIMIT' | 'SCAN_DAILY_QUOTA' | 'SCAN_BUSY', public retryAfterSec?: number) {
    super(message);
  }
}

export interface ScanOutcome {
  ok: boolean;
  reason: string;
  cached: boolean;
}

export interface ScanGuard {
  /** Per-UID request rate. Call BEFORE any decoding work; throws ScanGuardError (429). */
  rate(uid: string): Promise<void>;
  run(uid: string, sha256: string, image: Buffer, mime: string, scanner: Scanner): Promise<ScanOutcome>;
  usage(uid: string): Promise<{ usedToday: number; dailyLimit: number; globalUsedToday: number; globalDailyLimit: number }>;
}

const day = (t: number) => new Date(t).toISOString().slice(0, 10);

export function createScanGuard(opts: {
  store?: ScanStore;
  limits?: Partial<ScanGuardLimits>;
  now?: () => number;
  record?: (uid: string, kind: ScanEventKind, details: string) => void;
}): ScanGuard {
  const L: ScanGuardLimits = { ...DEFAULT_SCAN_LIMITS, ...opts.limits };
  const now = opts.now ?? Date.now;
  const record = opts.record ?? (() => undefined);

  // per-process fallbacks / state
  const minute = new Map<string, { count: number; resetAt: number }>();
  const dayLocal = new Map<string, number>();
  const verdicts = new Map<string, { ok: boolean; reason: string; at: number }>();
  const inflight = new Map<string, Promise<{ ok: boolean; reason: string; cacheable: boolean }>>();
  const perUidRunning = new Map<string, number>();
  let running = 0;

  const useStore = () => !!opts.store && opts.store.isConfigured();

  async function bump(docPath: string, localKey: string, expireAt: Date): Promise<number> {
    if (useStore()) {
      try {
        return await opts.store!.incrementDoc(docPath, 'count', 1, { expireAt });
      } catch {
        // fall through to the per-process counter
      }
    }
    const v = (dayLocal.get(localKey) ?? 0) + 1;
    dayLocal.set(localKey, v);
    return v;
  }

  async function readCount(docPath: string, localKey: string): Promise<number> {
    if (useStore()) {
      try {
        return Number((await opts.store!.getDoc(docPath))?.count ?? 0);
      } catch {
        // fall through
      }
    }
    return dayLocal.get(localKey) ?? 0;
  }

  async function rateLimit(uid: string): Promise<void> {
    const t = now();
    const windowStart = Math.floor(t / 60_000) * 60_000;
    let count: number;
    const docPath = `scanGuard/rate_${uid}_${windowStart}`;
    if (useStore()) {
      try {
        count = await opts.store!.incrementDoc(docPath, 'count', 1, { expireAt: new Date(windowStart + 120_000) });
      } catch {
        count = localMinute(uid, t);
      }
    } else count = localMinute(uid, t);
    if (count > L.perMinutePerUid) {
      const retry = Math.max(1, Math.ceil((windowStart + 60_000 - t) / 1000));
      throw new ScanGuardError(429, 'طلبات فحص الصور كثيرة. حاول بعد قليل.', 'SCAN_RATE_LIMIT', retry);
    }
  }
  function localMinute(uid: string, t: number): number {
    let e = minute.get(uid);
    if (!e || e.resetAt <= t) {
      e = { count: 0, resetAt: t + 60_000 };
      minute.set(uid, e);
    }
    e.count += 1;
    return e.count;
  }

  async function cachedVerdict(sha: string): Promise<{ ok: boolean; reason: string } | null> {
    const t = now();
    const mem = verdicts.get(sha);
    if (mem) {
      const ttl = mem.ok ? L.passedTtlMs : L.failedTtlMs;
      if (t - mem.at < ttl) return { ok: mem.ok, reason: mem.reason };
      verdicts.delete(sha);
    }
    if (useStore()) {
      try {
        const d = await opts.store!.getDoc(`scanCache/${sha}`);
        if (d && (d.verdict === 'passed' || d.verdict === 'failed') && typeof d.at === 'number') {
          const ok = d.verdict === 'passed';
          if (t - d.at < (ok ? L.passedTtlMs : L.failedTtlMs)) {
            const v = { ok, reason: String(d.reason ?? (ok ? 'cached pass' : 'cached rejection')), at: d.at };
            verdicts.set(sha, v);
            return { ok: v.ok, reason: v.reason };
          }
        }
      } catch {
        // cache is an optimisation only
      }
    }
    return null;
  }

  async function remember(sha: string, ok: boolean, reason: string): Promise<void> {
    const at = now();
    verdicts.set(sha, { ok, reason, at });
    if (verdicts.size > 2000) verdicts.delete(verdicts.keys().next().value as string);
    if (useStore()) {
      try {
        await opts.store!.setDoc(`scanCache/${sha}`, {
          verdict: ok ? 'passed' : 'failed',
          reason: reason.slice(0, 200),
          at,
          expireAt: new Date(at + Math.max(L.passedTtlMs, L.failedTtlMs) * 2),
        });
      } catch {
        // in-memory copy still protects this instance
      }
    }
  }

  async function budget(uid: string): Promise<{ used: number; globalUsed: number }> {
    const d = day(now());
    const expireAt = new Date(now() + 2 * 24 * 3600 * 1000);
    const used = await bump(`scanGuard/day_${uid}_${d}`, `u:${uid}:${d}`, expireAt);
    if (used > L.dailyPerUid) {
      throw new ScanGuardError(429, `وصلت للحد اليومي لفحص الصور (${L.dailyPerUid}). يتجدد غداً.`, 'SCAN_DAILY_QUOTA');
    }
    const globalUsed = await bump(`scanGuard/day_all_${d}`, `g:${d}`, expireAt);
    if (globalUsed > L.dailyGlobal) {
      throw new ScanGuardError(429, 'وصل التطبيق للحد اليومي الكلي لفحص الصور. حاول غداً.', 'SCAN_DAILY_QUOTA');
    }
    return { used, globalUsed };
  }

  return {
    async rate(uid) {
      try {
        await rateLimit(uid);
      } catch (e) {
        if (e instanceof ScanGuardError) record(uid, 'image_scan_blocked', `${e.code}`);
        throw e;
      }
    },
    async run(uid, sha256, image, mime, scanner) {
      try {
        const hit = await cachedVerdict(sha256);
        if (hit) {
          record(uid, 'image_scan_cached', `${sha256.slice(0, 12)} ${hit.ok ? 'passed' : 'rejected'} (no Gemini call)`);
          return { ...hit, cached: true };
        }
        let pending = inflight.get(sha256);
        let shared = true;
        if (!pending) {
          shared = false;
          pending = (async () => {
            // registered in `inflight` synchronously (no await before set), so identical requests always join
            if (running >= L.maxConcurrentGlobal || (perUidRunning.get(uid) ?? 0) >= L.maxConcurrentPerUid) {
              throw new ScanGuardError(429, 'فحوصات الصور الجارية كثيرة. أعد المحاولة بعد لحظات.', 'SCAN_BUSY', 5);
            }
            running += 1;
            perUidRunning.set(uid, (perUidRunning.get(uid) ?? 0) + 1);
            try {
              const { used, globalUsed } = await budget(uid);
              let ok = false;
              let reason = 'scan did not run';
              let cacheable = false;
              try {
                const r = await Promise.race([
                  scanner(image, mime),
                  new Promise<{ ok: boolean; reason: string }>((resolve) => setTimeout(() => resolve({ ok: false, reason: 'scan timeout' }), L.scanTimeoutMs).unref()),
                ]);
                ok = r?.ok === true;
                reason = r?.reason || reason;
                // only a real verdict from the scanner is remembered, never a timeout, error or scanner outage
                cacheable = !!r && typeof r.ok === 'boolean' && !/timeout|scan failed|vision check failed|scan error|did not run/i.test(reason);
              } catch (err) {
                ok = false;
                reason = err instanceof Error ? err.message : 'scan error';
              }
              if (cacheable) await remember(sha256, ok, reason);
              record(uid, 'image_scan', `${sha256.slice(0, 12)} ${ok ? 'passed' : 'rejected'} gemini_calls_today=${used}/${L.dailyPerUid} app_today=${globalUsed}/${L.dailyGlobal}`);
              return { ok, reason, cacheable };
            } finally {
              running -= 1;
              perUidRunning.set(uid, Math.max(0, (perUidRunning.get(uid) ?? 1) - 1));
              inflight.delete(sha256);
            }
          })();
          inflight.set(sha256, pending);
          const done = () => { if (inflight.get(sha256) === pending) inflight.delete(sha256); };
          pending.then(done, done);
        }
        const r = await pending;
        if (shared) record(uid, 'image_scan_cached', `${sha256.slice(0, 12)} joined an identical scan in progress (no extra Gemini call)`);
        return { ok: r.ok, reason: r.reason, cached: shared };
      } catch (e) {
        if (e instanceof ScanGuardError) record(uid, 'image_scan_blocked', `${e.code}`);
        throw e;
      }
    },
    async usage(uid) {
      const d = day(now());
      return {
        usedToday: await readCount(`scanGuard/day_${uid}_${d}`, `u:${uid}:${d}`),
        dailyLimit: L.dailyPerUid,
        globalUsedToday: await readCount(`scanGuard/day_all_${d}`, `g:${d}`),
        globalDailyLimit: L.dailyGlobal,
      };
    },
  };
}
