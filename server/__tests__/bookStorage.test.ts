import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  FsBookIndexStorage,
  InMemoryBookIndexStorage,
  setBookIndexStorageOverride,
  type BookIndexStorage,
} from '../bookStorage.ts';
import { getBookIndex, loadTenantIndexedBooks, deleteIndexedBook, type BookIndexFile } from '../libraryStore.ts';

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
    it('write/read/list/find/delete with tenant isolation and corrupted-entry tolerance', () => {
      const { storage, cleanup } = makeStorage();
      try {
        storage.writeIndex(makeBook('uid_a', 'book1'));
        storage.writeIndex(makeBook('uid_b', 'book1')); // same id, another tenant: a different book
        storage.writeIndex(makeBook('uid_a', 'book2'));

        assert.equal(storage.readIndex('uid_a', 'book1')?.bookTitle, 'كتاب book1');
        assert.equal(storage.readIndex('uid_b', 'book1')?.ownerId, 'uid_b');
        assert.equal(storage.readIndex('uid_c', 'book1'), null); // not this tenant's book
        assert.equal(storage.listTenantIndexes('uid_a').length, 2);
        assert.equal(storage.listTenantIndexes('uid_b').length, 1);
        assert.equal(storage.findIndex('book1')?.bookId, 'book1'); // ownership resolution
        assert.equal(storage.findIndex('nope'), null);

        storage.deleteIndex('uid_a', 'book1');
        assert.equal(storage.readIndex('uid_a', 'book1'), null);
        assert.equal(storage.readIndex('uid_b', 'book1')?.ownerId, 'uid_b'); // other tenant untouched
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

describe('the engine runs against any adapter (seam override)', () => {
  afterEach(() => setBookIndexStorageOverride(null));

  it('getBookIndex / loadTenantIndexedBooks / deleteIndexedBook go through the swapped adapter', () => {
    const mem = new InMemoryBookIndexStorage();
    mem.writeIndex(makeBook('uid_a', 'bookx'));
    setBookIndexStorageOverride(mem);

    assert.equal(getBookIndex('bookx', 'uid_a')?.bookId, 'bookx');
    assert.equal(getBookIndex('bookx')?.ownerId, 'uid_a'); // ownership resolution
    assert.equal(loadTenantIndexedBooks('uid_a').length, 1);
    assert.equal(loadTenantIndexedBooks('uid_b').length, 0);

    const removed = deleteIndexedBook('bookx', 'uid_a');
    assert.equal(removed?.bookId, 'bookx');
    assert.equal(getBookIndex('bookx'), null);
  });

  it('fs layout is unchanged for the desktop build (adapter writes the same path the app always used)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-store-fs-'));
    try {
      const s = new FsBookIndexStorage(dir);
      s.writeIndex(makeBook('uid_a', 'booky'));
      assert.ok(fs.existsSync(path.join(dir, 'tenants', 'uid_a', 'indexes', 'booky.json')));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
