// Checks the desktop app (the primary environment) in its real Electron window: log in, open the
// library, search, open a passage in the reader, and save a screenshot. Runs under xvfb here.
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const app = spawn('xvfb-run', ['-a', 'npx', 'electron', '.', '--no-sandbox', '--remote-debugging-port=9421'], { stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
app.stdout.on('data', (d) => (log += d.toString()));
app.stderr.on('data', (d) => (log += d.toString()));

let tabs;
for (let i = 0; i < 60; i++) {
  try { tabs = await (await fetch('http://127.0.0.1:9421/json')).json(); if (tabs.some((t) => t.type === 'page')) break; } catch {}
  await sleep(500);
}
const page = (tabs ?? []).find((t) => t.type === 'page');
if (!page) { console.log('no Electron page found. log tail:\n' + log.slice(-800)); app.kill('SIGKILL'); process.exit(1); }

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map(); const failed = new Set(); const errors = [];
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); return; }
  if (d.method === 'Network.responseReceived' && d.params.response.status >= 400) failed.add(`${d.params.response.status} ${d.params.response.url}`);
  if (d.method === 'Runtime.exceptionThrown') errors.push((d.params.exceptionDetails?.exception?.description ?? '').slice(0, 200));
};
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
const click = (t) => ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.trim().includes(${JSON.stringify(t)}));if(b){b.click();return b.textContent.trim().slice(0,40)}return null})()`);

await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
await sleep(4000);
console.log('url:', await ev('location.href'));
console.log('login:', await click('تسجيل الدخول'));
await sleep(4000);
console.log('library:', await click('المكتبة'));
await sleep(3000);

const input = await ev(`(()=>{const i=[...document.querySelectorAll('input')].find(x=>x.type!=='checkbox'); if(!i) return 'no input'; i.focus(); i.select?.(); return i.placeholder||i.type})()`);
await send('Input.insertText', { text: 'غزوة بدر' });
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
await sleep(6000);
const results = (await ev('document.body.innerText')) ?? '';
console.log('input:', input, '| has بدر:', (results.match(/بدر/g) ?? []).length);

const buttons = await ev(`(()=>{const bs=[...document.querySelectorAll('button')].filter(b=>b.textContent.includes('تصفح'));return bs.map(b=>({html:b.outerHTML.slice(0,300), disabled:b.disabled, aria:b.getAttribute('aria-disabled')}))})()`);
console.log('browse buttons:', JSON.stringify(buttons).slice(0, 600));
console.log('browse click:', await click('تصفح'));
await sleep(4000);
const modal = await ev(`(()=>{const any=[...document.querySelectorAll('*')].filter(x=>typeof x.className==='string'&&x.className.includes('fixed')&&x.className.includes('inset-0')); if(any.length===0) return 'no modal (' + document.querySelectorAll('*').length + ' nodes)'; return any.map(a=>a.innerText.slice(0,300)).join(' ||| ')})()`);
console.log('--- reader modal ---');
console.log(modal);
const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync('/tmp/electron-reader.png', Buffer.from(shot.data ?? shot.result.data, 'base64'));
console.log('failed:', [...failed].join(' | ') || '(none)');
console.log('page errors:', [...new Set(errors)].join(' | ') || '(none)');
app.kill('SIGKILL');
process.exit(0);
