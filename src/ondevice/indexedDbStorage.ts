/**
 * On-device storage adapters (Android WebView / any browser): IndexedDB behind the same seams the
 * desktop fs adapters implement. The engine only knows `BookIndexStorage` / `BookFileStorage`, so it
 * runs unchanged here - no Node, no server.
 *
 * Types are imported type-only, so nothing from `server/` is pulled into the web bundle.
 */
import type { BookFileStorage, BookIndexStorage, EmbeddingPartial } from '../../server/bookStorage.ts';
import type { BookIndexFile } from '../../server/libraryStore.ts';

const DB_VERSION = 1;
const INDEXES = 'indexes';
const PARTIALS = 'partials';
const FILES = 'files';

const rowKey = (ownerId: string, id: string) => `${ownerId}/${id}`;
const safeName = (n: string) => /^[A-Za-z0-9_.-]+$/.test(n) && !n.includes('..');

interface IndexRow {
  key: string;
  ownerId: string;
  book: BookIndexFile;
}
interface PartialRow {
  key: string;
  ownerId: string;
  partial: EmbeddingPartial;
}
interface FileRow {
  key: string;
  ownerId: string;
  bytes: Uint8Array;
}

function openDb(factory: IDBFactory | undefined, name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = (factory ?? indexedDB).open(name, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(INDEXES)) {
        db.createObjectStore(INDEXES, { keyPath: 'key' }).createIndex('byOwner', 'ownerId');
      }
      if (!db.objectStoreNames.contains(PARTIALS)) {
        db.createObjectStore(PARTIALS, { keyPath: 'key' }).createIndex('byOwner', 'ownerId');
      }
      if (!db.objectStoreNames.contains(FILES)) {
        db.createObjectStore(FILES, { keyPath: 'key' }).createIndex('byOwner', 'ownerId');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('indexedDB open failed'));
    req.onblocked = () => reject(new Error('indexedDB open blocked by another tab'));
  });
}

function request<T>(db: IDBDatabase, store: string, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    let t: IDBTransaction;
    try {
      t = db.transaction(store, mode);
    } catch (err) {
      reject(err);
      return;
    }
    const req = run(t.objectStore(store));
    req.onsuccess = () => resolve(req.result as T);
    req.onerror = () => reject(req.error ?? new Error('indexedDB request failed'));
    t.onabort = () => reject(t.error ?? new Error('indexedDB transaction aborted'));
  });
}

/** One shared database per app; both adapters use the same name so a wipe clears everything at once. */
export const DEVICE_DB_NAME = 'hekayat-device';

class Db {
  private opened: Promise<IDBDatabase> | null = null;
  constructor(private readonly name: string, private readonly factory?: IDBFactory) {}
  get(): Promise<IDBDatabase> {
    this.opened ??= openDb(this.factory, this.name);
    return this.opened;
  }
  async close(): Promise<void> {
    if (!this.opened) return;
    const db = await this.opened;
    db.close();
    this.opened = null;
  }
}

export class IndexedDbBookIndexStorage implements BookIndexStorage {
  private readonly db: Db;
  constructor(dbName = DEVICE_DB_NAME, factory?: IDBFactory) {
    this.db = new Db(dbName, factory);
  }

  async writeIndex(book: BookIndexFile): Promise<void> {
    const db = await this.db.get();
    const row: IndexRow = { key: rowKey(book.ownerId, book.bookId), ownerId: book.ownerId, book };
    await request(db, INDEXES, 'readwrite', (s) => s.put(row));
  }

  async readIndex(ownerId: string, bookId: string): Promise<BookIndexFile | null> {
    const db = await this.db.get();
    const row = await request<IndexRow | undefined>(db, INDEXES, 'readonly', (s) => s.get(rowKey(ownerId, bookId)));
    return row?.ownerId === ownerId ? row.book : null; // never hand another tenant's book over
  }

  async listTenantIndexes(ownerId: string): Promise<BookIndexFile[]> {
    const db = await this.db.get();
    const rows = await request<IndexRow[]>(db, INDEXES, 'readonly', (s) => s.index('byOwner').getAll(ownerId));
    return rows.filter((r) => r.ownerId === ownerId).map((r) => r.book);
  }

  async findIndex(bookId: string): Promise<BookIndexFile | null> {
    const db = await this.db.get();
    const rows = await request<IndexRow[]>(db, INDEXES, 'readonly', (s) => s.getAll());
    return rows.find((r) => r.book.bookId === bookId)?.book ?? null;
  }

  async deleteIndex(ownerId: string, bookId: string): Promise<void> {
    const db = await this.db.get();
    await request(db, INDEXES, 'readwrite', (s) => s.delete(rowKey(ownerId, bookId)));
    await this.deletePartial(ownerId, bookId); // a deleted book must not leave resumable progress behind
  }

  async writePartial(ownerId: string, bookId: string, partial: EmbeddingPartial): Promise<void> {
    const db = await this.db.get();
    const row: PartialRow = { key: rowKey(ownerId, bookId), ownerId, partial };
    await request(db, PARTIALS, 'readwrite', (s) => s.put(row));
  }

  async readPartial(ownerId: string, bookId: string): Promise<EmbeddingPartial | null> {
    const db = await this.db.get();
    const row = await request<PartialRow | undefined>(db, PARTIALS, 'readonly', (s) => s.get(rowKey(ownerId, bookId)));
    return row?.ownerId === ownerId ? row.partial : null;
  }

  async deletePartial(ownerId: string, bookId: string): Promise<void> {
    const db = await this.db.get();
    await request(db, PARTIALS, 'readwrite', (s) => s.delete(rowKey(ownerId, bookId)));
  }

  /** Close the connection (tests, and a local data wipe). */
  close(): Promise<void> {
    return this.db.close();
  }
}

export class IndexedDbBookFileStorage implements BookFileStorage {
  private readonly db: Db;
  constructor(dbName = DEVICE_DB_NAME, factory?: IDBFactory) {
    this.db = new Db(dbName, factory);
  }

  async put(ownerId: string, fileName: string, bytes: Uint8Array): Promise<string> {
    if (!safeName(fileName)) throw new Error('invalid file name');
    const db = await this.db.get();
    const row: FileRow = { key: rowKey(ownerId, fileName), ownerId, bytes: Uint8Array.from(bytes) };
    await request(db, FILES, 'readwrite', (s) => s.put(row));
    return fileName;
  }

  async get(ownerId: string, fileName: string): Promise<Uint8Array | null> {
    if (!safeName(fileName)) return null;
    const db = await this.db.get();
    const row = await request<FileRow | undefined>(db, FILES, 'readonly', (s) => s.get(rowKey(ownerId, fileName)));
    return row?.ownerId === ownerId ? row.bytes : null;
  }

  async delete(ownerId: string, fileName: string): Promise<void> {
    if (!safeName(fileName)) return;
    const db = await this.db.get();
    await request(db, FILES, 'readwrite', (s) => s.delete(rowKey(ownerId, fileName)));
  }

  async bytes(ownerId: string): Promise<number> {
    const db = await this.db.get();
    const rows = await request<FileRow[]>(db, FILES, 'readonly', (s) => s.index('byOwner').getAll(ownerId));
    return rows.filter((r) => r.ownerId === ownerId).reduce((n, r) => n + r.bytes.length, 0);
  }

  close(): Promise<void> {
    return this.db.close();
  }
}
