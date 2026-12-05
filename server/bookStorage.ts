/**
 * Storage seam for book index files (one engine, two targets: Windows fs and Android WebView).
 *
 * The engine (libraryStore) talks only to this interface for index persistence, so the same
 * indexing/search/reader code runs on the desktop fs build and, later, inside the Android app
 * against on-device storage. Every method is async: an on-device adapter (IndexedDB) cannot be
 * synchronous, so the seam is async on both targets and the fs adapter awaits fs/promises.
 *
 * Raw book FILES (uploads) still live on the fs behind libraryStore - a separate seam lands
 * with the file-storage work. This seam covers index JSON only.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomicAsync } from './atomicFile.ts';
import { getTenantPaths, isValidSafeTenantId } from './tenantRegistry.ts';
import type { BookIndexFile } from './libraryStore.ts';

/** Resumable progress while embedding one book: the vectors computed so far. Never read by search. */
export interface EmbeddingPartial {
  model: string;
  chunkCount: number;
  /** Text-length signature, so a book whose text changed does not resume from stale vectors. */
  sig: string;
  vectors: number[][];
}

export interface BookIndexStorage {
  /** Persist one tenant's book index atomically (fs adapter keeps the atomic-write guarantee). */
  writeIndex(book: BookIndexFile): Promise<void>;
  /** One index strictly inside one tenant's space; null when absent or corrupted. */
  readIndex(ownerId: string, bookId: string): Promise<BookIndexFile | null>;
  /** All indexes of one tenant; corrupted entries skipped. */
  listTenantIndexes(ownerId: string): Promise<BookIndexFile[]>;
  /** Resolve true ownership across tenants (for 403 vs 404). Ownership checks only. */
  findIndex(bookId: string): Promise<BookIndexFile | null>;
  deleteIndex(ownerId: string, bookId: string): Promise<void>;
  /** Save resumable embeddings progress for one book, so a kill or a restart resumes instead of starting over. */
  writePartial(ownerId: string, bookId: string, partial: EmbeddingPartial): Promise<void>;
  /** The saved progress for one book, or null when there is none (or it is unreadable). */
  readPartial(ownerId: string, bookId: string): Promise<EmbeddingPartial | null>;
  deletePartial(ownerId: string, bookId: string): Promise<void>;
}

/** Filesystem adapter: data/tenants/{ownerId}/indexes/{bookId}.json - exactly the layout the engine always used. */
export class FsBookIndexStorage implements BookIndexStorage {
  constructor(private readonly dataDir: string) {}

  async writeIndex(book: BookIndexFile): Promise<void> {
    const dirs = getTenantPaths(this.dataDir, book.ownerId);
    await fs.mkdir(dirs.indexes, { recursive: true });
    await writeFileAtomicAsync(path.join(dirs.indexes, `${book.bookId}.json`), JSON.stringify(book));
  }

  async readIndex(ownerId: string, bookId: string): Promise<BookIndexFile | null> {
    if (!isValidSafeTenantId(ownerId) || !isValidSafeTenantId(bookId)) return null;
    const p = path.join(getTenantPaths(this.dataDir, ownerId).indexes, `${bookId}.json`);
    try {
      return JSON.parse(await fs.readFile(p, 'utf8')) as BookIndexFile;
    } catch {
      return null; // absent or corrupted
    }
  }

  async listTenantIndexes(ownerId: string): Promise<BookIndexFile[]> {
    if (!isValidSafeTenantId(ownerId)) return [];
    const dirs = getTenantPaths(this.dataDir, ownerId);
    let entries: string[];
    try {
      entries = await fs.readdir(dirs.indexes);
    } catch {
      return []; // no indexes folder yet
    }
    const books: BookIndexFile[] = [];
    for (const file of entries.filter((f) => f.endsWith('.json'))) {
      try {
        const parsed = JSON.parse(await fs.readFile(path.join(dirs.indexes, file), 'utf8')) as BookIndexFile;
        if (parsed.ownerId === ownerId) books.push(parsed);
      } catch {
        // skip corrupted file
      }
    }
    return books;
  }

  async findIndex(bookId: string): Promise<BookIndexFile | null> {
    if (!isValidSafeTenantId(bookId)) return null;
    const tenantsRoot = path.join(path.resolve(this.dataDir), 'tenants');
    let entries: Array<{ name: string; isDirectory(): boolean }>;
    try {
      entries = await fs.readdir(tenantsRoot, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || !isValidSafeTenantId(entry.name)) continue;
      const found = await this.readIndex(entry.name, bookId);
      if (found) return found;
    }
    return null;
  }

  async deleteIndex(ownerId: string, bookId: string): Promise<void> {
    if (!isValidSafeTenantId(ownerId) || !isValidSafeTenantId(bookId)) return;
    const p = path.join(getTenantPaths(this.dataDir, ownerId).indexes, `${bookId}.json`);
    try {
      await fs.unlink(p);
    } catch {
      // already gone
    }
    await this.deletePartial(ownerId, bookId); // a deleted book must not leave resumable progress behind
  }

  /** Same place the engine always used: `<bookId>.json.partial`, written atomically. */
  private partialPath(ownerId: string, bookId: string): string | null {
    if (!isValidSafeTenantId(ownerId) || !isValidSafeTenantId(bookId)) return null;
    return path.join(getTenantPaths(this.dataDir, ownerId).indexes, `${bookId}.json.partial`);
  }

  async writePartial(ownerId: string, bookId: string, partial: EmbeddingPartial): Promise<void> {
    const p = this.partialPath(ownerId, bookId);
    if (!p) return;
    await fs.mkdir(path.dirname(p), { recursive: true });
    await writeFileAtomicAsync(p, JSON.stringify(partial));
  }

