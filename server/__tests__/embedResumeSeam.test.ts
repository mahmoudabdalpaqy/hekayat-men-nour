import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { InMemoryBookIndexStorage, setBookIndexStorageOverride } from '../bookStorage.ts';
import { indexUploadedBook, reindexTenantEmbeddings } from '../libraryStore.ts';

test('embedding progress resumes through the storage seam, with no filesystem at all', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ers-'));
  const storage = new InMemoryBookIndexStorage();
  setBookIndexStorageOverride(storage);
  try {
    const pages = Array.from({ length: 24 }, (_, i) => `صفحة ${i} عن الصدق والأمانة ${'نص '.repeat(30)}${i}`);
    await indexUploadedBook({
      bookId: 'bk', ownerId: 'u1', title: 'كتاب', author: 'م', category: 'السيرة النبوية',
      edition: '', volumesCount: 1, fileBuffer: new TextEncoder().encode(pages.join('\f')),
      fileName: 'bk.txt', fileType: 'txt', fileUrl: 'x', skipEmbeddings: true, dataDir: dir,
    });

    const first: string[] = [];
    await assert.rejects(
      reindexTenantEmbeddings('u1', dir, 'fake-model', async (texts) => {
        if (first.length >= 10) throw new Error('simulated kill');
        first.push(...texts);
        return texts.map(() => [1, 0, 0]);
      }, { batchSize: 5, saveEvery: 10 }),
      /simulated kill/
    );
    assert.equal(first.length, 10);
    const saved = await storage.readPartial('u1', 'bk');
    assert.ok(saved, 'progress is kept in the adapter, not on disk');
    assert.equal(saved?.vectors.length, 10);
    assert.equal(saved?.model, 'fake-model');

    const second: string[] = [];
    const r = await reindexTenantEmbeddings('u1', dir, 'fake-model', async (texts) => {
      second.push(...texts);
      return texts.map(() => [1, 0, 0]);
    }, { batchSize: 5, saveEvery: 10 });

    assert.deepEqual(r.reindexed, ['bk']);
    assert.ok(second.length > 0, 'the rest was embedded');
    assert.equal(first.length + second.length, 24, 'nothing was embedded twice and nothing was skipped');
    assert.equal(await storage.readPartial('u1', 'bk'), null, 'progress is cleared once the book is done');
    const done = await storage.readIndex('u1', 'bk');
    assert.ok(done?.chunks.every((c) => c.embedding.length === 3));
    assert.equal(done?.embeddingModel, 'fake-model');
  } finally {
    setBookIndexStorageOverride(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
