import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApiApp } from '../app.ts';
import { TenantRegistryStore } from '../tenantRegistry.ts';
import { createMemoryFirestore } from './helpers/memoryFirestore.ts';

// GET /api/library/books lists the caller's own indexed books from disk. The list is what makes the library survive a
// restart, so the isolation is the safety property: one user's books must never appear in another user's list.

function writeBook(dataDir: string, uid: string, bookId: string, title: string) {
  const indexes = path.join(dataDir, 'tenants', uid, 'indexes');
  fs.mkdirSync(indexes, { recursive: true });
  const meta = {
    bookId,
    ownerId: uid,
    bookTitle: title,
    author: 'مؤلف الاختبار',
    category: 'السيرة النبوية',
    edition: 'الأولى',
    fileUrl: '',
    fileType: 'pdf',
    totalPages: 2,
    ready: true,
  };
  const chunks = [
    { ...meta, chunkId: `${bookId}_p1_0`, pdfPageNumber: 1, printedPageNumber: '1', text: 'نص تجريبي للصفحة الأولى في كتاب الاختبار.', normalizedText: '' },
    { ...meta, chunkId: `${bookId}_p2_0`, pdfPageNumber: 2, printedPageNumber: '2', text: 'نص تجريبي للصفحة الثانية في كتاب الاختبار.', normalizedText: '' },
  ];
  fs.writeFileSync(path.join(indexes, `${bookId}.json`), JSON.stringify({ ...meta, chunks }));
}

async function startApp(dataDir: string) {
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
  } as Parameters<typeof createApiApp>[0]);
  const server = await new Promise<http.Server>((r) => {
    const x = app.listen(0, '127.0.0.1', () => r(x));
  });
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { server, base };
}

describe('GET /api/library/books', () => {
  it('lists only the caller\'s own books, and refuses an unauthenticated call', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-liblist-'));
    const dataDir = path.join(tmp, 'data');
    writeBook(dataDir, 'user-a', 'book_a', 'كتاب المستخدم الأول');
    writeBook(dataDir, 'user-b', 'book_b', 'كتاب المستخدم الثاني');
    const { server, base } = await startApp(dataDir);
    const list = (uid?: string) =>
      fetch(`${base}/api/library/books`, {
        headers: uid ? { Authorization: `Bearer ${uid}` } : {},
      });
    try {
      const a = await list('user-a');
      assert.equal(a.status, 200);
      const aBody = (await a.json()) as { books: Array<{ id: string; title: string; totalPages: number; chunksCount: number }> };
      assert.deepEqual(aBody.books.map((b) => b.id), ['book_a']);
      assert.equal(aBody.books[0].title, 'كتاب المستخدم الأول');
      assert.equal(aBody.books[0].totalPages, 2);
      assert.equal(aBody.books[0].chunksCount, 2);

      const b = await list('user-b');
      assert.equal(b.status, 200);
      const bBody = (await b.json()) as { books: Array<{ id: string }> };
      assert.deepEqual(bBody.books.map((x) => x.id), ['book_b']);
      assert.ok(!bBody.books.some((x) => x.id === 'book_a'), 'كتب مستخدم تاني ما تظهرش');

      const anon = await list();
      assert.equal(anon.status, 401);
    } finally {
      server.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
