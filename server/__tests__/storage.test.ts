import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { LocalBlobStore, StorageError } from '../storage/blobStore.ts';
import { GcsBlobStore } from '../storage/gcsBlobStore.ts';
import { migrateBlobs } from '../storage/migrate.ts';

let tmp = '';
before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hekayat-store-')); });
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });
const buf = (s: string) => Buffer.from(s);

describe('LocalBlobStore', () => {
  it('data persists across a restart (new store instance, same root)', async () => {
    const root = path.join(tmp, 'persist');
    await new LocalBlobStore(root).put('alice', 'audio/a.wav', buf('v1'));
    const after = new LocalBlobStore(root);
    assert.equal((await after.get('alice', 'audio/a.wav'))?.toString(), 'v1');
    assert.deepEqual(await after.list('alice'), ['audio/a.wav']);
  });
  it('UID isolation: owners cannot read each other, and keys cannot escape the owner folder', async () => {
    const s = new LocalBlobStore(path.join(tmp, 'iso'));
    await s.put('alice', 'x.bin', buf('A'));
    await s.put('bob', 'x.bin', buf('B'));
    assert.equal((await s.get('bob', 'x.bin'))?.toString(), 'B');
    assert.equal(await s.get('carol', 'x.bin'), null);
    for (const bad of ['../bob/x.bin', '/etc/passwd', 'a/../../bob/x.bin', '..', 'a//b', '.hidden/../x', 'a/b/c/d']) {
      await assert.rejects(s.get('alice', bad), (e: StorageError) => e.code === 'INVALID_KEY', bad);
    }
    await assert.rejects(s.get('../bob', 'x.bin'), (e: StorageError) => e.code === 'INVALID_KEY');
    assert.deepEqual(await s.list('alice'), ['x.bin']);
  });
  it('a failed upload leaves no orphan file and no half-written object', async () => {
    const root = path.join(tmp, 'fail');
    const s = new LocalBlobStore(root);
    await s.put('alice', 'keep.bin', buf('keep'));
    // Root-safe failure: the final rename cannot replace a non-empty directory (chmod would not stop root, so it is not used).
    fs.mkdirSync(path.join(root, 'alice', 'new.bin', 'child'), { recursive: true });
    await assert.rejects(s.put('alice', 'new.bin', buf('new')), (e: StorageError) => e.code === 'BACKEND');
    assert.deepEqual(fs.readdirSync(path.join(root, 'alice')).sort(), ['keep.bin', 'new.bin'], 'no temp file left behind');
    assert.equal((await s.get('alice', 'keep.bin'))?.toString(), 'keep');
  });
  it('replace never loses the old object when the new write fails', async () => {
    const root = path.join(tmp, 'repl');
    const s = new LocalBlobStore(root);
    await s.put('alice', 'doc.bin', buf('old'));
    fs.mkdirSync(path.join(root, 'alice', 'dir.bin', 'child'), { recursive: true });
    await assert.rejects(s.replace('alice', 'dir.bin', buf('new')));
    assert.deepEqual(fs.readdirSync(path.join(root, 'alice')).sort(), ['dir.bin', 'doc.bin'], 'no temp file left behind');
    assert.equal((await s.get('alice', 'doc.bin'))?.toString(), 'old');
    await s.replace('alice', 'doc.bin', buf('new'));
    assert.equal((await s.get('alice', 'doc.bin'))?.toString(), 'new');
  });
  it('delete removes exactly one object, is idempotent, and cannot touch other owners', async () => {
    const s = new LocalBlobStore(path.join(tmp, 'del'));
    await s.put('alice', 'a.bin', buf('1'));
    await s.put('alice', 'b.bin', buf('2'));
    await s.put('bob', 'a.bin', buf('3'));
    assert.equal(await s.delete('alice', 'a.bin'), true);
    assert.equal(await s.delete('alice', 'a.bin'), false);
    assert.deepEqual(await s.list('alice'), ['b.bin']);
    assert.equal((await s.get('bob', 'a.bin'))?.toString(), '3');
  });
  it('two instances on the same backend see each other (no in-process state)', async () => {
    const root = path.join(tmp, 'multi');
    const a = new LocalBlobStore(root);
    const b = new LocalBlobStore(root);
    await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? a : b).put('alice', `f${i}.bin`, buf(`data${i}`))));
    assert.equal((await a.list('alice')).length, 20);
    assert.deepEqual(await a.list('alice'), await b.list('alice'));
    assert.equal((await b.get('alice', 'f3.bin'))?.toString(), 'data3');
  });
});

