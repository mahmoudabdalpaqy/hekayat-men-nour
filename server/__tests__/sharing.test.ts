import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApiApp } from '../app.ts';
import { TenantRegistryStore } from '../tenantRegistry.ts';
import { createMemoryFirestore } from './helpers/memoryFirestore.ts';

const claims = (uid: string) => ({ aud: 'x', iss: 'x', sub: uid, user_id: uid, email: `${uid}@example.test`, email_verified: true, name: uid, exp: Math.floor(Date.now() / 1000) + 3600, iat: Math.floor(Date.now() / 1000) });

async function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'share-'));
  const registry = new TenantRegistryStore(tmp);
  const fsdb = createMemoryFirestore();
  const app = createApiApp({ registry, skipAutoMigration: true, adminLookup: async (u: string) => u === 'boss', trustedFirestore: fsdb, trustProxy: false, verifyToken: async (t: string) => claims(t) });
  const server = await new Promise<http.Server>((r) => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const call = async (uid: string, method: string, url: string, body?: unknown) => { const r = await fetch(base + url, { method, headers: { Authorization: `Bearer ${uid}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }); const t = await r.text(); let j: any = null; try { j = JSON.parse(t); } catch { /* none */ } return { status: r.status, j, t }; };
  for (const uid of ['alice', 'bob', 'boss']) {
    registry.resolveOrCreateTenant({ uid, email: `${uid}@example.test`, emailVerified: true, displayName: uid });
  }
  return { tmp, fsdb, call, close: () => server.close() };
}
const body = (uid: string, extra: Record<string, unknown> = {}) => ({ storyId: `${uid}-story`, title: `قصة ${uid}`, text: `نص ${uid}`, references: [{ bookTitle: 'كتاب', author: 'مؤلف', volume: 1 }], secretField: 'must-not-leak', ...extra });
const REQ_OF = (uid: string, extra: Record<string, unknown> = {}) => ({ ...body(uid, extra), consent: true, ownsRights: true });
const REQ = REQ_OF('alice');

async function toPending(t: Awaited<ReturnType<typeof setup>>) {
  const c = await t.call('alice', 'POST', '/api/sharing', body('alice'));
  assert.equal(c.status, 201); assert.equal(c.j.state, 'draft');
  const r = await t.call('alice', 'POST', `/api/sharing/${c.j.id}/request-review`, REQ);
  assert.equal(r.status, 200); assert.equal(r.j.state, 'pending_review');
  return c.j.id as string;
}

describe('sharing workflow', () => {
  it('full path: draft, review, approve with copyright check, owner publishes, others can read it, owner withdraws, feed empties', async () => {
    const t = await setup();
    try {
      const id = await toPending(t);
      assert.equal((await t.call('bob', 'GET', '/api/shared/stories')).j.stories.length, 0, 'pending is not visible to others');
      const bad = await t.call('boss', 'POST', `/api/admin/sharing/${id}/decision`, { decision: 'approve' });
      assert.equal(bad.status, 400); assert.equal(bad.j.code, 'COPYRIGHT_CHECK_REQUIRED');
      assert.equal((await t.call('alice', 'POST', `/api/sharing/${id}/publish`, { consent: true })).status, 409, 'cannot publish before approval');
      assert.equal((await t.call('boss', 'POST', `/api/admin/sharing/${id}/decision`, { decision: 'approve', copyrightChecked: true, reason: 'ok' })).j.state, 'approved');
      assert.equal((await t.call('bob', 'GET', '/api/shared/stories')).j.stories.length, 0, 'approved is still not public until the owner publishes');
      assert.equal((await t.call('alice', 'POST', `/api/sharing/${id}/publish`, {})).status, 400, 'publish needs explicit consent');
      assert.equal((await t.call('alice', 'POST', `/api/sharing/${id}/publish`, { consent: true })).j.state, 'published');
      const feed = await t.call('bob', 'GET', '/api/shared/stories');
      assert.equal(feed.j.stories.length, 1);
      assert.equal(feed.j.stories[0].text, 'نص alice');
      assert.doesNotMatch(feed.t, /alice@|"ownerUid"|must-not-leak|alice-story/, 'no owner identity, no extra fields from the request');
      const w = await t.call('alice', 'POST', `/api/sharing/${id}/withdraw`, { reason: 'changed my mind' });
      assert.equal(w.j.state, 'withdrawn');
      assert.equal((await t.call('bob', 'GET', '/api/shared/stories')).j.stories.length, 0);
      const hist = (await t.call('alice', 'GET', '/api/sharing/mine')).j.shares[0].history.map((h: { to: string }) => h.to);
      assert.deepEqual(hist, ['draft', 'pending_review', 'approved', 'published', 'withdrawn']);
    } finally { t.close(); }
  });

  it('review needs consent and rights confirmation; reject needs a reason and the owner sees it; correction goes back to draft', async () => {
    const t = await setup();
    try {
      const c = (await t.call('alice', 'POST', '/api/sharing', body('alice'))).j;
      assert.equal((await t.call('alice', 'POST', `/api/sharing/${c.id}/request-review`, { ...body('alice'), consent: true })).status, 400);
      assert.equal((await t.call('alice', 'POST', `/api/sharing/${c.id}/request-review`, { ...body('alice'), ownsRights: true })).status, 400);
      assert.equal((await t.call('alice', 'POST', `/api/sharing/${c.id}/request-review`, REQ)).status, 200);
      assert.equal((await t.call('boss', 'POST', `/api/admin/sharing/${c.id}/decision`, { decision: 'request_correction' })).status, 400, 'a reason is required');
      const corr = await t.call('boss', 'POST', `/api/admin/sharing/${c.id}/decision`, { decision: 'request_correction', reason: 'أضف مصدر الحديث' });
      assert.equal(corr.j.state, 'draft'); assert.equal(corr.j.ownerConfirmedRights, false, 'rights must be confirmed again');
      assert.equal((await t.call('alice', 'POST', `/api/sharing/${c.id}/request-review`, REQ)).status, 200);
      assert.equal((await t.call('boss', 'POST', `/api/admin/sharing/${c.id}/decision`, { decision: 'reject' })).status, 400);
      assert.equal((await t.call('boss', 'POST', `/api/admin/sharing/${c.id}/decision`, { decision: 'reject', reason: 'حقوق غير واضحة' })).j.state, 'rejected');
      const mine = (await t.call('alice', 'GET', '/api/sharing/mine')).j.shares[0];
      assert.equal(mine.history.at(-1).reason, 'حقوق غير واضحة');
      // after a rejection the owner can start a fresh share of the same story
      assert.equal((await t.call('alice', 'POST', '/api/sharing', body('alice'))).status, 201);
    } finally { t.close(); }
  });

  it('review sees the text sent with the request (not the draft text), a second active share is refused, bad bodies are refused', async () => {
    const t = await setup();
    try {
      const c = (await t.call('alice', 'POST', '/api/sharing', body('alice'))).j;
      assert.equal((await t.call('alice', 'POST', '/api/sharing', body('alice'))).status, 409);
      assert.equal((await t.call('alice', 'POST', `/api/sharing/${c.id}/request-review`, { consent: true, ownsRights: true })).status, 400, 'text is required');
      await t.call('alice', 'POST', `/api/sharing/${c.id}/request-review`, REQ_OF('alice', { text: 'النص النهائي' }));
      const r = (await t.call('boss', 'GET', '/api/admin/sharing?state=pending_review')).j.shares[0];
      assert.equal(r.snapshot.text, 'النص النهائي');
      assert.equal(r.snapshot.verification, 'unverified', 'the server cannot vouch for the text, so it says so');
      assert.equal((await t.call('alice', 'POST', '/api/sharing', { ...body('alice', { storyId: '../x' }) })).status, 400);
      assert.equal((await t.call('alice', 'POST', '/api/sharing', { storyId: 'a', title: 'x' })).status, 400);
    } finally { t.close(); }
  });

  it('people cannot act on each other\'s stories or shares; ordinary users cannot review', async () => {
    const t = await setup();
    try {
            const id = await toPending(t);
      assert.equal((await t.call('bob', 'POST', `/api/sharing/${id}/withdraw`, {})).status, 404);
      assert.equal((await t.call('bob', 'POST', `/api/sharing/${id}/request-review`, REQ_OF('bob'))).status, 404);
      assert.equal((await t.call('bob', 'POST', `/api/admin/sharing/${id}/decision`, { decision: 'approve', copyrightChecked: true })).status, 403);
      assert.equal((await t.call('bob', 'GET', '/api/admin/sharing')).status, 403);
      assert.equal((await t.call('bob', 'GET', '/api/sharing/mine')).j.shares.length, 0);
      assert.equal((await t.call('boss', 'GET', '/api/admin/sharing?state=bogus')).status, 400);
    } finally { t.close(); }
  });

  it('reports: only on published items, not your own, one open per person; takedown by a reviewer closes them and records why', async () => {
    const t = await setup();
    try {
      const id = await toPending(t);
      assert.equal((await t.call('bob', 'POST', `/api/shared/stories/${id}/report`, { reason: 'x' })).status, 404, 'not published yet');
      await t.call('boss', 'POST', `/api/admin/sharing/${id}/decision`, { decision: 'approve', copyrightChecked: true });
      await t.call('alice', 'POST', `/api/sharing/${id}/publish`, { consent: true });
      assert.equal((await t.call('alice', 'POST', `/api/shared/stories/${id}/report`, { reason: 'x' })).status, 400);
      assert.equal((await t.call('bob', 'POST', `/api/shared/stories/${id}/report`, {})).status, 400, 'a reason is required');
      assert.equal((await t.call('bob', 'POST', `/api/shared/stories/${id}/report`, { reason: 'نص منسوخ' })).status, 201);
      assert.equal((await t.call('bob', 'POST', `/api/shared/stories/${id}/report`, { reason: 'مرة ثانية' })).status, 409);
      const owner = (await t.call('alice', 'GET', '/api/sharing/mine')).j.shares[0];
      assert.equal(owner.openReports, 1); assert.doesNotMatch(JSON.stringify(owner), /bob/, 'the owner is not told who reported');
      assert.equal((await t.call('boss', 'POST', `/api/admin/sharing/${id}/takedown`, {})).status, 400, 'a reason is required');
      const td = await t.call('boss', 'POST', `/api/admin/sharing/${id}/takedown`, { reason: 'تم التحقق من البلاغ' });
      assert.equal(td.j.state, 'withdrawn'); assert.equal(td.j.reports[0].status, 'upheld');
      assert.equal((await t.call('bob', 'GET', '/api/shared/stories')).j.stories.length, 0);
    } finally { t.close(); }
  });

  it('account export lists the shares; deleting the account removes the shared copy at once', async () => {
    const t = await setup();
    try {
      const id = await toPending(t);
      await t.call('boss', 'POST', `/api/admin/sharing/${id}/decision`, { decision: 'approve', copyrightChecked: true });
      await t.call('alice', 'POST', `/api/sharing/${id}/publish`, { consent: true });
      assert.equal((await t.call('alice', 'GET', '/api/account/export')).j.shares.length, 1);
      assert.equal((await t.call('bob', 'GET', '/api/shared/stories')).j.stories.length, 1);
      assert.equal((await t.call('alice', 'DELETE', '/api/account', { confirm: 'DELETE MY ACCOUNT', email: 'alice@example.test' })).status, 200);
      assert.equal((await t.call('bob', 'GET', '/api/shared/stories')).j.stories.length, 0);
      assert.equal((await t.call('boss', 'GET', '/api/admin/sharing')).j.shares.length, 0);
    } finally { t.close(); }
  });
});
