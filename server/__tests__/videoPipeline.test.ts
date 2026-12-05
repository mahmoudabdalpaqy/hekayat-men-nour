import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { VideoPipelineStore, STAGES, PipelineError, progressOf, type BookForPipeline } from '../videoPipeline.ts';

const sentences = [
  'كان أهل مكة يعظمون البيت الحرام ويقصدونه من كل أنحاء الجزيرة في مواسم الحج',
  'وكانت قريش تتولى سقاية الحجيج ورفادتهم وتقوم على خدمة البيت وسدانته',
  'وتحدث المؤرخون عن تجارة قريش ورحلتيها في الشتاء والصيف إلى الشام واليمن',
  'ثم بدأت الدعوة في مكة سرا ثلاث سنين ثم أمر بإظهارها فجهر بها أمام قومه',
  'وهاجر المسلمون إلى المدينة فآخى بين المهاجرين والأنصار وبنى المسجد في أول مقامه',
  'وكتب كتابا بين المهاجرين والأنصار وادع فيه اليهود وعاهدهم على دينهم وأموالهم',
];
const book = (): BookForPipeline => ({
  bookTitle: 'كتاب تجريبي',
  chunks: sentences.map((t, i) => ({ chunkId: `c${i}`, text: `${t}. ${sentences[(i + 1) % sentences.length]}.`, pdfPageNumber: i + 1, printedPageNumber: String(i + 1) })),
});
const mk = (loadBook: (u: string, b: string) => Promise<BookForPipeline | null> = async () => book()) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-'));
  return { root, store: new VideoPipelineStore(root, { loadBook }) };
};
const src = { kind: 'book', bookId: 'b1' };

test('auto mode runs the server stages, stops at preview for a human look, and never exports by itself', async () => {
  const { store } = mk();
  const rec = await store.create('u1', { source: src, mode: 'auto' });
  const out = await store.run('u1', rec.id);
  const st = (s: string) => out.stages[s as (typeof STAGES)[number]].status;
  for (const s of ['source', 'extract', 'summary', 'script', 'scenes', 'visuals', 'titles', 'subtitles', 'sources']) assert.equal(st(s), 'done', s);
  assert.equal(st('voice'), 'skipped');
  assert.equal(st('preview'), 'needs_review');
  assert.equal(st('export'), 'pending');
  assert.ok((out.artifacts.scenes?.length ?? 0) > 0);
  assert.ok(out.artifacts.scenes!.every((s) => /ص \d+/.test(s.sourceCitation)), 'every scene keeps its page');
  assert.ok(out.artifacts.srt && out.artifacts.srt.segments > 0);
  assert.deepEqual(progressOf(out), { settled: 10, total: 12, next: 'preview' });
});

test('export is refused until preview is approved, then needs a local address', async () => {
  const { store } = mk();
  const rec = await store.create('u1', { source: src });
  await store.run('u1', rec.id);
  await assert.rejects(store.complete('u1', rec.id, 'export', '/exports/a.mp4'), (e: PipelineError) => e.code === 'EARLIER_STAGE_OPEN');
  await store.approve('u1', rec.id, 'preview');
  await assert.rejects(store.complete('u1', rec.id, 'export', 'https://evil.example/x.mp4'), (e: PipelineError) => e.code === 'BAD_INPUT');
  await assert.rejects(store.complete('u1', rec.id, 'export', '/a/../../etc/passwd'), (e: PipelineError) => e.code === 'BAD_INPUT');
  const done = await store.complete('u1', rec.id, 'export', '/exports/a.mp4');
  assert.equal(done.stages.export.status, 'done');
  assert.deepEqual(progressOf(done), { settled: 12, total: 12, next: null });
});

test('interactive mode stops after script, scenes, voice, titles and subtitles until approved', async () => {
  const { store } = mk();
  const rec = await store.create('u1', { source: src, mode: 'interactive' });
  const seen: string[] = [];
  let cur = await store.run('u1', rec.id);
  for (let i = 0; i < 10; i++) {
    const waiting = STAGES.find((s) => cur.stages[s].status === 'needs_review');
    if (!waiting) break;
    seen.push(waiting);
    if (waiting === 'preview') break;
    await store.approve('u1', rec.id, waiting);
    cur = await store.run('u1', rec.id);
  }
  assert.deepEqual(seen, ['script', 'scenes', 'voice', 'titles', 'subtitles', 'preview']);
});

