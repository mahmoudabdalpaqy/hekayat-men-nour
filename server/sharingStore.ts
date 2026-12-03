import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './atomicFile.ts';

/**
 * Sharing workflow for stories (mandate 14). A story that was never shared is "private" and has no record here.
 * States: draft, pending_review, approved, published, rejected, withdrawn (plus private = no record).
 * What reviewers and readers see is a SNAPSHOT of title, text and references taken when the owner asks for review,
 * so editing the story later never changes what was reviewed. Only the owner's chosen story text is copied:
 * never the library, drafts, notes, files or account details.
 */
export type ShareState = 'draft' | 'pending_review' | 'approved' | 'published' | 'rejected' | 'withdrawn';
export const SHARE_STATES: ShareState[] = ['draft', 'pending_review', 'approved', 'published', 'rejected', 'withdrawn'];

export class ShareError extends Error {
  constructor(message: string, readonly status: 400 | 403 | 404 | 409, readonly code: string) { super(message); }
}

export type ShareKind = 'story' | 'book';
export const BOOK_LICENSES = ['public-domain', 'cc0', 'cc-by', 'cc-by-sa', 'cc-by-nc', 'publisher-open-access', 'permission-granted'] as const;
/**
 * A shelf entry is METADATA AND A LINK. The shelf never hosts or copies the book file or its text:
 * `text` on a book snapshot is only the owner's short description. Where to read or get the book is `readUrl` (https only).
 */
export interface BookMeta { author: string; publisher: string; year: number | null; language: string; category: string; source: string; license: (typeof BOOK_LICENSES)[number]; licenseNote: string; readUrl: string }
export interface Snapshot { title: string; text: string; references: Array<{ bookTitle: string; author: string; volume?: number }>; verification: string; capturedAt: string; book?: BookMeta }
export interface HistoryEntry { at: string; actorUid: string; actorRole: 'owner' | 'admin' | 'reviewer'; from: ShareState | 'private'; to: ShareState; reason: string }
export interface Report { id: string; byUid: string; reason: string; at: string; status: 'open' | 'dismissed' | 'upheld' }
export interface ShareRecord {
  id: string; storyId: string; ownerUid: string; state: ShareState;
  /** Absent on records made before the shelf existed: those are stories. */
  kind?: ShareKind;
  snapshot: Snapshot;
  /** Owner confirmed they have the right to share this text (set on every request for review). */
  ownerConfirmedRights: boolean;
  /** Reviewer checked copyright / permission before approving. */
  copyrightChecked: boolean;
  history: HistoryEntry[];
  reports: Report[];
  createdAt: string; updatedAt: string;
}
interface FileShape { version: 1; records: ShareRecord[] }

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const newId = () => crypto.randomBytes(8).toString('hex');
const now = () => new Date().toISOString();
const text = (v: unknown, max: number, what: string, required = false): string => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (required && !s) throw new ShareError(`${what} is required.`, 400, 'BAD_INPUT');
  if (s.length > max) throw new ShareError(`${what} is longer than ${max} characters.`, 400, 'BAD_INPUT');
  return s;
};
export const MAX_TEXT = 60_000;
export const MAX_DESCRIPTION = 2_000;

/** Validates what the owner typed about a book. Throws ShareError. A licence is required: no licence, no shelf. */
export function cleanBookMeta(raw: unknown): BookMeta {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const license = b.license;
  if (typeof license !== 'string' || !(BOOK_LICENSES as readonly string[]).includes(license)) throw new ShareError('A valid licence is required.', 400, 'LICENSE_REQUIRED');
  let year: number | null = null;
  if (b.year !== undefined && b.year !== null && b.year !== '') { year = Number(b.year); if (!Number.isInteger(year) || year < 0 || year > 2100) throw new ShareError('Year is not valid.', 400, 'BAD_INPUT'); }
  let readUrl = text(b.readUrl, 500, 'read link');
  if (readUrl) {
    let u: URL;
    try { u = new URL(readUrl); } catch { throw new ShareError('The read link is not a valid URL.', 400, 'BAD_URL'); }
    if (u.protocol !== 'https:' || u.username || u.password) throw new ShareError('The read link must be an https address without credentials.', 400, 'BAD_URL');
    const h = u.hostname.toLowerCase();
    if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || /^[\d.]+$/.test(h) || h.includes(':') || !h.includes('.')) throw new ShareError('The read link must point to a public website name.', 400, 'BAD_URL');
    readUrl = u.toString();
  }
  return {
    author: text(b.author, 300, 'author', true), publisher: text(b.publisher, 300, 'publisher'), year,
    language: text(b.language, 30, 'language', true), category: text(b.category, 100, 'category'),
    source: text(b.source, 300, 'source', true), license: license as BookMeta['license'], licenseNote: text(b.licenseNote, 500, 'licence note'), readUrl,
  };
}
export const MAX_ACTIVE_PER_OWNER = 200;

