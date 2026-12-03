/**
 * Browser side of drafts (V6.3). See docs/DRAFTS_POLICY.md.
 * Local copy: IndexedDB `hekayat-drafts`. One transaction adds the version and moves the head together, so a stop at any
 * point leaves the old head or the new one, never half. Server copy: PUT/GET /api/drafts/:id with a revision number.
 * Nothing in this file deletes a draft. Only versions older than the last LOCAL_KEEP are pruned, inside the same
 * transaction that already holds the new head.
 */
export const LOCAL_KEEP = 5;
const DB_NAME = 'hekayat-drafts';

export interface DraftApi {
  put(id: string, content: unknown, baseRevision: number | null): Promise<{ status: 'ok'; revision: number; savedAt: string } | { status: 'conflict'; currentRevision: number; current: { content: unknown; savedAt: string } }>;
  get(id: string): Promise<{ revision: number; savedAt: string; content: unknown } | null>;
}

/** The other side's text after a conflict. Pinned: it is NOT in the 5-version ring, so autosave can never push it out. Only an explicit user action removes it. */
export interface ConflictCopy { id: string; savedAt: string; foundAt: string; text: string; sha256: string }
export interface DraftHead { conflicts?: ConflictCopy[]; key: string; head: number; serverRevision: number | null; syncedLocalRev: number; updatedAt: string; lastServerSavedAt: string | null; conflictNote: string | null }
export interface DraftVersion { key: string; rev: number; savedAt: string; sha256: string; text: string; origin: 'local' | 'server' | 'server-conflict' }

export type SaveState =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'local-only'; localSavedAt: string; reason: 'offline' | 'server-error' | 'pending' }
  | { kind: 'server-saved'; localSavedAt: string; serverSavedAt: string }
  | { kind: 'conflict-kept-both'; localSavedAt: string; otherCopies: number }
  | { kind: 'failed'; lastGoodAt: string | null; message: string };

export interface ClientHooks {
  /** Test hook inside the local save transaction. Throwing aborts the transaction (a crash before commit). */
  at?: (stage: 'start' | 'version-put' | 'head-put' | 'prune') => void;
}

const sha256Hex = async (text: string): Promise<string> => {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
};

const req = <T,>(r: IDBRequest<T>): Promise<T> => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const done = (tx: IDBTransaction): Promise<void> => new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error ?? new Error('Transaction aborted')); });

