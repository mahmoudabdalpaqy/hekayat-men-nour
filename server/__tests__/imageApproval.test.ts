import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createApiApp } from '../app.ts';
import { ImageApprovalError, inspectImageDataUrl, issueApproval, scanAndApprove, verifyApproval } from '../imageApproval.ts';
import { TenantRegistryStore } from '../tenantRegistry.ts';
import { createMemoryFirestore } from './helpers/memoryFirestore.ts';

const ENV = { NODE_ENV: 'test' } as NodeJS.ProcessEnv;
let tmp = '';
let png = Buffer.alloc(0);
let jpg = Buffer.alloc(0);
const url = (b: Buffer, mime = 'image/png') => `data:${mime};base64,${b.toString('base64')}`;

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hekayat-img-'));
  // Real images made by ffmpeg (a plain calligraphy-like colour graphic, no figures).
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x0D5C46:s=320x180', '-frames:v', '1', path.join(tmp, 'a.png')]);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0xD4A24C:s=320x180', '-frames:v', '1', path.join(tmp, 'a.jpg')]);
  png = fs.readFileSync(path.join(tmp, 'a.png'));
  jpg = fs.readFileSync(path.join(tmp, 'a.jpg'));
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('real file content inspection (not extension or declared size)', () => {
  it('accepts a real PNG and a real JPEG', async () => {
    assert.equal((await inspectImageDataUrl(url(png))).mime, 'image/png');
    assert.equal((await inspectImageDataUrl(url(jpg, 'image/jpeg'))).mime, 'image/jpeg');
  });
  it('rejects text, scripts and SVG dressed as an image', async () => {
    await assert.rejects(inspectImageDataUrl(url(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'.repeat(3)))), ImageApprovalError);
    await assert.rejects(inspectImageDataUrl(url(Buffer.from('#!/bin/sh\necho hi\n'.repeat(10)))), ImageApprovalError);
    await assert.rejects(inspectImageDataUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='), ImageApprovalError);
  });
  it('rejects a declared type that does not match the bytes', async () => {
    await assert.rejects(inspectImageDataUrl(url(png, 'image/jpeg')), /لا يطابق/);
  });
  it('rejects a valid header with a corrupt body, and a payload appended after the image', async () => {
    const corrupt = Buffer.from(png);
    for (let i = 60; i < corrupt.length - 20; i++) corrupt[i] = 0x55;
    await assert.rejects(inspectImageDataUrl(url(corrupt)), ImageApprovalError);
    await assert.rejects(inspectImageDataUrl(url(Buffer.concat([png, Buffer.from('PK-hidden-archive')]))), ImageApprovalError);
  });
  it('rejects absurd dimensions declared in the header', async () => {
    const huge = Buffer.from(png);
    huge.writeUInt32BE(60000, 16);
    await assert.rejects(inspectImageDataUrl(url(huge)), ImageApprovalError);
  });
});

describe('approval token: bound to owner, bytes, time and signature', () => {
  const img = () => inspectImageDataUrl(url(png));
  it('valid for the same owner and exact bytes', async () => {
    const d = await img();
    const { token } = issueApproval(d, 'alice', 'canvas-frame', ENV);
    assert.deepEqual(verifyApproval(token, png, 'alice', ENV), { ok: true });
  });
  it('changing the image after approval voids the approval', async () => {
    const d = await img();
    const { token } = issueApproval(d, 'alice', 'canvas-frame', ENV);
    const edited = Buffer.from(png);
    edited[edited.length - 20] ^= 0xff;
    assert.deepEqual(verifyApproval(token, edited, 'alice', ENV), { ok: false, reason: 'changed' });
  });
  it('another user cannot use an approved image', async () => {
    const d = await img();
    const { token } = issueApproval(d, 'alice', 'canvas-frame', ENV);
    assert.deepEqual(verifyApproval(token, png, 'bob', ENV), { ok: false, reason: 'other-owner' });
  });
  it('forged, tampered, truncated and expired tokens fail', async () => {
    const d = await img();
    const { token } = issueApproval(d, 'alice', 'canvas-frame', ENV);
    const [p, s] = token.split('.');
    const forgedBody = Buffer.from(JSON.stringify({ v: 1, h: d.sha256, o: 'bob', scan: 'passed', exp: Date.now() + 1e6 })).toString('base64url');
    assert.equal(verifyApproval(`${forgedBody}.${s}`, png, 'bob', ENV).ok, false);
    assert.equal(verifyApproval(`${p}.AAAA`, png, 'alice', ENV).ok, false);
    assert.equal(verifyApproval(p, png, 'alice', ENV).ok, false);
    assert.equal(verifyApproval(undefined, png, 'alice', ENV).ok, false);
    const old = issueApproval(d, 'alice', 'canvas-frame', ENV, Date.now() - 7 * 3600_000);
    assert.deepEqual(verifyApproval(old.token, png, 'alice', ENV), { ok: false, reason: 'expired' });
  });
  it('production without IMAGE_APPROVAL_SECRET refuses to approve (503), never signs with a throwaway key', async () => {
    const d = await img();
    await assert.rejects(scanAndApprove(d, 'alice', 'canvas-frame', async () => ({ ok: true, reason: 'x' }), { NODE_ENV: 'production' } as NodeJS.ProcessEnv), (e: ImageApprovalError) => e.status === 503);
  });
});

describe('scan failure never auto-accepts', () => {
  it('scanner says figure detected -> rejected, no token', async () => {
    const d = await inspectImageDataUrl(url(jpg, 'image/jpeg'));
    await assert.rejects(scanAndApprove(d, 'alice', 'canvas-frame', async () => ({ ok: false, reason: 'figure' }), ENV), (e: ImageApprovalError) => e.code === 'IMAGE_SCAN_FAILED');
  });
  it('scanner throws / returns nothing -> rejected', async () => {
    const fresh = path.join(tmp, 'fresh.png');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x123456:s=64x64', '-frames:v', '1', fresh]);
    const f = await inspectImageDataUrl(url(fs.readFileSync(fresh)));
    await assert.rejects(scanAndApprove(f, 'alice', 'canvas-frame', async () => { throw new Error('Gemini 429'); }, ENV), (e: ImageApprovalError) => e.code === 'IMAGE_SCAN_FAILED');
    await assert.rejects(scanAndApprove(f, 'alice', 'canvas-frame', (async () => undefined) as never, ENV), (e: ImageApprovalError) => e.code === 'IMAGE_SCAN_FAILED');
  });
  it('the real default scanner without a Gemini key fails closed', async () => {
    const fresh = path.join(tmp, 'fresh2.png');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x654321:s=64x64', '-frames:v', '1', fresh]);
    const f = await inspectImageDataUrl(url(fs.readFileSync(fresh)));
    const saved = { g: process.env.GEMINI_API_KEY, k: process.env.GOOGLE_API_KEY };
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_API_KEY;
    try {
      await assert.rejects(scanAndApprove(f, 'alice', 'canvas-frame', undefined, ENV), (e: ImageApprovalError) => e.code === 'IMAGE_SCAN_FAILED');
    } finally {
      if (saved.g) process.env.GEMINI_API_KEY = saved.g;
      if (saved.k) process.env.GOOGLE_API_KEY = saved.k;
    }
  });
});

describe('HTTP: export is impossible without a server approval', () => {
  let server: http.Server;
  let failServer: http.Server;
  let base = '';
  let failBase = '';
  const claims = (uid: string) => ({
    aud: 'x', iss: 'x', sub: uid, user_id: uid, email: `${uid}@example.test`, email_verified: true, name: uid,
    exp: Math.floor(Date.now() / 1000) + 3600, iat: Math.floor(Date.now() / 1000) - 10,
  });
  const mk = async (scanner: (b: Buffer, m: string) => Promise<{ ok: boolean; reason: string }>) => {
    const reg = new TenantRegistryStore(fs.mkdtempSync(path.join(tmp, 'reg-')));
    const app = createApiApp({ registry: reg, skipAutoMigration: true, adminLookup: async () => false, trustedFirestore: createMemoryFirestore(), imageScanner: scanner, verifyToken: async (t) => claims(t) });
    const s = await new Promise<http.Server>((r) => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
    const b = `http://127.0.0.1:${(s.address() as { port: number }).port}`;
    for (const u of ['alice', 'bob']) await fetch(`${b}/api/auth/session`, { headers: { Authorization: `Bearer ${u}` } });
    return { s, b };
  };
  before(async () => {
    const a = await mk(async () => ({ ok: true, reason: 'test scanner: no figures' }));
    server = a.s; base = a.b;
    const f = await mk(async () => ({ ok: false, reason: 'figure detected' }));
    failServer = f.s; failBase = f.b;
  });
  after(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    await new Promise<void>((r) => failServer.close(() => r()));
  });
  const post = (b: string, who: string, p: string, body: unknown) =>
    fetch(`${b}${p}`, { method: 'POST', headers: { Authorization: `Bearer ${who}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const exp = (b: string, who: string, scene: Record<string, unknown>, id: string) =>
    post(b, who, '/api/studio/export-mp4', { projectId: id, width: 320, height: 180, scenes: [{ durationSec: 3, ...scene }] });

  it('direct API image without approval is rejected (403 IMAGE_NOT_APPROVED)', async () => {
    const r = await exp(base, 'alice', { pngDataUrl: url(png) }, 'pa1');
    assert.equal(r.status, 403);
    assert.equal(((await r.json()) as { code: string }).code, 'IMAGE_NOT_APPROVED');
  });
  it('a forged approval token is rejected', async () => {
    const r = await exp(base, 'alice', { pngDataUrl: url(png), approvalToken: 'aaa.bbb' }, 'pa2');
    assert.equal(r.status, 403);
  });
  it('approved image exports normally (real ffmpeg MP4)', async () => {
    const ap = await post(base, 'alice', '/api/studio/approve-frame', { pngDataUrl: url(png) });
    assert.equal(ap.status, 200);
    const { approvalToken } = (await ap.json()) as { approvalToken: string };
    const r = await exp(base, 'alice', { pngDataUrl: url(png), approvalToken }, 'pa3');
    assert.equal(r.status, 200, await r.clone().text());
    assert.match(((await r.json()) as { videoUrl?: string; fileName?: string }).fileName ?? '', /\.mp4$/);
  });
  it('changing the image after approval blocks the export', async () => {
    const ap = await post(base, 'alice', '/api/studio/approve-frame', { pngDataUrl: url(png) });
    const { approvalToken } = (await ap.json()) as { approvalToken: string };
    const other = path.join(tmp, 'other.png');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0xAA0000:s=320x180', '-frames:v', '1', other]);
    const r = await exp(base, 'alice', { pngDataUrl: url(fs.readFileSync(other)), approvalToken }, 'pa4');
    assert.equal(r.status, 403);
    assert.equal(((await r.json()) as { reason: string }).reason, 'changed');
  });
  it('another user cannot export with an approval issued to someone else', async () => {
    const ap = await post(base, 'alice', '/api/studio/approve-frame', { pngDataUrl: url(png) });
    const { approvalToken } = (await ap.json()) as { approvalToken: string };
    const r = await exp(base, 'bob', { pngDataUrl: url(png), approvalToken }, 'pa5');
    assert.equal(r.status, 403);
    assert.equal(((await r.json()) as { reason: string }).reason, 'other-owner');
  });
  it('scan failure: no approval is issued and the export stays blocked', async () => {
    const ap = await post(failBase, 'alice', '/api/studio/approve-frame', { pngDataUrl: url(jpg, 'image/jpeg') });
    assert.equal(ap.status, 422);
    assert.equal(((await ap.json()) as { code: string }).code, 'IMAGE_SCAN_FAILED');
    const r = await exp(failBase, 'alice', { pngDataUrl: url(jpg, 'image/jpeg') }, 'pa6');
    assert.equal(r.status, 403);
  });
  it('approve-frame needs login and rejects non-image content', async () => {
    const anon = await fetch(`${base}/api/studio/approve-frame`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(anon.status, 401);
    const bad = await post(base, 'alice', '/api/studio/approve-frame', { pngDataUrl: url(Buffer.from('not an image at all, just text, repeated '.repeat(5))) });
    assert.equal(bad.status, 422);
  });
  it('there is no direct image upload endpoint (every image path goes through inspection + approval)', async () => {
    for (const p of ['/api/studio/upload-image', '/api/images', '/api/studio/image']) {
      const r = await post(base, 'alice', p, { pngDataUrl: url(png) });
      assert.ok([404, 405].includes(r.status), `${p} -> ${r.status}`);
    }
    const src = fs.readFileSync('server/app.ts', 'utf8');
    const uploads = [...src.matchAll(/(\w+)\.single\('(\w+)'\)/g)].map((m) => m[2]);
    assert.deepEqual([...new Set(uploads)].sort(), ['audio', 'file'].sort(), 'only book and audio uploads exist');
  });
});
