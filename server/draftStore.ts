import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const MAX_DRAFT_BYTES = 512 * 1024;
export const MAX_DRAFTS_PER_USER = 50;
export const KEEP_VERSIONS = 5;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const UID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export class DraftError extends Error {
  constructor(message: string, readonly code: 'BAD_ID' | 'TOO_LARGE' | 'TOO_MANY' | 'CONFLICT' | 'NOT_FOUND' | 'CORRUPT', readonly extra?: Record<string, unknown>) {
    super(message);
  }
}

interface VersionMeta { rev: number; savedAt: string; sha256: string; bytes: number }
interface Manifest { head: number; versions: VersionMeta[]; updatedAt: string }
interface VersionFile { rev: number; savedAt: string; sha256: string; content: string }

export interface DraftRecord { draftId: string; revision: number; savedAt: string; content: unknown; restoredFrom: 'head' | 'older-version'; skippedCorrupt: number[] }

export interface DraftHooks {
  /** Test hook: runs at named points of a save; throwing simulates a failed write, process.kill simulates a crash. */
  at?: (stage: 'version-tmp-written' | 'version-renamed' | 'verified' | 'manifest-tmp-written' | 'manifest-renamed' | 'prune-started' | 'pruned') => void;
}

const sha = (s: string) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const vname = (rev: number) => `v${String(rev).padStart(6, '0')}.json`;