export class SharingStore {
  private lock: Promise<unknown> = Promise.resolve();
  constructor(private readonly root: string) {}
  private file() { return path.join(this.root, 'sharing', 'state.json'); }

  private read(): FileShape {
    let raw: string;
    try { raw = fs.readFileSync(this.file(), 'utf8'); } catch { return { version: 1, records: [] }; }
    try { const j = JSON.parse(raw) as FileShape; return { version: 1, records: Array.isArray(j.records) ? j.records : [] }; }
    catch { try { fs.renameSync(this.file(), `${this.file()}.corrupt-${Date.now()}`); } catch { /* ignore */ } return { version: 1, records: [] }; }
  }
  private async mutate<T>(fn: (d: FileShape) => T): Promise<T> {
    const run = this.lock.then(() => { const d = this.read(); const out = fn(d); writeFileAtomic(this.file(), JSON.stringify(d)); return out; });
    this.lock = run.catch(() => undefined);
    return run;
  }
  private find(d: FileShape, id: string): ShareRecord {
    if (!ID_RE.test(id)) throw new ShareError('Share id is not valid.', 400, 'BAD_INPUT');
    const r = d.records.find((x) => x.id === id);
    if (!r) throw new ShareError('Share not found.', 404, 'NOT_FOUND');
    return r;
  }
  private move(r: ShareRecord, to: ShareState, actorUid: string, actorRole: HistoryEntry['actorRole'], reason: string) {
    r.history.push({ at: now(), actorUid, actorRole, from: r.state, to, reason });
    r.state = to; r.updatedAt = now();
  }

  // ---- reads ----
  listForOwner(uid: string): ShareRecord[] { return this.read().records.filter((r) => r.ownerUid === uid); }
  getForOwner(uid: string, id: string): ShareRecord { const r = this.find(this.read(), id); if (r.ownerUid !== uid) throw new ShareError('Share not found.', 404, 'NOT_FOUND'); return r; }
  listForReview(state?: ShareState): ShareRecord[] { return this.read().records.filter((r) => !state || r.state === state); }
  /** What other users may see: published items only, no owner identity. */
  listPublished() { return this.read().records.filter((r) => r.state === 'published' && (r.kind ?? 'story') === 'story').map((r) => ({ id: r.id, title: r.snapshot.title, text: r.snapshot.text, references: r.snapshot.references, verification: r.snapshot.verification, publishedAt: r.history[r.history.length - 1].at })); }
  /** The public shelf: published books only. Metadata and a link; never the owner's identity, file or private library. */
  listPublishedBooks() { return this.read().records.filter((r) => r.state === 'published' && r.kind === 'book').map((r) => ({ id: r.id, title: r.snapshot.title, description: r.snapshot.text, ...r.snapshot.book!, publishedAt: r.history[r.history.length - 1].at })); }
  getPublished(id: string) { return this.listPublished().find((x) => x.id === id) ?? null; }
  openReports(): Array<{ shareId: string; title: string; report: Report }> {
    return this.read().records.flatMap((r) => r.reports.filter((p) => p.status === 'open').map((p) => ({ shareId: r.id, title: r.snapshot.title, report: p })));
  }

