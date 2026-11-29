import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createApiApp } from '../app.ts';
import { ImageApprovalError, inspectImageDataUrl, scanAndApprove } from '../imageApproval.ts';
import { createScanGuard, ScanGuardError, type ScanEventKind } from '../scanGuard.ts';
import { TenantRegistryStore } from '../tenantRegistry.ts';
import { createMemoryFirestore } from './helpers/memoryFirestore.ts';

// The scanner below stands in ONLY for the external Gemini call (counting how often it would be called).
// Rate limits, budgets, concurrency, caching and dedupe are the real guard code. The real Gemini call is not run here.
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const img = Buffer.from('fake-image-bytes');
const counting = (verdict: { ok: boolean; reason: string } = { ok: true, reason: 'no figures detected' }, delay = 0) => {
  const s = async () => { s.calls++; if (delay) await sleep(delay); return verdict; };
  s.calls = 0;
  return s;
};
const events: Array<[string, ScanEventKind, string]> = [];
const guardWith = (limits = {}, store?: Parameters<typeof createScanGuard>[0]['store'], now?: () => number) =>
  createScanGuard({ store, limits, now, record: (u, k, d) => events.push([u, k, d]) });

describe('scan guard: identical images are scanned once', () => {
  it('5 concurrent identical requests -> 1 Gemini call; a later repeat -> cached, 0 calls', async () => {
    const g = guardWith();
    const sc = counting(undefined, 30);
    const rs = await Promise.all(Array.from({ length: 5 }, () => g.run('alice', 'h1', img, 'image/png', sc)));
    assert.ok(rs.every((r) => r.ok));
    assert.equal(sc.calls, 1);
    const again = await g.run('alice', 'h1', img, 'image/png', sc);
    assert.equal(again.cached, true);
    assert.equal(sc.calls, 1);
  });
  it('a rejection verdict is cached too (no re-scan of a figure image)', async () => {
    const g = guardWith();
    const sc = counting({ ok: false, reason: 'figure, face or animal detected or answer unclear' });
    assert.equal((await g.run('alice', 'h2', img, 'image/png', sc)).ok, false);
    assert.equal((await g.run('alice', 'h2', img, 'image/png', sc)).ok, false);
    assert.equal(sc.calls, 1);
  });
  it('after the cache window the image is scanned again', async () => {
    let t = 1_000_000;
    const g = guardWith({ passedTtlMs: 1000 }, undefined, () => t);
    const sc = counting();
    await g.run('alice', 'h3', img, 'image/png', sc);
    t += 1500;
    await g.run('alice', 'h3', img, 'image/png', sc);
    assert.equal(sc.calls, 2);
  });
});

describe('scan guard: fail closed', () => {
  it('scanner error, timeout and outage are never approved and never cached', async () => {
    const g = guardWith({ scanTimeoutMs: 40 });
    const boom = async () => { throw new Error('Gemini 429'); };
    assert.equal((await g.run('alice', 'e1', img, 'image/png', boom)).ok, false);
    const outage = counting({ ok: false, reason: 'vision check failed: fetch failed' });
    assert.equal((await g.run('alice', 'e2', img, 'image/png', outage)).ok, false);
    const slow = counting(undefined, 200);
    assert.equal((await g.run('alice', 'e3', img, 'image/png', slow)).ok, false);
    const ok = counting();
    for (const h of ['e1', 'e2', 'e3']) assert.equal((await g.run('alice', h, img, 'image/png', ok)).ok, true, `${h} was re-scanned, not served from a cached failure`);
    assert.equal(ok.calls, 3);
  });
  it('scanAndApprove: guard refusal and scanner failure never produce an approval token', async () => {
    const png = await makePng();
    const d = await inspectImageDataUrl(`data:image/png;base64,${png.toString('base64')}`);
    const g = guardWith({ dailyPerUid: 0 });
    await assert.rejects(scanAndApprove(d, 'alice', 'canvas-frame', counting(), { NODE_ENV: 'test' } as never, g), (e: ImageApprovalError) => e.status === 429 && e.code === 'SCAN_DAILY_QUOTA');
    const g2 = guardWith();
    await assert.rejects(scanAndApprove(d, 'alice', 'canvas-frame', async () => { throw new Error('x'); }, { NODE_ENV: 'test' } as never, g2), (e: ImageApprovalError) => e.code === 'IMAGE_SCAN_FAILED');
  });
});