/**
 * Local protocol fake of the GCS JSON API: generations, md5Hash, ifGenerationMatch / ifSourceGenerationMatch
 * preconditions, copyTo, and switchable faults. It is NOT real GCS; the real-bucket test is gcs.real.test.ts
 * (skipped unless GCS_TEST_BUCKET and credentials are provided).
 */
function startFakeGcs() {
  type Obj = { data: Buffer; generation: number };
  const objects = new Map<string, Buffer>();
  const gens = new Map<string, number>();
  let genCounter = 1000;
  const faults = {
    failUploads: 0, // upload returns 503
    corruptUploads: 0, // upload stores different bytes than were sent
    failDownloads: 0, // verification read-back fails (503)
    failCopies: 0, // copyTo returns 503 without doing anything
    failCopyAfterWrite: 0, // copyTo performs the write, then returns 503 (ambiguous outcome)
    corruptCopy: 0, // copyTo writes wrong bytes to the destination
    raceOnCopy: 0, // another writer changes the destination right before the next copy
    failBackupCopies: 0, // fail only copies whose destination is a .bak- object
    failDeletes: 0,
    log: [] as string[],
  };
  const meta = (name: string) => {
    const d = objects.get(name)!;
    return JSON.stringify({ name, size: String(d.length), md5Hash: crypto.createHash('md5').update(d).digest('base64'), generation: String(gens.get(name)) });
  };
  const put = (name: string, d: Buffer) => { objects.set(name, d); gens.set(name, ++genCounter); };
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url!, 'http://x');
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const fail = (code: number) => { res.statusCode = code; res.end(); };
      const copyM = /^\/storage\/v1\/b\/[^/]+\/o\/([^/]+)\/copyTo\/b\/[^/]+\/o\/([^/]+)$/.exec(u.pathname);
      const m = /^\/storage\/v1\/b\/[^/]+\/o(?:\/([^/]+))?$/.exec(u.pathname);
      faults.log.push(`${req.method} ${u.pathname.split('/').slice(-1)[0].slice(0, 60)}`);
      if (req.method === 'POST' && u.pathname.startsWith('/upload/')) {
        if (faults.failUploads > 0) { faults.failUploads--; return fail(503); }
        const name = u.searchParams.get('name')!;
        if (u.searchParams.get('ifGenerationMatch') === '0' && objects.has(name)) return fail(412);
        put(name, faults.corruptUploads > 0 ? (faults.corruptUploads--, Buffer.concat([body, Buffer.from('X')])) : body);
        res.end(meta(name));
      } else if (copyM && req.method === 'POST') {
        const src = decodeURIComponent(copyM[1]);
        const dst = decodeURIComponent(copyM[2]);
        if (faults.failCopies > 0) { faults.failCopies--; return fail(503); }
        if (faults.failBackupCopies > 0 && /\.bak-/.test(dst)) { faults.failBackupCopies--; return fail(503); }
        if (faults.raceOnCopy > 0 && !/\.bak-/.test(dst)) { faults.raceOnCopy--; put(dst, Buffer.from('written by someone else')); }
        if (!objects.has(src)) return fail(404);
        const want = u.searchParams.get('ifGenerationMatch');
        if (want !== null && (gens.get(dst) ?? 0) !== Number(want)) return fail(412);
        const sg = u.searchParams.get('ifSourceGenerationMatch');
        if (sg !== null && gens.get(src) !== Number(sg)) return fail(412);
        const data = faults.corruptCopy > 0 && !/\.bak-/.test(dst) ? (faults.corruptCopy--, Buffer.from('corrupt')) : objects.get(src)!;
        put(dst, data);
        if (faults.failCopyAfterWrite > 0 && !/\.bak-/.test(dst)) { faults.failCopyAfterWrite--; return fail(503); }
        res.end(meta(dst));
      } else if (m && m[1] && req.method === 'GET') {
        const name = decodeURIComponent(m[1]);
        const o = objects.get(name);
        if (!o) return fail(404);
        if (u.searchParams.get('alt') === 'media') {
          if (faults.failDownloads > 0) { faults.failDownloads--; return fail(503); }
          res.end(o);
        } else res.end(meta(name));
      } else if (m && m[1] && req.method === 'DELETE') {
        if (faults.failDeletes > 0) { faults.failDeletes--; return fail(503); }
        const n = decodeURIComponent(m[1]);
        if (!objects.delete(n)) return fail(404);
        gens.delete(n);
        res.statusCode = 204; res.end();
      } else if (m && req.method === 'GET') {
        const prefix = u.searchParams.get('prefix') ?? '';
        const delim = u.searchParams.get('delimiter');
        const names = [...objects.keys()].filter((n) => n.startsWith(prefix));
        if (delim) {
          const prefixes = [...new Set(names.map((n) => n.slice(0, prefix.length + n.slice(prefix.length).indexOf(delim) + 1)))];
          res.end(JSON.stringify({ prefixes }));
        } else res.end(JSON.stringify({ items: names.map((name) => ({ name })) }));
      } else fail(400);
    });
  });
  return new Promise<{ srv: http.Server; url: string; objects: Map<string, Buffer>; faults: typeof faults; seed: (n: string, d: Buffer) => void }>((r) =>
    srv.listen(0, '127.0.0.1', () => r({ srv, url: `http://127.0.0.1:${(srv.address() as { port: number }).port}`, objects, faults, seed: put }))
  );
}