  // ---- owner actions ----
  /** Start (or restart after rejection or withdrawal) a share for one of the owner's stories. Takes the snapshot. */
  async create(ownerUid: string, storyId: string, snap: Omit<Snapshot, 'capturedAt'>, kind: ShareKind = 'story'): Promise<ShareRecord> {
    if (!ID_RE.test(storyId)) throw new ShareError('Item id is not valid.', 400, 'BAD_INPUT');
    const title = text(snap.title, 300, 'title', true); const body = kind === 'book' ? text(snap.text, MAX_DESCRIPTION, 'description') : text(snap.text, MAX_TEXT, 'story text', true);
    const book = kind === 'book' ? cleanBookMeta(snap.book) : undefined;
    return this.mutate((d) => {
      const open = d.records.find((r) => r.ownerUid === ownerUid && r.storyId === storyId && (r.kind ?? 'story') === kind && r.state !== 'rejected' && r.state !== 'withdrawn');
      if (open) throw new ShareError('This story already has an active share.', 409, 'ALREADY_ACTIVE');
      if (d.records.filter((r) => r.ownerUid === ownerUid && r.state !== 'withdrawn' && r.state !== 'rejected').length >= MAX_ACTIVE_PER_OWNER) throw new ShareError('Too many active shares.', 409, 'LIMIT');
      const t = now();
      const r: ShareRecord = { id: newId(), storyId, ownerUid, state: 'draft', ...(kind === 'book' ? { kind } : {}), snapshot: { title, text: body, references: snap.references.slice(0, 50), verification: snap.verification, capturedAt: t, ...(book ? { book } : {}) }, ownerConfirmedRights: false, copyrightChecked: false, history: [{ at: t, actorUid: ownerUid, actorRole: 'owner', from: 'private', to: 'draft', reason: 'created' }], reports: [], createdAt: t, updatedAt: t };
      d.records.push(r); return r;
    });
  }
  /** Owner asks for review. Needs the owner's explicit consent and rights confirmation, and a fresh snapshot of the story. */
  async requestReview(ownerUid: string, id: string, o: { consent: unknown; ownsRights: unknown }, fresh: Omit<Snapshot, 'capturedAt'>): Promise<ShareRecord> {
    if (o.consent !== true) throw new ShareError('The owner must agree to share this story.', 400, 'CONSENT_REQUIRED');
    if (o.ownsRights !== true) throw new ShareError('The owner must confirm they have the right to share this text.', 400, 'RIGHTS_REQUIRED');
    return this.mutate((d) => {
      const r = this.find(d, id); if (r.ownerUid !== ownerUid) throw new ShareError('Share not found.', 404, 'NOT_FOUND');
      if (r.state !== 'draft') throw new ShareError(`Cannot request review from state "${r.state}".`, 409, 'BAD_STATE');
      const isBook = (r.kind ?? 'story') === 'book';
      r.snapshot = { ...fresh, title: text(fresh.title, 300, 'title', true), text: isBook ? text(fresh.text, MAX_DESCRIPTION, 'description') : text(fresh.text, MAX_TEXT, 'story text', true), references: fresh.references.slice(0, 50), capturedAt: now(), ...(isBook ? { book: cleanBookMeta(fresh.book) } : {}) };
      r.ownerConfirmedRights = true; r.copyrightChecked = false;
      this.move(r, 'pending_review', ownerUid, 'owner', 'owner requested review'); return r;
    });
  }
  /** After approval the owner decides again whether to go public. */
  async publish(ownerUid: string, id: string, consent: unknown): Promise<ShareRecord> {
    if (consent !== true) throw new ShareError('The owner must agree to publish.', 400, 'CONSENT_REQUIRED');
    return this.mutate((d) => {
      const r = this.find(d, id); if (r.ownerUid !== ownerUid) throw new ShareError('Share not found.', 404, 'NOT_FOUND');
      if (r.state !== 'approved') throw new ShareError(`Only an approved share can be published (now "${r.state}").`, 409, 'BAD_STATE');
      this.move(r, 'published', ownerUid, 'owner', 'owner published'); return r;
    });
  }
  /** The owner can take any live share back at any time. The snapshot is kept for the reviewers' record until the account is deleted. */
  async withdraw(ownerUid: string, id: string, reason: unknown): Promise<ShareRecord> {
    return this.mutate((d) => {
      const r = this.find(d, id); if (r.ownerUid !== ownerUid) throw new ShareError('Share not found.', 404, 'NOT_FOUND');
      if (r.state === 'withdrawn' || r.state === 'rejected') throw new ShareError(`Already "${r.state}".`, 409, 'BAD_STATE');
      this.move(r, 'withdrawn', ownerUid, 'owner', text(reason, 500, 'reason') || 'owner withdrew'); return r;
    });
  }

