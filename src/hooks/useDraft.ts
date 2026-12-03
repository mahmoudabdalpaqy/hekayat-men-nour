import { useEffect, useRef, useState } from 'react';
import { authFetch } from '../lib/apiClient';
import { DraftClient, draftStatusText, openDraftDb, type DraftApi, type SaveState } from '../lib/draftClient';

const SAVE_DELAY_MS = 500; // at most this much typing can be lost if the browser is killed in the instant after a keystroke

const api: DraftApi = {
  async put(id, content, baseRevision) {
    const res = await authFetch(`/api/drafts/${encodeURIComponent(id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content, baseRevision }) });
    if (res.status === 409) {
      const j = await res.json();
      if (j.code === 'CONFLICT' && j.current) return { status: 'conflict', currentRevision: j.currentRevision, current: { content: j.current.content, savedAt: j.current.savedAt } };
    }
    if (!res.ok) throw new Error(`draft save failed ${res.status}`);
    const j = await res.json();
    return { status: 'ok', revision: j.revision, savedAt: j.savedAt };
  },
  async get(id) {
    const res = await authFetch(`/api/drafts/${encodeURIComponent(id)}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`draft load failed ${res.status}`);
    const j = await res.json();
    return { revision: j.revision, savedAt: j.savedAt, content: j.content };
  },
};

/**
 * Autosave + restore for one draft. `value` is the user's work; `apply` puts a restored draft back into the screen.
 * The draft key includes the account id so two people on one device never see each other's drafts.
 * Nothing here deletes a draft (see docs/DRAFTS_POLICY.md).
 */
export function useDraft<T>(opts: { uid: string | undefined; id: string; value: T; apply: (restored: T) => void; enabled?: boolean; isPristine: (v: T) => boolean }) {
  const { uid, id, value, apply, enabled = true, isPristine } = opts;
  const [state, setState] = useState<SaveState>({ kind: 'idle' });
  const [notice, setNotice] = useState<string | null>(null);
  const clientRef = useRef<DraftClient | null>(null);
  const keyRef = useRef('');
  const restoredRef = useRef(false);
  const lastSavedJson = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const applyRef = useRef(apply); applyRef.current = apply;
  const latest = useRef(value); latest.current = value;

  const flush = async () => {
    const c = clientRef.current; const key = keyRef.current;
    if (!c || !key || !restoredRef.current) return;
    const json = JSON.stringify(latest.current);
    if (json === lastSavedJson.current || isPristine(latest.current)) return;
    setState({ kind: 'saving' });
    try {
      await c.saveLocal(key, latest.current);
      lastSavedJson.current = json;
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
    keyRef.current = `${uid}:${id}`;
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
        let chosen: { content: unknown; savedAt: string; from: 'الجهاز' | 'الخادم' } | null = local ? { content: local.content, savedAt: local.savedAt, from: 'الجهاز' } : null;
        if (server && (!chosen || server.savedAt > chosen.savedAt)) {
          await c.restoreFromServer(key, api);
          local = await c.restoreLocal(key);
          chosen = { content: server.content, savedAt: server.savedAt, from: 'الخادم' };
        }
        if (cancelled) return;
        if (chosen && !isPristine(chosen.content as T) && JSON.stringify(chosen.content) !== JSON.stringify(latest.current)) {
          applyRef.current(chosen.content as T);
          lastSavedJson.current = JSON.stringify(chosen.content);
          setNotice(`استعدنا مسودتك المحفوظة ${new Date(chosen.savedAt).toLocaleString('ar-EG', { hour: 'numeric', minute: '2-digit', day: 'numeric', month: 'short' })} (من ${chosen.from})`);
        }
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

  useEffect(() => {
    const online = () => { const c = clientRef.current; if (c && keyRef.current) void c.sync(keyRef.current, api).then(setState); };
    const hide = () => { if (document.visibilityState === 'hidden') void flush(); };
    window.addEventListener('online', online);
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', hide);
    return () => { window.removeEventListener('online', online); document.removeEventListener('visibilitychange', hide); window.removeEventListener('pagehide', hide); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return { state, notice, dismissNotice: () => setNotice(null), status: draftStatusText(state) };
}
