import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { DraftStore, DraftError, KEEP_VERSIONS, MAX_DRAFTS_PER_USER } from '../draftStore.ts';

const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hk-draft-'));
const dirOf = (root: string, id = 'd1') => path.join(root, 'tenants', 'alice', 'drafts', id);

describe('draft store: atomic, versioned, never loses the last good copy', () => {
  it('round trip and a ring of 5 verified versions; the head is never pruned; nothing else is deleted', async () => {
    const root = mk(); const s = new DraftStore(root);
    let rev: number | null = null;
    for (let i = 1; i <= 8; i++) rev = (await s.save('alice', 'd1', { text: `v${i}` }, rev)).revision;
    assert.equal(rev, 8);
    const files = fs.readdirSync(dirOf(root)).filter((n) => /^v\d+\.json$/.test(n));
    assert.equal(files.length, KEEP_VERSIONS);
    assert.deepEqual(s.get('alice', 'd1').content, { text: 'v8' });
    assert.equal(s.get('alice', 'd1').restoredFrom, 'head');
  });

  it('a deliberately failed write at every stage: the previous copy still opens, and what opens is always complete', async () => {
    for (const stage of ['version-tmp-written', 'version-renamed', 'manifest-tmp-written'] as const) {
      const root = mk();
      await new DraftStore(root).save('alice', 'd1', { text: 'GOOD-1' }, null);
      const bad = new DraftStore(root, { at: (s) => { if (s === stage) throw new Error('disk full'); } });
      await assert.rejects(bad.save('alice', 'd1', { text: 'NEW-2' }, 1), /disk full/);
      const r = new DraftStore(root).get('alice', 'd1');
      assert.ok(['GOOD-1', 'NEW-2'].includes((r.content as { text: string }).text), `${stage}: complete copy only`);
      assert.ok(r.revision >= 1);
      if (stage === 'version-tmp-written') assert.equal((r.content as { text: string }).text, 'GOOD-1', 'rename never happened: old copy is the head');
      // and a later save still works on top
      const after = await new DraftStore(root).save('alice', 'd1', { text: 'LATER-3' }, r.revision);
      assert.equal(after.revision, r.revision + 1);
    }
  });

  it('a corrupted head file restores the previous verified version and says so; a torn manifest is rebuilt', async () => {
    const root = mk(); const s = new DraftStore(root);
    let rev: number | null = null;
    for (let i = 1; i <= 3; i++) rev = (await s.save('alice', 'd1', { text: `v${i}` }, rev)).revision;
    fs.writeFileSync(path.join(dirOf(root), 'v000003.json'), '{"rev":3,"savedAt":"x","sha256":"00","content":"{\\"text\\":\\"tam'); // half-written
    const r = s.get('alice', 'd1');
    assert.equal(r.restoredFrom, 'older-version');
    assert.deepEqual(r.skippedCorrupt, [3]);
    assert.deepEqual(r.content, { text: 'v2' });
    fs.writeFileSync(path.join(dirOf(root), 'manifest.json'), '{"head":3,"vers');
    assert.deepEqual(new DraftStore(root).get('alice', 'd1').content, { text: 'v2' }, 'manifest rebuilt from version files');
  });

  it('two saves at the same time from the same base: exactly one wins, the other gets CONFLICT with the current revision, nothing overwritten', async () => {
    const root = mk(); const s = new DraftStore(root);
    await s.save('alice', 'd1', { text: 'base' }, null);
    const res = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => s.save('alice', 'd1', { text: `w${i}` }, 1)));
    assert.equal(res.filter((r) => r.status === 'fulfilled').length, 1);
    for (const r of res) if (r.status === 'rejected') { assert.ok(r.reason instanceof DraftError); assert.equal(r.reason.code, 'CONFLICT'); assert.equal(r.reason.extra?.currentRevision, 2); }
    // the loser rebases onto the current revision: both texts end up in the history
    const cur = s.get('alice', 'd1');
    const re = await s.save('alice', 'd1', { text: 'loser-rebased' }, cur.revision);
    assert.equal(re.revision, 3);
    assert.equal(fs.readdirSync(dirOf(root)).filter((n) => /^v\d+\.json$/.test(n)).length, 3);
  });

  it('sequential rebased saves from two "devices" never skip or reuse a revision', async () => {
    const root = mk(); const s = new DraftStore(root);
    let a: number | null = null; let b: number | null = null;
    const seen: number[] = [];
    for (let i = 0; i < 20; i++) {
      const who = i % 2 ? 'A' : 'B';
      let base = who === 'A' ? a : b;
      for (;;) {
        try { const r = await s.save('alice', 'd1', { text: `${who}${i}` }, base); seen.push(r.revision); if (who === 'A') a = r.revision; else b = r.revision; break; }
        catch (e) { if (e instanceof DraftError && e.code === 'CONFLICT') base = e.extra!.currentRevision as number; else throw e; }
      }
    }
    assert.deepEqual(seen, Array.from({ length: 20 }, (_, i) => i + 1));
  });

  it('a save arriving while a restore is reading (writer is a separate process, truly parallel): every restore returns one complete, verified copy', async () => {
    const root = mk(); const s = new DraftStore(root);
    await s.save('alice', 'd1', { text: 'x'.repeat(200_000) + '0' }, null);
    const child = spawn(process.execPath, ['--import', 'tsx', path.resolve('server/__tests__/helpers/draftWriterChild.ts'), root, '80'], { stdio: 'ignore' });
    const exited = new Promise<number | null>((res) => child.on('exit', (c) => res(c)));
    let done = false; void exited.then(() => { done = true; });
    const seen = new Set<number>(); let reads = 0;
    while (!done) {
      const r = s.get('alice', 'd1');
      assert.match((r.content as { text: string }).text, /^x{200000}\d+$/, 'complete content');
      seen.add(r.revision); reads++;
      await new Promise((r2) => setImmediate(r2));
    }
    assert.equal(await exited, 0);
    assert.ok(reads > 20 && seen.size > 3, `reads ${reads}, distinct revisions seen ${seen.size}`);
    assert.equal(s.get('alice', 'd1').revision, 81);
  });

  it('process kill (SIGKILL) at every stage of a save, then a fresh process ("restart"): complete copy only, the old good copy is never lost', async () => {
    for (const stage of ['version-tmp-written', 'version-renamed', 'verified', 'manifest-tmp-written', 'manifest-renamed', 'prune-started', 'pruned']) {
      const root = mk();
      // 5 versions already exist so that the pruning stages really have something to prune
      const seed = new DraftStore(root); let sr: number | null = null;
      for (let i = 1; i <= 4; i++) sr = (await seed.save('alice', 'd1', { text: `H${i}` }, sr)).revision;
      await seed.save('alice', 'd1', { text: 'OLD-GOOD' }, sr);
      const r = spawnSync(process.execPath, ['--import', 'tsx', path.resolve('server/__tests__/helpers/draftKillChild.ts'), root, stage, 'NEW-TEXT', '5'], { encoding: 'utf8', timeout: 30_000 });
      assert.equal(r.signal, 'SIGKILL', `${stage}: child really was killed (${r.stderr})`);
      const got = new DraftStore(root).get('alice', 'd1');
      const text = (got.content as { text: string }).text;
      assert.ok(text === 'OLD-GOOD' || text === 'NEW-TEXT', `${stage}: got ${text}`);
      if (stage === 'version-tmp-written') assert.equal(text, 'OLD-GOOD');
      if (['manifest-renamed', 'prune-started', 'pruned'].includes(stage)) assert.equal(text, 'NEW-TEXT', `${stage}: the new head was already durable`);
      assert.ok(got.revision >= 5);
      // at least 5 verified versions remain readable after any stop, including mid-prune
      const vf = fs.readdirSync(dirOf(root)).filter((n) => /^v\d+\.json$/.test(n));
      assert.ok(vf.length >= 5, `${stage}: ${vf.length} versions`);
      assert.equal(got.skippedCorrupt.length, 0);
      // the next save works and old versions remain restorable
      const next = await new DraftStore(root).save('alice', 'd1', { text: 'AFTER-RESTART' }, got.revision);
      assert.equal(next.revision, got.revision + 1);
      assert.deepEqual(new DraftStore(root).get('alice', 'd1').content, { text: 'AFTER-RESTART' });
    }
  });

  it('limits and isolation: bad ids, size cap, draft count cap (nothing auto-deleted), users cannot reach each other', async () => {
    const root = mk(); const s = new DraftStore(root);
    for (const bad of ['../x', 'a/b', '', 'x'.repeat(65), '..']) await assert.rejects(s.save('alice', bad, {}, null), (e: unknown) => e instanceof DraftError && e.code === 'BAD_ID');
    await assert.rejects(s.save('../bob', 'd1', {}, null), /Invalid/);
    await assert.rejects(s.save('alice', 'big', { t: 'x'.repeat(600_000) }, null), (e: unknown) => e instanceof DraftError && e.code === 'TOO_LARGE');
    for (let i = 0; i < MAX_DRAFTS_PER_USER; i++) await s.save('alice', `d${i}`, { i }, null);
    await assert.rejects(s.save('alice', 'one-more', {}, null), (e: unknown) => e instanceof DraftError && e.code === 'TOO_MANY');
    assert.equal(s.list('alice').length, MAX_DRAFTS_PER_USER, 'all drafts still there');
    await assert.rejects(async () => s.get('bob', 'd1'), (e: unknown) => e instanceof DraftError && e.code === 'NOT_FOUND');
    await s.remove('alice', 'd3');
    assert.equal(s.list('alice').length, MAX_DRAFTS_PER_USER - 1, 'only the explicit delete removed one');
  });
});

