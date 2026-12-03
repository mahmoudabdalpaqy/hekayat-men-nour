/** Deployment settings read from the environment, validated so a bad value fails safe. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** PORT from the host (Render, Cloud Run, ...) with a development fallback. Rejects non-numeric or out-of-range values. */
export function resolvePort(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.PORT;
  if (raw === undefined || raw === '') return env.DEMO_MODE === '1' ? 3100 : 3000; // demo default 3100; PORT still overrides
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

interface LockFile { host: string; pid: number; heartbeat: number; token: string }

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

/**
 * Single-instance lock for a data folder (V6.3: it REFUSES, it no longer only warns).
 * The registry and library are local files, so a second writer loses updates. Rules:
 * - Creation is atomic (`wx`): two instances starting at the same moment cannot both win.
 * - A live holder (heartbeat younger than 30 s, and on this host its pid still exists) means acquired:false.
 *   The caller must stop; there is no bypass switch.
 * - A stale lock (old heartbeat, or same host and dead pid) is taken over by an atomic rename and the takeover is
 *   re-read to confirm we won.
 * - The heartbeat re-reads the file; if another owner token appears, `onLost` fires (the server then exits).
 */
export function acquireInstanceLock(
  dataDir: string,
  opts?: { now?: () => number; host?: string; pid?: number; heartbeatMs?: number; staleMs?: number; onLost?: () => void; isAlive?: (pid: number) => boolean }
): InstanceLockResult {
  const now = opts?.now ?? Date.now;
  const host = opts?.host ?? os.hostname();
  const pid = opts?.pid ?? process.pid;
  const staleMs = opts?.staleMs ?? 30_000;
  const isAlive = opts?.isAlive ?? pidAlive;
  const sameRealHost = host === os.hostname();
  const file = path.join(dataDir, '.instance.lock');
  const token = `${pid}-${now()}-${Math.random().toString(36).slice(2)}`;
  const mine = (): LockFile => ({ host, pid, heartbeat: now(), token });
  const read = (): LockFile | null => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')) as LockFile; } catch { return null; }
  };
  fs.mkdirSync(dataDir, { recursive: true });
  const none = { acquired: false as const, release: () => {} };
  let owned = false;
  try {
    fs.writeFileSync(file, JSON.stringify(mine()), { encoding: 'utf8', flag: 'wx' });
    owned = true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  }
  if (!owned) {
    const cur = read();
    const live = !!cur && cur.token !== undefined
      ? now() - cur.heartbeat < staleMs && !(cur.host === host && sameRealHost && !isAlive(cur.pid))
      : !!cur && now() - cur.heartbeat < staleMs; // pre-V6.3 lock file without a token
    if (cur && live && !(cur.host === host && cur.pid === pid)) return { ...none, holder: { host: cur.host, pid: cur.pid, heartbeat: cur.heartbeat } };
    const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(mine()), 'utf8');
    fs.renameSync(tmp, file);
    const after = read();
    if (!after || after.token !== token) return { ...none, holder: after ? { host: after.host, pid: after.pid, heartbeat: after.heartbeat } : undefined };
  }
  let lost = false;
  const beat = () => {
    const cur = read();
    if (cur && cur.token !== token) {
      if (!lost) { lost = true; clearInterval(timer); opts?.onLost?.(); }
      return;
    }
    try { fs.writeFileSync(file, JSON.stringify(mine()), 'utf8'); } catch { /* read-only folder is reported by /readyz */ }
  };
  const timer = setInterval(beat, opts?.heartbeatMs ?? 10_000);
  timer.unref();
  return {
    acquired: true,
    release: () => {
      clearInterval(timer);
      const cur = read();
      if (cur && cur.token === token) fs.rmSync(file, { force: true });
    },
  };
}
