import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApiApp } from '../app.ts';
import { TenantRegistryStore } from '../tenantRegistry.ts';
import { createMemoryFirestore } from './helpers/memoryFirestore.ts';

// Item 24 (video): scenes from a book / a chapter (page range) / a summary, over HTTP.
// The promise tested here: no model, and every scene names the page it came from.

function makeBook(dataDir: string, uid: string, bookId: string, ownerId = uid) {
  const indexes = path.join(dataDir, 'tenants', uid, 'indexes');
  fs.mkdirSync(indexes, { recursive: true });
  const meta = {
    bookId,
    ownerId,
    bookTitle: 'حكايات من نور — نسخة الاختبار',
    author: 'مؤلف الاختبار',
    category: 'السيرة النبوية',
    edition: 'الأولى',
    volumeNumber: 1,
    fileUrl: '',
  };
  const chunks = [
    { ...meta, chunkId: `${bookId}_p1_0`, pdfPageNumber: 1, printedPageNumber: '1', text: 'بدأ الفصل بوصف حال العرب قبل البعثة وتقاليدهم في الحج والتجارة بين الشام واليمن قديماً.', normalizedText: '' },
    { ...meta, chunkId: `${bookId}_p2_0`, pdfPageNumber: 2, printedPageNumber: '2', text: 'ثم جاء ذكر الهجرة إلى المدينة وما لاقاه المسلمون فيها من أذى قريش حتى أذن الله لهم بالخروج إليها.', normalizedText: '' },
    { ...meta, chunkId: `${bookId}_p3_0`, pdfPageNumber: 3, printedPageNumber: '3', text: 'وانتهى الفصل بالحديث عن غزوة بدر الكبرى وعدد المسلمين فيها وقلة عتادهم ثم نصر الله لهم عليها.', normalizedText: '' },
  ];
  fs.writeFileSync(path.join(indexes, `${bookId}.json`), JSON.stringify({ ...meta, fileType: 'pdf', totalPages: 3, ready: true, chunks }));
  return chunks;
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

describe('video scenes from a book route', () => {
  it('turns a book into scenes with pages, without a model and without spending anything', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-vsc-'));
    const dataDir = path.join(tmp, 'data');
    const uid = 'demo-user';
    const bookId = 'book_test_video_scenes';
    const chunks = makeBook(dataDir, uid, bookId);
    const { server, base } = await startApp(dataDir);
    const post = (body: unknown) =>
      fetch(`${base}/api/library/book/${bookId}/video-scenes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${uid}` },
        body: JSON.stringify(body),
      });
    try {
      const res = await post({ durationSec: 90, maxScenes: 3 });
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        method: string;
        aiGenerated: boolean;
        scenes: Array<{ narrationText: string; sourcePage: number; sourceCitation: string; sourceChunkId: string; durationSec: number; order: number }>;
        pagesUsed: number[];
        totalDurationSec: number;
        usage: { tokensUsed: number; estimatedCostUsd: number };
      };
      assert.equal(body.method, 'extractive-book');
      assert.equal(body.aiGenerated, false, 'لا نموذج كتب هذه المشاهد');
      assert.equal(body.usage.tokensUsed, 0);
      assert.equal(body.usage.estimatedCostUsd, 0);
      assert.equal(body.scenes.length, 3);
      assert.equal(body.totalDurationSec, 90);
      body.scenes.forEach((scene, i) => {
        assert.equal(scene.order, i + 1);
        const source = chunks.find((c) => c.chunkId === scene.sourceChunkId);
        assert.ok(source, 'كل مشهد يشير إلى مقطع حقيقي');
        assert.ok(source!.text.includes(scene.narrationText), 'النص مأخوذ من الكتاب حرفياً');
        assert.equal(scene.sourcePage, source!.pdfPageNumber, 'الصفحة مطابقة لصفحة المقطع');
        assert.ok(scene.sourceCitation.includes(String(source!.printedPageNumber)), 'الاستشهاد يحمل رقم الصفحة');
      });
      assert.deepEqual(body.pagesUsed, [1, 2, 3]);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('a chapter is a page range: the scenes stay inside the pages that were asked for', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-vsc-range-'));
    const dataDir = path.join(tmp, 'data');
    const uid = 'demo-user';
    const bookId = 'book_test_video_range';
    makeBook(dataDir, uid, bookId);
    const { server, base } = await startApp(dataDir);
    try {
      const res = await fetch(`${base}/api/library/book/${bookId}/video-scenes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${uid}` },
        body: JSON.stringify({ fromPage: 2, toPage: 2, durationSec: 40 }),
      });
      assert.equal(res.status, 200);
      const body = (await res.json()) as { scenes: Array<{ sourcePage: number }>; pagesUsed: number[] };
      assert.ok(body.scenes.length > 0);
      for (const scene of body.scenes) assert.equal(scene.sourcePage, 2, 'لا مشهد من خارج الفصل المطلوب');
      assert.deepEqual(body.pagesUsed, [2]);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('says plainly when a range has nothing to film instead of returning an empty scene', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-vsc-empty-'));
    const dataDir = path.join(tmp, 'data');
    const uid = 'demo-user';
    const bookId = 'book_test_video_empty';
    makeBook(dataDir, uid, bookId);
    const { server, base } = await startApp(dataDir);
    try {
      const res = await fetch(`${base}/api/library/book/${bookId}/video-scenes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${uid}` },
        body: JSON.stringify({ fromPage: 99, toPage: 120 }),
      });
      assert.equal(res.status, 422);
      const body = (await res.json()) as { error: string };
      assert.ok(body.error.length > 0, 'رسالة واضحة للمستخدم');
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("does not build scenes from another tenant's book", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-vsc-iso-'));
    const dataDir = path.join(tmp, 'data');
    const otherUid = 'other-user';
    const bookId = 'book_test_video_foreign';
    makeBook(dataDir, otherUid, bookId, otherUid);
    const { server, base } = await startApp(dataDir);
    try {
      const res = await fetch(`${base}/api/library/book/${bookId}/video-scenes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer demo-user' },
        body: JSON.stringify({ durationSec: 60 }),
      });
      assert.equal(res.status, 404, 'كتاب مستأجر آخر لا يُستخدم لإنتاج فيديو');
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('rejects an unsafe book id before touching the disk', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-vsc-badid-'));
    const dataDir = path.join(tmp, 'data');
    const { server, base } = await startApp(dataDir);
    try {
      const res = await fetch(`${base}/api/library/book/${encodeURIComponent('../etc/passwd')}/video-scenes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer demo-user' },
        body: JSON.stringify({}),
      });
      assert.ok(res.status === 400 || res.status === 404, `معرّف غير آمن يُرفض (${res.status})`);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
