import test from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { IndexedDbBookFileStorage, IndexedDbBookIndexStorage } from '../../src/ondevice/indexedDbStorage.ts';
import { setBookFileStorageOverride, setBookIndexStorageOverride } from '../bookStorage.ts';
import { hybridSearchLibrary, indexUploadedBook, reindexTenantEmbeddings } from '../libraryStore.ts';
import type { BookIndexFile } from '../libraryStore.ts';

const makeBook = (ownerId: string, bookId: string): BookIndexFile => ({
  bookId,
  ownerId,
  bookTitle: `كتاب ${bookId}`,
  author: 'مؤلف',
  category: 'عام',
  edition: '',
  fileUrl: '',
  fileType: 'txt',
  totalPages: 1,
  ocrUsed: false,
  indexVersion: 2,
  embeddingModel: 'none',
  chunks: [
    {
      chunkId: `${bookId}-c1`, bookId, ownerId, bookTitle: `كتاب ${bookId}`, author: 'مؤلف', category: 'عام',
      edition: '', volumeNumber: 1, pdfPageNumber: 1, printedPageNumber: null, fileUrl: '',
      text: 'نص', normalizedText: 'نص', embedding: [],
    },
  ],
});

test('IndexedDB index adapter keeps tenants apart, survives a new connection, and clears progress on delete', async () => {
  const factory = new IDBFactory();
  const a = new IndexedDbBookIndexStorage('t1', factory);
  try {
    assert.equal(await a.readIndex('uid_a', 'book1'), null, 'nothing stored yet');

    await a.writeIndex(makeBook('uid_a', 'book1'));
    await a.writeIndex(makeBook('uid_b', 'book1')); // same id, another tenant: a different book
    await a.writeIndex(makeBook('uid_a', 'book2'));

    assert.equal((await a.readIndex('uid_a', 'book1'))?.bookTitle, 'كتاب book1');
    assert.equal((await a.readIndex('uid_b', 'book1'))?.ownerId, 'uid_b');
    assert.equal(await a.readIndex('uid_c', 'book1'), null, 'not this tenant book');
    assert.equal((await a.listTenantIndexes('uid_a')).length, 2);
    assert.equal((await a.listTenantIndexes('uid_b')).length, 1);
    assert.equal((await a.findIndex('book1'))?.bookId, 'book1');

    const partial = { model: 'm1', chunkCount: 3, sig: '42', vectors: [[1, 0], [0, 1]] };
    await a.writePartial('uid_a', 'book1', partial);
    assert.deepEqual(await a.readPartial('uid_a', 'book1'), partial);
    assert.equal(await a.readPartial('uid_b', 'book1'), null, 'another tenant never sees it');

    // a second connection to the same database sees the same data: it really lives in IndexedDB
    const b = new IndexedDbBookIndexStorage('t1', factory);
    assert.equal((await b.readIndex('uid_a', 'book1'))?.bookTitle, 'كتاب book1');
    assert.equal((await b.readPartial('uid_a', 'book1'))?.vectors.length, 2);
    await b.close();

    await a.deleteIndex('uid_a', 'book1');
    assert.equal(await a.readIndex('uid_a', 'book1'), null);
    assert.equal(await a.readPartial('uid_a', 'book1'), null, 'deleting the book clears its progress');
    assert.equal((await a.readIndex('uid_b', 'book1'))?.ownerId, 'uid_b', 'other tenant untouched');
  } finally {
    await a.close();
  }
});

test('IndexedDB file adapter stores bytes per tenant and accounts for their size', async () => {
  const factory = new IDBFactory();
  const files = new IndexedDbBookFileStorage('t2', factory);
  try {
    const name = await files.put('uid_a', 'book_1.txt', new TextEncoder().encode('hello book'));
    assert.equal(name, 'book_1.txt');
    assert.equal(new TextDecoder().decode((await files.get('uid_a', 'book_1.txt')) ?? new Uint8Array()), 'hello book');
    assert.equal(await files.get('uid_b', 'book_1.txt'), null, 'another tenant never sees it');
    assert.equal(await files.bytes('uid_a'), 10);
    assert.equal(await files.bytes('uid_b'), 0);
    await assert.rejects(files.put('uid_a', '../escape.txt', new Uint8Array([1])), /invalid file name/);
    await files.delete('uid_a', 'book_1.txt');
    assert.equal(await files.get('uid_a', 'book_1.txt'), null);
    assert.equal(await files.bytes('uid_a'), 0);
  } finally {
    await files.close();
  }
});

test('the real engine indexes, searches and embeds a book with no filesystem at all', async () => {
  const factory = new IDBFactory();
  const indexes = new IndexedDbBookIndexStorage('t3', factory);
  const files = new IndexedDbBookFileStorage('t3', factory);
  setBookIndexStorageOverride(indexes);
  setBookFileStorageOverride(files);
  const noDisk = '/nonexistent-hekayat-dir'; // if anything still writes to the fs, this test fails
  try {
    const pages = Array.from({ length: 6 }, (_, i) => `صفحة ${i} في الصدق والأمانة ${'نص '.repeat(40)}${i}`);
    await indexUploadedBook({
      bookId: 'bk', ownerId: 'u1', title: 'كتاب', author: 'م', category: 'السيرة النبوية',
      edition: '', volumesCount: 1, fileBuffer: new TextEncoder().encode(pages.join('\f')),
      fileName: 'bk.txt', fileType: 'txt', fileUrl: 'x', skipEmbeddings: true, dataDir: noDisk,
    });

    const stored = await indexes.readIndex('u1', 'bk');
    assert.ok(stored, 'the index landed in IndexedDB');
    assert.ok(stored.chunks.length > 0);

    const hits = await hybridSearchLibrary({ query: 'الصدق', ownerId: 'u1', topK: 3, dataDir: noDisk });
    assert.ok(hits.length > 0, 'search finds the book straight from IndexedDB');

    const r = await reindexTenantEmbeddings('u1', noDisk, 'fake-model', async (t) => t.map(() => [1, 0, 0]));
    assert.deepEqual(r.reindexed, ['bk']);
    const embedded = await indexes.readIndex('u1', 'bk');
    assert.ok(embedded?.chunks.every((c) => c.embedding.length === 3));
    assert.equal(embedded?.embeddingModel, 'fake-model');
  } finally {
    setBookIndexStorageOverride(null);
    setBookFileStorageOverride(null);
    await indexes.close();
    await files.close();
  }
});
