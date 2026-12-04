/**
 * Storage seam for book index files (one engine, two targets: Windows fs and Android WebView).
 *
 * The engine (libraryStore) talks only to this interface for index persistence, so the same
 * indexing/search/reader code runs on the desktop fs build and, later, inside the Android app
 * against on-device storage. Sync on purpose for the fs era; the WebView adapter stage will do
 * the async conversion as its own tested step.
 *
 * Raw book FILES (uploads) still live on the fs behind libraryStore - a separate seam lands
 * with the file-storage work. This seam covers index JSON only.
 */
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './atomicFile.ts';
import { getTenantPaths, isValidSafeTenantId } from './tenantRegistry.ts';
import type { BookIndexFile } from './libraryStore.ts';

export interface BookIndexStorage {
  /** Persist one tenant's book index atomically (fs adapter keeps the writeFileAtomic guarantee). */
  writeIndex(book: BookIndexFile): void;
  /** One index strictly inside one tenant's space; null when absent or corrupted. */
  readIndex(ownerId: string, bookId: string): BookIndexFile | null;
  /** All indexes of one tenant; corrupted entries skipped. */
  listTenantIndexes(ownerId: string): BookIndexFile[];
  /** Resolve true ownership across tenants (for 403 vs 404). Ownership checks only. */
  findIndex(bookId: string): BookIndexFile | null;
  deleteIndex(ownerId: string, bookId: string): void;
}

/** Filesystem adapter: data/tenants/{ownerId}/indexes/{bookId}.json - exactly the layout the engine always used. */
export class FsBookIndexStorage implements BookIndexStorage {
  constructor(private readonly dataDir: string) {}

  writeIndex(book: BookIndexFile): void {
    const dirs = getTenantPaths(this.dataDir, book.ownerId);
    fs.mkdirSync(dirs.indexes, { recursive: true });
    writeFileAtomic(path.join(dirs.indexes, `${book.bookId}.json`), JSON.stringify(book));
  }

  readIndex(ownerId: string, bookId: string): BookIndexFile | null {
    if (!isValidSafeTenantId(ownerId) || !isValidSafeTenantId(bookId)) return null;
    const p = path.join(getTenantPaths(this.dataDir, ownerId).indexes, `${bookId}.json`);
    if (!fs.existsSync(p)) return null;
    try {
      return JSON.parse(fs.readFileSync(p, 'utf8')) as BookIndexFile;
    } catch {
      return null;
    }
  }

  listTenantIndexes(ownerId: string): BookIndexFile[] {
    if (!isValidSafeTenantId(ownerId)) return [];
    const dirs = getTenantPaths(this.dataDir, ownerId);
    if (!fs.existsSync(dirs.indexes)) return [];
    const books: BookIndexFile[] = [];
    for (const file of fs.readdirSync(dirs.indexes).filter((f) => f.endsWith('.json'))) {
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(dirs.indexes, file), 'utf8')) as BookIndexFile;
        if (parsed.ownerId === ownerId) books.push(parsed);
      } catch {
        // skip corrupted file
      }
    }
    return books;
  }

  findIndex(bookId: string): BookIndexFile | null {
    if (!isValidSafeTenantId(bookId)) return null;
    const tenantsRoot = path.join(path.resolve(this.dataDir), 'tenants');
    if (!fs.existsSync(tenantsRoot)) return null;
    for (const entry of fs.readdirSync(tenantsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !isValidSafeTenantId(entry.name)) continue;
      const found = this.readIndex(entry.name, bookId);
      if (found) return found;
    }
    return null;
  }

  deleteIndex(ownerId: string, bookId: string): void {
    if (!isValidSafeTenantId(ownerId) || !isValidSafeTenantId(bookId)) return;
    const p = path.join(getTenantPaths(this.dataDir, ownerId).indexes, `${bookId}.json`);
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }
}

/** In-memory adapter: proves the seam is portable (engine tests run against it) and previews the Android adapter. */
export class InMemoryBookIndexStorage implements BookIndexStorage {
  private readonly map = new Map<string, BookIndexFile>();
  private key(ownerId: string, bookId: string) {
    return `${ownerId}/${bookId}`;
  }
  writeIndex(book: BookIndexFile): void {
    this.map.set(this.key(book.ownerId, book.bookId), JSON.parse(JSON.stringify(book)) as BookIndexFile);
  }
  readIndex(ownerId: string, bookId: string): BookIndexFile | null {
    return this.map.get(this.key(ownerId, bookId)) ?? null;
  }
  listTenantIndexes(ownerId: string): BookIndexFile[] {
    return [...this.map.values()].filter((b) => b.ownerId === ownerId);
  }
  findIndex(bookId: string): BookIndexFile | null {
    return [...this.map.values()].find((b) => b.bookId === bookId) ?? null;
  }
  deleteIndex(ownerId: string, bookId: string): void {
    this.map.delete(this.key(ownerId, bookId));
  }
}

