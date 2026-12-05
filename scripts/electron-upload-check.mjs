// Real Electron window: upload a PDF through the UI, wait for indexing, then search it and check the summary stance.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const FIXTURE = path.resolve('server/__tests__/fixtures/fx.pdf');
const TITLE = 'كتاب تجريبي من الواجهة';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const app = spawn('xvfb-run', ['-a', 'npx', 'electron', '.', '--no-sandbox', '--remote-debugging-port=9433'], { stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
app.stdout.on('data', (d) => (log += d.toString()));
app.stderr.on('data', (d) => (log += d.toString()));

let tabs;
for (let i = 0; i < 90; i++) {
  try { tabs = await (await fetch('http://127.0.0.1:9433/json')).json(); if (tabs?.some((t) => t.type === 'page')) break; } catch {}
  await sleep(500);
}
const page = (tabs ?? []).find((t) => t.type === 'page');
if (!page) { console.log('no Electron page. log:\n' + log.slice(-600)); app.kill('SIGKILL'); process.exit(1); }

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map(); const failed = new Set(); const errors = [];
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); return; }
  if (d.method === 'Network.responseReceived' && d.params.response.status >= 400) failed.add(`${d.params.response.status} ${d.params.response.url.replace(/^http:\/\/127\.0\.0\.1:\d+/, '')}`);
  if (d.method === 'Runtime.exceptionThrown') errors.push((d.params.exceptionDetails?.exception?.description ?? '').slice(0, 200));
};
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }))?.result?.result?.value;
const text = async () => (await ev('document.body.innerText')) ?? '';
const clickText = (t) => ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.trim()===${JSON.stringify(t)}&&!x.disabled);if(b){b.click();return b.textContent.trim()}return null})()`);
const setInput = (sel, val) => ev(`(()=>{const i=document.querySelector(${JSON.stringify(sel)}); if(!i) return false; const s=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set; s.call(i, ${JSON.stringify(val)}); i.dispatchEvent(new Event('input',{bubbles:true})); return true})()`);
const waitFor = async (pred, ms, label) => {
  const started = Date.now();
  while (Date.now() - started < ms) { if (pred(await text())) return true; await sleep(1000); }
  console.log(`timeout waiting for ${label} after ${ms}ms`);
  return false;
};

await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable'); await send('DOM.enable');
await sleep(5000);

console.log('library tab:', await clickText('المكتبة الإسلامية'));
await sleep(2500);
console.log('add book:', await clickText('إضافة كتاب جديد'));
await sleep(2000);

// title + author are the first two text inputs of the upload form
await ev(`(()=>{const ts=[...document.querySelectorAll('input[type=text]')]; const s=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set; if(ts[0]){s.call(ts[0],${JSON.stringify(TITLE)});ts[0].dispatchEvent(new Event('input',{bubbles:true}));} if(ts[1]){s.call(ts[1],'مؤلف تجريبي');ts[1].dispatchEvent(new Event('input',{bubbles:true}));} return true})()`);

let fileInputNodeId = 0;
for (let attempt = 0; attempt < 10 && !fileInputNodeId; attempt++) {
  const doc = await send('DOM.getDocument', { depth: -1, pierce: true });
  const rootId = doc?.result?.root?.nodeId;
  if (!rootId) { await sleep(700); continue; }
  const q = await send('DOM.querySelector', { nodeId: rootId, selector: 'input[type=file]' });
  fileInputNodeId = q?.result?.nodeId ?? 0;
  if (!fileInputNodeId) await sleep(700);
}
console.log('file input nodeId:', fileInputNodeId);
if (fileInputNodeId) await send('DOM.setFileInputFiles', { nodeId: fileInputNodeId, files: [FIXTURE] });
await sleep(1200);

// the copyright confirmation is a checkbox whose label carries the rights text
const rights = await ev(`(()=>{const cbs=[...document.querySelectorAll('input[type=checkbox]')]; const hit=cbs.find(c=>/أؤكد امتلاك/.test(c.closest('label')?.innerText||'') || /أؤكد امتلاك/.test(c.parentElement?.innerText||'')); if(!hit) return 'not found'; hit.click(); return 'clicked:'+hit.checked})()`);
console.log('rights checkbox:', rights);
await sleep(600);

console.log('submit click:', await clickText('رفع وفهرسة الكتاب'));
const uploaded = await waitFor((t) => t.includes(TITLE) && !t.includes('بيانات الكتاب المرفوع'), 150000, 'upload to finish');
console.log('upload finished:', uploaded);
const afterUpload = await text();
const rows = afterUpload.split('\n').filter((l) => l.includes(TITLE)).length;
console.log('title lines on page:', rows);
const idx = afterUpload.indexOf('المكتبة الإسلامية');
console.log('page snippet:', afterUpload.slice(idx, idx + 500).replace(/\n+/g, ' | '));

// search the uploaded book
const searchSel = 'input[placeholder*="كيف استقبل"]';
console.log('search field:', await setInput(searchSel, 'غزوة بدر'));
await ev(`(()=>{const i=document.querySelector(${JSON.stringify(searchSel)}); const f=i?.closest('form'); if(f) f.requestSubmit(); return !!f})()`);
const searched = await waitFor((t) => /نتائج|مقتطف|صفحة/.test(t) && !t.includes('جارٍ البحث'), 120000, 'search results');
const afterSearch = await text();
console.log('search finished:', searched);
const si = afterSearch.indexOf('غزوة بدر');
console.log('search snippet:', afterSearch.slice(Math.max(0, si - 200), si + 600).replace(/\n+/g, ' | '));

// summary stance while the zero-cost lock is on
const summaryOff = afterSearch.includes('تلخيص الكتب غير متاح حاليا');
const summaryButton = await ev(`(()=>[...document.querySelectorAll('button')].some(b=>/تلخيص/.test(b.textContent)))()`);
console.log('summary notice shown:', summaryOff, '| summary button present:', summaryButton);

console.log('failed:', [...failed].join(' | ') || '(none)');
console.log('errors:', [...new Set(errors)].join(' | ') || '(none)');
const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync('/tmp/electron-upload.png', Buffer.from(shot.data ?? shot.result?.data, 'base64'));
fs.writeFileSync('/tmp/electron-app.log', log);
app.kill('SIGKILL');
process.exit(0);
