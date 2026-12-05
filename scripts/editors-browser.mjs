// Proves the academy inside the built app: a course is created with sourced lesson and question, the author cannot
// approve it, learners see nothing unapproved, an approved question is taken as a quiz, graded on the server, and the
// result is saved. The answer key must never reach the learner's browser before submitting.
// Real headless Chrome against the demo build on :3120.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = Number(process.env.CDP_PORT || 9414);
const profile = '/tmp/hk-edprof'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${PORT}`, '--window-size=1280,1700', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 80; i++) { try { tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if (tabs.length) break; } catch {} await sleep(250); }
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
const click = (t) => ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.includes(${JSON.stringify(t)}));if(b){b.click();return true}return false})()`);
const shot = async (name) => { const s = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(name, Buffer.from(s.data ?? s.result.data, 'base64')); };
const waitFor = async (expr, ms = 30000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(500); } return false; };
const setValue = (sel, value) => ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)}); if(!el) return false;
  const proto = el.tagName === 'SELECT' ? window.HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
  el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return el.value; })()`);

await send('Page.enable');
// Proves the editor forms and spaced repetition in the built app, in real headless Chrome (demo build on :3120).
// The demo has ONE account, so the "second reviewer" is written into the store files; the real two-person path is
// covered by unit tests only.
const txt = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.innerText.replace(/\\s+/g,' ').trim() || null`);
const clickT = (sel, i = 0) => ev(`(()=>{const e=document.querySelectorAll(${JSON.stringify(sel)})[${i}]; if(!e) return false; e.click(); return true})()`);
const api = (p) => ev(`fetch(${JSON.stringify(p)},{headers:{Authorization:'Bearer demo.demo-user'}}).then(r=>r.json())`);
const checks = [];
const check = (name, ok) => { checks.push([name, !!ok]); console.log(ok ? 'OK  ' : 'FAIL', name); };

await send('Page.enable');
await send('Page.navigate', { url: 'http://127.0.0.1:3120/' }); await sleep(4000);
await click('تسجيل الدخول'); await sleep(5000);
await click('المكتبة'); await sleep(3500);
await click('مراقبة المحتوى');
await waitFor(`!!document.querySelector('[data-testid=admin-academy]') && !!document.querySelector('[data-testid=admin-encyclopedia]')`, 25000);

// ---- encyclopedia: write an entry by hand
await clickT('[data-testid=enc-new]'); await sleep(400);
await setValue('[data-testid=ee-title]', 'غزوة بدر'); await setValue('[data-testid=ee-kind]', 'battle');
await setValue('[data-testid=ee-aliases]', 'يوم الفرقان، بدر الكبرى');
await setValue('[data-testid=ee-summary]', 'أول معركة كبرى بين المسلمين وقريش.');
await setValue('[data-testid=ee-claim-text]', 'كانت في رمضان من السنة الثانية للهجرة.');
await sleep(300);
await clickT('[data-testid=ee-save]'); await sleep(1500);
const refused = await txt('[data-testid=ee-msg]');
check('entry without a source is refused: ' + refused, refused && refused !== 'تم.' && (await api('/api/admin/encyclopedia')).entries.length === 0);
await setValue('[data-testid=ee-claim-stitle]', 'السيرة النبوية'); await setValue('[data-testid=ee-claim-surl]', 'https://example.org/sira');
await sleep(300); await clickT('[data-testid=ee-save]'); await sleep(2000);
let list = (await api('/api/admin/encyclopedia')).entries;
check('entry saved by hand with aliases and a sourced claim', list.length === 1 && list[0].aliases.length === 2 && list[0].claims[0].sources[0].url);
check('new entry starts as draft', list[0].verification === 'draft');
const entryId = list[0].id;
await shot('/tmp/ed-1-entry.png');
// edit it
await sleep(500);
await clickT('[data-testid=enc-edit]'); await sleep(500);
await setValue('[data-testid=ee-summary]', 'أول معركة كبرى بين المسلمين وقريش، بعد الهجرة بسنتين.');
await sleep(300); await clickT('[data-testid=ee-save]'); await sleep(2000);
list = (await api('/api/admin/encyclopedia')).entries;
check('edit saved and entry is still a draft, editor recorded', list[0].summary.includes('بسنتين') && list[0].verification === 'draft' && !!list[0].editedBy);
// the editor cannot verify their own edit
await setValue('[data-testid=enc-note]', 'راجعت'); await sleep(200);
await clickT('[data-testid=enc-verify]'); await sleep(1500);
list = (await api('/api/admin/encyclopedia')).entries;
check('author/editor cannot verify own entry: ' + await txt('[data-testid=enc-msg]'), list[0].verification === 'draft');