  // ---- reviewer actions ----
  async decide(actorUid: string, actorRole: 'admin' | 'reviewer', id: string, o: { decision: unknown; reason: unknown; copyrightChecked: unknown }): Promise<ShareRecord> {
    const decision = o.decision;
    if (decision !== 'approve' && decision !== 'reject' && decision !== 'request_correction') throw new ShareError('Decision must be approve, reject or request_correction.', 400, 'BAD_INPUT');
    const reason = text(o.reason, 1000, 'reason', decision !== 'approve');
    return this.mutate((d) => {
      const r = this.find(d, id);
      if (r.state !== 'pending_review') throw new ShareError(`Only a share waiting for review can be decided (now "${r.state}").`, 409, 'BAD_STATE');
      if (decision === 'approve') {
        if (o.copyrightChecked !== true) throw new ShareError('Confirm the copyright and permission check before approving.', 400, 'COPYRIGHT_CHECK_REQUIRED');
        r.copyrightChecked = true; this.move(r, 'approved', actorUid, actorRole, reason || 'approved');
      } else if (decision === 'reject') this.move(r, 'rejected', actorUid, actorRole, reason);
      else { r.ownerConfirmedRights = false; this.move(r, 'draft', actorUid, actorRole, `correction requested: ${reason}`); }
      return r;
    });
  }
  /** Take a published share down (after a report, or for any reason the admin records). The owner can see why. */
  async takedown(actorUid: string, actorRole: 'admin' | 'reviewer', id: string, reason: unknown): Promise<ShareRecord> {
    const why = text(reason, 1000, 'reason', true);
    return this.mutate((d) => {
      const r = this.find(d, id);
      if (r.state !== 'published' && r.state !== 'approved') throw new ShareError(`Only an approved or published share can be taken down (now "${r.state}").`, 409, 'BAD_STATE');
      this.move(r, 'withdrawn', actorUid, actorRole, `taken down by reviewer: ${why}`);
      for (const p of r.reports) if (p.status === 'open') p.status = 'upheld';
      return r;
    });
  }

  // ---- reports ----
  async report(byUid: string, id: string, reason: unknown): Promise<{ id: string }> {
    const why = text(reason, 1000, 'reason', true);
    return this.mutate((d) => {
      const r = this.find(d, id);
      if (r.state !== 'published') throw new ShareError('Share not found.', 404, 'NOT_FOUND');
      if (r.ownerUid === byUid) throw new ShareError('You cannot report your own share.', 400, 'BAD_INPUT');
      if (r.reports.some((p) => p.byUid === byUid && p.status === 'open')) throw new ShareError('You already have an open report on this share.', 409, 'ALREADY_REPORTED');
      if (r.reports.length >= 200) throw new ShareError('Too many reports.', 409, 'LIMIT');
      const p: Report = { id: newId(), byUid, reason: why, at: now(), status: 'open' }; r.reports.push(p); return { id: p.id };
    });
  }
  async dismissReport(id: string, reportId: string): Promise<void> {
    await this.mutate((d) => { const r = this.find(d, id); const p = r.reports.find((x) => x.id === reportId); if (!p) throw new ShareError('Report not found.', 404, 'NOT_FOUND'); if (p.status !== 'open') throw new ShareError('Report already closed.', 409, 'BAD_STATE'); p.status = 'dismissed'; });
  }

  // ---- account deletion ----
  /** Removes every share (and the snapshots) belonging to this owner, and reports they filed. Returns how many shares were removed. */
  async removeOwner(uid: string): Promise<number> {
    return this.mutate((d) => {
      const before = d.records.length;
      d.records = d.records.filter((r) => r.ownerUid !== uid);
      for (const r of d.records) r.reports = r.reports.filter((p) => p.byUid !== uid);
      return before - d.records.length;
    });
  }
}
