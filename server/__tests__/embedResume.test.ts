import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { indexUploadedBook, reindexTenantEmbeddings, hybridSearchLibrary } from '../libraryStore.ts';

test('embedding resumes from the saved progress after a crash, and search ignores a half-embedded book', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'er-'));
  const pages = Array.from({ length: 40 }, (_, i) => `صفحة رقم ${i} فيها كلام عن الصدق والأمانة ${'نص '.repeat(30)}${i}`);
  await indexUploadedBook({ bookId: 'bk', ownerId: 'u1', title: 'كتاب', author: 'م', category: 'السيرة النبوية', edition: '', volumesCount: 1, fileBuffer: Buffer.from(pages.join('\f')), fileName: 'bk.txt', fileType: 'txt', fileUrl: 'x', skipEmbeddings: true, dataDir: dir });
  const seen: string[] = [];
  const fake = (crashAfter: number) => async (texts: string[]) => {
    if (seen.length >= crashAfter) throw new Error('simulated kill');
    seen.push(...texts);
    return texts.map(() => [1, 0, 0]);
  };
  await assert.rejects(reindexTenantEmbeddings('u1', dir, 'fake-model', fake(20), { batchSize: 5, saveEvery: 10 }), /simulated kill/);
  const idx = path.join(dir, 'tenants', 'u1', 'indexes', 'bk.json');
  assert.ok(fs.existsSync(idx + '.partial'), 'progress file exists');
  const mid = JSON.parse(fs.readFileSync(idx, 'utf8'));
  assert.equal(mid.chunks.filter((c: { embedding: number[] }) => c.embedding.length > 0).length, 0, 'index itself is untouched, so search stays lexical');
  assert.ok((await hybridSearchLibrary({ query: 'الصدق', ownerId: 'u1', topK: 3, dataDir: dir })).length > 0);
  const savedBefore = seen.length;
  const seen2: string[] = [];
  const r = await reindexTenantEmbeddings('u1', dir, 'fake-model', async (t) => { seen2.push(...t); return t.map(() => [1, 0, 0]); }, { batchSize: 5, saveEvery: 10 });
  assert.deepEqual(r.reindexed, ['bk']);
  const total = JSON.parse(fs.readFileSync(idx, 'utf8')).chunks.length;
  assert.ok(seen2.length < total, `resume embedded ${seen2.length} of ${total}, not all`);
  assert.ok(seen2.length <= total - 10, 'at least the saved 10+ were not redone');
  assert.equal(savedBefore, 20);
  const done = JSON.parse(fs.readFileSync(idx, 'utf8'));
  assert.ok(done.chunks.every((c: { embedding: number[] }) => c.embedding.length === 3));
  assert.equal(done.embeddingModel, 'fake-model');
  assert.ok(!fs.existsSync(idx + '.partial'));
});
