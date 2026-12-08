import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApiApp } from '../app.ts';
import { TenantRegistryStore } from '../tenantRegistry.ts';
import { createMemoryFirestore } from './helpers/memoryFirestore.ts';
import { probeLocalRender, localMissingMessage } from '../localRender.ts';

// The local render layer replaces the two Gemini steps with free tools. Its promise is not only "it renders": it is
// that a missing piece is named in Arabic and the request stops, instead of falling back to a locked service and
// leaving a person with a button that quietly does nothing.

async function startApp(dataDir: string) {
  const claims = (u: string) => ({
    aud: 'x', iss: 'x', sub: u, user_id: u, email: `${u}@example.test`, email_verified: true, name: u,
    exp: Math.floor(Date.now() / 1000) + 3600, iat: Math.floor(Date.now() / 1000) - 10,
  });
  const app = createApiApp({
    registry: new TenantRegistryStore(dataDir),
    skipAutoMigration: true,
    adminLookup: async () => false,
    trustedFirestore: createMemoryFirestore(),
    trustProxy: false,
    verifyToken: async (t) => claims(t),
  } as Parameters<typeof createApiApp>[0]);
  const server = await new Promise<http.Server>((r) => {
    const x = app.listen(0, '127.0.0.1', () => r(x));
  });
  return { server, base: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
}

describe('local render route', () => {
  it('names a missing piece in Arabic and never falls back to Gemini', async () => {
    const caps = await probeLocalRender();
    assert.equal(typeof caps.ok, 'boolean');
    if (caps.ok) {
      // Everything installed: nothing to refuse, so the missing-step rule cannot be exercised here.
      return;
    }
    assert.ok(caps.missing.length > 0);
    const message = localMissingMessage(caps.missing);
    assert.match(message, /الناقص هو/, 'الرسالة تسمّي الناقص');
    assert.match(message, /Gemini/, 'الرسالة تقول صراحة إنه لا تحويل صامت إلى Gemini');

    const dataDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hk-local-')), 'data');
    const { server, base } = await startApp(dataDir);
    try {
      const capsRes = await fetch(`${base}/api/studio/local-render/capabilities`, { headers: { Authorization: 'Bearer demo-user' } });
      assert.equal(capsRes.status, 200);
      const capsBody = (await capsRes.json()) as { ok: boolean; missing: string[]; message: string | null };
      assert.equal(capsBody.ok, false);
      assert.ok(capsBody.missing.length > 0);
      assert.ok(capsBody.message && capsBody.message.includes('الناقص هو'), 'الواجهة تعرف الخطوة الناقصة قبل الضغط');

      const res = await fetch(`${base}/api/studio/local-render`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer demo-user' },
        body: JSON.stringify({ projectId: 'p_local_1', scenes: [{ sceneId: 'scene_01', title: 'عنوان', narrationText: 'نص' }] }),
      });
      assert.equal(res.status, 503, 'الطلب يتوقف بدل ما يكمّل بخدمة مقفولة');
      const body = (await res.json()) as { code?: string; error?: string; missing?: string[] };
      assert.equal(body.code, 'LOCAL_STEP_MISSING');
      assert.ok(Array.isArray(body.missing) && body.missing.length > 0, 'الرد يسمّي القطع الناقصة');
      assert.ok((body.error ?? '').includes('الناقص هو'), 'الرسالة العربية تسمّي الناقص');
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('refuses an empty scene list instead of rendering nothing', async () => {
    const dataDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hk-local-empty-')), 'data');
    const { server, base } = await startApp(dataDir);
    try {
      const res = await fetch(`${base}/api/studio/local-render`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer demo-user' },
        body: JSON.stringify({ scenes: [] }),
      });
      assert.equal(res.status, 400);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
