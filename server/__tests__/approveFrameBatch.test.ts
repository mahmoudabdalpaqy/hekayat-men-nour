import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { createApiApp } from '../app.ts';
import { TenantRegistryStore } from '../tenantRegistry.ts';
import { createScanGuard } from '../scanGuard.ts';
import { createMemoryFirestore } from './helpers/memoryFirestore.ts';
import { passingScanner } from './helpers/approval.ts';

// The export path draws every scene and approves each frame before it renders. The server's approval guard counts
// REQUESTS per user per minute (scanGuard: one increment per call, 20 by default), and the client used to send one
// request per frame, so a twenty-plate book spent the whole allowance and had nothing left for a retry. These tests
// hold the fix: a batch is one request, the old single-frame shape still works, and the guard still refuses a user
// who keeps asking.

const pngDataUrl = (() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-appr-'));
  const p = path.join(dir, 'f.png');
  execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=0x0D5C46:s=320x180', '-frames:v', '1', p]);
  return `data:image/png;base64,${fs.readFileSync(p).toString('base64')}`;
})();

async function startApp(dataDir: string, perMinutePerUid: number) {
  const claims = (u: string) => ({
    aud: 'x',
    iss: 'x',
    sub: u,
    user_id: u,
    email: `${u}@example.test`,
    email_verified: true,
    name: u,
    exp: Math.floor(Date.now() / 1000) + 3600,
    iat: Math.floor(Date.now() / 1000) - 10,
  });
  const app = createApiApp({
    registry: new TenantRegistryStore(dataDir),
    skipAutoMigration: true,
    adminLookup: async () => false,
    trustedFirestore: createMemoryFirestore(),
    trustProxy: false,
    verifyToken: async (t) => claims(t),
    imageScanner: passingScanner,
    scanGuard: createScanGuard({ limits: { perMinutePerUid }, record: () => undefined }),
  } as Parameters<typeof createApiApp>[0]);
  const server = await new Promise<http.Server>((r) => {
    const x = app.listen(0, '127.0.0.1', () => r(x));
  });
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { server, base };
}

const post = (base: string, uid: string, body: unknown) =>
  fetch(`${base}/api/studio/approve-frame`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${uid}` },
    body: JSON.stringify(body),
  });

describe('frame approval batches', () => {
  it('approves a whole review in one request, and keeps the single-frame shape working', async () => {
    const dataDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hk-appr-batch-')), 'data');
    const uid = 'demo-user';
    // Two requests per minute: a per-frame loop of five frames could never finish here, a batch can.
    const { server, base } = await startApp(dataDir, 2);
    try {
      const frames = Array.from({ length: 5 }, () => ({ pngDataUrl }));
      const batchRes = await post(base, uid, { frames });
      assert.equal(batchRes.status, 200, 'الدفعة كلها تُعتمد في طلب واحد');
      const batch = (await batchRes.json()) as { approvals?: Array<{ approvalToken?: string; sha256?: string }> };
      assert.equal(batch.approvals?.length, 5);
      batch.approvals!.forEach((a) => assert.match(String(a.approvalToken), /^[A-Za-z0-9_-]+\./, 'كل لوحة تحمل توكناً موقّعاً'));

      // Second request of the two allowed: the legacy single-frame callers keep working unchanged.
      const legacyRes = await post(base, uid, { pngDataUrl });
      assert.equal(legacyRes.status, 200, 'الشكل القديم (لوحة واحدة) يفضل شغال');
      const legacy = (await legacyRes.json()) as { approvalToken?: string };
      assert.match(String(legacy.approvalToken), /^[A-Za-z0-9_-]+\./, 'التوكن في نفس مكانه القديم');

      // Third request: the guard is still a guard, and it says when to come back.
      const blocked = await post(base, uid, { pngDataUrl });
      assert.equal(blocked.status, 429, 'الحاجز لسه بيمنع الطلبات الزيادة');
      const blockedBody = (await blocked.json()) as { code?: string };
      assert.equal(blockedBody.code, 'SCAN_RATE_LIMIT');
      assert.ok(Number(blocked.headers.get('Retry-After') ?? 0) >= 1, 'الرد يقول بعد كام ثانية يرجع');
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('refuses an empty batch instead of answering 200 with nothing approved', async () => {
    const dataDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hk-appr-empty-')), 'data');
    const { server, base } = await startApp(dataDir, 20);
    try {
      const res = await post(base, 'demo-user', { frames: [] });
      assert.equal(res.status, 400);
      const body = (await res.json()) as { code?: string };
      assert.equal(body.code, 'NO_FRAMES');
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
