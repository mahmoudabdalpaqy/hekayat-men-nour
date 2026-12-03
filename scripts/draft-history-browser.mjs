// Real Chrome: three saved versions -> history lists the two older -> restore the oldest -> text back, then reload keeps it. Needs demo server on :3120.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = '/tmp/hk-hist'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9381', '--window-size=500,1100', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 40; i++) { try { tabs = await (await fetch('http://127.0.0.1:9381/json')).json(); if (tabs.length) break; } catch {} await sleep(250); }
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
const click = (t) => ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.includes(${JSON.stringify(t)}));if(b){b.click();return true}return false})()`);
const typeIn = async (text) => { await ev(`(()=>{const t=document.querySelector('textarea');t.focus();t.select();})()`); await send('Input.insertText', { text }); };
await send('Page.enable'); await send('Page.navigate', { url: 'http://localhost:3120/' }); await sleep(3000);
await click('تسجيل الدخول'); await sleep(2500); await click('إنشاء قصة بالذكاء'); await sleep(2000);
const V = ['النسخة الأولى عن الصديق', 'النسخة الثانية عن عمر', 'النسخة الثالثة عن عثمان'];
for (const v of V) { await typeIn(v); await sleep(2500); }
console.log('current:', await ev(`document.querySelector('textarea').value`));
console.log('history count (2 older of this run, plus any copy already on the demo server from earlier runs):', await ev(`document.querySelectorAll('[data-testid=history-restore]').length`));
console.log('history texts:', await ev(`[...document.querySelectorAll('[data-testid=history-text]')].map(e=>e.textContent).join(' | ')`));
// restore the oldest (last in list)
await ev(`(()=>{const cards=[...document.querySelectorAll('[data-testid=history-restore]')].map(b=>b.parentElement);const c=cards.find(x=>x.textContent.includes(${JSON.stringify(V[0])}));c.querySelector('button').click()})()`); await sleep(3000);
console.log('after restore textarea:', await ev(`document.querySelector('textarea').value`));
await send('Page.navigate', { url: 'http://localhost:3120/' }); await sleep(3500); await click('إنشاء قصة بالذكاء'); await sleep(3000);
console.log('after reload textarea:', await ev(`document.querySelector('textarea').value`));
chrome.kill(); process.exit(0);
