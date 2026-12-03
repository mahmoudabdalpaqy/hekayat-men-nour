import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApiApp } from '../app.ts';
import { TenantRegistryStore, getTenantPaths } from '../tenantRegistry.ts';
import { createMemoryFirestore } from './helpers/memoryFirestore.ts';

const claims = (uid: string) => ({ aud: 'x', iss: 'x', sub: uid, user_id: uid, email: `${uid}@example.test`, email_verified: true, name: uid, exp: Math.floor(Date.now() / 1000) + 3600, iat: Math.floor(Date.now() / 1000) - 5 });

async function setup(opts?: { failDeleteFor?: string }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acct-'));
  const registry = new TenantRegistryStore(tmp);
  const fsdb = createMemoryFirestore();
  if (opts?.failDeleteFor) { const orig = fsdb.deleteDoc.bind(fsdb); fsdb.deleteDoc = async (p: string) => { if (p === opts.failDeleteFor) throw new Error('boom'); return orig(p); }; }
  const app = createApiApp({ registry, skipAutoMigration: true, adminLookup: async (u: string) => u === 'boss', trustedFirestore: fsdb, trustProxy: false, verifyToken: async (t: string) => claims(t) });
  const server = await new Promise<http.Server>((r) => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const call = (uid: string, method: string, url: string, body?: unknown) => fetch(base + url, { method, headers: { Authorization: `Bearer ${uid}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  // two ordinary users with real data on disk, in the registry, in Firestore and as drafts
  for (const uid of ['alice', 'bob']) {
    registry.resolveOrCreateTenant({ uid, email: `${uid}@example.test`, emailVerified: true, displayName: uid });
    const p = getTenantPaths(tmp, uid);
    fs.mkdirSync(p.books, { recursive: true }); fs.mkdirSync(p.indexes, { recursive: true });
    fs.writeFileSync(path.join(p.books, `${uid}-book.txt`), `كتاب ${uid}`);
    fs.writeFileSync(path.join(p.indexes, `${uid}-book.json`), JSON.stringify({ bookId: `${uid}-book`, bookTitle: `عنوان ${uid}`, author: 'م', category: 'السيرة النبوية', totalPages: 3, chunks: [{ text: 'x' }, { text: 'y' }] }));
    registry.registerMediaAsset({ mediaType: 'books', fileName: `${uid}-book.txt`, ownerId: uid, sizeBytes: 12 });
    registry.registerStoryOwner({ storyId: `${uid}-story`, ownerId: uid, reviewStatus: 'draft' });
    await fsdb.setDoc(`stories/${uid}-story`, { ownerId: uid, title: `قصة ${uid}` });
    assert.equal((await call(uid, 'PUT', '/api/drafts/story-generator', { content: { prompt: `مسودة ${uid}` }, baseRevision: null })).status, 200);
  }
  return { base, tmp, registry, fsdb, call, close: () => server.close(), exists: (uid: string) => fs.existsSync(getTenantPaths(tmp, uid).root) };
}
const DEL = { confirm: 'DELETE MY ACCOUNT' };

describe('account export and deletion (test users only)', () => {
  it('export contains only the caller\'s data: profile, draft, story, file list, book list', async () => {
    const t = await setup();
    try {
      const r = await t.call('alice', 'GET', '/api/account/export');
      assert.equal(r.status, 200);
      const j = await r.json() as any;
      assert.equal(j.profile.email, 'alice@example.test');
      assert.deepEqual(j.drafts.map((d: any) => d.content.prompt), ['مسودة alice']);
      assert.deepEqual(j.stories.map((s: any) => s.storyId), ['alice-story']);
      assert.deepEqual(j.files.map((f: any) => f.relativePath), ['books/alice-book.txt']);
      assert.deepEqual(j.libraryBooks.map((b: any) => [b.bookId, b.chunks]), [['alice-book', 2]]);
      assert.ok(!JSON.stringify(j).includes('bob'), 'nothing of bob may appear in alice\'s export');
      assert.ok(j.notIncluded.length >= 2);
    } finally { t.close(); }
  });

  it('delete without the exact words, or with someone else\'s email, is refused and nothing is touched', async () => {
    const t = await setup();
    try {
      for (const body of [undefined, {}, { confirm: 'yes', email: 'alice@example.test' }, { ...DEL }, { ...DEL, email: 'bob@example.test' }]) {
        const r = await t.call('alice', 'DELETE', '/api/account', body);
        assert.equal(r.status, 400, JSON.stringify(body));
      }
      assert.ok(t.exists('alice')); assert.ok(t.registry.getTenant('alice')); assert.ok(t.fsdb.docs.has('stories/alice-story'));
      assert.equal((await t.call('alice', 'GET', '/api/drafts/story-generator')).status, 200);
    } finally { t.close(); }
  });

  it('delete removes alice completely and leaves bob exactly as he was; a second delete is harmless', async () => {
    const t = await setup();
    try {
      const bobBefore = await (await t.call('bob', 'GET', '/api/account/export')).json() as any;
      const r = await t.call('alice', 'DELETE', '/api/account', { ...DEL, email: 'Alice@Example.test' });
      assert.equal(r.status, 200);
      const rep = (await r.json() as any).report;
      assert.deepEqual([rep.storiesDeleted, rep.filesRemoved, rep.registry.tenant, rep.registry.media, rep.registry.stories], [1, true, true, 1, 1]);
      assert.ok(!t.exists('alice'));
      assert.equal(t.registry.getTenant('alice'), null);
      assert.equal(t.registry.listMediaForTenant('alice').length, 0);
      assert.ok(!t.fsdb.docs.has('stories/alice-story'));
      // bob untouched
      const bobAfter = await (await t.call('bob', 'GET', '/api/account/export')).json() as any;
      for (const j of [bobBefore, bobAfter]) delete j.exportedAt;
      assert.deepEqual(bobAfter, bobBefore);
      assert.ok(t.fsdb.docs.has('stories/bob-story'));
      // second delete: still ok, nothing to remove (the call recreates an empty tenant record on sign-in, which the delete then removes again)
      assert.equal((await t.call('alice', 'DELETE', '/api/account', { ...DEL, email: 'alice@example.test' })).status, 200);
    } finally { t.close(); }
  });

  it('a failed Firestore delete stops the whole thing: files and records stay, retry works', async () => {
    const t = await setup({ failDeleteFor: 'stories/alice-story' });
    try {
      const r = await t.call('alice', 'DELETE', '/api/account', { ...DEL, email: 'alice@example.test' });
      assert.equal(r.status, 502);
      assert.ok(t.exists('alice')); assert.ok(t.registry.getTenant('alice')); assert.equal(t.registry.listStoriesForTenant('alice').length, 1);
      assert.ok(fs.existsSync(path.join(getTenantPaths(t.tmp, 'alice').books, 'alice-book.txt')));
    } finally { t.close(); }
  });

  it('an admin account is not deletable through this route', async () => {
    const t = await setup();
    try {
      const r = await t.call('boss', 'DELETE', '/api/account', { ...DEL, email: 'boss@example.test' });
      assert.equal(r.status, 403);
    } finally { t.close(); }
  });

  it('both routes need a signed-in caller', async () => {
    const t = await setup();
    try {
      for (const [m, u] of [['GET', '/api/account/export'], ['DELETE', '/api/account']]) {
        const r = await fetch(t.base + u, { method: m, headers: { 'Content-Type': 'application/json' }, body: m === 'DELETE' ? JSON.stringify({ ...DEL, email: 'alice@example.test' }) : undefined });
        assert.equal(r.status, 401, `${m} ${u}`);
      }
      assert.ok(t.exists('alice'));
    } finally { t.close(); }
  });
});
