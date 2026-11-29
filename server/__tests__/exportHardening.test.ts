import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import {
  EXPORT_LIMITS,
  __exportSlotStateForTests,
  exportScenesToMp4,
  readImageDimensions,
  sweepStaleRenderDirs,
  withExportSlot,
} from '../videoExporter.ts';

function fakePng(width: number, height: number): Buffer {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}
const asUrl = (b: Buffer) => `data:image/png;base64,${b.toString('base64')}`;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'exp-'));

test('readImageDimensions reads PNG and JPEG headers', () => {
  assert.deepEqual(readImageDimensions(fakePng(640, 360)), { width: 640, height: 360 });
  const dir = tmp();
  const jpg = path.join(dir, 'a.jpg');
  execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=red:s=320x200', '-frames:v', '1', jpg]);
  assert.deepEqual(readImageDimensions(fs.readFileSync(jpg)), { width: 320, height: 200 });
  assert.equal(readImageDimensions(Buffer.from('not an image')), null);
});

test('decompression-bomb image (tiny file, huge declared size) is rejected before ffmpeg runs', async () => {
  const dir = tmp();
  await assert.rejects(
    exportScenesToMp4({ ownerId: 'u1', projectId: 'p1', width: 640, height: 360, scenes: [{ pngDataUrl: asUrl(fakePng(60000, 60000)), durationSec: 3 }], dataDir: dir }),
    /أبعاد صورة المشهد/
  );
});

test('temp render folder is removed after a failed export', async () => {
  const dir = tmp();
  await assert.rejects(
    exportScenesToMp4({ ownerId: 'u1', projectId: 'p2', width: 640, height: 360, scenes: [{ pngDataUrl: asUrl(fakePng(60000, 1)), durationSec: 3 }], dataDir: dir })
  );
  const tmpRender = path.join(dir, 'tenants', 'u1', 'tmp_render');
  assert.deepEqual(fs.readdirSync(tmpRender), []);
});

test('total duration over the cap is rejected', async () => {
  const dir = tmp();
  const scenes = Array.from({ length: 20 }, () => ({ pngDataUrl: asUrl(fakePng(64, 64)), durationSec: 120 }));
  await assert.rejects(
    exportScenesToMp4({ ownerId: 'u1', projectId: 'p3', width: 640, height: 360, scenes, dataDir: dir }),
    /مدة الفيديو الإجمالية/
  );
  assert.ok(EXPORT_LIMITS.maxTotalDurationSec === 1800);
});

test('an already-aborted signal stops a real export without leaving files', async () => {
  const dir = tmp();
  const png = path.join(dir, 's.png');
  execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180', '-frames:v', '1', png]);
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    exportScenesToMp4({
      ownerId: 'u2', projectId: 'p4', width: 320, height: 180,
      scenes: [{ pngDataUrl: `data:image/png;base64,${fs.readFileSync(png).toString('base64')}`, durationSec: 3 }],
      dataDir: dir, signal: ac.signal,
    })
  );
  assert.deepEqual(fs.readdirSync(path.join(dir, 'tenants', 'u2', 'tmp_render')), []);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'tenants', 'u2', 'videos')), []);
});

test('export slots: one render per user, two in total, slot freed after errors', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const first = withExportSlot(() => gate, 'userA');
  await assert.rejects(withExportSlot(async () => 1, 'userA'), (e: { status?: number }) => e.status === 429);
  const second = withExportSlot(() => gate, 'userB');
  await assert.rejects(withExportSlot(async () => 1, 'userC'), (e: { status?: number }) => e.status === 503);
  assert.deepEqual(__exportSlotStateForTests(), { active: 2, owners: 2 });
  release();
  await Promise.all([first, second]);
  await assert.rejects(withExportSlot(async () => { throw new Error('boom'); }, 'userA'), /boom/);
  assert.deepEqual(__exportSlotStateForTests(), { active: 0, owners: 0 });
});

test('stale render folders are swept, fresh ones are kept', () => {
  const dir = tmp();
  const t = path.join(dir, 'tenants', 'u9', 'tmp_render');
  fs.mkdirSync(path.join(t, 'old'), { recursive: true });
  fs.mkdirSync(path.join(t, 'fresh'), { recursive: true });
  const old = new Date(Date.now() - 3 * 3600_000);
  fs.utimesSync(path.join(t, 'old'), old, old);
  assert.equal(sweepStaleRenderDirs(dir), 1);
  assert.deepEqual(fs.readdirSync(t), ['fresh']);
});