describe('scan guard: limits', () => {
  it('per-UID request rate: the 4th request in a minute is refused, another user is not affected, next minute resets', async () => {
    let t = 60_000 * 1000;
    const g = guardWith({ perMinutePerUid: 3 }, undefined, () => t);
    for (let i = 0; i < 3; i++) await g.rate('alice');
    await assert.rejects(g.rate('alice'), (e: ScanGuardError) => e.code === 'SCAN_RATE_LIMIT' && (e.retryAfterSec ?? 0) >= 1);
    await g.rate('bob');
    t += 61_000;
    await g.rate('alice');
  });
  it('daily budget per UID counts real scans only (cache hits are free) and blocks the next distinct image', async () => {
    const g = guardWith({ dailyPerUid: 3 });
    const sc = counting();
    for (const h of ['d1', 'd2', 'd3']) await g.run('alice', h, img, 'image/png', sc);
    await g.run('alice', 'd1', img, 'image/png', sc); // cached: free
    await assert.rejects(g.run('alice', 'd4', img, 'image/png', sc), (e: ScanGuardError) => e.code === 'SCAN_DAILY_QUOTA');
    assert.equal(sc.calls, 3);
    assert.equal((await g.usage('alice')).usedToday >= 3, true);
    await g.run('bob', 'd5', img, 'image/png', sc); // other user has own budget
  });
  it('global daily budget protects the shared Gemini quota', async () => {
    const g = guardWith({ dailyGlobal: 2, dailyPerUid: 10 });
    const sc = counting();
    await g.run('alice', 'g1', img, 'image/png', sc);
    await g.run('bob', 'g2', img, 'image/png', sc);
    await assert.rejects(g.run('carol', 'g3', img, 'image/png', sc), (e: ScanGuardError) => e.code === 'SCAN_DAILY_QUOTA');
  });
  it('concurrency cap per UID: a third parallel distinct scan is refused (BUSY) and nothing is approved', async () => {
    const g = guardWith({ maxConcurrentPerUid: 2, dailyPerUid: 50 });
    const slow = counting(undefined, 80);
    const a = g.run('alice', 'c1', img, 'image/png', slow);
    const b = g.run('alice', 'c2', img, 'image/png', slow);
    await sleep(10);
    await assert.rejects(g.run('alice', 'c3', img, 'image/png', slow), (e: ScanGuardError) => e.code === 'SCAN_BUSY');
    await Promise.all([a, b]);
    assert.equal((await g.run('alice', 'c3', img, 'image/png', slow)).ok, true); // slot freed
  });
  it('global concurrency cap', async () => {
    const g = guardWith({ maxConcurrentGlobal: 2, maxConcurrentPerUid: 5, dailyPerUid: 50 });
    const slow = counting(undefined, 80);
    const p = [g.run('a', 'x1', img, 'image/png', slow), g.run('b', 'x2', img, 'image/png', slow)];
    await sleep(10);
    await assert.rejects(g.run('c', 'x3', img, 'image/png', slow), (e: ScanGuardError) => e.code === 'SCAN_BUSY');
    await Promise.all(p);
  });
});

describe('scan guard: shared between instances through the store', () => {
  it('two guards on one store share the daily budget and each other verdicts', async () => {
    const store = createMemoryFirestore();
    const A = guardWith({ dailyPerUid: 3 }, store);
    const B = guardWith({ dailyPerUid: 3 }, store);
    const scA = counting();
    const scB = counting();
    await A.run('alice', 's1', img, 'image/png', scA);
    const viaB = await B.run('alice', 's1', img, 'image/png', scB); // verdict written by A
    assert.equal(viaB.cached, true);
    assert.equal(scB.calls, 0);
    await B.run('alice', 's2', img, 'image/png', scB);
    await A.run('alice', 's3', img, 'image/png', scA);
    await assert.rejects(B.run('alice', 's4', img, 'image/png', scB), (e: ScanGuardError) => e.code === 'SCAN_DAILY_QUOTA');
    assert.equal(scA.calls + scB.calls, 3);
  });
  it('a store outage falls back to local counters: scanning continues, still never approves unscanned images', async () => {
    const broken = { isConfigured: () => true, getDoc: async () => { throw new Error('down'); }, setDoc: async () => { throw new Error('down'); }, incrementDoc: async () => { throw new Error('down'); } };
    const g = guardWith({ dailyPerUid: 2 }, broken as never);
    const sc = counting({ ok: false, reason: 'figure, face or animal detected or answer unclear' });
    assert.equal((await g.run('alice', 'o1', img, 'image/png', sc)).ok, false);
    await g.run('alice', 'o2', img, 'image/png', sc);
    await assert.rejects(g.run('alice', 'o3', img, 'image/png', sc), (e: ScanGuardError) => e.code === 'SCAN_DAILY_QUOTA');
  });
});

