import { useEffect, useRef, useState } from 'react';
import { authFetch } from '../lib/apiClient';
import { makeHttpDraftApi, draftKey } from '../lib/draftHttpApi';
import { DraftClient, draftStatusText, openDraftDb, type DraftApi, type SaveState } from '../lib/draftClient';

const SAVE_DELAY_MS = 500; // at most this much typing can be lost if the browser is killed in the instant after a keystroke

const api: DraftApi = makeHttpDraftApi(authFetch);

/**
 * Autosave + restore for one draft. `value` is the user's work; `apply` puts a restored draft back into the screen.
 * The draft key includes the account id so two people on one device never see each other's drafts.
 * Nothing here deletes a draft (see docs/DRAFTS_POLICY.md).
 */
export function useDraft<T>(opts: { uid: string | undefined; id: string; value: T; apply: (restored: T) => void; enabled?: boolean; isPristine: (v: T) => boolean }) {
  const { uid, id, value, apply, enabled = true, isPristine } = opts;
  const [state, setState] = useState<SaveState>({ kind: 'idle' });
  const [notice, setNotice] = useState<string | null>(null);
  const [history, setHistory] = useState<{ rev: number; savedAt: string; content: unknown; origin: string }[]>([]);
  const [conflicts, setConflicts] = useState<{ id: string; savedAt: string; content: unknown }[]>([]);
  const clientRef = useRef<DraftClient | null>(null);
  const keyRef = useRef('');
  const restoredRef = useRef(false);
  const lastSavedJson = useRef<string | null>(null);
  const seenRev = useRef<number | undefined>(undefined); // head this tab last saw; a different head at save time means another tab wrote
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const applyRef = useRef(apply); applyRef.current = apply;
  const latest = useRef(value); latest.current = value;
  const channelRef = useRef<BroadcastChannel | null>(null);

  const flush = async () => {
    const c = clientRef.current; const key = keyRef.current;
    if (!c || !key || !restoredRef.current) return;
    const json = JSON.stringify(latest.current);
    if (json === lastSavedJson.current || isPristine(latest.current)) return;
    setState({ kind: 'saving' });
    try {
      const r = await c.saveLocal(key, latest.current, 'local', seenRev.current);
      seenRev.current = r.rev;
      lastSavedJson.current = json;
      // Tell the other tabs of this profile at once, so an idle tab is not stuck showing the old text.
      try { channelRef.current?.postMessage({ key, rev: r.rev, content: latest.current }); } catch { /* a tab mid-reload can throw; the notice is best-effort */ }
      if (r.foreignPinned) setNotice('عُدّلت هذه المسودة في تبويب آخر. نسخة التبويب الآخر لم تُفقد وتجدها أدناه.');
    } catch (e) {
      const head = await c.getHead(key).catch(() => undefined);
      setState({ kind: 'failed', lastGoodAt: head?.updatedAt ?? null, message: e instanceof Error ? e.message : 'save failed' });
      return;
    }
    setState(await c.sync(key, api));
  };

  useEffect(() => {
    if (!enabled || !uid || typeof indexedDB === 'undefined') return;
    let cancelled = false;
    keyRef.current = draftKey(uid, id);
    restoredRef.current = false;
    (async () => {
      try {
        const db = await openDraftDb();
        const c = new DraftClient(db);
        clientRef.current = c;
        try { await navigator.storage?.persist?.(); } catch { /* the browser may refuse; stated in the policy */ }
        const key = keyRef.current;
        let local = await c.restoreLocal(key);
        let server: Awaited<ReturnType<DraftApi['get']>> = null;
        try { server = navigator.onLine === false ? null : await api.get(key); } catch { server = null; }
        const hadLocal = !!local; // local is reassigned after restoreFromServer; the wording must use what existed BEFORE
        const differs = !!(local && server && JSON.stringify(local.content) !== JSON.stringify(server.content));
        let serverWon = false;
        let chosen: { content: unknown; savedAt: string; from: 'الجهاز' | 'الخادم' } | null = local ? { content: local.content, savedAt: local.savedAt, from: 'الجهاز' } : null;
        if (server && (!chosen || server.savedAt > chosen.savedAt)) {
          // The local copy is about to be hidden behind a newer server copy: pin it first (when the text differs) so it is never lost.
          if (local && differs) await c.pinConflict(key, local.content, local.savedAt);
          serverWon = true;
          await c.restoreFromServer(key, api);
          local = await c.restoreLocal(key);
          chosen = { content: server.content, savedAt: server.savedAt, from: 'الخادم' };
        }
        if (cancelled) return;
        if (chosen && !isPristine(chosen.content as T) && JSON.stringify(chosen.content) !== JSON.stringify(latest.current)) {
          applyRef.current(chosen.content as T);
          lastSavedJson.current = JSON.stringify(chosen.content);
          const when = new Date(chosen.savedAt).toLocaleString('ar-EG', { hour: 'numeric', minute: '2-digit', day: 'numeric', month: 'short' });
          const why = !server ? `استعدنا مسودتك المحفوظة ${when} (من الجهاز، الخادم غير متاح الآن)`
            : !hadLocal ? `استعدنا مسودتك المحفوظة ${when} من الخادم (لا توجد نسخة على هذا الجهاز)`
            : !differs ? `استعدنا مسودتك المحفوظة ${when} (النسختان على الجهاز وعلى الخادم متطابقتان)`
            : serverWon ? `النسختان مختلفتان. اخترنا نسخة الخادم (${when}) لأنها الأحدث. نسختك على هذا الجهاز لم تُفقد وتجدها أدناه.`
            : `النسختان مختلفتان. اخترنا نسخة هذا الجهاز لأنها الأحدث. نسخة الخادم المختلفة محفوظة وستجدها أدناه.`;
          setNotice(why);
        }
        seenRev.current = (await c.getHead(key))?.head ?? 0;
        restoredRef.current = true;
        setState(await c.sync(key, api));
      } catch {
        restoredRef.current = true; // IndexedDB unavailable (private mode): the screen still works, and says so
        setState({ kind: 'failed', lastGoodAt: null, message: 'indexeddb unavailable' });
      }
    })();
    return () => { cancelled = true; };
  }, [uid, id, enabled]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!enabled || !restoredRef.current) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { void flush(); }, SAVE_DELAY_MS);
    return () => { if (timer.current) clearTimeout(timer.current); };
  }); // runs after every render on purpose: it debounces on the value

  // Live notice between tabs of this profile (BroadcastChannel is same-device only; nothing leaves the machine here).
  // A tab with NO unsaved edits takes the other tab's text immediately. A tab WITH unsaved edits only gets the notice:
  // its own text stays, and the existing expectRev path pins the other tab's copy as a conflict when it saves, so nothing is lost.
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const ch = new BroadcastChannel('hekayat-drafts');
    channelRef.current = ch;
    ch.onmessage = (m) => {
      const msg = m.data as { key?: string; rev?: number; content?: unknown };
      if (!msg || msg.key !== keyRef.current || typeof msg.rev !== 'number' || !restoredRef.current) return;
      if (msg.rev <= (seenRev.current ?? 0)) return;
      const clean = JSON.stringify(latest.current) === lastSavedJson.current;
      if (clean) {
        applyRef.current(msg.content as T);
        lastSavedJson.current = JSON.stringify(msg.content);
        seenRev.current = msg.rev;
        setNotice('حُدّثت هذه المسودة من تبويب آخر الآن.');
      } else {
        setNotice('عُدّلت هذه المسودة في تبويب آخر الآن. تعديلاتك هنا باقية، ونسخة التبويب الآخر ستُحفظ معها عند الحفظ وستجدها أدناه.');
      }
    };
    return () => { ch.close(); channelRef.current = null; };
  }, []);

  useEffect(() => {
    const online = () => { const c = clientRef.current; if (c && keyRef.current) void c.sync(keyRef.current, api).then(setState); };
    const hide = () => { if (document.visibilityState === 'hidden') void flush(); };
    window.addEventListener('online', online);
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', hide);
    return () => { window.removeEventListener('online', online); document.removeEventListener('visibilitychange', hide); window.removeEventListener('pagehide', hide); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // The other copies (after a conflict) are read again whenever the save state changes.
  useEffect(() => {
    const c = clientRef.current;
    if (c && keyRef.current) void c.getConflicts(keyRef.current).then(setConflicts).catch(() => undefined);
    // Older copies kept on this device (the ring of the last few saves). The newest one is the current text, so it is left out.
    if (c && keyRef.current) void c.listVersions(keyRef.current).then((vs) => setHistory(vs.slice(1).flatMap((v) => { try { return [{ rev: v.rev, savedAt: v.savedAt, content: JSON.parse(v.text), origin: v.origin }]; } catch { return []; } }))).catch(() => undefined);
  }, [state]);

  /** Put an older saved copy back on the screen. Deletes nothing: the next autosave stores it as the newest version. */
  const restoreVersion = (rev: number) => {
    const v = history.find((h) => h.rev === rev);
    if (!v) return;
    applyRef.current(v.content as T);
    setNotice('أُعيدت نسخة أقدم إلى الشاشة. سيُحفظ هذا النص كنسخة جديدة تلقائيا.');
  };

  /**
   * Record an exact value as the newest version, even when it is pristine. Used after a successful submit
   * (e.g. a finished book upload) so the emptied form is what a later restore finds, instead of the consumed
   * metadata coming back. Deletes nothing: every earlier version stays in the history ring on this device and
   * on the server.
   */
  const saveFinal = async (v: T) => {
    const c = clientRef.current; const key = keyRef.current;
    if (!c || !key || !restoredRef.current) return;
    const json = JSON.stringify(v);
    if (json === lastSavedJson.current) return;
    try {
      const r = await c.saveLocal(key, v, 'local', seenRev.current);
      seenRev.current = r.rev;
      lastSavedJson.current = json;
      try { channelRef.current?.postMessage({ key, rev: r.rev, content: v }); } catch { /* best-effort */ }
      setState(await c.sync(key, api));
    } catch (e) {
      const head = await c.getHead(key).catch(() => undefined);
      setState({ kind: 'failed', lastGoodAt: head?.updatedAt ?? null, message: e instanceof Error ? e.message : 'save failed' });
    }
  };

  const adoptConflict = async (cid: string) => {
    const c = clientRef.current; const key = keyRef.current;
    if (!c || !key) return;
    const content = await c.adoptConflict(key, cid);
    if (content === null) return;
    applyRef.current(content as T);
    lastSavedJson.current = JSON.stringify(content);
    seenRev.current = (await c.getHead(key))?.head ?? 0;
    setState(await c.sync(key, api));
  };
  const discardConflict = async (cid: string) => {
    const c = clientRef.current; const key = keyRef.current;
    if (!c || !key) return;
    await c.discardConflict(key, cid);
    setState(await c.sync(key, api));
  };

  return { history, restoreVersion, conflicts, adoptConflict, discardConflict, state, notice, dismissNotice: () => setNotice(null), status: draftStatusText(state), saveFinal };
}
