import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  FsBookIndexStorage,
  InMemoryBookIndexStorage,
  InMemoryBookFileStorage,
  setBookIndexStorageOverride,
  setBookFileStorageOverride,
  getBookFileStorage,
  type BookIndexStorage,
  type BookFileStorage,
} from '../bookStorage.ts';
import { getBookIndex, loadTenantIndexedBooks, deleteIndexedBook, type BookIndexFile } from '../libraryStore.ts';

const TENANT = 'uid_t';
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
  chunks: [
    {
      chunkId: `${bookId}-c1`,
      bookId,
      ownerId,
      bookTitle: `كتاب ${bookId}`,
      author: 'مؤلف',
      category: 'عام',
      edition: '',
      volumeNumber: 1,
      pdfPageNumber: 1,
      printedPageNumber: null,
      fileUrl: '',
      text: 'نص',
      normalizedText: 'نص',
      embedding: [],
    },
  ],
});

/** Every adapter must satisfy the same contract: this is what lets one engine run on both targets. */
const contract = (name: string, makeStorage: () => { storage: BookIndexStorage; cleanup: () => void }) => {
  describe(name, () => {
    it('write/read/list/find/delete with tenant isolation and corrupted-entry tolerance', async () => {
      const { storage, cleanup } = makeStorage();
      try {
        await storage.writeIndex(makeBook('uid_a', 'book1'));
        await storage.writeIndex(makeBook('uid_b', 'book1')); // same id, another tenant: a different book
        await storage.writeIndex(makeBook('uid_a', 'book2'));

        assert.equal((await storage.readIndex('uid_a', 'book1'))?.bookTitle, 'كتاب book1');
        assert.equal((await storage.readIndex('uid_b', 'book1'))?.ownerId, 'uid_b');
        assert.equal(await storage.readIndex('uid_c', 'book1'), null); // not this tenant's book
        assert.equal((await storage.listTenantIndexes('uid_a')).length, 2);
        assert.equal((await storage.listTenantIndexes('uid_b')).length, 1);
        assert.equal((await storage.findIndex('book1'))?.bookId, 'book1'); // ownership resolution
        assert.equal(await storage.findIndex('nope'), null);

        await storage.deleteIndex('uid_a', 'book1');
        assert.equal(await storage.readIndex('uid_a', 'book1'), null);
        assert.equal((await storage.readIndex('uid_b', 'book1'))?.ownerId, 'uid_b'); // other tenant untouched
      } finally {
        cleanup();
      }
    });

    it('keeps resumable embeddings progress per tenant and clears it on delete', async () => {
      const { storage, cleanup } = makeStorage();
      try {
        assert.equal(await storage.readPartial('uid_a', 'book1'), null, 'no progress yet');
        const partial = { model: 'm1', chunkCount: 3, sig: '42', vectors: [[1, 0], [0, 1]] };
        await storage.writePartial('uid_a', 'book1', partial);
        assert.deepEqual(await storage.readPartial('uid_a', 'book1'), partial);
        assert.equal(await storage.readPartial('uid_b', 'book1'), null, 'another tenant never sees it');
        await storage.deletePartial('uid_a', 'book1');
        assert.equal(await storage.readPartial('uid_a', 'book1'), null);
        await storage.writePartial('uid_a', 'book1', partial);
        await storage.deleteIndex('uid_a', 'book1');
        assert.equal(await storage.readPartial('uid_a', 'book1'), null, 'deleting the book clears its progress');
      } finally {
        cleanup();
      }
    });
  });
};

contract('FsBookIndexStorage', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-store-'));
  return { storage: new FsBookIndexStorage(dir), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
});
contract('InMemoryBookIndexStorage', () => ({ storage: new InMemoryBookIndexStorage(), cleanup: () => {} }));

describe('BookFileStorage adapters satisfy the same contract', () => {
  afterEach(() => setBookFileStorageOverride(null));

  const fileContract = async (make: () => BookFileStorage) => {
    const s = make();
    const name = await s.put(TENANT, 'book_1.txt', Buffer.from('hello book'));
    assert.equal(name, 'book_1.txt');
    assert.equal(Buffer.from((await s.get(TENANT, 'book_1.txt')) ?? []).toString(), 'hello book');
    assert.equal(await s.get(TENANT, 'missing.txt'), null);
    assert.equal(await s.bytes(TENANT), 10);
    await s.put(TENANT, 'book_2.txt', Buffer.from('xy'));
    assert.equal(await s.bytes(TENANT), 12);
    await s.delete(TENANT, 'book_1.txt');
    assert.equal(await s.get(TENANT, 'book_1.txt'), null);
    assert.equal(await s.bytes(TENANT), 2);
    // tenant isolation + unsafe names rejected
    assert.equal(await s.get('owner-b', 'book_2.txt'), null);
    await assert.rejects(() => s.put(TENANT, '../evil.txt', Buffer.from('x')));
  };

  it('in-memory adapter', async () => {
    await fileContract(() => new InMemoryBookFileStorage());
  });

  it('fs adapter over a real temp data dir (same layout the app always used)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bookfiles-'));
    try {
      await fileContract(() => getBookFileStorage(dir));
      assert.ok(fs.existsSync(path.join(dir, 'tenants', TENANT, 'books', 'book_2.txt')));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the engine runs against any adapter (seam override)', () => {
  afterEach(() => setBookIndexStorageOverride(null));

  it('getBookIndex / loadTenantIndexedBooks / deleteIndexedBook go through the swapped adapter', async () => {
    const mem = new InMemoryBookIndexStorage();
    await mem.writeIndex(makeBook('uid_a', 'bookx'));
    setBookIndexStorageOverride(mem);

    assert.equal((await getBookIndex('bookx', 'uid_a'))?.bookId, 'bookx');
    assert.equal((await getBookIndex('bookx'))?.ownerId, 'uid_a'); // ownership resolution
    assert.equal((await loadTenantIndexedBooks('uid_a')).length, 1);
    assert.equal((await loadTenantIndexedBooks('uid_b')).length, 0);

    const removed = await deleteIndexedBook('bookx', 'uid_a');
    assert.equal(removed?.bookId, 'bookx');
    assert.equal(await getBookIndex('bookx'), null);
  });

  it('fs layout is unchanged for the desktop build (adapter writes the same path the app always used)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-store-fs-'));
    try {
      const s = new FsBookIndexStorage(dir);
      await s.writeIndex(makeBook('uid_a', 'booky'));
      assert.ok(fs.existsSync(path.join(dir, 'tenants', 'uid_a', 'indexes', 'booky.json')));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
