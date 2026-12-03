// Real-browser test: two tabs of ONE Chrome profile (same IndexedDB) editing the same draft. Needs demo server on :3120.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = '/tmp/hk-twotabs'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9351', '--window-size=500,1100', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 40; i++) { try { tabs = await (await fetch('http://127.0.0.1:9351/json')).json(); if (tabs.length) break; } catch {} await sleep(250); }
async function attach(wsUrl) {
  const ws = new WebSocket(wsUrl); await new Promise((r) => (ws.onopen = r));
  let id = 0; const pend = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
  const click = (t) => ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.includes(${JSON.stringify(t)}));if(b){b.click();return true}return false})()`);
  const typeIn = async (text) => { await ev(`(()=>{const t=document.querySelector('textarea');t.focus();t.select();})()`); await send('Input.insertText', { text }); };
  const open = async () => { await send('Page.enable'); await send('Page.navigate', { url: 'http://localhost:3120/' }); await sleep(3000); await click('تسجيل الدخول'); await sleep(2500); await click('إنشاء قصة بالذكاء'); await sleep(2000); };
  return { send, ev, click, typeIn, open,
    status: () => ev(`document.querySelector('[data-testid=draft-status]')?.innerText`),
    value: () => ev(`document.querySelector('textarea')?.value`),
    panel: () => ev(`[...document.querySelectorAll('[data-testid=conflict-text]')].map(e=>e.innerText).filter(t=>t.length>12).join(' || ')`) };
}
const T1 = await attach(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl);
await T1.open();
const nt = await (await fetch('http://127.0.0.1:9351/json/new?about:blank', { method: 'PUT' })).json();
const T2 = await attach(nt.webSocketDebuggerUrl);
await T2.send('Page.enable'); await T2.send('Page.navigate', { url: 'http://localhost:3120/' }); await sleep(3000); await T2.click('إنشاء قصة بالذكاء'); await sleep(2500);
console.log('both tabs open; tab1 status:', JSON.stringify(await T1.status()), '| tab2 status:', JSON.stringify(await T2.status()));
const X = 'TAB1: نص من التبويب الأول'; const Y = 'TAB2: نص مختلف من التبويب الثاني';
await T1.typeIn(X); await sleep(300); await T2.typeIn(Y); await sleep(4000);
console.log('after near-simultaneous typing:');
console.log(' tab1 textarea:', await T1.value(), '| status:', JSON.stringify(await T1.status()), '| other copy:', await T1.panel());
console.log(' tab2 textarea:', await T2.value(), '| status:', JSON.stringify(await T2.status()), '| other copy:', await T2.panel());
// rapid interleaved edits
for (let i = 0; i < 8; i++) { await T1.typeIn(X + ' ' + i); await T2.typeIn(Y + ' ' + i); await sleep(250); }
await sleep(4000);
const all = (await T1.value()) + ' ## ' + (await T1.panel()) + ' ## ' + (await T2.value()) + ' ## ' + (await T2.panel());
console.log('after 8 interleaved rounds: tab1:', await T1.value(), '| tab2:', await T2.value());
console.log('last text of each tab still visible somewhere (textarea or panel):', all.includes(X + ' 7'), all.includes(Y + ' 7'));
await T1.send('Page.navigate', { url: 'http://localhost:3120/' }); await sleep(3500); await T1.click('إنشاء قصة بالذكاء'); await sleep(3500);
console.log('tab1 after reload:', await T1.value(), '| banner:', JSON.stringify(await T1.ev(`document.querySelector('[role=status]')?.innerText`)), '| other copy:', await T1.panel());
chrome.kill(); process.exit(0);
