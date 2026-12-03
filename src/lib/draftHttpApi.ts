import type { DraftApi } from './draftClient';

/** Local (IndexedDB) key: the account is part of it so two accounts on one device stay apart. */
export const draftKey = (uid: string, id: string) => `${uid}:${id}`;
/** The server already knows the account from the login, so the URL only carries the screen's draft id. */
export const serverId = (key: string) => encodeURIComponent(key.slice(key.indexOf(":") + 1));

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export function makeHttpDraftApi(fetchFn: FetchFn): DraftApi {
  return {
    async put(key, content, baseRevision) {
      const res = await fetchFn(`/api/drafts/${serverId(key)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content, baseRevision }) });
      if (res.status === 409) {
        const j = await res.json();
        if (j.code === 'CONFLICT' && j.current) return { status: 'conflict', currentRevision: j.currentRevision, current: { content: j.current.content, savedAt: j.current.savedAt } };
      }
      if (!res.ok) throw new Error(`draft save failed ${res.status}`);
      const j = await res.json();
      return { status: 'ok', revision: j.revision, savedAt: j.savedAt };
    },
    async get(key) {
      const res = await fetchFn(`/api/drafts/${serverId(key)}`);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`draft load failed ${res.status}`);
      const j = await res.json();
      return { revision: j.revision, savedAt: j.savedAt, content: j.content };
    },
  };
}
