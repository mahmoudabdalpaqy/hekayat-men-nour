// Real-browser check of the bundled starter library: serves dist-standalone with no API, logs in to the
// local profile, waits for the on-device indexing, then searches. Prints what the UI shows and the timings.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const ROOT = path.resolve('dist-standalone');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

const server = http.createServer((req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0]);
  if (url.startsWith('/api/')) { res.statusCode = 404; res.end('{"error":"no server in a standalone build"}'); return; }
  let file = path.join(ROOT, url === '/' ? 'index.html' : url);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(ROOT, 'index.html');
  res.setHeader('content-type', types[path.extname(file)] ?? 'application/octet-stream');
  res.end(fs.readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const profile = '/tmp/standalone-starter-profile';
fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9411', '--window-size=430,950', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs;
for (let i = 0; i < 40; i++) {
  try { tabs = await (await fetch('http://127.0.0.1:9411/json')).json(); if (tabs.length) break; } catch {}
  await sleep(250);
}
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map(); const failed = new Set(); const errors = []; const starter = new Set();
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); return; }
  if (d.method === 'Network.responseReceived' && d.params.response.status >= 400) failed.add(`${d.params.response.status} ${d.params.response.url}`);
  if (d.method === 'Runtime.exceptionThrown') errors.push((d.params.exceptionDetails?.exception?.description ?? '').slice(0, 200));
  if (d.method === 'Network.responseReceived' && d.params.response.url.includes('/starter/')) starter.add(`${d.params.response.status} ${d.params.response.url}`);
};
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
const click = (t) => ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.includes(${JSON.stringify(t)}));if(b){b.click();return true}return false})()`);
const typeIn = async (sel, text) => { await ev(`(()=>{const i=document.querySelector(${JSON.stringify(sel)}); if(i){i.focus(); i.select?.();}})()`); await send('Input.insertText', { text }); };

await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
const t0 = Date.now();
await send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
await sleep(5000);
await click('تسجيل الدخول');
await sleep(7000);
console.log('--- dashboard ---');
console.log(((await ev(`document.body.innerText`)) ?? '').slice(0, 420));
console.log('--- failed requests ---');
console.log([...failed].join('\n') || '(none)');
console.log('--- starter bundle requests ---');
console.log([...starter].join('\n') || '(none)');
console.log('--- IndexedDB ---');
console.log(await ev(`(async()=>{const out=[];const dbs=await indexedDB.databases();for(const d of dbs){out.push(d.name)}const db=await new Promise((r)=>{const q=indexedDB.open('hekayat-device');q.onsuccess=()=>r(q.result);q.onerror=()=>r(null)});if(!db)return out.join(',')+' | no hekayat-device';const names=[...db.objectStoreNames];for(const n of names){const c=await new Promise((r)=>{const t=db.transaction(n,'readonly');const q=t.objectStore(n).count();q.onsuccess=()=>r(q.result);q.onerror=()=>r(-1)});out.push(n+'='+c)}return out.join(', ')})()`));

console.log('--- library ---');
await click('المكتبة');
await sleep(3500);
const libText = (await ev(`document.body.innerText`)) ?? '';
console.log(libText.slice(0, 400));

const tSearch = Date.now();
const typed = await ev(`(()=>{const i=[...document.querySelectorAll('input')].find(x=>x.type!=='checkbox'); if(!i) return 'no input'; i.focus(); i.select?.(); return i.placeholder || i.type})()`);
await send('Input.insertText', { text: 'غزوة بدر' });
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
const submitted = true;
await sleep(5000);
const after = (await ev(`document.body.innerText`)) ?? '';
console.log('input:', typed, '| submitted:', submitted);
console.log('--- after search (full) ---');
console.log(after);
console.log('hits mentioning بدر:', (after.match(/بدر/g) ?? []).length);

// open the first result in the reader: this exercises /api/library/book/:id/page/:n on the device
const opened = await click('تصفح');
await sleep(4500);
const reader = (await ev(`document.body.innerText`)) ?? '';
console.log('--- reader (opened=' + opened + ') ---');
const dialog = await ev(`(()=>{const d=[...document.querySelectorAll('div')].find(x=>typeof x.className==='string'&&x.className.includes('fixed inset-0')&&x.className.includes('z-50')); return d ? d.innerText.slice(0,700) : 'no modal'})()`);
console.log('dialog:', dialog);
console.log(reader.slice(-700));
console.log('search round trip ms:', Date.now() - tSearch);
console.log('page errors:', [...new Set(errors)].join(' | ') || '(none)');
const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync('/tmp/standalone-starter.png', Buffer.from(shot.data ?? shot.result.data, 'base64'));
chrome.kill('SIGKILL');
server.close();
