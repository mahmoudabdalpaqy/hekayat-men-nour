import net from 'node:net';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createApiApp } from '../app.ts';
import { parseTrustProxy, resolvePort } from '../runtimeConfig.ts';
import { createRateLimiter, createSharedRateLimiter } from '../rateLimit.ts';
import { TenantRegistryStore } from '../tenantRegistry.ts';
import { createMemoryFirestore } from './helpers/memoryFirestore.ts';
import express from 'express';

let tmp = '';
before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hekayat-host-')); });
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('PORT and TRUST_PROXY parsing', () => {
  it('PORT: env value, dev fallback, bad values refused', () => {
    assert.equal(resolvePort({ PORT: '8080' } as never), 8080);
    assert.equal(resolvePort({} as never), 3000);
    assert.equal(resolvePort({ PORT: '' } as never), 3000);
    for (const bad of ['abc', '0', '70000', '80.5', '-1']) assert.throws(() => resolvePort({ PORT: bad } as never), /Invalid PORT/);
  });
  it('TRUST_PROXY is off by default and refuses "true", "*" and lists', () => {
    assert.equal(parseTrustProxy({} as never), false);
    assert.equal(parseTrustProxy({ TRUST_PROXY: '' } as never), false);
    assert.equal(parseTrustProxy({ TRUST_PROXY: '0' } as never), false);
    assert.equal(parseTrustProxy({ TRUST_PROXY: 'true' } as never), false);
    assert.equal(parseTrustProxy({ TRUST_PROXY: '*' } as never), false);
    assert.equal(parseTrustProxy({ TRUST_PROXY: '10.0.0.1' } as never), false);
    assert.equal(parseTrustProxy({ TRUST_PROXY: '1' } as never), 1);
    assert.equal(parseTrustProxy({ TRUST_PROXY: '6' } as never), false);
  });
});