  async readPartial(ownerId: string, bookId: string): Promise<EmbeddingPartial | null> {
    const p = this.partialPath(ownerId, bookId);
    if (!p) return null;
    try {
      return JSON.parse(await fs.readFile(p, 'utf8')) as EmbeddingPartial;
    } catch {
      return null; // absent or corrupted: start from zero
    }
  }

  async deletePartial(ownerId: string, bookId: string): Promise<void> {
    const p = this.partialPath(ownerId, bookId);
    if (!p) return;
    try {
      await fs.unlink(p);
    } catch {
      // already gone
    }
  }
}

/** In-memory adapter: proves the seam is portable (engine tests run against it) and previews the Android adapter. */
export class InMemoryBookIndexStorage implements BookIndexStorage {
  private readonly map = new Map<string, BookIndexFile>();
  private key(ownerId: string, bookId: string) {
    return `${ownerId}/${bookId}`;
  }
  async writeIndex(book: BookIndexFile): Promise<void> {
    this.map.set(this.key(book.ownerId, book.bookId), JSON.parse(JSON.stringify(book)) as BookIndexFile);
  }
  async readIndex(ownerId: string, bookId: string): Promise<BookIndexFile | null> {
    return this.map.get(this.key(ownerId, bookId)) ?? null;
  }
  async listTenantIndexes(ownerId: string): Promise<BookIndexFile[]> {
    return [...this.map.values()].filter((b) => b.ownerId === ownerId);
  }
  async findIndex(bookId: string): Promise<BookIndexFile | null> {
    return [...this.map.values()].find((b) => b.bookId === bookId) ?? null;
  }
  async deleteIndex(ownerId: string, bookId: string): Promise<void> {
    this.map.delete(this.key(ownerId, bookId));
    this.partials.delete(this.key(ownerId, bookId));
  }
  private readonly partials = new Map<string, EmbeddingPartial>();
  async writePartial(ownerId: string, bookId: string, partial: EmbeddingPartial): Promise<void> {
    this.partials.set(this.key(ownerId, bookId), JSON.parse(JSON.stringify(partial)) as EmbeddingPartial);
  }
  async readPartial(ownerId: string, bookId: string): Promise<EmbeddingPartial | null> {
    return this.partials.get(this.key(ownerId, bookId)) ?? null;
  }
  async deletePartial(ownerId: string, bookId: string): Promise<void> {
    this.partials.delete(this.key(ownerId, bookId));
  }
}

/** Storage seam for raw book FILES (uploads). Server concerns (multer upload, media streaming,
 *  migration, registry accounting) stay fs-only by design; the shared engine needs put/get/delete/bytes.
 *  Bytes are Uint8Array, not Node Buffer, so a browser adapter can implement this without Node types. */
export interface BookFileStorage {
  /** Store bytes under a server-chosen safe name; returns the stored file name (never client-chosen). */
  put(ownerId: string, fileName: string, bytes: Uint8Array): Promise<string>;
  get(ownerId: string, fileName: string): Promise<Uint8Array | null>;
  delete(ownerId: string, fileName: string): Promise<void>;
  /** Total bytes of one tenant's stored book files (quota accounting). */
  bytes(ownerId: string): Promise<number>;
}

const safeName = (n: string) => /^[A-Za-z0-9_.-]+$/.test(n) && !n.includes('..');

export class FsBookFileStorage implements BookFileStorage {
  constructor(private readonly dataDir: string) {}
  private dir(ownerId: string): string | null {
    if (!isValidSafeTenantId(ownerId)) return null;
    return getTenantPaths(this.dataDir, ownerId).books;
  }
  async put(ownerId: string, fileName: string, bytes: Uint8Array): Promise<string> {
    const dir = this.dir(ownerId);
    if (!dir || !safeName(fileName)) throw new Error('invalid owner or file name');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, fileName), bytes);
    return fileName;
  }
  async get(ownerId: string, fileName: string): Promise<Uint8Array | null> {
    const dir = this.dir(ownerId);
    if (!dir || !safeName(fileName)) return null;
    try {
      const buf = await fs.readFile(path.join(dir, fileName));
      return new Uint8Array(buf);
    } catch {
      return null;
    }
  }
  async delete(ownerId: string, fileName: string): Promise<void> {
    const dir = this.dir(ownerId);
    if (!dir || !safeName(fileName)) return;
    try {
      await fs.unlink(path.join(dir, fileName));
    } catch {
      // already gone
    }
  }
  async bytes(ownerId: string): Promise<number> {
    const dir = this.dir(ownerId);
    if (!dir) return 0;
    let entries: string[];
    try {
      entries = await fs.readdir(dir);
    } catch {
      return 0;
    }
    let total = 0;
    for (const f of entries) {
      try {
        const st = await fs.stat(path.join(dir, f));
        if (st.isFile()) total += st.size;
      } catch {
        // vanished between readdir and stat
      }
    }
    return total;
  }
}

export class InMemoryBookFileStorage implements BookFileStorage {
  private readonly map = new Map<string, Uint8Array>();
  async put(ownerId: string, fileName: string, bytes: Uint8Array): Promise<string> {
    if (!safeName(fileName)) throw new Error('invalid file name');
    this.map.set(`${ownerId}/${fileName}`, Uint8Array.from(bytes));
    return fileName;
  }
  async get(ownerId: string, fileName: string): Promise<Uint8Array | null> {
    return this.map.get(`${ownerId}/${fileName}`) ?? null;
  }
  async delete(ownerId: string, fileName: string): Promise<void> {
    this.map.delete(`${ownerId}/${fileName}`);
  }
  async bytes(ownerId: string): Promise<number> {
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
