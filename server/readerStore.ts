import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './atomicFile.ts';

/** Per-user reading data: last position, bookmarks, notes, folders. One small JSON file per user, written atomically. */
export const LIMITS = { sections: 300, sectionTitle: 200, bookmarks: 500, notes: 2000, folders: 100, noteText: 4000, quote: 1000, label: 200, folderName: 80 };
const UID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export class ReaderError extends Error {
  constructor(message: string, readonly code: 'BAD_INPUT' | 'LIMIT' | 'NOT_FOUND') { super(message); }
}

export interface Progress { page: number; at: string }
export interface Bookmark { id: string; bookId: string; page: number; label: string; at: string }
export interface Note { id: string; bookId: string; page: number; quote: string; text: string; at: string; updatedAt: string }
export interface Folder { id: string; name: string }
export interface CustomSection { title: string; page: number }
export interface ReaderState {
  version: 1;
  progress: Record<string, Progress>;
  bookmarks: Bookmark[];
  notes: Note[];
  folders: Folder[];
  bookFolders: Record<string, string>;
  /** The user's own corrected chapter index for a book. When present it replaces the detected one for this user only. */
  customSections?: Record<string, CustomSection[]>;
}

const empty = (): ReaderState => ({ version: 1, progress: {}, bookmarks: [], notes: [], folders: [], bookFolders: {} });
const newId = () => crypto.randomBytes(8).toString('hex');
const clip = (v: unknown, max: number, what: string, required = false): string => {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string') throw new ReaderError(`${what} must be text.`, 'BAD_INPUT');
  const s = v.trim();
  if (required && !s) throw new ReaderError(`${what} is required.`, 'BAD_INPUT');
  if (s.length > max) throw new ReaderError(`${what} is longer than ${max} characters.`, 'BAD_INPUT');
  return s;
};
const pageOf = (v: unknown): number => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 100000) throw new ReaderError('page must be a whole number from 1.', 'BAD_INPUT');
  return n;
};
const safeId = (v: unknown, what: string): string => {
  if (typeof v !== 'string' || !ID_RE.test(v)) throw new ReaderError(`${what} is not valid.`, 'BAD_INPUT');
  return v;
};

export class ReaderStore {
  private readonly locks = new Map<string, Promise<unknown>>();
  constructor(private readonly root: string) {}

  private file(uid: string): string {
    if (!UID_RE.test(uid)) throw new ReaderError('Invalid user id.', 'BAD_INPUT');
    return path.join(this.root, 'tenants', uid, 'reader', 'state.json');
  }

  get(uid: string): ReaderState {
    const f = this.file(uid);
    let raw: string;
    try { raw = fs.readFileSync(f, 'utf8'); } catch { return empty(); }
    try {
      const j = JSON.parse(raw) as Partial<ReaderState>;
      return { ...empty(), ...j, version: 1 };
    } catch {
      // A torn or hand-edited file must not lose the user's data silently: keep it aside and start clean.
      try { fs.renameSync(f, `${f}.corrupt-${Date.now()}`); } catch { /* ignore */ }
      return empty();
    }
  }

  private async mutate<T>(uid: string, fn: (s: ReaderState) => T): Promise<T> {
    const key = uid;
    const prev = this.locks.get(key) ?? Promise.resolve();
    const run = prev.then(() => {
      const s = this.get(uid);
      const out = fn(s);
      writeFileAtomic(this.file(uid), JSON.stringify(s));
      return out;
    });
    const tail = run.catch(() => undefined);
    this.locks.set(key, tail);
    try { return await run; } finally { if (this.locks.get(key) === tail) this.locks.delete(key); }
  }

  setProgress(uid: string, bookId: string, page: unknown) {
    const p = pageOf(page); safeId(bookId, 'bookId');
    return this.mutate(uid, (s) => { s.progress[bookId] = { page: p, at: new Date().toISOString() }; return s.progress[bookId]; });
  }

  addBookmark(uid: string, bookId: string, page: unknown, label: unknown) {
    const p = pageOf(page); safeId(bookId, 'bookId'); const l = clip(label, LIMITS.label, 'label');
    return this.mutate(uid, (s) => {
      const dup = s.bookmarks.find((b) => b.bookId === bookId && b.page === p);
      if (dup) { if (l) dup.label = l; return dup; } // one bookmark per page: pressing again does not duplicate
      if (s.bookmarks.length >= LIMITS.bookmarks) throw new ReaderError(`At most ${LIMITS.bookmarks} bookmarks.`, 'LIMIT');
      const b: Bookmark = { id: newId(), bookId, page: p, label: l, at: new Date().toISOString() };
      s.bookmarks.push(b); return b;
    });
  }
  removeBookmark(uid: string, id: string) {
    safeId(id, 'id');
    return this.mutate(uid, (s) => { const n = s.bookmarks.length; s.bookmarks = s.bookmarks.filter((b) => b.id !== id); if (s.bookmarks.length === n) throw new ReaderError('Bookmark not found.', 'NOT_FOUND'); });
  }