describe('GcsBlobStore adapter (protocol fake only, not a real bucket)', () => {
  const mk = async () => {
    const f = await startFakeGcs();
    const s = new GcsBlobStore({ bucket: 'b', getToken: async () => 't', baseUrl: f.url });
    return { f, s };
  };
  const keys = (f: { objects: Map<string, Buffer> }) => [...f.objects.keys()].sort();

  it('put/get/list/delete round trip under tenants/{uid}/, with isolation, no temp leftovers', async () => {
    const { f, s } = await mk();
    try {
      await s.put('alice', 'audio/a.wav', buf('hello'));
      assert.deepEqual(keys(f), ['tenants/alice/audio/a.wav']);
      assert.equal((await s.get('alice', 'audio/a.wav'))?.toString(), 'hello');
      assert.equal(await s.get('bob', 'audio/a.wav'), null);
      assert.deepEqual(await s.list('alice'), ['audio/a.wav']);
      assert.deepEqual(await s.listOwners(), ['alice']);
      await assert.rejects(s.get('alice', '../bob/x'), (e: StorageError) => e.code === 'INVALID_KEY');
      assert.equal(await s.delete('alice', 'audio/a.wav'), true);
      assert.equal(await s.delete('alice', 'audio/a.wav'), false);
    } finally { f.srv.close(); }
  });
  it('new data is uploaded to a unique temp name first, then copied over; both temp and backup are removed', async () => {
    const { f, s } = await mk();
    try {
      await s.put('alice', 'd.bin', buf('old'));
      f.faults.log.length = 0;
      await s.replace('alice', 'd.bin', buf('new'));
      assert.equal((await s.get('alice', 'd.bin'))?.toString(), 'new');
      assert.deepEqual(keys(f), ['tenants/alice/d.bin']);
      const uploadIdx = f.faults.log.findIndex((l) => l.startsWith('POST o'));
      const copyIdxs = f.faults.log.map((l, i) => (l.startsWith('POST') && /d\.bin/.test(l) ? i : -1)).filter((i) => i >= 0);
      assert.ok(uploadIdx >= 0 && copyIdxs.length >= 2 && copyIdxs.every((i) => i > uploadIdx), f.faults.log.join(' | '));
    } finally { f.srv.close(); }
  });
  it('FAILURE DURING UPLOAD: old object kept, no temp object left', async () => {
    const { f, s } = await mk();
    try {
      await s.put('alice', 'd.bin', buf('old'));
      f.faults.failUploads = 1;
      await assert.rejects(s.replace('alice', 'd.bin', buf('new')), (e: StorageError) => e.code === 'BACKEND');
      assert.equal((await s.get('alice', 'd.bin'))?.toString(), 'old');
      assert.deepEqual(keys(f), ['tenants/alice/d.bin']);
      f.faults.corruptUploads = 1;
      await assert.rejects(s.replace('alice', 'd.bin', buf('newer')), (e: StorageError) => e.code === 'VERIFY_FAILED');
      assert.equal((await s.get('alice', 'd.bin'))?.toString(), 'old');
      assert.deepEqual(keys(f), ['tenants/alice/d.bin']);
    } finally { f.srv.close(); }
  });
  it('FAILURE DURING VERIFICATION (read-back fails): old object kept, temp removed', async () => {
    const { f, s } = await mk();
    try {
      await s.put('alice', 'd.bin', buf('old'));
      f.faults.failDownloads = 1;
      await assert.rejects(s.replace('alice', 'd.bin', buf('new')), (e: StorageError) => e.code === 'BACKEND');
      assert.equal((await s.get('alice', 'd.bin'))?.toString(), 'old');
      assert.deepEqual(keys(f), ['tenants/alice/d.bin']);
    } finally { f.srv.close(); }
  });
  it('FAILURE DURING REPLACE (copy fails): old object kept, temp and backup removed', async () => {
    const { f, s } = await mk();
    try {
      await s.put('alice', 'd.bin', buf('old'));
      f.faults.failBackupCopies = 1;
      await assert.rejects(s.replace('alice', 'd.bin', buf('new')), (e: StorageError) => e.code === 'BACKEND');
      assert.equal((await s.get('alice', 'd.bin'))?.toString(), 'old');
      assert.deepEqual(keys(f), ['tenants/alice/d.bin']);
      f.faults.failCopies = 1; // hits the backup copy first
      await assert.rejects(s.replace('alice', 'd.bin', buf('new')));
      f.faults.failCopies = 0;
      assert.equal((await s.get('alice', 'd.bin'))?.toString(), 'old');
      assert.deepEqual(keys(f), ['tenants/alice/d.bin']);
    } finally { f.srv.close(); }
  });
  it('AMBIGUOUS REPLACE (write happened, response failed): previous object is restored', async () => {
    const { f, s } = await mk();
    try {
      await s.put('alice', 'd.bin', buf('old'));
      f.faults.failCopyAfterWrite = 1;
      await assert.rejects(s.replace('alice', 'd.bin', buf('new')), (e: StorageError) => e.code === 'BACKEND');
      assert.equal((await s.get('alice', 'd.bin'))?.toString(), 'old');
      assert.deepEqual(keys(f), ['tenants/alice/d.bin']);
    } finally { f.srv.close(); }
  });
  it('REPLACE WRITES WRONG BYTES: detected, previous object restored', async () => {
    const { f, s } = await mk();
    try {
      await s.put('alice', 'd.bin', buf('old'));
      f.faults.corruptCopy = 1;
      await assert.rejects(s.replace('alice', 'd.bin', buf('new')), (e: StorageError) => e.code === 'VERIFY_FAILED');
      assert.equal((await s.get('alice', 'd.bin'))?.toString(), 'old');
      assert.deepEqual(keys(f), ['tenants/alice/d.bin']);
    } finally { f.srv.close(); }
  });
  it('CONCURRENT WRITER (generation precondition): the other writer is not overwritten, nothing is lost', async () => {
    const { f, s } = await mk();
    try {
      await s.put('alice', 'd.bin', buf('old'));
      f.faults.raceOnCopy = 1;
      await assert.rejects(s.replace('alice', 'd.bin', buf('new')), (e: StorageError) => e.code === 'CONFLICT');
      assert.equal((await s.get('alice', 'd.bin'))?.toString(), 'written by someone else');
      assert.deepEqual(keys(f), ['tenants/alice/d.bin']);
    } finally { f.srv.close(); }
  });
  it('first write of a new key works without a backup; failed first write leaves nothing', async () => {
    const { f, s } = await mk();
    try {
      f.faults.failUploads = 1;
      await assert.rejects(s.put('alice', 'n.bin', buf('x')));
      assert.equal(f.objects.size, 0);
      f.faults.corruptUploads = 1;
      await assert.rejects(s.put('alice', 'n.bin', buf('x')), (e: StorageError) => e.code === 'VERIFY_FAILED');
      assert.equal(f.objects.size, 0);
      await s.put('alice', 'n.bin', buf('x'));
      assert.deepEqual(keys(f), ['tenants/alice/n.bin']);
    } finally { f.srv.close(); }
  });
  it('temp cleanup failure is not fatal and never touches the real object; list hides temp names', async () => {
    const { f, s } = await mk();
    try {
      await s.put('alice', 'd.bin', buf('old'));
      f.faults.failDeletes = 2;
      const origErr = console.error; console.error = () => undefined;
      try { await s.replace('alice', 'd.bin', buf('new')); } finally { console.error = origErr; }
      assert.equal((await s.get('alice', 'd.bin'))?.toString(), 'new');
      assert.ok(f.objects.size > 1, 'temp objects are left (harmless) when delete fails');
      assert.deepEqual(await s.list('alice'), ['d.bin']);
    } finally { f.srv.close(); }
  });
});

