/** Deployment settings read from the environment, validated so a bad value fails safe. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** PORT from the host (Render, Cloud Run, ...) with a development fallback. Rejects non-numeric or out-of-range values. */
export function resolvePort(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.PORT;
  if (raw === undefined || raw === '') return 3000;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`Invalid PORT "${raw}".`);
  return n;
}

/**
 * Express "trust proxy" setting. OFF unless TRUST_PROXY is a hop count of 1 to 5 (the number of reverse proxies
 * in front of the app). "true", "*" or an address list are refused: trusting every hop lets any client choose its
 * own IP with an X-Forwarded-For header and escape rate limits.
 */
export function parseTrustProxy(env: NodeJS.ProcessEnv = process.env): number | false {
  const raw = (env.TRUST_PROXY ?? '').trim();
  if (raw === '' || raw === '0' || raw.toLowerCase() === 'false') return false;
  if (/^[1-5]$/.test(raw)) return Number(raw);
  console.warn(`TRUST_PROXY="${raw}" ignored: use a hop count from 1 to 5. Proxy headers are NOT trusted.`);
  return false;
}

export interface InstanceLockResult {
  acquired: boolean;
  /** Set when another live instance appears to use the same data folder. */
  holder?: { host: string; pid: number; heartbeat: number };
  release: () => void;
}

/**
 * Single-instance guard for a data folder. The registry and library are local files, so two instances on the same
 * folder lose each other's updates (never corrupt the files, see the registry write test). The lock file carries
 * host, pid and a heartbeat refreshed every 10 s; a lock whose heartbeat is older than 30 s is stale. This only
 * WARNS (a rolling deploy briefly overlaps old and new instance); it never stops the server.
 */
export function acquireInstanceLock(
  dataDir: string,
  opts?: { now?: () => number; host?: string; pid?: number; heartbeatMs?: number; staleMs?: number }
): InstanceLockResult {
  const now = opts?.now ?? Date.now;
  const host = opts?.host ?? os.hostname();
  const pid = opts?.pid ?? process.pid;
  const staleMs = opts?.staleMs ?? 30_000;
  const file = path.join(dataDir, '.instance.lock');
  let holder: InstanceLockResult['holder'];
  try {
    const cur = JSON.parse(fs.readFileSync(file, 'utf8')) as { host: string; pid: number; heartbeat: number };
    if ((cur.host !== host || cur.pid !== pid) && now() - cur.heartbeat < staleMs) holder = cur;
  } catch {
    // no lock file or unreadable: take it
  }
  const write = () => {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ host, pid, heartbeat: now() }), 'utf8');
    } catch {
      // read-only or missing folder is reported by /readyz, not here
    }
  };
  if (holder) return { acquired: false, holder, release: () => {} };
  write();
  const timer = setInterval(write, opts?.heartbeatMs ?? 10_000);
  timer.unref();
  return {
    acquired: true,
    release: () => {
      clearInterval(timer);
      try {
        const cur = JSON.parse(fs.readFileSync(file, 'utf8')) as { host: string; pid: number };
        if (cur.host === host && cur.pid === pid) fs.rmSync(file, { force: true });
      } catch {
        // already gone
      }
    },
  };
}
