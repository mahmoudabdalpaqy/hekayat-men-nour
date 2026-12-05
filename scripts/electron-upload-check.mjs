// Real Electron window, clean state: upload a PDF through the UI, wait for indexing, search it, then export the
// book as JSON and as text. Proves the library path on the PC the way a person would use it.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const FIXTURE = path.resolve('server/__tests__/fixtures/fx.pdf');
const TITLE = 'كتاب تجريبي من الواجهة';
const PORT = 9450;
const DOWNLOADS = '/tmp/hk-downloads';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.rmSync(DOWNLOADS, { recursive: true, force: true });
fs.mkdirSync(DOWNLOADS, { recursive: true });

// A fresh data folder every run: the library quota is 10 books, and repeated runs would hit it and poison the check.
const DATA_DIR = '/tmp/hk-check-data';
fs.rmSync(DATA_DIR, { recursive: true, force: true });
const app = spawn('xvfb-run', ['-a', 'npx', 'electron', '.', '--no-sandbox', `--remote-debugging-port=${PORT}`], {
  stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, HEKAYAT_DATA_DIR: DATA_DIR },
});
let log = '';
app.stdout.on('data', (d) => (log += d.toString()));
app.stderr.on('data', (d) => (log += d.toString()));

let page;
for (let i = 0; i < 120 && !page; i++) {
  try {
    const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
    page = tabs.find((t) => t.type === 'page' && t.url.startsWith('http://127.0.0.1'));
  } catch { /* not up yet */ }
  if (!page) await sleep(500);
}
if (!page) { console.log('no Electron page. log:\n' + log.slice(-800)); app.kill('SIGKILL'); process.exit(1); }
console.log('page:', page.url);

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map(); const failed = new Set(); const errors = []; const searchCalls = []; const apiCalls = [];
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); return; }
  if (d.method === 'Network.responseReceived' && d.params.response.status >= 400) failed.add(`${d.params.response.status} ${d.params.response.url.replace(/^http:\/\/127\.0\.0\.1:\d+/, '')}`);
  if (d.method === 'Network.requestWillBeSent' && /\/api\//.test(d.params.request.url)) apiCalls.push(`${d.params.request.method} ${d.params.request.url.replace(/^http:\/\/127\.0\.0\.1:\d+/, '')}`);
  if (d.method === 'Network.responseReceived' && /api\/library\/search/.test(d.params.response.url)) searchCalls.push(`response ${d.params.response.status}`);
  if (d.method === 'Runtime.exceptionThrown') errors.push((d.params.exceptionDetails?.exception?.description ?? '').slice(0, 200));
};
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }))?.result?.result?.value;
const text = async () => (await ev('document.body.innerText')) ?? '';
const clickText = (t) => ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.trim()===${JSON.stringify(t)}&&!x.disabled);if(b){b.click();return b.textContent.trim()}return null})()`);
const waitFor = async (pred, ms, label) => {
  const started = Date.now();
  while (Date.now() - started < ms) { if (pred(await text())) return true; await sleep(1000); }
  console.log(`timeout waiting for ${label} after ${ms}ms`);
  return false;
};

await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable'); await send('DOM.enable');
await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOADS });
await sleep(5000);

console.log('library tab:', await clickText('المكتبة الإسلامية'));
await sleep(2500);
console.log('add book:', await clickText('إضافة كتاب جديد'));
await sleep(2000);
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
if (fileInputNodeId) await send('DOM.setFileInputFiles', { nodeId: fileInputNodeId, files: [FIXTURE] });
await sleep(1200);
console.log('rights checkbox:', await ev(`(()=>{const cbs=[...document.querySelectorAll('input[type=checkbox]')]; const hit=cbs.find(c=>/أؤكد امتلاك/.test(c.closest('label')?.innerText||'') || /أؤكد امتلاك/.test(c.parentElement?.innerText||'')); if(!hit) return 'not found'; hit.click(); return 'clicked:'+hit.checked})()`));
await sleep(600);
console.log('submit click:', await clickText('رفع وفهرسة الكتاب'));
console.log('upload finished:', await waitFor((t) => t.includes(TITLE) && !t.includes('بيانات الكتاب المرفوع'), 150000, 'upload'));

// search the uploaded book
const searchInput = 'input[placeholder*="كيف استقبل"]';
// A real person clicks the field and types: real mouse press, then real text input.
const box = JSON.parse(await ev(`(()=>{const r=document.querySelector(${JSON.stringify(searchInput)}).getBoundingClientRect(); return JSON.stringify({x:r.x+r.width/2,y:r.y+r.height/2})})()`));
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
await sleep(300);
await send('Input.insertText', { text: 'غزوة بدر' });
await sleep(700);
console.log('value after re-render:', await ev(`(async()=>{const before=document.querySelector(${JSON.stringify(searchInput)}).value; const nav=[...document.querySelectorAll('button,a')].find(x=>x.textContent.trim()==='الرئيسية'); if(nav) nav.click(); await new Promise(r=>setTimeout(r,1200)); const back=[...document.querySelectorAll('button,a')].find(x=>x.textContent.trim()==='المكتبة الإسلامية'); if(back) back.click(); await new Promise(r=>setTimeout(r,1500)); const i=document.querySelector(${JSON.stringify(searchInput)}); return JSON.stringify({before, after:i?i.value:null})})()`));
console.log('field value after typing:', await ev(`document.querySelector(${JSON.stringify(searchInput)}).value`));
await ev(`(()=>{window.__submits=0; document.addEventListener('submit',()=>{window.__submits++},true); return true})()`);
console.log('button info:', await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>/بحث دلالي/.test(x.textContent)); if(!b) return 'missing'; const f=b.closest('form'); return JSON.stringify({type:b.type, disabled:b.disabled, inForm:!!f, inputInSameForm:!!(f&&f.querySelector('input[placeholder*="كيف استقبل"]'))})})()`));
console.log('search click:', await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>/بحث دلالي|بحث/.test(x.textContent)&&!x.disabled); if(!b) return 'missing'; b.click(); return b.textContent.trim()})()`));
await waitFor((t) => t.includes('النصوص الأصلية') || t.includes('مكتبتك المفهرسة فارغة') || /Cannot read properties/.test(t), 90000, 'search results');
await sleep(1500);
console.log('submits seen:', await ev('window.__submits'), '| value now:', await ev(`document.querySelector(${JSON.stringify(searchInput)}).value`));
const redBox = await ev(`document.querySelector('.bg-red-50')?.innerText || null`);
const openPageButtons = await ev(`[...document.querySelectorAll('button')].filter(b=>/فتح الصفحة/.test(b.textContent)).length`);
const summaryOff = await ev(`!!document.querySelector('[data-testid=lib-summary-off]')`);
const summarizeBtn = await ev(`[...document.querySelectorAll('button')].some(b=>/تلخيص/.test(b.textContent))`);
console.log('search red box:', redBox);
console.log('search result cards (فتح الصفحة buttons):', openPageButtons);
console.log('summary notice shown:', summaryOff, '| summarise button present:', summarizeBtn);
const body = await text();
const hit = body.indexOf('غزوة بدر');
console.log('result snippet:', body.slice(Math.max(0, hit - 80), hit + 420).replace(/\n+/g, ' | '));

// exports
console.log('export json click:', await ev(`(()=>{const b=document.querySelector('[data-testid=lib-export-json]'); if(!b) return 'missing'; b.click(); return 'clicked'})()`));
await sleep(4000);
console.log('export txt click:', await ev(`(()=>{const b=document.querySelector('[data-testid=lib-export-txt]'); if(!b) return 'missing'; b.click(); return 'clicked'})()`));
await sleep(4000);
const files = fs.readdirSync(DOWNLOADS).map((f) => {
  const st = fs.statSync(path.join(DOWNLOADS, f));
  const head = fs.readFileSync(path.join(DOWNLOADS, f), 'utf8').slice(0, 120).replace(/\s+/g, ' ');
  return `${f} (${st.size} bytes) starts: ${head}`;
});
console.log('downloaded files:', files.length ? files : '(none)');
console.log('api calls:', apiCalls.slice(-12).join(' | ') || '(none)');
console.log('failed requests:', [...failed].join(' | ') || '(none)');
console.log('page errors:', [...new Set(errors)].join(' | ') || '(none)');
const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync('/tmp/electron-upload.png', Buffer.from(shot.data ?? shot.result?.data, 'base64'));
fs.writeFileSync('/tmp/electron-app.log', log);
app.kill('SIGKILL');
process.exit(0);