export function openDraftDb(factory: IDBFactory = indexedDB, name = DB_NAME): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = factory.open(name, 1);
    r.onupgradeneeded = () => {
      const db = r.result;
      db.createObjectStore('heads', { keyPath: 'key' });
      db.createObjectStore('versions', { keyPath: ['key', 'rev'] });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

export class DraftClient {
  constructor(private readonly db: IDBDatabase, private readonly hooks: ClientHooks = {}, private readonly now: () => string = () => new Date().toISOString()) {}

  /** Atomic local save. Resolves only after the transaction committed. */
  /**
   * `expectRev`: the head this caller last saw. If another tab saved a different user edit since then, that copy is pinned
   * as a conflict in the same transaction (returned as foreignPinned), so two tabs never silently overwrite each other.
   */
  async saveLocal(key: string, content: unknown, origin: DraftVersion['origin'] = 'local', expectRev?: number): Promise<{ rev: number; savedAt: string; foreignPinned?: boolean }> {
    const text = JSON.stringify(content);
    const hash = await sha256Hex(text);
    const savedAt = this.now();
    const tx = this.db.transaction(['heads', 'versions'], 'readwrite');
    const finished = done(tx);
    finished.catch(() => undefined);
    const heads = tx.objectStore('heads');
    const versions = tx.objectStore('versions');
    let rev = 0;
    let foreignPinned = false;
    try {
      this.hooks.at?.('start');
      const cur = (await req(heads.get(key))) as DraftHead | undefined;
      rev = (cur?.head ?? 0) + 1;
      await req(versions.put({ key, rev, savedAt, sha256: hash, text, origin } satisfies DraftVersion));
      this.hooks.at?.('version-put');
      let conflicts = cur?.conflicts;
      if (cur && expectRev !== undefined && cur.head !== expectRev) {
        const foreign = (await req(versions.get([key, cur.head]))) as DraftVersion | undefined;
        if (foreign && foreign.origin === 'local' && foreign.sha256 !== hash && !(conflicts ?? []).some((c) => c.sha256 === foreign.sha256)) {
          conflicts = [...(conflicts ?? []), { id: `${Date.now()}-${foreign.sha256.slice(0, 8)}`, savedAt: foreign.savedAt, foundAt: savedAt, text: foreign.text, sha256: foreign.sha256 }];
          foreignPinned = true;
        }
      }
      const next: DraftHead = { key, head: rev, serverRevision: cur?.serverRevision ?? null, syncedLocalRev: cur?.syncedLocalRev ?? 0, updatedAt: savedAt, lastServerSavedAt: cur?.lastServerSavedAt ?? null, conflictNote: cur?.conflictNote ?? null, conflicts };
      await req(heads.put(next));
      this.hooks.at?.('head-put');
      // prune only versions older than the last LOCAL_KEEP, in the same transaction that already holds the new head
      this.hooks.at?.('prune');
      const old = rev - LOCAL_KEEP;
      for (let r = old; r >= 1 && r > old - 50; r--) versions.delete([key, r]);
    } catch (e) {
      try { tx.abort(); } catch { /* already finished */ }
      await finished.catch(() => undefined);
      throw e;
    }
    await finished;
    return { rev, savedAt, foreignPinned };
  }

  async getHead(key: string): Promise<DraftHead | undefined> {
    return (await req(this.db.transaction('heads').objectStore('heads').get(key))) as DraftHead | undefined;
  }

  async listVersions(key: string): Promise<DraftVersion[]> {
    const all = (await req(this.db.transaction('versions').objectStore('versions').getAll())) as DraftVersion[];
    return all.filter((v) => v.key === key).sort((a, b) => b.rev - a.rev);
  }

  /** Newest version that verifies (checksum). Reports which time it restored from and what it skipped. */
  async restoreLocal(key: string): Promise<{ content: unknown; savedAt: string; rev: number; skippedCorrupt: number[]; origin: DraftVersion['origin'] } | null> {
    const skipped: number[] = [];
    for (const v of await this.listVersions(key)) {
      if ((await sha256Hex(v.text)) === v.sha256) return { content: JSON.parse(v.text), savedAt: v.savedAt, rev: v.rev, skippedCorrupt: skipped, origin: v.origin };
      skipped.push(v.rev);
    }
    return null;
  }

  /**
   * Send the newest local copy to the server. Never throws for network trouble: it reports the state instead.
   * 409: the other copy is kept as a local version, then ours is re-sent on top of it, so both stay in the history.
   */
  private syncChain = new Map<string, Promise<unknown>>();
  /** One sync per draft at a time. Found in a real browser: the online event and the autosave timer synced together and the second one saw the first one's own write as a conflict. */
  sync(key: string, api: DraftApi, online?: () => boolean): Promise<SaveState> {
    const prev = this.syncChain.get(key) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(async () => {
      const st = await this.syncOnce(key, api, online);
      const n = (await this.getHead(key))?.conflicts?.length ?? 0;
      // an unresolved other copy keeps the warning on screen until the user decides, whatever the sync result
      return st.kind === 'server-saved' && n > 0 ? ({ kind: 'conflict-kept-both', localSavedAt: st.localSavedAt, otherCopies: n } as SaveState) : st;
    });
    this.syncChain.set(key, next);
    return next;
  }

  private async syncOnce(key: string, api: DraftApi, online: () => boolean = () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false)): Promise<SaveState> {
    const head = await this.getHead(key);
    if (!head) return { kind: 'idle' };
    const savedAt = head.updatedAt;
    if (head.syncedLocalRev === head.head && head.serverRevision !== null) return { kind: 'server-saved', localSavedAt: savedAt, serverSavedAt: head.lastServerSavedAt ?? savedAt };
    if (!online()) return { kind: 'local-only', localSavedAt: savedAt, reason: 'offline' };
    const restored = await this.restoreLocal(key);
    if (!restored) return { kind: 'failed', lastGoodAt: null, message: 'no intact local copy' };
    let sentRev = restored.rev;
    try {
      let r = await api.put(key, restored.content, head.serverRevision);
      let conflict = false;
      // Same text on both sides is not a conflict: just adopt the server's revision.
      if (r.status === 'conflict' && JSON.stringify(r.current.content) === JSON.stringify(restored.content)) {
        r = { status: 'ok', revision: r.currentRevision, savedAt: r.current.savedAt };
      }
      if (r.status === 'conflict') {
        conflict = true;
        // Their copy is kept as a local version (recoverable from the history), then OUR text becomes the head again and
        // is sent on top of theirs. The server keeps theirs as the previous version. Neither text is lost.
        await this.pinConflict(key, r.current.content, r.current.savedAt);
        await this.saveLocal(key, r.current.content, 'server-conflict');
        sentRev = (await this.saveLocal(key, restored.content, 'local')).rev;
        r = await api.put(key, restored.content, r.currentRevision);
        if (r.status === 'conflict') return { kind: 'local-only', localSavedAt: savedAt, reason: 'server-error' };
      }
      const fresh = (await this.getHead(key))!;
      const tx = this.db.transaction('heads', 'readwrite');
      tx.objectStore('heads').put({ ...fresh, serverRevision: r.revision, lastServerSavedAt: r.savedAt, syncedLocalRev: sentRev === fresh.head ? sentRev : fresh.syncedLocalRev, conflictNote: conflict ? r.savedAt : fresh.conflictNote } satisfies DraftHead);
      await done(tx);
      const after = (await this.getHead(key))!;
      if (after.syncedLocalRev !== after.head) return { kind: 'local-only', localSavedAt: after.updatedAt, reason: 'pending' };
      return conflict ? { kind: 'conflict-kept-both', localSavedAt: savedAt, otherCopies: after.conflicts?.length ?? 1 } : { kind: 'server-saved', localSavedAt: savedAt, serverSavedAt: r.savedAt };
    } catch {
      return { kind: 'local-only', localSavedAt: savedAt, reason: online() ? 'server-error' : 'offline' };
    }
  }

  private async editConflicts(key: string, fn: (list: ConflictCopy[]) => ConflictCopy[]): Promise<void> {
    const tx = this.db.transaction('heads', 'readwrite');
    const st = tx.objectStore('heads');
    const cur = (await req(st.get(key))) as DraftHead | undefined;
    if (cur) await req(st.put({ ...cur, conflicts: fn(cur.conflicts ?? []) }));
    await done(tx);
  }
  async pinConflict(key: string, content: unknown, savedAt: string): Promise<void> {
    const text = JSON.stringify(content);
    const sha = await sha256Hex(text);
    await this.editConflicts(key, (l) => (l.some((c) => c.sha256 === sha) ? l : [...l, { id: `${Date.now()}-${sha.slice(0, 8)}`, savedAt, foundAt: this.now(), text, sha256: sha }]));
  }
  async getConflicts(key: string): Promise<{ id: string; savedAt: string; content: unknown }[]> {
    const l = (await this.getHead(key))?.conflicts ?? [];
    const out: { id: string; savedAt: string; content: unknown }[] = [];
    for (const c of l) if ((await sha256Hex(c.text)) === c.sha256) out.push({ id: c.id, savedAt: c.savedAt, content: JSON.parse(c.text) });
    return out;
  }
  /** Swap: the other copy becomes the current draft, and the current draft is pinned in its place. Nothing is lost either way. */
  async adoptConflict(key: string, id: string): Promise<unknown | null> {
    const c = (await this.getHead(key))?.conflicts?.find((x) => x.id === id);
    if (!c) return null;
    const mine = await this.restoreLocal(key);
    if (mine) await this.pinConflict(key, mine.content, mine.savedAt);
    await this.editConflicts(key, (l) => l.filter((x) => x.id !== id));
    await this.saveLocal(key, JSON.parse(c.text), 'local');
    return JSON.parse(c.text);
  }
  /** Explicit user decision only: delete the other copy. */
  async discardConflict(key: string, id: string): Promise<void> {
    await this.editConflicts(key, (l) => l.filter((x) => x.id !== id));
  }

  /** Browser data was cleared: bring the server copy back into IndexedDB as a new local version. */
  async restoreFromServer(key: string, api: DraftApi): Promise<{ content: unknown; savedAt: string; revision: number } | null> {
    const s = await api.get(key);
    if (!s) return null;
    await this.saveLocal(key, s.content, 'server');
    const h = (await this.getHead(key))!;
    const tx = this.db.transaction('heads', 'readwrite');
    tx.objectStore('heads').put({ ...h, serverRevision: s.revision, lastServerSavedAt: s.savedAt, syncedLocalRev: h.head } satisfies DraftHead);
    await done(tx);
    return { content: s.content, savedAt: s.savedAt, revision: s.revision };
  }
}

