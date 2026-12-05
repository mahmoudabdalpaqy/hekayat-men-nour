import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApiApp } from '../app.ts';
import { TenantRegistryStore, getTenantPaths } from '../tenantRegistry.ts';
import { createMemoryFirestore } from './helpers/memoryFirestore.ts';
import { ReaderStore, LIMITS } from '../readerStore.ts';

const claims = (uid: string) => ({ aud: 'x', iss: 'x', sub: uid, user_id: uid, email: `${uid}@example.test`, email_verified: true, name: uid, exp: Math.floor(Date.now() / 1000) + 3600, iat: Math.floor(Date.now() / 1000) });

async function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reader-'));
  const registry = new TenantRegistryStore(tmp);
  const app = createApiApp({ registry, skipAutoMigration: true, adminLookup: async (_u: string) => false, trustedFirestore: createMemoryFirestore(), trustProxy: false, verifyToken: async (t: string) => claims(t) });
  const server = await new Promise<http.Server>((r) => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const call = (uid: string, method: string, url: string, body?: unknown) => fetch(base + url, { method, headers: { Authorization: `Bearer ${uid}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  for (const uid of ['alice', 'bob']) {
    registry.resolveOrCreateTenant({ uid, email: `${uid}@example.test`, emailVerified: true, displayName: uid });
    const p = getTenantPaths(tmp, uid);
    fs.mkdirSync(p.indexes, { recursive: true });
    const chunk = (page: number, text: string) => ({ chunkId: `${uid}-c${page}`, bookId: `${uid}-book`, ownerId: uid, bookTitle: `عنوان ${uid}`, author: 'م', category: 'سيرة', edition: '1', volumeNumber: 1, pdfPageNumber: page, printedPageNumber: null, fileUrl: '', text });
    fs.writeFileSync(path.join(p.indexes, `${uid}-book.json`), JSON.stringify({ bookId: `${uid}-book`, ownerId: uid, bookTitle: `عنوان ${uid}`, author: 'م', category: 'سيرة', edition: '1', fileUrl: '', fileType: 'txt', totalPages: 2, ocrUsed: false, chunks: [chunk(1, 'نص الصفحة الأولى'), chunk(2, 'نص الصفحة الثانية')] }));
  }
  return { tmp, call, close: () => server.close() };
}

describe('reader and personal library data', () => {
  it('saves last position, bookmarks (no duplicates), notes (edit, delete) and survives a restart', async () => {
    const t = await setup();
    try {
      assert.equal((await t.call('alice', 'PUT', '/api/reader/progress', { bookId: 'alice-book', page: 2 })).status, 200);
      const b1 = await (await t.call('alice', 'POST', '/api/reader/bookmarks', { bookId: 'alice-book', page: 1, label: 'مهم' })).json() as { id: string };
      const b2 = await (await t.call('alice', 'POST', '/api/reader/bookmarks', { bookId: 'alice-book', page: 1 })).json() as { id: string; label: string };
      assert.equal(b1.id, b2.id, 'same page twice gives one bookmark');
      assert.equal(b2.label, 'مهم', 'an empty label does not erase the existing one');
      const n = await (await t.call('alice', 'POST', '/api/reader/notes', { bookId: 'alice-book', page: 2, quote: 'نص', text: 'ملاحظتي' })).json() as { id: string };
      assert.equal((await t.call('alice', 'PATCH', `/api/reader/notes/${n.id}`, { text: 'معدلة' })).status, 200);
      const st1 = await (await t.call('alice', 'GET', '/api/reader/state')).json() as { progress: Record<string, { page: number }>; bookmarks: unknown[]; notes: Array<{ text: string }> };
      assert.equal(st1.progress['alice-book'].page, 2);
      assert.equal(st1.bookmarks.length, 1);
      assert.equal(st1.notes[0].text, 'معدلة');
      // a new store object on the same folder (a server restart) sees the same data
      const again = new ReaderStore(t.tmp).get('alice');
      assert.equal(again.notes.length, 1);
      assert.equal((await t.call('alice', 'DELETE', `/api/reader/notes/${n.id}`)).status, 204);
      assert.equal((await t.call('alice', 'DELETE', `/api/reader/notes/${n.id}`)).status, 404);
      assert.equal((await t.call('alice', 'DELETE', `/api/reader/bookmarks/${b1.id}`)).status, 204);
    } finally { t.close(); }
  });

  it('a user cannot attach reading data to another user\'s book, and cannot touch another user\'s notes', async () => {
    const t = await setup();
    try {
      assert.equal((await t.call('alice', 'POST', '/api/reader/bookmarks', { bookId: 'bob-book', page: 1 })).status, 404);
      assert.equal((await t.call('alice', 'PUT', '/api/reader/progress', { bookId: 'bob-book', page: 1 })).status, 404);
      assert.equal((await t.call('alice', 'GET', '/api/library/book/bob-book/export')).status, 404);
      const n = await (await t.call('bob', 'POST', '/api/reader/notes', { bookId: 'bob-book', page: 1, text: 'سر' })).json() as { id: string };
      assert.equal((await t.call('alice', 'DELETE', `/api/reader/notes/${n.id}`)).status, 404);
      const a = await (await t.call('alice', 'GET', '/api/reader/state')).json() as { notes: unknown[] };
      assert.equal(a.notes.length, 0);
      assert.equal((await t.call('bob', 'GET', '/api/reader/state').then((r) => r.json()) as { notes: unknown[] }).notes.length, 1);
    } finally { t.close(); }
  });

  it('rejects bad input and enforces limits', async () => {
    const t = await setup();
    try {
      assert.equal((await t.call('alice', 'POST', '/api/reader/bookmarks', { bookId: 'alice-book', page: 0 })).status, 400);
      assert.equal((await t.call('alice', 'POST', '/api/reader/bookmarks', { bookId: 'alice-book', page: 1.5 })).status, 400);
      assert.equal((await t.call('alice', 'POST', '/api/reader/notes', { bookId: 'alice-book', page: 1, text: '   ' })).status, 400);
      assert.equal((await t.call('alice', 'POST', '/api/reader/notes', { bookId: 'alice-book', page: 1, text: 'x'.repeat(LIMITS.noteText + 1) })).status, 400);
      assert.equal((await t.call('alice', 'POST', '/api/reader/bookmarks', { bookId: '../x', page: 1 })).status, 400);
      assert.equal((await t.call('alice', 'DELETE', '/api/reader/notes/..%2Fx')).status >= 400, true);
      const s = new ReaderStore(t.tmp);
      for (let i = 0; i < LIMITS.folders; i++) await s.addFolder('zz', `f${i}`);
      await assert.rejects(() => s.addFolder('zz', 'one too many'), /At most/);
    } finally { t.close(); }
  });

  it('folders: create, put a book in it, duplicates refused, deleting a folder keeps the book', async () => {
    const t = await setup();
    try {
      const f = await (await t.call('alice', 'POST', '/api/reader/folders', { name: 'سيرة' })).json() as { id: string };
      assert.equal((await t.call('alice', 'POST', '/api/reader/folders', { name: 'سيرة' })).status, 400);
      assert.equal((await t.call('alice', 'PUT', '/api/reader/book-folder', { bookId: 'alice-book', folderId: f.id })).status, 200);
      assert.equal((await t.call('alice', 'PUT', '/api/reader/book-folder', { bookId: 'alice-book', folderId: 'nope' })).status, 404);
      let st = await (await t.call('alice', 'GET', '/api/reader/state')).json() as { bookFolders: Record<string, string> };
      assert.equal(st.bookFolders['alice-book'], f.id);
      assert.equal((await t.call('alice', 'DELETE', `/api/reader/folders/${f.id}`)).status, 204);
      st = await (await t.call('alice', 'GET', '/api/reader/state')).json() as { bookFolders: Record<string, string> };
      assert.equal(st.bookFolders['alice-book'], undefined);
      assert.equal((await t.call('alice', 'GET', '/api/library/book/alice-book/export')).status, 200, 'the book itself is untouched');
    } finally { t.close(); }
  });

  it('book export: details, page text, and only this user\'s own bookmarks and notes; text format works', async () => {
    const t = await setup();
    try {
      await t.call('alice', 'POST', '/api/reader/bookmarks', { bookId: 'alice-book', page: 1, label: 'علامة' });
      await t.call('alice', 'POST', '/api/reader/notes', { bookId: 'alice-book', page: 2, quote: 'الثانية', text: 'ملاحظة الاختبار' });
      await t.call('bob', 'POST', '/api/reader/notes', { bookId: 'bob-book', page: 1, text: 'ملاحظة بوب' });
      const r = await t.call('alice', 'GET', '/api/library/book/alice-book/export');
      assert.match(r.headers.get('content-disposition') ?? '', /attachment/);
      const j = await r.json() as { format: string; book: { title: string }; pages: Array<{ page: number; text: string }>; bookmarks: unknown[]; notes: Array<{ text: string }> };
      assert.equal(j.format, 'hekayat-book-export-v1');
      assert.equal(j.pages.length, 2);
      assert.equal(j.pages[1].text, 'نص الصفحة الثانية');
      assert.equal(j.bookmarks.length, 1);
      assert.deepEqual(j.notes.map((n) => n.text), ['ملاحظة الاختبار']);
      const txt = await (await t.call('alice', 'GET', '/api/library/book/alice-book/export?format=txt')).text();
      assert.match(txt, /صفحة 2/); assert.match(txt, /ملاحظة الاختبار/); assert.doesNotMatch(txt, /بوب/);
    } finally { t.close(); }
  });

  it('a damaged state file is kept aside, not silently overwritten', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reader-bad-'));
    const s = new ReaderStore(tmp);
    const f = path.join(tmp, 'tenants', 'u1', 'reader', 'state.json');
    fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, '{"notes": [ torn');
    assert.deepEqual(s.get('u1').notes, []);
    assert.equal(fs.readdirSync(path.dirname(f)).some((n) => n.includes('.corrupt-')), true);
  });

  it('account export includes reading data, and account deletion removes it', async () => {
    const t = await setup();
    try {
      await t.call('alice', 'POST', '/api/reader/notes', { bookId: 'alice-book', page: 1, text: 'تصدير' });
      const ex = await (await t.call('alice', 'GET', '/api/account/export')).json() as { reader: { notes: Array<{ text: string }> } };
      assert.equal(ex.reader.notes[0].text, 'تصدير');
      assert.equal((await t.call('alice', 'DELETE', '/api/account', { confirm: 'DELETE MY ACCOUNT', email: 'alice@example.test' })).status, 200);
      assert.equal(fs.existsSync(path.join(t.tmp, 'tenants', 'alice', 'reader', 'state.json')), false);
    } finally { t.close(); }
  });

  it('searches inside a book, and only inside books the user may read', async () => {
    const t = await setup();
    try {
      const r = await (await t.call('alice', 'GET', '/api/library/book/alice-book/find?q=' + encodeURIComponent('الثانيه'))).json() as { totalHits: number; pages: Array<{ page: number }> };
      assert.equal(r.totalHits, 1); assert.equal(r.pages[0].page, 2);
      assert.equal((await t.call('alice', 'GET', '/api/library/book/bob-book/find?q=' + encodeURIComponent('الصفحة'))).status, 404);
      const none = await (await t.call('alice', 'GET', '/api/library/book/alice-book/find?q=x')).json() as { totalHits: number };
      assert.equal(none.totalHits, 0);
    } finally { t.close(); }
  });

  it('manual chapter index: saved per user, sorted, validated, replaces the detected one, can be reset', async () => {
    const t = await setup();
    try {
      const put = (uid: string, body: unknown) => t.call(uid, 'PUT', '/api/reader/sections', body);
      assert.equal((await put('alice', { bookId: 'alice-book', sections: [{ title: 'ب', page: 2 }, { title: 'أ', page: 1 }] })).status, 200);
      const g = await (await t.call('alice', 'GET', '/api/library/book/alice-book/sections')).json() as { custom: boolean; sections: Array<{ title: string; page: number }> };
      assert.equal(g.custom, true); assert.deepEqual(g.sections.map((x) => x.page), [1, 2]);
      assert.equal((await put('alice', { bookId: 'alice-book', sections: [{ title: 'x', page: 3 }] })).status, 400, 'beyond last page');
      assert.equal((await put('alice', { bookId: 'alice-book', sections: [{ title: ' ', page: 1 }] })).status, 400, 'empty title');
      assert.equal((await put('alice', { bookId: 'alice-book', sections: 'no' })).status, 400);
      assert.equal((await put('alice', { bookId: 'bob-book', sections: [] })).status, 404);
      const st = await (await t.call('alice', 'GET', '/api/library/book/alice-book/sections')).json() as { sections: unknown[] };
      assert.equal(st.sections.length, 2, 'failed saves changed nothing');
      assert.equal((await t.call('alice', 'DELETE', '/api/reader/sections/alice-book')).status, 204);
      assert.equal(((await (await t.call('alice', 'GET', '/api/library/book/alice-book/sections')).json()) as { custom: boolean }).custom, false);
    } finally { t.close(); }
  });
});
