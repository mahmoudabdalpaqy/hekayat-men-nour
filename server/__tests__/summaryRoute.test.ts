import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApiApp } from '../app.ts';
import { TenantRegistryStore } from '../tenantRegistry.ts';
import { createMemoryFirestore } from './helpers/memoryFirestore.ts';

// The free summary path: while the zero-cost lock is on, POST .../summarize returns sentences copied from the book,
// each with its page, and says no model was used. The owner's rule: nothing invented, every line sourced.
describe('extractive summary route', () => {
  it('returns sourced sentences with pages, costs nothing, and stays inside the asked page range', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-sum-'));
    const dataDir = path.join(tmp, 'data');
    const uid = 'demo-user';
    const indexes = path.join(dataDir, 'tenants', uid, 'indexes');
    fs.mkdirSync(indexes, { recursive: true });
    const bookId = 'book_test_summary';
    const meta = { bookId, ownerId: uid, bookTitle: 'كتاب اختبار التلخيص', author: 'مؤلف الاختبار', category: 'السيرة النبوية', edition: 'الأولى', volumeNumber: 1, fileUrl: '' };
    const book = {
      ...meta,
      fileType: 'pdf',
      totalPages: 3,
      ready: true,
      chunks: [
        { ...meta, chunkId: `${bookId}_p1_0`, pdfPageNumber: 1, printedPageNumber: '1', text: 'غزوة بدر الكبرى كانت أول معركة فاصلة في الإسلام وقد خرج المسلمون فيها بقلة العدد والعدة. وذكر ابن إسحاق أن عدد المسلمين كان ثلاثمائة وبضعة عشر رجلا في تلك الغزوة.', normalizedText: '' },
        { ...meta, chunkId: `${bookId}_p2_0`, pdfPageNumber: 2, printedPageNumber: '2', text: 'عير أبي سفيان نجا بها قبل أن يصل المسلمون إلى الماء فلم يقع القتال على ما أراده المشركون. ثم التقى الجمعان عند آبار بدر في اليوم السابع عشر من رمضان من السنة الثانية للهجرة.', normalizedText: '' },
        { ...meta, chunkId: `${bookId}_p3_0`, pdfPageNumber: 3, printedPageNumber: '3', text: 'ثم كتب الله النصر للمسلمين في تلك المعركة وارتفعت راية الإسلام بعدها بين قبائل العرب. وكان لانتصار بدر أثر عظيم في تثبيت المؤمنين وزيادة هيبة الدولة الناشئة في المدينة.', normalizedText: '' },
      ],
    };
    fs.writeFileSync(path.join(indexes, `${bookId}.json`), JSON.stringify(book));

    const claims = (u: string) => ({ aud: 'x', iss: 'x', sub: u, user_id: u, email: `${u}@example.test`, email_verified: true, name: u, exp: Math.floor(Date.now() / 1000) + 3600, iat: Math.floor(Date.now() / 1000) - 10 });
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
    const post = (body: unknown) =>
      fetch(`${base}/api/library/book/${bookId}/summarize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${uid}` },
        body: JSON.stringify(body),
      });
    try {
      const r = await post({});
      assert.equal(r.status, 200);
      const body = (await r.json()) as { lines: Array<{ text: string; pdfPageNumber: number; chunkId: string }>; method: string; aiGenerated: boolean; usage: { tokensUsed: number } };
      assert.equal(body.method, 'extractive-tfidf');
      assert.equal(body.aiGenerated, false, 'no model wrote this');
      assert.equal(body.usage.tokensUsed, 0, 'nothing was spent');
      assert.ok(body.lines.length > 0, 'a summary is produced');
      for (const line of body.lines) {
        const source = book.chunks.find((c) => c.chunkId === line.chunkId);
        assert.ok(source, 'every line names a real chunk');
        assert.ok(source!.text.includes(line.text), 'every line is copied from the book, not written');
        assert.equal(line.pdfPageNumber, source!.pdfPageNumber, 'every line carries its page');
      }
      const ranged = await post({ fromPage: 2, toPage: 2 });
      const rangedBody = (await ranged.json()) as { lines: Array<{ pdfPageNumber: number }> };
      assert.ok(rangedBody.lines.length > 0);
      for (const line of rangedBody.lines) assert.equal(line.pdfPageNumber, 2, 'a page range is respected');
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('lets a local model reorder the lines but never write one', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-sum-local-'));
    const dataDir = path.join(tmp, 'data');
    const uid = 'demo-user';
    const indexes = path.join(dataDir, 'tenants', uid, 'indexes');
    fs.mkdirSync(indexes, { recursive: true });
    const bookId = 'book_test_local_summary';
    const meta = { bookId, ownerId: uid, bookTitle: 'كتاب التلخيص المحلي', author: 'مؤلف', category: 'السيرة النبوية', edition: 'الأولى', volumeNumber: 1, fileUrl: '' };
    const chunks = [
      { ...meta, chunkId: `${bookId}_p1_0`, pdfPageNumber: 1, printedPageNumber: '1', text: 'بدأت القصة بمقدمة طويلة عن حال العرب قبل البعثة وتقاليدهم في الحج والتجارة بين الشام واليمن.', normalizedText: '' },
      { ...meta, chunkId: `${bookId}_p2_0`, pdfPageNumber: 2, printedPageNumber: '2', text: 'ثم جاء ذكر الهجرة إلى المدينة وما لاقاه المسلمون فيها من أذى قريش حتى أذن الله لهم بالخروج.', normalizedText: '' },
      { ...meta, chunkId: `${bookId}_p3_0`, pdfPageNumber: 3, printedPageNumber: '3', text: 'وانتهى الفصل بالحديث عن غزوة بدر الكبرى وعدد المسلمين فيها وقلة عتادهم ثم نصر الله لهم.', normalizedText: '' },
    ];
    const book = { ...meta, fileType: 'pdf', totalPages: 3, ready: true, chunks };
    fs.writeFileSync(path.join(indexes, `${bookId}.json`), JSON.stringify(book));

    const asked: string[] = [];
    const fake = http.createServer((q, r) => {
      let raw = '';
      q.on('data', (c) => { raw += c; });
      q.on('end', () => {
        r.setHeader('content-type', 'application/json');
        if (q.url === '/api/tags') { r.end(JSON.stringify({ models: [{ name: 'small:1b', size: 700 * 1048576 }] })); return; }
        asked.push(raw);
        r.end(JSON.stringify({ response: '3, 1' }));
      });
    });
    const fakeUrl = await new Promise<string>((res) => { fake.listen(0, '127.0.0.1', () => res(`http://127.0.0.1:${(fake.address() as { port: number }).port}`)); });

    const claims = (u: string) => ({ aud: 'x', iss: 'x', sub: u, user_id: u, email: `${u}@example.test`, email_verified: true, name: u, exp: Math.floor(Date.now() / 1000) + 3600, iat: Math.floor(Date.now() / 1000) - 10 });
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
    const before = { on: process.env.LOCAL_AI_SUMMARY, host: process.env.OLLAMA_HOST };
    try {
      process.env.LOCAL_AI_SUMMARY = '1';
      process.env.OLLAMA_HOST = fakeUrl;
      const r = await fetch(`${base}/api/library/book/${bookId}/summarize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${uid}` },
        body: JSON.stringify({ level: 6 }),
      });
      assert.equal(r.status, 200);
      const body = (await r.json()) as { lines: Array<{ text: string; pdfPageNumber: number; chunkId: string }>; method: string; localModel: string | null; aiGenerated: boolean; usage: { tokensUsed: number } };
      assert.equal(body.method, 'extractive+local-order');
      assert.equal(body.localModel, 'small:1b');
      assert.equal(body.aiGenerated, false, 'the model ordered lines; it did not write any');
      assert.equal(body.usage.tokensUsed, 0);
      assert.ok(asked.length >= 1, 'the local model was actually asked');
      assert.ok(body.lines.length > 0);
      for (const line of body.lines) {
        const source = chunks.find((c) => c.chunkId === line.chunkId);
        assert.ok(source, 'every line still names a real chunk');
        assert.ok(source!.text.includes(line.text), 'every line is still copied from the book');
        assert.equal(line.pdfPageNumber, source!.pdfPageNumber, 'and still carries its page');
      }
    } finally {
      if (before.on === undefined) delete process.env.LOCAL_AI_SUMMARY; else process.env.LOCAL_AI_SUMMARY = before.on;
      if (before.host === undefined) delete process.env.OLLAMA_HOST; else process.env.OLLAMA_HOST = before.host;
      await new Promise<void>((r) => fake.close(() => r()));
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