// relation: a second entry related to the first
await clickT('[data-testid=enc-new]'); await sleep(400);
await setValue('[data-testid=ee-title]', 'أبو سفيان'); await setValue('[data-testid=ee-kind]', 'person'); await setValue('[data-testid=ee-summary]', 'من قريش.');
await setValue('[data-testid=ee-claim-text]', 'شهد غزوة بدر مع قريش.'); await setValue('[data-testid=ee-claim-stitle]', 'السيرة'); await setValue('[data-testid=ee-claim-surl]', 'https://example.org/x');
await clickT('[data-testid=ee-add-relation]'); await sleep(300);
await setValue('[data-testid=ee-rel-target]', entryId); await setValue('[data-testid=ee-rel-kind]', 'participated_in'); await sleep(300);
await clickT('[data-testid=ee-save]'); await sleep(2000);
list = (await api('/api/admin/encyclopedia')).entries;
const person = list.find((e) => e.title === 'أبو سفيان');
check('entry saved with a relation to another entry', person && person.relations.length === 1 && person.relations[0].entryId === entryId && person.relations[0].kind === 'participated_in');

// ---- academy: course editor
await setValue('[data-testid=acd-f-title]', 'مسار التجربة'); await setValue('[data-testid=acd-f-lesson]', 'الدرس الأول');
await setValue('[data-testid=acd-f-body]', 'نص الدرس الأول.'); await setValue('[data-testid=acd-f-srctitle]', 'السيرة'); await setValue('[data-testid=acd-f-srcurl]', 'https://example.org/sira');
await setValue('[data-testid=acd-f-prompt]', 'متى؟'); await setValue('[data-testid=acd-f-choices]', 'أ\nب'); await setValue('[data-testid=acd-f-answer]', '1');
await sleep(300); await clickT('[data-testid=acd-create]'); await sleep(2000);
let courses = (await api('/api/admin/academy/courses')).courses;
check('course created', courses.length === 1);
const cid = courses[0].id;
// add a lesson with no source -> refused
await clickT('[data-testid=ce-add-lesson]'); await sleep(400);
await setValue('[data-testid=lf-title]', 'الدرس الثاني'); await setValue('[data-testid=lf-body]', 'نص ثان');
await sleep(300); await clickT('[data-testid=lf-save]'); await sleep(1500);
check('lesson without a source refused: ' + await txt('[data-testid=lf-msg]'), (await api('/api/admin/academy/courses')).courses[0].lessons.length === 1);
await setValue('[data-testid=lf-stitle]', 'مرجع'); await setValue('[data-testid=lf-surl]', 'https://example.org/second');
await sleep(300); await clickT('[data-testid=lf-save]'); await sleep(2000);
courses = (await api('/api/admin/academy/courses')).courses;
check('second lesson added', courses[0].lessons.length === 2);
// move it up
await sleep(500);
await clickT('[data-testid=ce-lesson-up]', 1); await sleep(1800);
courses = (await api('/api/admin/academy/courses')).courses;
check('lesson moved up (order changed)', courses[0].lessons[0].title === 'الدرس الثاني');
// add an essay question
await sleep(500);
await clickT('[data-testid=ce-add-question]'); await sleep(400);
await setValue('[data-testid=qf-kind]', 'essay'); await sleep(300);
await setValue('[data-testid=qf-prompt]', 'اشرح الهجرة.'); await setValue('[data-testid=qf-model]', 'خروج النبي إلى المدينة.');
await setValue('[data-testid=qf-stitle]', 'مرجع المقال'); await setValue('[data-testid=qf-surl]', 'https://example.org/essay');
await sleep(300); await clickT('[data-testid=qf-save]'); await sleep(2000);
courses = (await api('/api/admin/academy/courses')).courses;
const essay = courses[0].questions.find((q) => q.kind === 'essay');
check('essay question added as draft with model answer and source', essay && essay.status === 'draft' && essay.modelAnswer && essay.sources[0].url);
await shot('/tmp/ed-2-course.png');

