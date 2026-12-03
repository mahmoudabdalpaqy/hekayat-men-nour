import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { createSharedRateLimiter, createUserRateLimiter, rateLimitHealth } from '../rateLimit.ts';

const serve = async (app: express.Express) => {
  const s = await new Promise<http.Server>((r) => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  return { s, b: `http://127.0.0.1:${(s.address() as { port: number }).port}` };
};
const broken = { isConfigured: () => true, incrementDoc: async () => { throw new Error('firestore down'); } };

describe('V6.3 rate-limit policy when the shared store is down', () => {
  beforeEach(() => rateLimitHealth.reset());

  it('uses the STRICTER fallback ceiling, labels the response, logs once, records the outage', async () => {
    const logs: string[] = [];
    const app = express();
    app.use(createSharedRateLimiter({ windowMs: 60_000, max: 30, fallbackMax: 3, scope: 't', store: broken, log: (m) => logs.push(m) }));
    app.get('/x', (_q, r) => { r.json({ ok: true }); });
    const { s, b } = await serve(app);
    try {
      const codes: number[] = []; let mode = '';
      for (let i = 0; i < 6; i++) { const r = await fetch(`${b}/x`); codes.push(r.status); mode = r.headers.get('x-ratelimit-mode') ?? ''; }
      assert.deepEqual(codes, [200, 200, 200, 429, 429, 429], 'fallback ceiling 3, not the shared 30');
      assert.equal(mode, 'local-fallback');
      assert.equal(logs.length, 1, 'logged once per minute, not per request');
      assert.match(logs[0], /RATE_LIMIT_DEGRADED/);
      assert.equal(rateLimitHealth.degraded, true);
      assert.equal(rateLimitHealth.fallbackHits, 6);
    } finally { s.close(); }
  });

  it('recovers: when the store answers again the outage flag clears and the shared ceiling applies', async () => {
    let down = true; let n = 0;
    const flaky = { isConfigured: () => true, incrementDoc: async () => { if (down) throw new Error('down'); return ++n; } };
    const app = express();
    app.use(createSharedRateLimiter({ windowMs: 60_000, max: 30, fallbackMax: 3, scope: 't', store: flaky, log: () => {} }));
    app.get('/x', (_q, r) => { r.json({ ok: true }); });
    const { s, b } = await serve(app);
    try {
      await fetch(`${b}/x`);
      assert.equal(rateLimitHealth.degraded, true);
      down = false;
      const r = await fetch(`${b}/x`);
      assert.equal(r.status, 200);
      assert.equal(r.headers.get('x-ratelimit-mode'), null);
      assert.equal(rateLimitHealth.degraded, false);
    } finally { s.close(); }
  });

  it('per-account limiter: switching IP (X-Forwarded-For with trust proxy) does not reset it, other accounts are separate', async () => {
    const app = express();
    app.set('trust proxy', 1);
    app.use((req, _res, next) => { (req as unknown as { auth: { uid: string } }).auth = { uid: String(req.headers['x-uid']) }; next(); });
    app.use(createUserRateLimiter({ windowMs: 60_000, max: 3 }));
    app.get('/x', (_q, r) => { r.json({ ok: true }); });
    const { s, b } = await serve(app);
    try {
      const codes: number[] = [];
      for (let i = 0; i < 5; i++) codes.push((await fetch(`${b}/x`, { headers: { 'x-uid': 'alice', 'x-forwarded-for': `10.0.0.${i}` } })).status);
      assert.deepEqual(codes, [200, 200, 200, 429, 429]);
      assert.equal((await fetch(`${b}/x`, { headers: { 'x-uid': 'bob', 'x-forwarded-for': '10.0.0.1' } })).status, 200);
    } finally { s.close(); }
  });
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApiApp } from '../app.ts';
import { TenantRegistryStore } from '../tenantRegistry.ts';
import { createMemoryFirestore } from './helpers/memoryFirestore.ts';

describe('V6.3 real app: Firestore down on expensive routes', () => {
  it('stays strict (10/min per process), reports degraded on /readyz and /api/health, and the per-account ceiling counts across IPs', async () => {
    rateLimitHealth.reset();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-rl-'));
    const mem = createMemoryFirestore();
    const down = { ...mem, incrementDoc: async () => { throw new Error('firestore down'); } } as unknown as typeof mem;
    const claims = (uid: string) => ({ aud: 'x', iss: 'x', sub: uid, user_id: uid, email: `${uid}@example.test`, email_verified: true, name: uid, exp: Math.floor(Date.now() / 1000) + 3600, iat: Math.floor(Date.now() / 1000) - 10 });
    const app = createApiApp({ registry: new TenantRegistryStore(fs.mkdtempSync(path.join(tmp, 'r-'))), skipAutoMigration: true, adminLookup: async () => false, trustedFirestore: down, trustProxy: 1, verifyToken: async (t) => claims(t) });
    const { s, b } = await serve(app);
    const orig = console.error; console.error = () => {};
    try {
      const codes: number[] = [];
      for (let i = 0; i < 13; i++) codes.push((await fetch(`${b}/api/library/search`, { method: 'POST', headers: { Authorization: 'Bearer alice', 'Content-Type': 'application/json', 'X-Forwarded-For': '9.9.9.9' }, body: '{}' })).status);
      assert.equal(codes.filter((c) => c === 429).length, 3, `10 allowed then 429: ${codes}`);
      const ready = await (await fetch(`${b}/readyz`)).json() as { warnings?: string[] };
      assert.ok(ready.warnings?.some((w) => w.startsWith('RATE_LIMIT_SHARED_STORE_DEGRADED')));
      assert.equal(((await (await fetch(`${b}/api/health`)).json()) as { status: string }).status, 'degraded');
      // Per-account ceiling: new IPs each time, same account. 30/min total (10 already used above went through the user limiter too).
      const more: number[] = [];
      for (let i = 0; i < 22; i++) more.push((await fetch(`${b}/api/library/search`, { method: 'POST', headers: { Authorization: 'Bearer alice', 'Content-Type': 'application/json', 'X-Forwarded-For': `8.8.8.${i}` }, body: '{}' })).status);
      assert.ok(more.slice(0, 20).every((c) => c !== 429), 'fresh IPs are served until the account ceiling (30/min, 10 already used)');
      assert.equal(more[more.length - 1], 429, 'account ceiling reached despite changing IP');
      const bob = await fetch(`${b}/api/library/search`, { method: 'POST', headers: { Authorization: 'Bearer bob', 'Content-Type': 'application/json', 'X-Forwarded-For': '7.7.7.7' }, body: '{}' });
      assert.notEqual(bob.status, 429, 'another account is unaffected');
    } finally { console.error = orig; s.close(); rateLimitHealth.reset(); }
  });
});