async function makePng(color = '0x0D5C46') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-png-'));
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${color}:s=64x64`, '-frames:v', '1', path.join(dir, 'a.png')]);
  const b = fs.readFileSync(path.join(dir, 'a.png'));
  fs.rmSync(dir, { recursive: true, force: true });
  return b;
}

describe('HTTP: approve-frame with the guard, and the operational log', () => {
  let server: http.Server;
  let base = '';
  let tmp = '';
  let registry: TenantRegistryStore;
  let scans = 0;
  const claims = (uid: string) => ({ aud: 'x', iss: 'x', sub: uid, user_id: uid, email: `${uid}@example.test`, email_verified: true, name: uid, exp: Math.floor(Date.now() / 1000) + 3600, iat: Math.floor(Date.now() / 1000) - 10 });
  const approve = (uid: string, png: Buffer) =>
    fetch(`${base}/api/studio/approve-frame`, { method: 'POST', headers: { Authorization: `Bearer ${uid}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ pngDataUrl: `data:image/png;base64,${png.toString('base64')}` }) });
  before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-http-'));
    registry = new TenantRegistryStore(tmp);
    const store = createMemoryFirestore();
    const guard = createScanGuard({ store, limits: { perMinutePerUid: 5, dailyPerUid: 3 }, record: (uid, kind, details) => registry.recordOperationalEvent({ uid, type: kind, details }) });
    const app = createApiApp({
      registry, skipAutoMigration: true, adminLookup: async () => false, trustedFirestore: store, scanGuard: guard,
      imageScanner: async () => { scans++; return { ok: true, reason: 'no figures detected' }; },
      verifyToken: async (t) => claims(t),
    });
    await new Promise<void>((r) => { server = app.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${(server.address() as { port: number }).port}`; r(); }); });
    for (const u of ['alice', 'bob']) await fetch(`${base}/api/auth/session`, { headers: { Authorization: `Bearer ${u}` } });
  });
  after(async () => { await new Promise<void>((r) => server.close(() => r())); fs.rmSync(tmp, { recursive: true, force: true }); });

  it('same image twice = 1 scan; daily budget then blocks a new image with 429; usage and log show it; scanner failure is rejected', async () => {
    const p1 = await makePng('0x111111');
    const r1 = await approve('alice', p1);
    assert.equal(r1.status, 200);
    const r1b = await approve('alice', p1);
    assert.equal(r1b.status, 200);
    assert.equal(scans, 1, 'identical bytes were scanned once');
    for (const c of ['0x222222', '0x333333']) assert.equal((await approve('alice', await makePng(c))).status, 200);
    const blocked = await approve('alice', await makePng('0x444444'));
    assert.equal(blocked.status, 429);
    assert.equal(((await blocked.json()) as { code: string }).code, 'SCAN_DAILY_QUOTA');
    assert.equal(scans, 3);
    const usage = (await (await fetch(`${base}/api/studio/scan-usage`, { headers: { Authorization: 'Bearer alice' } })).json()) as { usedToday: number; dailyLimit: number };
    assert.equal(usage.dailyLimit, 3);
    assert.ok(usage.usedToday >= 3);
    const kinds = registry.listOperationalEvents({ uid: 'alice' }).map((e) => e.type);
    assert.ok(kinds.includes('image_scan') && kinds.includes('image_scan_cached') && kinds.includes('image_scan_blocked'), kinds.join(','));
    const logged = registry.listOperationalEvents({ uid: 'alice' }).find((e) => e.type === 'image_scan');
    assert.match(logged?.details ?? '', /gemini_calls_today=\d+\/3/);
    assert.equal((await approve('bob', await makePng('0x555555'))).status, 200); // other user unaffected
  });
  it('per-UID request rate answers 429 with Retry-After before any scan work', async () => {
    const png = await makePng('0x666666');
    let last: Response | undefined;
    for (let i = 0; i < 8; i++) last = await approve('bob', png);
    assert.equal(last!.status, 429);
    assert.ok(Number(last!.headers.get('retry-after')) >= 1);
  });
});