function writeAtomic(file: string, data: string, hooks?: () => void): void {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const fd = fs.openSync(tmp, 'wx');
  try {
    fs.writeSync(fd, data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  hooks?.();
  fs.renameSync(tmp, file);
  try {
    const dfd = fs.openSync(path.dirname(file), 'r');
    try { fs.fsyncSync(dfd); } finally { fs.closeSync(dfd); }
  } catch { /* directory fsync is not supported everywhere (Windows) */ }
}

export class DraftStore {
  private readonly locks = new Map<string, Promise<unknown>>();
  constructor(private readonly root: string, private readonly hooks: DraftHooks = {}) {}

  private dir(uid: string, id: string): string {
    if (!UID_RE.test(uid) || !ID_RE.test(id)) throw new DraftError('Invalid draft id.', 'BAD_ID');
    return path.join(this.root, 'tenants', uid, 'drafts', id);
  }
  private userDir(uid: string): string {
    if (!UID_RE.test(uid)) throw new DraftError('Invalid user id.', 'BAD_ID');
    return path.join(this.root, 'tenants', uid, 'drafts');
  }

  private async withLock<T>(key: string, fn: () => T | Promise<T>): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.catch(() => undefined);
    this.locks.set(key, tail);
    try { return await next; } finally { if (this.locks.get(key) === tail) this.locks.delete(key); }
  }

  /** Reads the manifest; if missing or torn, rebuilds the list from the version files that verify. */
  private readVersions(d: string): VersionMeta[] {
    let m: Manifest | null = null;
    try { m = JSON.parse(fs.readFileSync(path.join(d, 'manifest.json'), 'utf8')) as Manifest; } catch { m = null; }
    const fromFiles: VersionMeta[] = [];
    let names: string[] = [];
    try { names = fs.readdirSync(d).filter((n) => /^v\d{6}\.json$/.test(n)); } catch { return []; }
    for (const n of names) {
      try {
        const v = JSON.parse(fs.readFileSync(path.join(d, n), 'utf8')) as VersionFile;
        fromFiles.push({ rev: v.rev, savedAt: v.savedAt, sha256: v.sha256, bytes: Buffer.byteLength(v.content) });
      } catch { /* a torn version file is skipped; verified again on read */ }
    }
    // Union: a version file written but not yet named by a (crashed) manifest is still a valid, verifiable copy.
    const byRev = new Map<number, VersionMeta>();
    for (const v of [...(m?.versions ?? []), ...fromFiles]) byRev.set(v.rev, v);
    return [...byRev.values()].sort((a, b) => b.rev - a.rev);
  }

  private loadVerified(d: string, rev: number): VersionFile | null {
    try {
      const v = JSON.parse(fs.readFileSync(path.join(d, vname(rev)), 'utf8')) as VersionFile;
      if (typeof v.content === 'string' && sha(v.content) === v.sha256 && v.rev === rev) return v;
    } catch { /* unreadable */ }
    return null;
  }

  async save(uid: string, draftId: string, content: unknown, baseRevision: number | null): Promise<{ revision: number; savedAt: string; versionsKept: number }> {
    const d = this.dir(uid, draftId);
    const text = JSON.stringify(content);
    if (text === undefined || Buffer.byteLength(text) > MAX_DRAFT_BYTES) throw new DraftError('Draft is too large (max 512 KB).', 'TOO_LARGE');
    return this.withLock(`${uid}/${draftId}`, () => {
      const isNew = !fs.existsSync(d);
      if (isNew) {
        let n = 0;
        try { n = fs.readdirSync(this.userDir(uid)).length; } catch { n = 0; }
        if (n >= MAX_DRAFTS_PER_USER) throw new DraftError('Too many drafts. Delete one explicitly first; nothing is deleted automatically.', 'TOO_MANY');
      }
      fs.mkdirSync(d, { recursive: true });
      const versions = this.readVersions(d);
      const headRev = versions.length ? versions[0].rev : 0;
      if ((baseRevision ?? 0) !== headRev) throw new DraftError('The draft changed since you last loaded it.', 'CONFLICT', { currentRevision: headRev });
      const rev = headRev + 1;
      const savedAt = new Date().toISOString();
      const hash = sha(text);
      const file: VersionFile = { rev, savedAt, sha256: hash, content: text };
      const vfile = path.join(d, vname(rev));
      writeAtomic(vfile, JSON.stringify(file), () => this.hooks.at?.('version-tmp-written'));
      this.hooks.at?.('version-renamed');
      if (!this.loadVerified(d, rev)) {
        fs.rmSync(vfile, { force: true }); // our own just-written, failed copy: never a previous good one
        throw new DraftError('Write verification failed; the previous copy is untouched.', 'CORRUPT');
      }
      this.hooks.at?.('verified');
      const meta: VersionMeta = { rev, savedAt, sha256: hash, bytes: Buffer.byteLength(text) };
      const kept = [meta, ...versions].slice(0, KEEP_VERSIONS);
      const manifest: Manifest = { head: rev, versions: kept, updatedAt: savedAt };
      writeAtomic(path.join(d, 'manifest.json'), JSON.stringify(manifest), () => this.hooks.at?.('manifest-tmp-written'));
      this.hooks.at?.('manifest-renamed');
      // Prune older versions only after the new head is durable and named. Never the head.
      this.hooks.at?.('prune-started');
      for (const old of versions.slice(KEEP_VERSIONS - 1)) fs.rmSync(path.join(d, vname(old.rev)), { force: true });
      this.hooks.at?.('pruned');
      // Crash leftovers that are not drafts: stale temp files older than 1 hour.
      for (const n of fs.readdirSync(d)) {
        if (n.endsWith('.tmp')) { try { if (Date.now() - fs.statSync(path.join(d, n)).mtimeMs > 3_600_000) fs.rmSync(path.join(d, n), { force: true }); } catch { /* ignore */ } }
      }
      return { revision: rev, savedAt, versionsKept: kept.length };
    });
  }

  /** Snapshot read: reads the files as they are at call time and never takes the write lock, so a save cannot change what it returns. */
  get(uid: string, draftId: string): DraftRecord {
    const d = this.dir(uid, draftId);
    const versions = this.readVersions(d);
    if (!versions.length) throw new DraftError('Draft not found.', 'NOT_FOUND');
    const skipped: number[] = [];
    for (const [i, v] of versions.entries()) {
      const f = this.loadVerified(d, v.rev);
      if (f) return { draftId, revision: f.rev, savedAt: f.savedAt, content: JSON.parse(f.content), restoredFrom: i === 0 ? 'head' : 'older-version', skippedCorrupt: skipped };
      skipped.push(v.rev);
    }
    throw new DraftError('No intact version of this draft was found.', 'CORRUPT', { skipped });
  }

  list(uid: string): Array<{ draftId: string; revision: number; savedAt: string }> {
    const out: Array<{ draftId: string; revision: number; savedAt: string }> = [];
    let ids: string[] = [];
    try { ids = fs.readdirSync(this.userDir(uid)); } catch { return out; }
    for (const id of ids) {
      try { const r = this.get(uid, id); out.push({ draftId: id, revision: r.revision, savedAt: r.savedAt }); } catch { /* skip unreadable, never delete */ }
    }
    return out.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  }

  /** Explicit user deletion only. */
  async remove(uid: string, draftId: string): Promise<void> {
    const d = this.dir(uid, draftId);
    await this.withLock(`${uid}/${draftId}`, () => { fs.rmSync(d, { recursive: true, force: true }); });
  }
}
