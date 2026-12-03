import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { IDBFactory } from 'fake-indexeddb';
import { DraftClient, openDraftDb } from '../../src/lib/draftClient.ts';
import { makeHttpDraftApi, draftKey } from '../../src/lib/draftHttpApi.ts';
import { createApiApp } from '../app.ts';
import { TenantRegistryStore } from '../tenantRegistry.ts';
import { createMemoryFirestore } from './helpers/memoryFirestore.ts';

// Regression for the bug a real page found: the client sent "uid:id" in the URL and the server answered 400 BAD_ID, so server sync never worked.
// This goes through the same code the screens use: draftKey -> DraftClient -> makeHttpDraftApi (real URL, real Authorization header) -> real Express app -> real DraftStore on disk.
describe('drafts end to end through the real client path and the real server', () => {
  it('every draft id the screens use is saved to the server, readable back, and a cleared browser restores it', async () => {
    const ids = new Set<string>();
    for (const f of ['StoryGeneratorView', 'StoryVerificationView', 'VideoStudioView']) {
      const src = fs.readFileSync(path.join(import.meta.dirname, `../../src/components/${f}.tsx`), 'utf8');
      const m = src.match(/useDraft\(\{[\s\S]*?\n\s+id: ([`'][^\n,]+[`'])/);
      assert.ok(m, `${f} must use useDraft with an id`);
      ids.add(m![1].replace(/\$\{mode\}/g, 'whiteboard').replace(/\$\{mode\}/g, 'whiteboard').slice(1, -1));
    }
    assert.ok(ids.size === 3);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-e2e-'));
    const claims = (uid: string) => ({ aud: 'x', iss: 'x', sub: uid, user_id: uid, email: `${uid}@example.test`, email_verified: true, name: uid, exp: Math.floor(Date.now() / 1000) + 3600, iat: Math.floor(Date.now() / 1000) - 10 });
    const app = createApiApp({ registry: new TenantRegistryStore(fs.mkdtempSync(path.join(tmp, 'r-'))), skipAutoMigration: true, adminLookup: async () => false, trustedFirestore: createMemoryFirestore(), trustProxy: false, verifyToken: async (t) => claims(t) });
    const s = await new Promise<http.Server>((r) => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
    const base = `http://127.0.0.1:${(s.address() as { port: number }).port}`;
    const uid = 'demo-user';
    const urls: string[] = [];
    const api = makeHttpDraftApi((input, init) => { urls.push(input); return fetch(base + input, { ...init, headers: { ...(init?.headers as Record<string, string>), Authorization: `Bearer ${uid}` } }); });
    try {
      const browser1 = new DraftClient(await openDraftDb(new IDBFactory() as unknown as IDBFactory));
      for (const id of ids) {
        const key = draftKey(uid, id);
        await browser1.saveLocal(key, { text: `نص ${id}` });
        const st = await browser1.sync(key, api);
        assert.equal(st.kind, 'server-saved', `${id}: expected server-saved, got ${JSON.stringify(st)}`);
        // all browser data cleared: a brand-new IndexedDB restores from the server
        const browser2 = new DraftClient(await openDraftDb(new IDBFactory() as unknown as IDBFactory));
        const back = await browser2.restoreFromServer(key, api);
        assert.deepEqual(back?.content, { text: `نص ${id}` }, id);
      }
      assert.ok(urls.length >= 6 && urls.every((u) => !u.includes('%3A') && !u.includes(':')), `URLs must not carry the account prefix: ${urls.join(' ')}`);
    } finally { await new Promise((r) => s.close(r)); }
  });
});