  addNote(uid: string, bookId: string, page: unknown, quote: unknown, text: unknown) {
    const p = pageOf(page); safeId(bookId, 'bookId'); const q = clip(quote, LIMITS.quote, 'quote'); const t = clip(text, LIMITS.noteText, 'note', true);
    return this.mutate(uid, (s) => {
      if (s.notes.length >= LIMITS.notes) throw new ReaderError(`At most ${LIMITS.notes} notes.`, 'LIMIT');
      const now = new Date().toISOString();
      const n: Note = { id: newId(), bookId, page: p, quote: q, text: t, at: now, updatedAt: now };
      s.notes.push(n); return n;
    });
  }
  editNote(uid: string, id: string, text: unknown) {
    safeId(id, 'id'); const t = clip(text, LIMITS.noteText, 'note', true);
    return this.mutate(uid, (s) => { const n = s.notes.find((x) => x.id === id); if (!n) throw new ReaderError('Note not found.', 'NOT_FOUND'); n.text = t; n.updatedAt = new Date().toISOString(); return n; });
  }
  removeNote(uid: string, id: string) {
    safeId(id, 'id');
    return this.mutate(uid, (s) => { const n = s.notes.length; s.notes = s.notes.filter((x) => x.id !== id); if (s.notes.length === n) throw new ReaderError('Note not found.', 'NOT_FOUND'); });
  }

  /** Mandate 9.2: the reader can correct the chapter index by hand. Titles and pages are checked, sorted by page. */
  setCustomSections(uid: string, bookId: string, sections: unknown, totalPages?: number) {
    safeId(bookId, 'bookId');
    if (!Array.isArray(sections)) throw new ReaderError('sections must be a list.', 'BAD_INPUT');
    if (sections.length > LIMITS.sections) throw new ReaderError(`At most ${LIMITS.sections} index entries.`, 'LIMIT');
    const clean: CustomSection[] = sections.map((x: unknown) => {
      const o = (x ?? {}) as { title?: unknown; page?: unknown };
      const title = clip(o.title, LIMITS.sectionTitle, 'title', true);
      const page = pageOf(o.page);
      if (totalPages && page > totalPages) throw new ReaderError(`page ${page} is beyond the last page (${totalPages}).`, 'BAD_INPUT');
      return { title, page };
    }).sort((a, b) => a.page - b.page);
    return this.mutate(uid, (s) => {
      s.customSections = { ...(s.customSections ?? {}), [bookId]: clean };
      return clean;
    });
  }
  /** Back to the automatically detected index. */
  clearCustomSections(uid: string, bookId: string) {
    safeId(bookId, 'bookId');
    return this.mutate(uid, (s) => { if (s.customSections) delete s.customSections[bookId]; });
  }

  addFolder(uid: string, name: unknown) {
    const nm = clip(name, LIMITS.folderName, 'folder name', true);
    return this.mutate(uid, (s) => {
      if (s.folders.length >= LIMITS.folders) throw new ReaderError(`At most ${LIMITS.folders} folders.`, 'LIMIT');
      if (s.folders.some((f) => f.name === nm)) throw new ReaderError('A folder with this name already exists.', 'BAD_INPUT');
      const f: Folder = { id: newId(), name: nm }; s.folders.push(f); return f;
    });
  }
  /** Removing a folder never removes books: they go back to "no folder". */
  removeFolder(uid: string, id: string) {
    safeId(id, 'id');
    return this.mutate(uid, (s) => {
      const n = s.folders.length; s.folders = s.folders.filter((f) => f.id !== id);
      if (s.folders.length === n) throw new ReaderError('Folder not found.', 'NOT_FOUND');
      for (const [b, f] of Object.entries(s.bookFolders)) if (f === id) delete s.bookFolders[b];
    });
  }
  setBookFolder(uid: string, bookId: string, folderId: unknown) {
    safeId(bookId, 'bookId');
    return this.mutate(uid, (s) => {
      if (folderId === null || folderId === '') { delete s.bookFolders[bookId]; return; }
      const fid = safeId(folderId, 'folderId');
      if (!s.folders.some((f) => f.id === fid)) throw new ReaderError('Folder not found.', 'NOT_FOUND');
      s.bookFolders[bookId] = fid;
    });
  }
}