/** Arabic status text. It says "على الخادم" only for kind 'server-saved'. */
export function draftStatusText(state: SaveState, locale = 'ar-EG'): { text: string; tone: 'info' | 'ok' | 'warn' | 'error' } {
  const t = (iso: string) => new Date(iso).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
  switch (state.kind) {
    case 'idle': return { text: '', tone: 'info' };
    case 'saving': return { text: 'جاري الحفظ…', tone: 'info' };
    case 'server-saved': return { text: `تم الحفظ على الجهاز وعلى الخادم · ${t(state.serverSavedAt)}`, tone: 'ok' };
    case 'local-only': return {
      text: state.reason === 'offline'
        ? `محفوظ على هذا الجهاز فقط · ${t(state.localSavedAt)} · لا يوجد اتصال، لم يُحفظ على الخادم بعد وسيُرسل عند عودة الاتصال`
        : `محفوظ على هذا الجهاز فقط · ${t(state.localSavedAt)} · لم يُحفظ على الخادم بعد، سنحاول مرة أخرى`,
      tone: 'warn',
    };
    case 'conflict-kept-both': return { text: `وُجدت نسخة أخرى مختلفة من هذه المسودة (${state.otherCopies}) ولم تُفقد. نسختك الحالية محفوظة · ${t(state.localSavedAt)} · اعرض النسخة الأخرى أدناه واختر.`, tone: 'warn' };
    case 'failed': return { text: state.lastGoodAt ? `تعذّر الحفظ. آخر نسخة سليمة محفوظة ${t(state.lastGoodAt)}` : 'تعذّر الحفظ ولا توجد نسخة سابقة. لا تغلق الصفحة وانسخ نصك', tone: 'error' };
  }
}