describe('restartable, non-destructive migration', () => {
  it('interrupted run resumes, verifies, repairs a corrupted target copy, and never touches the source', async () => {
    const source = new LocalBlobStore(path.join(tmp, 'mig-src'));
    const target = new LocalBlobStore(path.join(tmp, 'mig-dst'));
    for (const o of ['alice', 'bob']) for (let i = 0; i < 4; i++) await source.put(o, `f${i}.bin`, buf(`${o}-${i}`));
    const manifestPath = path.join(tmp, 'mig.jsonl');
    const first = await migrateBlobs({ source, target, manifestPath, stopAfter: 3 }); // simulated crash
    assert.equal(first.copied, 3);
    fs.appendFileSync(manifestPath, '{"o":"alice","k":"torn'); // torn manifest line from the crash
    // corrupt one already-copied target file: the rerun must notice and repair it
    await target.put('alice', 'f0.bin', buf('CORRUPTED'));
    const second = await migrateBlobs({ source, target, manifestPath });
    assert.equal(second.failed.length, 0);
    assert.equal(second.total, 8);
    for (const o of ['alice', 'bob']) for (let i = 0; i < 4; i++) {
      assert.equal((await target.get(o, `f${i}.bin`))?.toString(), `${o}-${i}`);
      assert.equal((await source.get(o, `f${i}.bin`))?.toString(), `${o}-${i}`, 'source untouched');
    }
    const third = await migrateBlobs({ source, target, manifestPath });
    assert.equal(third.copied, 0);
    assert.equal(third.skippedAlreadyDone, 8);
  });
  it('dry run copies nothing', async () => {
    const source = new LocalBlobStore(path.join(tmp, 'dry-src'));
    const target = new LocalBlobStore(path.join(tmp, 'dry-dst'));
    await source.put('alice', 'a.bin', buf('1'));
    const r = await migrateBlobs({ source, target, manifestPath: path.join(tmp, 'dry.jsonl'), dryRun: true });
    assert.equal(r.copied, 1);
    assert.deepEqual(await target.listOwners(), []);
  });
});
