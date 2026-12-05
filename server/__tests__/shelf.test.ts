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

const META = { author: 'مؤلف', publisher: 'دار', year: 1990, language: 'ar', category: 'سيرة', source: 'archive.org', license: 'public-domain', readUrl: 'https://archive.org/details/example' };
const bk = (uid: string, extra: Record<string, unknown> = {}) => ({ kind: 'book', storyId: `${uid}-book`, title: 'كتاب تجريبي', text: 'وصف قصير', book: { ...META, ...(extra.book as object | undefined) }, ...extra, ...(extra.book ? { book: { ...META, ...(extra.book as object) } } : {}) });

describe('public book shelf (metadata and a link, never the file)', () => {
  it('full path with every gate: nothing on the shelf before both ticks, review and the owner pressing publish', async () => {
    const t = await setup();
    try {
      const c = await t.call('alice', 'POST', '/api/sharing', bk('alice')); assert.equal(c.status, 201); assert.equal(c.j.kind, 'book');
      assert.equal((await t.call('bob', 'GET', '/api/shelf')).j.books.length, 0, 'a draft is not on the shelf');
      assert.equal((await t.call('alice', 'POST', `/api/sharing/${c.j.id}/request-review`, { ...bk('alice'), consent: true })).status, 400, 'owner rights tick missing');
      assert.equal((await t.call('alice', 'POST', `/api/sharing/${c.j.id}/request-review`, { ...bk('alice'), ownsRights: true })).status, 400, 'owner consent missing');
      assert.equal((await t.call('alice', 'POST', `/api/sharing/${c.j.id}/request-review`, { ...bk('alice'), consent: true, ownsRights: true })).j.state, 'pending_review');
      assert.equal((await t.call('bob', 'GET', '/api/shelf')).j.books.length, 0, 'pending is not on the shelf');
      assert.equal((await t.call('boss', 'POST', `/api/admin/sharing/${c.j.id}/decision`, { decision: 'approve' })).status, 400, 'reviewer copyright check missing');
      assert.equal((await t.call('boss', 'POST', `/api/admin/sharing/${c.j.id}/decision`, { decision: 'approve', copyrightChecked: true })).j.state, 'approved');
      assert.equal((await t.call('bob', 'GET', '/api/shelf')).j.books.length, 0, 'approved is still not public: the owner has not pressed publish');
      assert.equal((await t.call('bob', 'POST', `/api/sharing/${c.j.id}/publish`, { consent: true })).status, 404, 'only the owner can publish');
      assert.equal((await t.call('alice', 'POST', `/api/sharing/${c.j.id}/publish`, {})).status, 400, 'publish needs the owner consent');
      assert.equal((await t.call('alice', 'POST', `/api/sharing/${c.j.id}/publish`, { consent: true })).j.state, 'published');
      const shelf = (await t.call('bob', 'GET', '/api/shelf')).j.books as Array<Record<string, unknown>>;
      assert.equal(shelf.length, 1);
      assert.deepEqual(Object.keys(shelf[0]).sort(), ['author', 'category', 'description', 'id', 'language', 'license', 'licenseNote', 'publishedAt', 'publisher', 'readUrl', 'source', 'title', 'year']);
      assert.equal(JSON.stringify(shelf).includes('alice'), false, 'no owner identity on the shelf');
      assert.equal((await t.call('bob', 'GET', '/api/shared/stories')).j.stories.length, 0, 'a book is not in the story feed');
      assert.equal((await t.call('alice', 'POST', `/api/sharing/${c.j.id}/withdraw`, {})).j.state, 'withdrawn');
      assert.equal((await t.call('bob', 'GET', '/api/shelf')).j.books.length, 0);
    } finally { t.close(); }
  });

  it('licence is required and the read link must be a public https address (no javascript:, http:, credentials, localhost, IPs)', async () => {
    const t = await setup();
    try {
      assert.equal((await t.call('alice', 'POST', '/api/sharing', bk('alice', { book: { license: 'all-rights-reserved' } }))).j.code, 'LICENSE_REQUIRED');
      assert.equal((await t.call('alice', 'POST', '/api/sharing', bk('alice', { book: { license: '' } }))).status, 400);
      for (const u of ['javascript:alert(1)', 'http://archive.org/x', 'https://user:pw@archive.org/x', 'https://localhost/x', 'https://127.0.0.1/x', 'https://169.254.169.254/latest', 'https://[::1]/x', 'ftp://archive.org/x', 'https://intranet/x']) {
        const r = await t.call('alice', 'POST', '/api/sharing', bk('alice', { book: { readUrl: u } }));
        assert.equal(r.status, 400, `${u} must be refused`);
      }
      assert.equal((await t.call('alice', 'POST', '/api/sharing', bk('alice', { book: { readUrl: '' } }))).status, 201, 'a link is optional');
    } finally { t.close(); }
  });

  it('a story and a book with the same id do not collide, and old story records still work', async () => {
    const t = await setup();
    try {
      assert.equal((await t.call('alice', 'POST', '/api/sharing', { storyId: 'same', title: 's', text: 't', references: [] })).status, 201);
      assert.equal((await t.call('alice', 'POST', '/api/sharing', { ...bk('alice'), storyId: 'same' })).status, 201);
      assert.equal((await t.call('alice', 'POST', '/api/sharing', { ...bk('alice'), storyId: 'same' })).status, 409, 'second active share of the same book is refused');
    } finally { t.close(); }
  });

  it('readers can report a shelf entry, the owner cannot report their own, and a reviewer takedown removes it from the shelf', async () => {
    const t = await setup();
    try {
      const c = await t.call('alice', 'POST', '/api/sharing', bk('alice'));
      await t.call('alice', 'POST', `/api/sharing/${c.j.id}/request-review`, { ...bk('alice'), consent: true, ownsRights: true });
      await t.call('boss', 'POST', `/api/admin/sharing/${c.j.id}/decision`, { decision: 'approve', copyrightChecked: true });
      await t.call('alice', 'POST', `/api/sharing/${c.j.id}/publish`, { consent: true });
      assert.equal((await t.call('alice', 'POST', `/api/shelf/${c.j.id}/report`, { reason: 'x' })).status, 400);
      assert.equal((await t.call('bob', 'POST', `/api/shelf/${c.j.id}/report`, { reason: 'copyrighted' })).status, 201);
      assert.equal((await t.call('alice', 'GET', '/api/admin/sharing')).status, 403, 'not an admin');
      assert.equal((await t.call('boss', 'POST', `/api/admin/sharing/${c.j.id}/takedown`, { reason: 'reported, licence not verifiable' })).j.state, 'withdrawn');
      assert.equal((await t.call('bob', 'GET', '/api/shelf')).j.books.length, 0);
    } finally { t.close(); }
  });

  it('book summaries under the zero-cost lock never call a model and never invent a book', async () => {
    const t = await setup();
    try {
      // The lock is still on, and it still reports itself as on.
      const z = await t.call('boss', 'GET', '/api/admin/zero-cost');
      assert.equal(z.j.locked, true, 'zero-cost lock must stay on');
      assert.deepEqual(z.j.allowExternal, [], 'no external provider may be allowed');
      // No model path is reachable: an unknown book is a 404, never a summary.
      const r = await t.call('alice', 'POST', '/api/library/book/some-book/summarize');
      assert.equal(r.status, 404);
      assert.equal(r.j?.lines, undefined, 'no summary lines for a book that does not exist');
      assert.equal(r.j?.method, undefined, 'no summariser name for a book that does not exist');
      // A bad id is refused before any work.
      assert.equal((await t.call('alice', 'POST', '/api/library/book/..%2Fetc/summarize')).status, 400);
      // The lock itself is unchanged: still on, still allowing no external provider.
      const after = await t.call('boss', 'GET', '/api/admin/zero-cost');
      assert.equal(after.j.locked, true);
      assert.deepEqual(after.j.allowExternal, []);
    } finally { t.close(); fs.rmSync(t.tmp, { recursive: true, force: true }); }
  });
});
