// Mandate 20.6: a video project from creation to a verified file. Project state lives in the draft store (so it
// survives a closed browser), the export is the real ffmpeg path, and an interrupted export must leave the
// project exactly as it was so the owner can carry on.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DraftStore } from '../draftStore.ts';
import { exportScenesToMp4 } from '../videoExporter.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vidflow-'));
const UID = 'demo-user';
const DRAFT = 'video-project-1';

interface Project { title: string; voice: string; scenes: Array<{ png: string; durationSec: number; caption: string }> }

const project = (scenes: number, voice = 'ar-female-1'): Project => ({
  title: 'قصة بدر',
  voice,
  scenes: Array.from({ length: scenes }, (_, i) => ({ png: `slide-${i + 1}.png`, durationSec: 3, caption: `مشهد ${i + 1}` })),
});

const pngFile = (dir: string) => {
  const p = path.join(dir, 'slide.png');
  execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180', '-frames:v', '1', p]);
  return p;
};

test('20.6 creating a project: it is stored and reads back exactly as written', async () => {
  const dir = tmp();
  const store = new DraftStore(dir);
  const saved = await store.save(UID, DRAFT, project(2), null);
  assert.equal(saved.revision, 1);
  const got = store.get(UID, DRAFT);
  assert.equal(got.restoredFrom, 'head');
  assert.deepEqual(got.content, project(2));
});

test('20.6 editing scenes: a second save is a new revision and keeps the earlier one', async () => {
  const dir = tmp();
  const store = new DraftStore(dir);
  await store.save(UID, DRAFT, project(2), null);
  const second = await store.save(UID, DRAFT, project(3), 1);
  assert.equal(second.revision, 2);
  const got = store.get(UID, DRAFT) as { content: Project; revision: number };
  assert.equal(got.revision, 2);
  assert.equal(got.content.scenes.length, 3);
  assert.ok(fs.existsSync(path.join(dir, 'tenants', UID, 'drafts', DRAFT, 'v000001.json')), 'the first version is still on disk');
});

test('20.6 changing the voice: the new voice is what reads back', async () => {
  const dir = tmp();
  const store = new DraftStore(dir);
  await store.save(UID, DRAFT, project(2), null);
  await store.save(UID, DRAFT, project(2, 'ar-male-2'), 1);
  const got = store.get(UID, DRAFT) as { content: Project };
  assert.equal(got.content.voice, 'ar-male-2');
});

test('20.6 an interrupted export leaves the project untouched, so work can continue', async () => {
  const dir = tmp();
  const store = new DraftStore(dir);
  await store.save(UID, DRAFT, project(1), null);
  const png = pngFile(dir);
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(() => exportScenesToMp4({
    ownerId: UID, projectId: DRAFT, width: 320, height: 180, dataDir: dir, signal: ac.signal,
    scenes: [{ pngDataUrl: `data:image/png;base64,${fs.readFileSync(png).toString('base64')}`, durationSec: 3 }],
  }));
  const after = store.get(UID, DRAFT) as { revision: number; content: Project };
  assert.equal(after.revision, 1, 'the project did not change because an export failed');
  assert.equal(after.content.scenes.length, 1);
});

test('20.6 resuming: the same project exports after the failure, and the file is checked with ffprobe', async () => {
  const dir = tmp();
  const store = new DraftStore(dir);
  await store.save(UID, DRAFT, project(1), null);
  const png = pngFile(dir);
  const out = await exportScenesToMp4({
    ownerId: UID, projectId: DRAFT, width: 320, height: 180, dataDir: dir,
    scenes: [{ pngDataUrl: `data:image/png;base64,${fs.readFileSync(png).toString('base64')}`, durationSec: 3 }],
  });
  const file = path.join(dir, 'tenants', UID, 'videos', out.fileName);
  assert.ok(fs.existsSync(file), 'the exported file exists');
  assert.ok(out.sizeBytes > 0);
  const probe = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height', '-of', 'json', file], { encoding: 'utf8' });
  const meta = JSON.parse(probe) as { format: { duration: string }; streams: Array<{ codec_type: string; width?: number; height?: number }> };
  const duration = Number(meta.format.duration);
  assert.ok(duration >= 2.5 && duration <= 4.5, `the file is about as long as the scene: ${duration}`);
  const video = meta.streams.find((s) => s.codec_type === 'video');
  assert.ok(video, 'the file has a video stream');
  assert.equal(video!.width, 320);
  assert.equal(video!.height, 180);
});

test('20.6 a closed browser: losing the manifest does not lose the project', async () => {
  const dir = tmp();
  const store = new DraftStore(dir);
  await store.save(UID, DRAFT, project(2), null);
  await store.save(UID, DRAFT, project(3), 1);
  fs.rmSync(path.join(dir, 'tenants', UID, 'drafts', DRAFT, 'manifest.json'), { force: true });
  const got = store.get(UID, DRAFT) as { revision: number; content: Project };
  assert.equal(got.revision, 2, 'the newest version file is still found without its manifest');
  assert.equal(got.content.scenes.length, 3);
});

test('20.6 restoring state: a damaged newest version falls back to the last intact one and says so', async () => {
  const dir = tmp();
  const store = new DraftStore(dir);
  await store.save(UID, DRAFT, project(2), null);
  await store.save(UID, DRAFT, project(3), 1);
  fs.writeFileSync(path.join(dir, 'tenants', UID, 'drafts', DRAFT, 'v000002.json'), '{"rev":2,"content":"tampered"}');
  const got = store.get(UID, DRAFT);
  assert.equal(got.revision, 1, 'the older intact version is served');
  assert.equal(got.restoredFrom, 'older-version');
  assert.deepEqual(got.skippedCorrupt, [2], 'the damaged revision is reported, not hidden');
  assert.equal((got.content as Project).scenes.length, 2);
});
