// Settles one question: does the library search reach the server when the input is filled the way React expects?
// Fills the search box with the native value setter + _valueTracker reset + input event, then reports whether
// POST /api/library/search actually left the page, and what the page showed.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = Number(process.env.CDP_PORT || 9391);
const profile = '/tmp/hk-srchprof'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${PORT}`, '--window-size=1200,1400', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 60; i++) { try { tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if (tabs.length) break; } catch {} await sleep(250); }
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map(); const net = [];
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); return; }
  if (d.method === 'Network.requestWillBeSent' && d.params?.request?.url?.includes('/api/library/search')) net.push(`${d.params.request.method} ${d.params.request.url}`);
};
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
const click = (t) => ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.trim().includes(${JSON.stringify(t)}));if(b){b.click();return true}return false})()`);
await send('Page.enable'); await send('Network.enable');
await send('Page.navigate', { url: 'http://127.0.0.1:3120/' }); await sleep(3500);
console.log('login:', await click('تسجيل الدخول')); await sleep(3000);
console.log('library:', await click('المكتبة')); await sleep(3000);
// React-compatible fill: reset the tracker, use the native setter, then fire the input event.
const filled = await ev(`(()=>{
  const i = document.querySelector('input[placeholder*="الهجرة"]');
  if (!i) return 'no input';
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  if (i._valueTracker) i._valueTracker.setValue('');
  setter.call(i, 'غزوة بدر');
  i.dispatchEvent(new Event('input', { bubbles: true }));
  return i.value;
})()`);
console.log('input value after React fill:', filled);
await sleep(500);
console.log('search click:', await click('بحث'));
await sleep(9000);
console.log('NETWORK to /api/library/search:', net.length ? net.join(' | ') : 'NONE');
const body = await ev(`document.body.innerText`);
console.log('PAGE (search area):', (body || '').replace(/\n+/g, ' | ').slice(0, 1400));
const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync('/tmp/search-ui.png', Buffer.from(shot.data ?? shot.result.data, 'base64'));
chrome.kill(); process.exit(0);