test('editing scenes keeps pages and visuals, marks edited text, and restarts the later stages', async () => {
  const { store } = mk();
  const rec = await store.create('u1', { source: src, mode: 'interactive' });
  await store.run('u1', rec.id); await store.approve('u1', rec.id, 'script'); await store.run('u1', rec.id);
  const before = store.get('u1', rec.id).artifacts.scenes!;
  const edited = await store.editScenes('u1', rec.id, [{ sceneId: before[0].sceneId, narrationText: 'نص كتبه المالك بنفسه', durationSec: 9, backdropImage: '/etc/passwd', sourceCitation: 'مزيف' }, ...before.slice(1).map((s) => ({ sceneId: s.sceneId }))]);
  const s0 = edited.artifacts.scenes![0];
  assert.equal(s0.narrationText, 'نص كتبه المالك بنفسه');
  assert.equal(s0.userEdited, true);
  assert.equal(s0.durationSec, 9);
  assert.equal(s0.backdropImage, before[0].backdropImage, 'visual path cannot be injected');
  assert.equal(s0.sourceCitation, before[0].sourceCitation, 'citation cannot be rewritten');
  assert.equal(edited.stages.scenes.status, 'needs_review');
  assert.equal(edited.stages.subtitles.status, 'pending');
  assert.equal(edited.artifacts.srt, undefined);
  await assert.rejects(store.editScenes('u1', rec.id, [{ sceneId: 'nope' }]), (e: PipelineError) => e.code === 'BAD_INPUT');
});

test('a crash in the middle keeps finished stages; a stuck "running" stage runs again; failures are named', async () => {
  let fail = true;
  const { store, root } = mk(async (_u, b) => (b === 'gone' ? null : fail ? null : book()));
  const rec = await store.create('u1', { source: src });
  const failed = await store.run('u1', rec.id);
  assert.equal(failed.stages.source.status, 'failed');
  assert.match(failed.stages.source.error ?? '', /library/);
  fail = false;
  const ok = await store.run('u1', rec.id);
  assert.equal(ok.stages.source.status, 'done');
  // simulate a kill while "summary" was running
  const f = path.join(root, 'tenants', 'u1', 'video-pipeline', `${rec.id}.json`);
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  j.stages.summary = { status: 'running', updatedAt: new Date().toISOString() };
  fs.writeFileSync(f, JSON.stringify(j));
  const fresh = new VideoPipelineStore(root, { loadBook: async () => book() });
  assert.equal(fresh.get('u1', rec.id).stages.summary.status, 'pending');
  assert.equal(fresh.get('u1', rec.id).stages.extract.status, 'done');
});

test('redo restarts the stage and everything after it; only voice can be skipped', async () => {
  const { store } = mk();
  const rec = await store.create('u1', { source: src });
  await store.run('u1', rec.id);
  const r = await store.redo('u1', rec.id, 'scenes');
  assert.equal(r.stages.summary.status, 'done');
  assert.equal(r.stages.scenes.status, 'pending');
  assert.equal(r.artifacts.scenes, undefined);
  assert.equal(r.artifacts.summaryLines !== undefined, true);
  await assert.rejects(store.skip('u1', rec.id, 'subtitles'), (e: PipelineError) => e.code === 'NOT_SKIPPABLE');
});

test('projects are private to their owner, sources are validated, a topic or range is required where needed', async () => {
  const { store } = mk();
  const rec = await store.create('u1', { source: src });
  assert.throws(() => store.get('u2', rec.id), (e: PipelineError) => e.code === 'NOT_FOUND');
  assert.equal(store.list('u2').length, 0);
  await assert.rejects(store.create('u1', { source: { kind: 'story', bookId: 'b1' } }), (e: PipelineError) => e.code === 'SOURCE_NOT_SUPPORTED');
  await assert.rejects(store.create('u1', { source: { kind: 'pages', bookId: 'b1' } }), (e: PipelineError) => e.code === 'BAD_INPUT');
  await assert.rejects(store.create('u1', { source: { kind: 'topic', bookId: 'b1' } }), (e: PipelineError) => e.code === 'BAD_INPUT');
  await assert.rejects(store.create('u1', { source: { kind: 'book', bookId: '../x' } }), (e: PipelineError) => e.code === 'BAD_INPUT');
  const pages = await store.create('u1', { source: { kind: 'pages', bookId: 'b1', fromPage: 2, toPage: 3 } });
  const out = await store.run('u1', pages.id);
  assert.ok(out.artifacts.scenes!.every((s) => s.sourcePage >= 2 && s.sourcePage <= 3), 'scenes stay inside the chosen pages');
  await store.remove('u1', pages.id);
  assert.throws(() => store.get('u1', pages.id), (e: PipelineError) => e.code === 'NOT_FOUND');
});