import http from 'node:http';
import { createApiApp } from '../app.ts';
import { TenantRegistryStore } from '../tenantRegistry.ts';
import { createMemoryFirestore } from './helpers/memoryFirestore.ts';

describe('drafts API', () => {
  it('auth required, per-account isolation, 409 returns the current copy, delete needs confirmation', async () => {
    const tmp = mk();
    const claims = (uid: string) => ({ aud: 'x', iss: 'x', sub: uid, user_id: uid, email: `${uid}@example.test`, email_verified: true, name: uid, exp: Math.floor(Date.now() / 1000) + 3600, iat: Math.floor(Date.now() / 1000) - 10 });
    const app = createApiApp({ registry: new TenantRegistryStore(fs.mkdtempSync(path.join(tmp, 'r-'))), skipAutoMigration: true, adminLookup: async () => false, trustedFirestore: createMemoryFirestore(), trustProxy: false, verifyToken: async (t) => claims(t) });
    const s = await new Promise<http.Server>((r) => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
    const b = `http://127.0.0.1:${(s.address() as { port: number }).port}`;
    const call = (who: string | null, method: string, p: string, body?: unknown) => fetch(`${b}${p}`, { method, headers: { ...(who ? { Authorization: `Bearer ${who}` } : {}), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    try {
      assert.equal((await call(null, 'GET', '/api/drafts')).status, 401);
      let r = await call('alice', 'PUT', '/api/drafts/story1', { content: { text: 'hello' }, baseRevision: null });
      assert.equal(r.status, 200); assert.equal(((await r.json()) as { revision: number }).revision, 1);
      r = await call('alice', 'PUT', '/api/drafts/story1', { content: { text: 'stale' }, baseRevision: null });
      assert.equal(r.status, 409);
      const j = (await r.json()) as { currentRevision: number; current: { content: { text: string } } };
      assert.equal(j.currentRevision, 1); assert.equal(j.current.content.text, 'hello');
      assert.equal((await call('bob', 'GET', '/api/drafts/story1')).status, 404, 'another account cannot read it');
      assert.equal(((await (await call('bob', 'GET', '/api/drafts')).json()) as { drafts: unknown[] }).drafts.length, 0);
      assert.equal((await call('alice', 'PUT', '/api/drafts/..%2Fx', { content: {}, baseRevision: null })).status >= 400, true);
      assert.equal((await call('alice', 'DELETE', '/api/drafts/story1')).status, 400, 'no confirm, no delete');
      assert.equal((await call('alice', 'GET', '/api/drafts/story1')).status, 200);
      assert.equal((await call('alice', 'DELETE', '/api/drafts/story1?confirm=yes')).status, 204);
      assert.equal((await call('alice', 'GET', '/api/drafts/story1')).status, 404);
    } finally { s.close(); }
  });
});
