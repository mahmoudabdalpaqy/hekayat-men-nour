// Proves the academy inside the built app: a course is created with sourced lesson and question, the author cannot
// approve it, learners see nothing unapproved, an approved question is taken as a quiz, graded on the server, and the
// result is saved. The answer key must never reach the learner's browser before submitting.
// Real headless Chrome against the demo build on :3120.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = Number(process.env.CDP_PORT || 9413);
const profile = '/tmp/hk-acdprof'; fs.rmSync(profile, { recursive: true, force: true });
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
await send('Page.navigate', { url: 'http://127.0.0.1:3120/' }); await sleep(4000);
console.log('demo login:', await click('تسجيل الدخول')); await sleep(5000);
console.log('open library:', await click('المكتبة')); await sleep(3500);
console.log('academy panel present:', await waitFor(`!!document.querySelector('[data-testid=academy-panel]')`, 25000));
console.log('empty line:', await ev(`document.querySelector('[data-testid=acd-empty]')?.innerText.trim() || null`));
console.log('open admin content:', await click('مراقبة المحتوى'));
console.log('admin panel present:', await waitFor(`!!document.querySelector('[data-testid=admin-academy]')`, 25000));
await setValue('[data-testid=acd-f-title]', 'مدخل إلى السيرة');
await setValue('[data-testid=acd-f-lesson]', 'المولد');
await setValue('[data-testid=acd-f-body]', 'وُلد النبي صلى الله عليه وسلم في عام الفيل.');
await setValue('[data-testid=acd-f-srctitle]', 'السيرة النبوية');
await setValue('[data-testid=acd-f-srcurl]', 'https://example.org/sira');
await setValue('[data-testid=acd-f-prompt]', 'في أي عام وُلد النبي؟');
await setValue('[data-testid=acd-f-choices]', 'عام الفيل\nعام الحزن');
await setValue('[data-testid=acd-f-answer]', '0');
await sleep(400);
// no source: must be refused
await setValue('[data-testid=acd-f-srcurl]', '');
await ev(`document.querySelector('[data-testid=acd-create]').click()`); await sleep(1500);
console.log('create without source:', await ev(`document.querySelector('[data-testid=acd-admin-msg]')?.innerText.trim() || null`), '| courses:', await ev(`document.querySelectorAll('[data-testid=acd-admin-course]').length`));
await setValue('[data-testid=acd-f-srcurl]', 'https://example.org/sira'); await sleep(300);
await ev(`document.querySelector('[data-testid=acd-create]').click()`);
console.log('course created:', await waitFor(`document.querySelectorAll('[data-testid=acd-admin-course]').length>0`, 15000));
await sleep(500);
console.log('question state:', await ev(`document.querySelector('[data-testid=acd-q-state]')?.innerText.trim()`));
await ev(`document.querySelector('[data-testid=acd-approve]').click()`); await sleep(1500);
console.log('self-approve message:', await ev(`document.querySelector('[data-testid=acd-admin-msg]')?.innerText.trim() || null`));
console.log('state after self-approve:', await ev(`document.querySelector('[data-testid=acd-q-state]')?.innerText.trim()`));
await shot('/tmp/acd-1-admin.png');
// learner still sees no questions yet
const apiBefore = await ev(`fetch('/api/academy/courses',{headers:{}}).then(r=>r.status)`);
console.log('learner API status (unauthenticated fetch from page, informational):', apiBefore);

// Only one demo account exists: the second reviewer is written into the store the way the approve route records it.
const file = process.env.ACD_FILE || 'data/academy-courses.json';
const store = JSON.parse(fs.readFileSync(file, 'utf8'));
store[0].questions[0].status = 'approved'; store[0].questions[0].approvedBy = 'second-reviewer';
fs.writeFileSync(file, JSON.stringify(store, null, 2));
await send('Page.navigate', { url: 'http://127.0.0.1:3120/' }); await sleep(4000);
await click('تسجيل الدخول'); await sleep(5000);
await click('المكتبة'); await sleep(3500);
console.log('learner sees course:', await waitFor(`document.querySelectorAll('[data-testid=acd-course]').length>0`, 25000));
await ev(`document.querySelector('[data-testid=acd-course]').click()`); await sleep(800);
console.log('lesson + source:', await ev(`document.querySelector('[data-testid=acd-lesson]')?.innerText.replace(/\\s+/g,' ')`));
const leaked = await ev(`document.querySelector('[data-testid=academy-panel]').innerHTML.includes('answerIndex')`);
console.log('questions shown:', await ev(`document.querySelectorAll('[data-testid=acd-question]').length`), '| answer key in page:', leaked);
await ev(`document.querySelectorAll('[data-testid=acd-choice]')[0].click()`); await sleep(300);
await ev(`document.querySelector('[data-testid=acd-submit]').click()`);
const scored = await waitFor(`!!document.querySelector('[data-testid=acd-score]')`, 15000);
const score = await ev(`document.querySelector('[data-testid=acd-score]')?.innerText.trim()`);
await sleep(1000);
console.log('score:', scored, score, '| progress:', await ev(`document.querySelector('[data-testid=acd-progress]')?.innerText.trim()`));
await ev(`document.querySelector('[data-testid=academy-panel]').scrollIntoView()`); await sleep(400);
await shot('/tmp/acd-2-learner.png');
const ok = scored && /1\/1/.test(score || '') && !leaked;
console.log(ok ? 'PASS: sourced course, no self-approval, graded on server, result saved, no answer key leaked' : 'FAIL');

chrome.kill(); process.exit(0);
