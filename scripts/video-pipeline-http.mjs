// HTTP-level proof of the 12-stage video pipeline against the running demo server (:3120), no browser.
// Usage: node scripts/video-pipeline-http.mjs a   (create + run + approve, saves the id)
//        node scripts/video-pipeline-http.mjs b   (after a server restart: the project is still there with its stages)
import fs from 'node:fs';
const B = 'http://127.0.0.1:3120'; const H = { Authorization: 'Bearer demo.demo-user', 'Content-Type': 'application/json' };
const call = async (m, p, body) => { const r = await fetch(B + p, { method: m, headers: H, body: body ? JSON.stringify(body) : undefined }); let j = null; try { j = await r.json(); } catch {} return { s: r.status, j }; };
const sum = (j) => Object.entries(j.stages).map(([k, v]) => `${k}:${v.status}`).join(' ');
let bad = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) bad++; };
const phase = process.argv[2];
if (phase === 'a') {
  const st = await call('GET', '/api/library/starter'); const book = (st.j.books || st.j.starter || st.j)[0] ?? null;
  const bookId = book?.bookId ?? book?.id; console.log('starter book:', bookId, book?.title ?? book?.bookTitle);
  const c = await call('POST', '/api/video-pipeline', { mode: 'auto', source: { kind: 'book', bookId }, settings: { durationSec: 60, maxScenes: 6 } });
  console.log('create:', c.s, c.j && sum(c.j)); ok(c.s === 201 && c.j.stages.scenes.status === 'done' && c.j.stages.preview.status === 'needs_review', 'auto run reaches preview with scenes done');
  ok(c.j.stages.voice.status === 'skipped' && c.j.stages.export.status === 'pending', 'voice skipped (no paid voice), export still pending');
  ok(c.j.artifacts.scenes.every((s) => /ص /.test(s.sourceCitation)), `all ${c.j.artifacts.scenes.length} scenes carry a page citation`);
  const early = await call('POST', `/api/video-pipeline/${c.j.id}/stages/export/complete`, { videoUrl: '/x/a.mp4' }); ok(early.s === 409, `export before preview approval refused (${early.s} ${early.j?.code})`);
  const bad1 = await call('POST', '/api/video-pipeline', { source: { kind: 'story', bookId } }); ok(bad1.s === 400 && bad1.j.code === 'SOURCE_NOT_SUPPORTED', 'story source refused honestly');
  const bad2 = await call('GET', '/api/video-pipeline/vp_nope'); ok(bad2.s === 404, 'unknown project 404');
  const noauth = await fetch(B + '/api/video-pipeline'); ok(noauth.status === 401, `no token => ${noauth.status}`);
  const i = await call('POST', '/api/video-pipeline', { mode: 'interactive', source: { kind: 'book', bookId }, settings: { maxScenes: 4 } });
  console.log('interactive after create:', i.j && sum(i.j)); ok(i.j.stages.script.status === 'needs_review', 'interactive stops at script');
  await call('POST', `/api/video-pipeline/${i.j.id}/stages/script/approve`); const r2 = await call('POST', `/api/video-pipeline/${i.j.id}/run`);
  ok(r2.j.stages.scenes.status === 'needs_review', 'then stops at scenes');
  const sc = r2.j.artifacts.scenes; const ed = await call('PUT', `/api/video-pipeline/${i.j.id}/scenes`, { scenes: sc.map((s, k) => ({ sceneId: s.sceneId, ...(k === 0 ? { narrationText: 'نص عدّله المالك', durationSec: 8 } : {}), backdropImage: '/etc/passwd' })) });
  ok(ed.s === 200 && ed.j.artifacts.scenes[0].userEdited === true && ed.j.artifacts.scenes[0].backdropImage === sc[0].backdropImage, 'scene edit saved; injected backdrop ignored');
  fs.writeFileSync('/tmp/vp-ids.json', JSON.stringify({ auto: c.j.id, inter: i.j.id }));
} else {
  const { auto, inter } = JSON.parse(fs.readFileSync('/tmp/vp-ids.json', 'utf8'));
  const a = await call('GET', `/api/video-pipeline/${auto}`); console.log('after restart auto:', a.s, a.j && sum(a.j)); ok(a.s === 200 && a.j.stages.scenes.status === 'done' && a.j.artifacts.scenes.length > 0, 'auto project still has its stages and scenes after the server restarted');
  const ap = await call('POST', `/api/video-pipeline/${auto}/stages/preview/approve`); ok(ap.s === 200, 'preview approved');
  const ex = await call('POST', `/api/video-pipeline/${auto}/stages/export/complete`, { videoUrl: '/exports/demo.mp4' }); ok(ex.s === 200 && ex.j.progress.settled === 12, `export marked done by the studio report; progress ${ex.j?.progress?.settled}/12`);
  const it = await call('GET', `/api/video-pipeline/${inter}`); ok(it.j.artifacts.scenes[0].userEdited === true && it.j.stages.scenes.status === 'needs_review', 'interactive project kept its edit across the restart');
  const rd = await call('POST', `/api/video-pipeline/${inter}/stages/scenes/redo`); ok(rd.j.stages.scenes.status === 'pending' && !rd.j.artifacts.scenes, 'redo drops the scenes');
  const ls = await call('GET', '/api/video-pipeline'); ok(ls.j.projects.length >= 2, `list shows ${ls.j.projects.length} projects`);
  const ac = await call('GET', '/api/account/export'); ok(Array.isArray(ac.j.videoPipeline) && ac.j.videoPipeline.length >= 2, 'account export includes the video projects');
  for (const p of ls.j.projects) await call('DELETE', `/api/video-pipeline/${p.id}`);
}
console.log(bad ? `FAILURES: ${bad}` : 'ALL PASS'); process.exit(bad ? 1 : 0);