/** Storage seam for raw book FILES (uploads). Server concerns (multer upload, media streaming,
 *  migration, registry accounting) stay fs-only by design; the shared engine needs put/get/delete/bytes. */
export interface BookFileStorage {
  /** Store bytes under a server-chosen safe name; returns the stored file name (never client-chosen). */
  put(ownerId: string, fileName: string, bytes: Buffer): string;
  get(ownerId: string, fileName: string): Buffer | null;
  delete(ownerId: string, fileName: string): void;
  /** Total bytes of one tenant's stored book files (quota accounting). */
  bytes(ownerId: string): number;
}

const safeName = (n: string) => /^[A-Za-z0-9_.-]+$/.test(n) && !n.includes('..');

export class FsBookFileStorage implements BookFileStorage {
  constructor(private readonly dataDir: string) {}
  private dir(ownerId: string): string | null {
    if (!isValidSafeTenantId(ownerId)) return null;
    return getTenantPaths(this.dataDir, ownerId).books;
  }
  put(ownerId: string, fileName: string, bytes: Buffer): string {
    const dir = this.dir(ownerId);
    if (!dir || !safeName(fileName)) throw new Error('invalid owner or file name');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, fileName), bytes);
    return fileName;
  }
  get(ownerId: string, fileName: string): Buffer | null {
    const dir = this.dir(ownerId);
    if (!dir || !safeName(fileName)) return null;
    const p = path.join(dir, fileName);
    return fs.existsSync(p) ? fs.readFileSync(p) : null;
  }
  delete(ownerId: string, fileName: string): void {
    const dir = this.dir(ownerId);
    if (!dir || !safeName(fileName)) return;
    const p = path.join(dir, fileName);
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }
  bytes(ownerId: string): number {
    const dir = this.dir(ownerId);
    if (!dir || !fs.existsSync(dir)) return 0;
    return fs.readdirSync(dir).reduce((acc, f) => {
      try {
        const st = fs.statSync(path.join(dir, f));
        return acc + (st.isFile() ? st.size : 0);
      } catch {
        return acc;
      }
    }, 0);
  }
}

export class InMemoryBookFileStorage implements BookFileStorage {
  private readonly map = new Map<string, Buffer>();
  put(ownerId: string, fileName: string, bytes: Buffer): string {
    if (!safeName(fileName)) throw new Error('invalid file name');
    this.map.set(`${ownerId}/${fileName}`, Buffer.from(bytes));
    return fileName;
  }
  get(ownerId: string, fileName: string): Buffer | null {
    return this.map.get(`${ownerId}/${fileName}`) ?? null;
  }
  delete(ownerId: string, fileName: string): void {
    this.map.delete(`${ownerId}/${fileName}`);
  }
  bytes(ownerId: string): number {
    let n = 0;
    for (const [k, v] of this.map) if (k.startsWith(`${ownerId}/`)) n += v.length;
    return n;
  }
}

const fsFileAdapters = new Map<string, FsBookFileStorage>();
let fileOverride: BookFileStorage | null = null;

export function getBookFileStorage(dataDir: string): BookFileStorage {
  if (fileOverride) return fileOverride;
  const key = path.resolve(dataDir);
  let a = fsFileAdapters.get(key);
  if (!a) {
    a = new FsBookFileStorage(key);
    fsFileAdapters.set(key, a);
  }
  return a;
}

export function setBookFileStorageOverride(storage: BookFileStorage | null): void {
  fileOverride = storage;
}

const fsAdapters = new Map<string, FsBookIndexStorage>();
let override: BookIndexStorage | null = null;

/** The adapter the engine uses for a given data dir. Tests may swap in any implementation. */
export function getBookIndexStorage(dataDir: string): BookIndexStorage {
  if (override) return override;
  const key = path.resolve(dataDir);
  let a = fsAdapters.get(key);
  if (!a) {
    a = new FsBookIndexStorage(key);
    fsAdapters.set(key, a);
  }
  return a;
}

/** Test hook: force every dataDir onto one adapter (pass null to restore fs). */
export function setBookIndexStorageOverride(storage: BookIndexStorage | null): void {
  override = storage;
}