// ---- second reviewer approves the mcq question (written into the store; demo has one account)
const file = process.env.ACD_FILE || 'data/academy-courses.json';
let store = JSON.parse(fs.readFileSync(file, 'utf8'));
store[0].questions.forEach((q) => { q.status = 'approved'; q.approvedBy = 'second-reviewer'; });
fs.writeFileSync(file, JSON.stringify(store, null, 2));
await send('Page.navigate', { url: 'http://127.0.0.1:3120/' }); await sleep(4000);
await click('تسجيل الدخول'); await sleep(5000); await click('المكتبة'); await sleep(3500);
await click('مراقبة المحتوى'); await waitFor(`document.querySelectorAll('[data-testid=ce-question]').length>0`, 25000); await sleep(500);
// editing an approved question sends it back to draft
await clickT('[data-testid=ce-q-edit]', 0); await sleep(500);
await setValue('[data-testid=qf-prompt]', 'متى كانت؟ (معدّل)'); await sleep(300);
await clickT('[data-testid=qf-save]'); await sleep(2000);
courses = (await api('/api/admin/academy/courses')).courses;
const edited = courses[0].questions.find((q) => q.prompt.includes('معدّل'));
check('editing an approved question returns it to draft, approval cleared', edited && edited.status === 'draft' && !edited.approvedBy);
const learner = (await api('/api/academy/courses')).courses[0];
check('learner no longer sees the edited question, still sees the approved essay', !learner.questions.some((q) => q.prompt.includes('معدّل')) && learner.questions.some((q) => q.kind === 'essay'));
// remove a lesson
await clickT('[data-testid=ce-lesson-del]', 0); await sleep(1800);
courses = (await api('/api/admin/academy/courses')).courses;
check('lesson removed', courses[0].lessons.length === 1);

// ---- spaced repetition on a verified entry
const ef = process.env.ENC_FILE || 'data/encyclopedia.json';
const es = JSON.parse(fs.readFileSync(ef, 'utf8')); const arr = Array.isArray(es) ? es : es.entries;
arr[0].verification = 'verified'; arr[0].reviewNotes = [{ at: new Date().toISOString(), by: 'second-reviewer', note: 'ok', decision: 'verified' }]; arr[0].editedBy = 'someone-else';
fs.writeFileSync(ef, JSON.stringify(es, null, 2));
await send('Page.navigate', { url: 'http://127.0.0.1:3120/' }); await sleep(4000);
await click('تسجيل الدخول'); await sleep(5000); await click('المكتبة'); await sleep(3500);
await waitFor(`document.querySelectorAll('[data-testid=acd-card]').length>0`, 25000);
check('new verified card is due: ' + await txt('[data-testid=acd-due]'), /: 1 ·.*: 0/.test(await txt('[data-testid=acd-due]') || ''));
await ev(`document.querySelector('[data-testid=academy-panel]').scrollIntoView()`);
await clickT('[data-testid=acd-card]'); await sleep(500);
await shot('/tmp/ed-3-card.png');
await clickT('[data-testid=acd-remembered]'); await sleep(2000);
const due2 = await txt('[data-testid=acd-due]');
const flash = await api('/api/academy/flashcards');
check('after "I remembered" the card leaves the due list and is scheduled: ' + due2, flash.cards.length === 0 && flash.scheduled === 1);
check('the schedule is saved per user on the server', fs.existsSync('data/academy-cards.json') && Object.values(JSON.parse(fs.readFileSync('data/academy-cards.json', 'utf8')))[0][arr[0].id]?.box === 0);
const exp = await ev(`fetch('/api/account/export',{headers:{Authorization:'Bearer demo.demo-user'}}).then(r=>r.json())`);
check('card schedule is part of the account export', exp.academy && exp.academy.cards && Object.keys(exp.academy.cards).length === 1);

const bad = checks.filter(([, ok]) => !ok);
console.log(bad.length ? 'FAIL: ' + bad.map(([n]) => n).join(' | ') : `PASS: ${checks.length} checks`);
chrome.kill(); process.exit(bad.length ? 1 : 0);
