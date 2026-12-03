import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { IDBFactory } from 'fake-indexeddb';
import { DraftClient, DraftApi, LOCAL_KEEP, draftStatusText, openDraftDb, type ClientHooks } from '../../src/lib/draftClient.ts';
import { DraftStore, DraftError } from '../draftStore.ts';

const mkRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hk-dc-'));
const newBrowser = async (hooks: ClientHooks = {}, factory = new IDBFactory()) => ({ factory, client: new DraftClient(await openDraftDb(factory as unknown as IDBFactory), hooks) });

/** API backed by the real DraftStore, with switches for failure modes. */
function serverApi(store: DraftStore, uid = 'alice') {
  const sw = { down: false, dropAfterStore: false, calls: 0 };
  const api: DraftApi = {
    async put(id, content, base) {
      sw.calls++;
      if (sw.down) throw new Error('network down');
      try {
        const r = await store.save(uid, id, content, base);
        if (sw.dropAfterStore) { sw.dropAfterStore = false; throw new Error('connection lost after the server stored it'); }
        return { status: 'ok', revision: r.revision, savedAt: r.savedAt };
      } catch (e) {
        if (e instanceof DraftError && e.code === 'CONFLICT') { const cur = store.get(uid, id); return { status: 'conflict', currentRevision: cur.revision, current: { content: cur.content, savedAt: cur.savedAt } }; }
        throw e;
      }
    },
    async get(id) { try { const r = store.get(uid, id); return { revision: r.revision, savedAt: r.savedAt, content: r.content }; } catch (e) { if (e instanceof DraftError && e.code === 'NOT_FOUND') return null; throw e; } },
  };
  return { api, sw };
}
const txt = (c: unknown) => (c as { text: string }).text;

