import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * File storage behind one interface, so the app does not care whether bytes live on local disk or in a bucket.
 *
 * Rules every implementation follows:
 *  - Every object belongs to one owner (uid). Keys cannot escape that owner's prefix (no "..", no absolute paths).
 *  - put() verifies what was stored (size + sha256 read back) before reporting success; a failed put leaves nothing.
 *  - replace() never removes the old object before the new one is stored and verified.
 *  - delete() removes exactly one object, and is idempotent.
 *  - No in-process state: two instances sharing the same backend behave the same.
 */
export interface BlobInfo {
  key: string;
  size: number;
  sha256: string;
}

export interface BlobStore {
  readonly kind: string;
  put(ownerId: string, key: string, data: Buffer): Promise<BlobInfo>;
  get(ownerId: string, key: string): Promise<Buffer | null>;
  exists(ownerId: string, key: string): Promise<boolean>;
  /** Stores the new data at `key`; the previous object stays readable until the new one is verified. */
  replace(ownerId: string, key: string, data: Buffer): Promise<BlobInfo>;
  delete(ownerId: string, key: string): Promise<boolean>;
  list(ownerId: string): Promise<string[]>;
  listOwners(): Promise<string[]>;
}

export class StorageError extends Error {
  constructor(message: string, public code: 'INVALID_KEY' | 'VERIFY_FAILED' | 'BACKEND' | 'NOT_CONFIGURED' | 'CONFLICT') {
    super(message);
  }
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;

export function assertSafeOwner(ownerId: string): void {
  if (!SAFE_ID.test(ownerId)) throw new StorageError('Invalid owner id.', 'INVALID_KEY');
}
export function assertSafeKey(key: string): void {
  const parts = key.split('/');
  if (parts.length < 1 || parts.length > 3 || parts.some((p) => !SAFE_SEGMENT.test(p) || p === '.' || p === '..' || p.includes('..'))) {
    throw new StorageError('Invalid storage key.', 'INVALID_KEY');
  }
}
export const sha256 = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

/** Local disk (or a mounted persistent volume). Atomic via temp file + rename inside the owner's folder. */
export class LocalBlobStore implements BlobStore {
  readonly kind = 'local';
  constructor(private readonly root: string) {}

  private dir(ownerId: string): string {
    assertSafeOwner(ownerId);
    return path.join(this.root, ownerId);
  }
  private file(ownerId: string, key: string): string {
    assertSafeKey(key);
    const base = this.dir(ownerId);
    const full = path.resolve(base, ...key.split('/'));
    if (!full.startsWith(path.resolve(base) + path.sep)) throw new StorageError('Invalid storage key.', 'INVALID_KEY');
    return full;
  }

  async put(ownerId: string, key: string, data: Buffer): Promise<BlobInfo> {
    const target = this.file(ownerId, key);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmp = `${target}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    try {
      const fd = fs.openSync(tmp, 'wx');
      try {
        fs.writeSync(fd, data);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      const back = fs.readFileSync(tmp);
      if (back.length !== data.length || sha256(back) !== sha256(data)) {
        throw new StorageError('Stored copy does not match the original.', 'VERIFY_FAILED');
      }
      fs.renameSync(tmp, target);
      return { key, size: data.length, sha256: sha256(data) };
    } catch (err) {
      fs.rmSync(tmp, { force: true });
      throw err instanceof StorageError ? err : new StorageError(`Write failed: ${(err as Error).message}`, 'BACKEND');
    }
  }
  async get(ownerId: string, key: string): Promise<Buffer | null> {
    const f = this.file(ownerId, key);
    return fs.existsSync(f) ? fs.readFileSync(f) : null;
  }
  async exists(ownerId: string, key: string): Promise<boolean> {
    return fs.existsSync(this.file(ownerId, key));
  }
  async replace(ownerId: string, key: string, data: Buffer): Promise<BlobInfo> {
    // put() already writes to a temp file, verifies, then renames over the old file atomically:
    // the old object is untouched until the new one is complete and verified.
    return this.put(ownerId, key, data);
  }
  async delete(ownerId: string, key: string): Promise<boolean> {
    const f = this.file(ownerId, key);
    if (!fs.existsSync(f)) return false;
    fs.rmSync(f, { force: true });
    return true;
  }
  async list(ownerId: string): Promise<string[]> {
    const base = this.dir(ownerId);
    if (!fs.existsSync(base)) return [];
    const out: string[] = [];
    const walk = (d: string, prefix: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) walk(path.join(d, e.name), `${prefix}${e.name}/`);
        else if (e.isFile() && !/\.tmp-\d+-[a-f0-9]+$/.test(e.name)) out.push(`${prefix}${e.name}`);
      }
    };
    walk(base, '');
    return out.sort();
  }
  async listOwners(): Promise<string[]> {
    if (!fs.existsSync(this.root)) return [];
    return fs.readdirSync(this.root, { withFileTypes: true }).filter((e) => e.isDirectory() && SAFE_ID.test(e.name)).map((e) => e.name).sort();
  }
}