async function appOn(trustProxy: number | false) {
  const reg = new TenantRegistryStore(fs.mkdtempSync(path.join(tmp, 'r-')));
  const app = createApiApp({ registry: reg, skipAutoMigration: true, adminLookup: async () => false, trustedFirestore: createMemoryFirestore(), trustProxy });
  const s = await new Promise<http.Server>((r) => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  return { s, b: `http://127.0.0.1:${(s.address() as { port: number }).port}` };
}

describe('health, readiness, spoofing', () => {
  it('/healthz and /readyz work without login, /readyz reports the checks only', async () => {
    const { s, b } = await appOn(false);
    try {
      const h = await fetch(`${b}/healthz`);
      assert.equal(h.status, 200);
      assert.deepEqual(await h.json(), { status: 'ok' });
      const r = await fetch(`${b}/readyz`);
      assert.equal(r.status, 200);
      const j = (await r.json()) as { status: string; checks: Record<string, boolean> };
      assert.equal(j.status, 'ready');
      assert.deepEqual(Object.keys(j.checks).sort(), ['dataDirWritable', 'uiBuilt']);
      assert.equal((await fetch(`${b}/api/health`)).status, 200);
    } finally { s.close(); }
  });
  it('X-Forwarded-For cannot spoof the client IP when TRUST_PROXY is off', async () => {
    const { s, b } = await appOn(false);
    try {
      const limited = express();
      limited.set('trust proxy', false);
      limited.use(createRateLimiter({ windowMs: 60_000, max: 3 }));
      limited.get('/x', (_q, r) => { r.json({ ok: true }); });
      const ls = await new Promise<http.Server>((r) => { const x = limited.listen(0, '127.0.0.1', () => r(x)); });
      const lb = `http://127.0.0.1:${(ls.address() as { port: number }).port}`;
      const codes: number[] = [];
      for (let i = 0; i < 6; i++) codes.push((await fetch(`${lb}/x`, { headers: { 'X-Forwarded-For': `203.0.113.${i}` } })).status);
      assert.deepEqual(codes, [200, 200, 200, 429, 429, 429], 'different fake IPs share one bucket');
      ls.close();
      void b;
    } finally { s.close(); }
  });
  it('with TRUST_PROXY=1 only the proxy-appended hop is trusted (a client-supplied first hop is ignored)', async () => {
    const limited = express();
    limited.set('trust proxy', 1);
    limited.get('/ip', (q, r) => { r.json({ ip: q.ip }); });
    const ls = await new Promise<http.Server>((r) => { const x = limited.listen(0, '127.0.0.1', () => r(x)); });
    const lb = `http://127.0.0.1:${(ls.address() as { port: number }).port}`;
    try {
      // A proxy appends the real peer last: "client-spoof, real-peer". One trusted hop means ip = real-peer.
      const j = (await (await fetch(`${lb}/ip`, { headers: { 'X-Forwarded-For': '1.2.3.4, 198.51.100.7' } })).json()) as { ip: string };
      assert.equal(j.ip, '198.51.100.7');
    } finally { ls.close(); }
  });
});

describe('shared rate limit across instances', () => {
  it('two limiter instances backed by the same store share one count', async () => {
    const store = createMemoryFirestore();
    const mk = () => {
      const app = express();
      app.use(createSharedRateLimiter({ windowMs: 60_000, max: 4, scope: 't', store }));
      app.get('/x', (_q, r) => { r.json({ ok: true }); });
      return new Promise<{ s: http.Server; b: string }>((res) => { const x = app.listen(0, '127.0.0.1', () => res({ s: x, b: `http://127.0.0.1:${(x.address() as { port: number }).port}` })); });
    };
    const a = await mk();
    const c = await mk();
    try {
      const codes: number[] = [];
      for (let i = 0; i < 6; i++) codes.push((await fetch(`${i % 2 ? a.b : c.b}/x`)).status);
      assert.deepEqual(codes, [200, 200, 200, 200, 429, 429]);
    } finally { a.s.close(); c.s.close(); }
  });
  it('falls back to the per-process limiter when the shared store fails (never fails open or crashes)', async () => {
    const broken = { isConfigured: () => true, incrementDoc: async () => { throw new Error('down'); } };
    const app = express();
    app.use(createSharedRateLimiter({ windowMs: 60_000, max: 2, scope: 't', store: broken }));
    app.get('/x', (_q, r) => { r.json({ ok: true }); });
    const s = await new Promise<http.Server>((r) => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
    const b = `http://127.0.0.1:${(s.address() as { port: number }).port}`;
    try {
      const codes: number[] = [];
      for (let i = 0; i < 4; i++) codes.push((await fetch(`${b}/x`)).status);
      assert.deepEqual(codes, [200, 200, 429, 429]);
    } finally { s.close(); }
  });
});

describe('deploy configuration', () => {
  it('server.ts reads PORT, binds HOST (default 0.0.0.0, loopback in demo unless the owner opts in with DEMO_HOST) and does not import vite at top level', () => {
    const src = fs.readFileSync('server.ts', 'utf8');
    assert.match(src, /resolvePort\(\)/);
    assert.match(src, /process\.env\.HOST \|\| '0\.0\.0\.0'/);
    assert.match(src, /app\.listen\(PORT, HOST,/);
    // demo stays loopback-only by default; a LAN bind happens only through an explicit DEMO_HOST env the owner sets
    assert.match(src, /process\.env\.DEMO_HOST/);
    assert.match(src, /\|\| '127\.0\.0\.1'/);
    assert.doesNotMatch(src, /app\.listen\(PORT, '0\.0\.0\.0'/);
    assert.doesNotMatch(src, /^import .* from 'vite'/m);
  });
  it('the real server process starts on the PORT given, answers /healthz and /readyz, with a fresh DATA_DIR', async () => {
    const port = await new Promise<number>((res) => { const srv = net.createServer(); srv.listen(0, '127.0.0.1', () => { const p = (srv.address() as net.AddressInfo).port; srv.close(() => res(p)); }); });
    const child = spawn('npx', ['tsx', 'server.ts'], {
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', PORT: String(port), NODE_ENV: 'production', EMBEDDING_PROVIDER: 'none', IMAGE_APPROVAL_SECRET: 'x'.repeat(40), DATA_DIR: path.join(tmp, 'clean-data') },
      stdio: 'ignore',
      detached: true, // so the whole npx -> tsx -> node tree can be killed, not just npx
    });
    try {
      let ok = false;
      for (let i = 0; i < 60 && !ok; i++) {
        await new Promise((r) => setTimeout(r, 500));
        try { ok = (await fetch(`http://127.0.0.1:${port}/healthz`)).ok; } catch { /* not up yet */ }
      }
      assert.ok(ok, 'server answered /healthz on the PORT from the environment');
      const ready = await fetch(`http://127.0.0.1:${port}/readyz`);
      assert.ok([200, 503].includes(ready.status));
      const body = (await ready.json()) as { checks: { dataDirWritable: boolean; uiBuilt: boolean } };
      assert.equal(body.checks.uiBuilt, fs.existsSync('dist/index.html'));
    } finally { try { if (child.pid) process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ } }
  });
  it('no secrets in tracked files and the Docker build files', () => {
    // Works with or without .git (a zip export has none): falls back to walking the tree.
    const listFiles = (): string[] => {
      try { return execFileSync('git', ['ls-files'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean); } catch { /* no git metadata */ }
      const out: string[] = [];
      const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (['node_modules', 'dist', 'dist-demo', '.git', 'data'].includes(e.name)) continue; const f = d === '.' ? e.name : `${d}/${e.name}`; if (e.isDirectory()) walk(f); else out.push(f); } };
      walk('.');
      return out;
    };
    const files = listFiles();
    assert.ok(files.length > 20, 'file list is not empty');
    const offenders: string[] = [];
    for (const f of files) {
      if (!fs.existsSync(f) || /\.(png|jpg|jpeg|ico|woff2?|ttf|zip|gz|wav|mp3|mp4|pdf)$/i.test(f)) continue;
      const t = fs.readFileSync(f, 'utf8');
      if (/-----BEGIN (RSA |EC )?PRIVATE KEY-----|"private_key"\s*:\s*"-----|gsk_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{30,}|AIza[0-9A-Za-z_-]{35}/.test(t) && f !== 'firebase-applet-config.json') offenders.push(f);
    }
    assert.deepEqual(offenders, []);
    assert.ok(!files.some((f) => /^\.env(\.|$)/.test(f) && f !== '.env.example'));
    const docker = fs.readFileSync('Dockerfile', 'utf8');
    assert.doesNotMatch(docker, /GEMINI_API_KEY=|SECRET=|PRIVATE KEY/);
    assert.match(fs.readFileSync('.dockerignore', 'utf8'), /\.env\*/);
  });
  it('.env.example has TRUST_PROXY commented out (off by default) and no hardcoded admin email', () => {
    const t = fs.readFileSync('.env.example', 'utf8');
    assert.doesNotMatch(t, /^TRUST_PROXY=/m);
    assert.doesNotMatch(t, /^BOOTSTRAP_ADMIN_EMAIL=/m);
  });
});
