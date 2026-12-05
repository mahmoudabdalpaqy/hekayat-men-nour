// Mandate 20.7: the surface a hostile caller actually touches — bad ids, another tenant's book, a body that is
// not JSON, an oversized note. Each test asks for the specific refusal, not just "an error".
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApiApp } from '../app.ts';
import { TenantRegistryStore } from '../tenantRegistry.ts';
import { createMemoryFirestore } from './helpers/memoryFirestore.ts';

const claims = (u: string) => ({ aud: 'x', iss: 'x', sub: u, user_id: u, email: `${u}@example.test`, email_verified: true, name: u, exp: Math.floor(Date.now() / 1000) + 3600, iat: Math.floor(Date.now() / 1000) - 10 });

async function harness() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-'));
  const dataDir = path.join(tmp, 'data');
  const alice = 'alice-user';
  const bob = 'bob-user';
  for (const uid of [alice, bob]) {
    const indexes = path.join(dataDir, 'tenants', uid, 'indexes');
    fs.mkdirSync(indexes, { recursive: true });
    const bookId = `book_${uid}`;
    const meta = { bookId, ownerId: uid, bookTitle: `كتاب ${uid}`, author: 'مؤلف', category: 'السيرة النبوية', edition: 'الأولى', volumeNumber: 1, fileUrl: '' };
    fs.writeFileSync(path.join(indexes, `${bookId}.json`), JSON.stringify({
      ...meta, fileType: 'pdf', totalPages: 1, ready: true,
      chunks: [{ ...meta, chunkId: `${bookId}_p1_0`, pdfPageNumber: 1, printedPageNumber: '1', text: 'غزوة بدر الكبرى كانت أول معركة فاصلة في الإسلام وقد خرج المسلمون فيها بقلة العدد والعدة.', normalizedText: '' }],
    }));
  }
  const app = createApiApp({
    registry: new TenantRegistryStore(dataDir),
    skipAutoMigration: true,
    adminLookup: async () => false,
    trustedFirestore: createMemoryFirestore(),
    trustProxy: false,
    verifyToken: async (t) => claims(t),
  } as Parameters<typeof createApiApp>[0]);
  const server = await new Promise<http.Server>((r) => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const call = (uid: string | null, method: string, url: string, body?: unknown, raw?: string) =>
    fetch(`${base}${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(uid ? { Authorization: `Bearer ${uid}` } : {}) },
      body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
  return { base, call, close: () => new Promise<void>((r) => server.close(() => r())), alice, bob };
}

test('20.7 no token: every library and reader route refuses instead of answering', async () => {
  const h = await harness();
  try {
    for (const url of ['/api/library/starter', '/api/reader/state', '/api/library/book/book_alice-user/sections']) {
      const r = await h.call(null, 'GET', url);
      assert.equal(r.status, 401, `${url} must refuse an anonymous caller`);
    }
  } finally { await h.close(); }
});

test('20.7 another tenant\'s book: Alice cannot read Bob\'s chapters, page, or summary', async () => {
  const h = await harness();
  try {
    const bobBook = 'book_bob-user';
    for (const [method, url] of [['GET', `/api/library/book/${bobBook}/sections`], ['GET', `/api/library/book/${bobBook}/page/1`], ['POST', `/api/library/book/${bobBook}/summarize`]] as const) {
      const r = await h.call(h.alice, method, url, method === 'POST' ? {} : undefined);
      assert.ok([403, 404].includes(r.status), `${method} ${url} leaked another tenant's book (status ${r.status})`);
    }
  } finally { await h.close(); }
});

test('20.7 unsafe ids: path traversal and encoded traversal are refused as bad input, not read', async () => {
  const h = await harness();
  try {
    const ids = ['..%2f..%2fetc%2fpasswd', '..', 'book%00', 'a'.repeat(300)];
    for (const id of ids) {
      const r = await h.call(h.alice, 'GET', `/api/library/book/${id}/sections`);
      assert.ok([400, 404].includes(r.status), `id ${id.slice(0, 20)} got ${r.status}`);
      const body = (await r.json()) as { sections?: unknown; error?: string };
      assert.equal(body.sections, undefined, 'no chapter list is served for an unsafe id');
    }
  } finally { await h.close(); }
});

test('20.7 a body that is not JSON: a 4xx answer, never a crash or a stack trace', async () => {
  const h = await harness();
  try {
    const r = await h.call(h.alice, 'POST', '/api/library/book/book_alice-user/summarize', undefined, '{"level":');
    assert.ok(r.status >= 400 && r.status < 500, `malformed JSON got ${r.status}`);
    const text = await r.text();
    assert.ok(!/at .*\.ts:\d+/.test(text), 'no source path is echoed back');
  } finally { await h.close(); }
});

test('20.7 limits cannot be bypassed: an oversized note is refused, and the refusal names the limit', async () => {
  const h = await harness();
  try {
    const r = await h.call(h.alice, 'POST', '/api/reader/notes', { bookId: 'book_alice-user', page: 1, quote: '', text: 'ا'.repeat(5000) });
    assert.equal(r.status, 400);
    const body = (await r.json()) as { error?: string; code?: string };
    assert.match(String(body.error ?? ''), /4000|أطول|longer/, 'the message says what the limit is');
  } finally { await h.close(); }
});

test('20.7 the reader cannot be attached to someone else\'s book', async () => {
  const h = await harness();
  try {
    const r = await h.call(h.alice, 'PUT', '/api/reader/progress', { bookId: 'book_bob-user', page: 5 });
    assert.equal(r.status, 404);
    const state = (await (await h.call(h.alice, 'GET', '/api/reader/state')).json()) as { progress: Record<string, unknown> };
    assert.equal(state.progress['book_bob-user'], undefined, 'nothing was written for the foreign book');
  } finally { await h.close(); }
});