describe('browser draft client: atomic local copy and honest sync state', () => {
  it('1. local save succeeds while the server save fails: draft is safe locally, state says so and does NOT claim the server has it', async () => {
    const { client } = await newBrowser(); const { api, sw } = serverApi(new DraftStore(mkRoot()));
    sw.down = true;
    await client.saveLocal('story', { text: 'مسودة' });
    const st = await client.sync('story', api, () => true);
    assert.equal(st.kind, 'local-only');
    const msg = draftStatusText(st).text;
    assert.match(msg, /محفوظ على هذا الجهاز فقط/);
    assert.doesNotMatch(msg, /وعلى الخادم/);
    assert.equal(txt((await client.restoreLocal('story'))!.content), 'مسودة');
  });

  it('10. two syncs fire at once (online event + autosave timer, seen in a real browser): no false conflict, one server revision, server-saved', async () => {
    const { client } = await newBrowser(); const store = new DraftStore(mkRoot()); const { api } = serverApi(store);
    await client.saveLocal('story', { text: 'one' });
    const [a, b] = await Promise.all([client.sync('story', api, () => true), client.sync('story', api, () => true)]);
    assert.equal(a.kind, 'server-saved'); assert.equal(b.kind, 'server-saved');
    assert.equal(store.get('alice', 'story').revision, 1);
  });

  it('11. conflict: the other text is pinned (autosave cannot push it out of the ring), adopt swaps without loss, discard is explicit', async () => {
    const store = new DraftStore(mkRoot()); const { api } = serverApi(store);
    const a = await newBrowser(); const b = await newBrowser();
    await b.client.saveLocal('s', { text: 'B-start' }); // B opened an empty/old draft first
    await a.client.saveLocal('s', { text: 'نص A' }); assert.equal((await a.client.sync('s', api, () => true)).kind, 'server-saved');
    await b.client.saveLocal('s', { text: 'نص B مختلف' });
    const st = await b.client.sync('s', api, () => true);
    assert.equal(st.kind, 'conflict-kept-both');
    for (let i = 0; i < LOCAL_KEEP + 8; i++) await b.client.saveLocal('s', { text: `B edit ${i}` }); // far more saves than the ring holds
    const kept = await b.client.getConflicts('s');
    assert.equal(kept.length, 1); assert.equal(txt(kept[0].content), 'نص A');
    assert.equal((await b.client.sync('s', api, () => true)).kind, 'conflict-kept-both', 'warning stays until the user decides');
    const mine = txt((await b.client.restoreLocal('s'))!.content);
    const adopted = await b.client.adoptConflict('s', kept[0].id);
    assert.equal(txt(adopted), 'نص A');
    const after = await b.client.getConflicts('s');
    assert.equal(after.length, 1); assert.equal(txt(after[0].content), mine, 'my text is pinned in its place');
    await b.client.discardConflict('s', after[0].id);
    assert.equal((await b.client.getConflicts('s')).length, 0);
    assert.equal((await b.client.sync('s', api, () => true)).kind, 'server-saved');
  });

  it('2. offline, then back online: syncs, and only then says it is on the server', async () => {
    const store = new DraftStore(mkRoot()); const { client } = await newBrowser(); const { api } = serverApi(store);
    await client.saveLocal('story', { text: 'v1' });
    const off = await client.sync('story', api, () => false);
    assert.equal(off.kind, 'local-only'); assert.equal((off as { reason: string }).reason, 'offline');
    assert.match(draftStatusText(off).text, /لا يوجد اتصال/);
    assert.throws(() => store.get('alice', 'story'), /not found/i, 'nothing on the server yet');
    const on = await client.sync('story', api, () => true);
    assert.equal(on.kind, 'server-saved');
    assert.match(draftStatusText(on).text, /وعلى الخادم/);
    assert.equal(txt(store.get('alice', 'story').content), 'v1');
  });

  it('3. the connection drops during a save (before the server got it, and after it stored it): retry converges, nothing lost or duplicated into a wrong head', async () => {
    const store = new DraftStore(mkRoot()); const { client } = await newBrowser(); const { api, sw } = serverApi(store);
    await client.saveLocal('story', { text: 'A' });
    sw.down = true; assert.equal((await client.sync('story', api, () => true)).kind, 'local-only'); sw.down = false;
    assert.equal((await client.sync('story', api, () => true)).kind, 'server-saved');
    await client.saveLocal('story', { text: 'B' });
    sw.dropAfterStore = true; // server stored B, but the reply never arrived
    assert.equal((await client.sync('story', api, () => true)).kind, 'local-only');
    const again = await client.sync('story', api, () => true); // client still thinks base=old: 409, same text, rebased
    assert.ok(['server-saved', 'conflict-kept-both'].includes(again.kind), again.kind);
    assert.equal(txt(store.get('alice', 'story').content), 'B');
    assert.equal(txt((await client.restoreLocal('story'))!.content), 'B');
  });

  it('4. two browsers edit the same draft from the same base: both texts are recoverable, neither lost', async () => {
    const store = new DraftStore(mkRoot());
    const phone = await newBrowser(); const pc = await newBrowser();
    const a = serverApi(store).api; const b = serverApi(store).api;
    await phone.client.saveLocal('story', { text: 'base' }); await phone.client.sync('story', a, () => true);
    await pc.client.restoreFromServer('story', b);
    await phone.client.saveLocal('story', { text: 'PHONE edit' });
    await pc.client.saveLocal('story', { text: 'PC edit' });
    assert.equal((await phone.client.sync('story', a, () => true)).kind, 'server-saved');
    const st = await pc.client.sync('story', b, () => true);
    assert.equal(st.kind, 'conflict-kept-both');
    assert.match(draftStatusText(st).text, /ولم تُفقد/);
    // server: head is the PC text, the phone text is the previous version on the server
    assert.equal(txt(store.get('alice', 'story').content), 'PC edit');
    const dir = path.join((store as unknown as { root: string }).root, 'tenants', 'alice', 'drafts', 'story');
    const all = fs.readdirSync(dir).filter((n) => /^v\d+\.json$/.test(n)).map((n) => txt(JSON.parse(JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')).content)));
    assert.ok(all.includes('PHONE edit') && all.includes('PC edit') && all.includes('base'), JSON.stringify(all));
    // PC browser: its own text is the head, the phone text is in its local history
    assert.equal(txt((await pc.client.restoreLocal('story'))!.content), 'PC edit');
    assert.ok((await pc.client.listVersions('story')).some((v) => v.origin === 'server-conflict' && txt(JSON.parse(v.text)) === 'PHONE edit'));
  });

  it('5. all browser data cleared: the draft comes back from the server', async () => {
    const store = new DraftStore(mkRoot()); const { api } = serverApi(store);
    const first = await newBrowser();
    await first.client.saveLocal('story', { text: 'مهم جدا' }); await first.client.sync('story', api, () => true);
    const cleared = await newBrowser(); // brand new IndexedDB = "clear site data"
    assert.equal(await cleared.client.restoreLocal('story'), null);
    const r = await cleared.client.restoreFromServer('story', api);
    assert.equal(txt(r!.content), 'مهم جدا');
    assert.equal(txt((await cleared.client.restoreLocal('story'))!.content), 'مهم جدا');
    assert.equal((await cleared.client.sync('story', api, () => true)).kind, 'server-saved');
  });

  it('6. abrupt stop at each stage of the local save (start, version written, head moved, prune): the previous good copy opens, complete, and saving works afterwards', async () => {
    for (const stage of ['start', 'version-put', 'head-put', 'prune'] as const) {
      const factory = new IDBFactory();
      const good = await newBrowser({}, factory);
      for (let i = 1; i <= 6; i++) await good.client.saveLocal('story', { text: `G${i}` });
      const before = (await good.client.listVersions('story')).map((v) => v.rev);
      const crash = await newBrowser({ at: (s) => { if (s === stage) throw new Error('browser killed'); } }, factory);
      await assert.rejects(crash.client.saveLocal('story', { text: 'NEW' }), /browser killed/);
      const reopened = await newBrowser({}, factory); // browser restarted
      const r = await reopened.client.restoreLocal('story');
      assert.equal(txt(r!.content), 'G6', `${stage}: old head intact (the transaction rolled back as a whole)`);
      assert.deepEqual((await reopened.client.listVersions('story')).map((v) => v.rev), before, `${stage}: versions unchanged, nothing half-added or half-pruned`);
      assert.equal(r!.skippedCorrupt.length, 0);
      await reopened.client.saveLocal('story', { text: 'AFTER' });
      assert.equal(txt((await reopened.client.restoreLocal('story'))!.content), 'AFTER');
    }
  });

  it('7. ten saves at the same moment: unique revisions, head valid, ring pruned to the last 5', async () => {
    const { client } = await newBrowser();
    const res = await Promise.all(Array.from({ length: 10 }, (_, i) => client.saveLocal('story', { text: `c${i}` })));
    assert.deepEqual(res.map((r) => r.rev).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    assert.equal((await client.getHead('story'))!.head, 10);
    assert.equal((await client.listVersions('story')).length, LOCAL_KEEP);
    assert.ok((await client.restoreLocal('story')) !== null);
  });

  it('8. a corrupted newest local version is skipped, the previous verified one restores and the skip is reported', async () => {
    const factory = new IDBFactory(); const { client } = await newBrowser({}, factory);
    await client.saveLocal('story', { text: 'ok1' }); await client.saveLocal('story', { text: 'ok2' });
    const db = await openDraftDb(factory as unknown as IDBFactory);
    const tx = db.transaction('versions', 'readwrite');
    const v = (await new Promise<IDBRequest>((res) => res(tx.objectStore('versions').get(['story', 2])))) as IDBRequest;
    await new Promise((r) => { v.onsuccess = () => { const row = v.result; row.text = row.text.slice(0, 5); tx.objectStore('versions').put(row); r(0); }; });
    await new Promise((r) => { tx.oncomplete = () => r(0); });
    const r = await new DraftClient(db).restoreLocal('story');
    assert.equal(txt(r!.content), 'ok1'); assert.deepEqual(r!.skippedCorrupt, [2]);
  });

  it('9. status text: server wording only when the server really has it; saving and failure are explicit', () => {
    const t = '2026-12-03T12:14:00.000Z';
    assert.match(draftStatusText({ kind: 'saving' }).text, /جاري الحفظ/);
    assert.match(draftStatusText({ kind: 'server-saved', localSavedAt: t, serverSavedAt: t }).text, /وعلى الخادم/);
    for (const reason of ['offline', 'server-error', 'pending'] as const) {
      const m = draftStatusText({ kind: 'local-only', localSavedAt: t, reason }).text;
      assert.match(m, /على هذا الجهاز فقط/); assert.doesNotMatch(m, /وعلى الخادم/); assert.match(m, /لم يُحفظ على الخادم/);
    }
    const f = draftStatusText({ kind: 'failed', lastGoodAt: t, message: 'x' });
    assert.equal(f.tone, 'error'); assert.match(f.text, /تعذّر الحفظ. آخر نسخة سليمة/);
    assert.match(draftStatusText({ kind: 'failed', lastGoodAt: null, message: 'x' }).text, /لا توجد نسخة سابقة/);
  });

  it('12. two tabs on one profile: the tab that saves second pins the other tab\'s different text instead of overwriting it', async () => {
    const factory = new IDBFactory();
    const tab1 = new DraftClient(await openDraftDb(factory as unknown as IDBFactory));
    const tab2 = new DraftClient(await openDraftDb(factory as unknown as IDBFactory));
    const a = await tab1.saveLocal('story', { text: 'base' });
    const seen = a.rev; // both tabs saw rev 1
    const t1 = await tab1.saveLocal('story', { text: 'from tab 1' }, 'local', seen);
    assert.equal(t1.foreignPinned, false);
    const t2 = await tab2.saveLocal('story', { text: 'from tab 2' }, 'local', seen); // tab 2 never saw tab 1's save
    assert.equal(t2.foreignPinned, true);
    const pinned = await tab2.getConflicts('story');
    assert.deepEqual(pinned.map((c) => (c.content as { text: string }).text), ['from tab 1']);
    // same text from the other tab is not a conflict
    const t3 = await tab1.saveLocal('story', { text: 'from tab 2' }, 'local', t1.rev);
    assert.equal(t3.foreignPinned, false);
  });
});
