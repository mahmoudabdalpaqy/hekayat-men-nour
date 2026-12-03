// Real-browser test: two tabs of ONE Chrome profile (same IndexedDB) editing the same draft. Needs demo server on :3120.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = '/tmp/hk-libdraft'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9381', '--window-size=500,1100', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 40; i++) { try { tabs = await (await fetch('http://127.0.0.1:9381/json')).json(); if (tabs.length) break; } catch {} await sleep(250); }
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
// Real-browser: library upload form fields survive a reload (and the file does NOT; stated in the policy).
const T = await attach(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl);
await T.send('Page.enable'); await T.send('Page.navigate', { url: 'http://localhost:3120/' }); await sleep(3000);
await T.click('تسجيل الدخول'); await sleep(2500); await T.click('المكتبة'); await sleep(2000);
console.log('open form:', await T.click('إضافة كتاب جديد')); await sleep(1500);
const fill = async (ph, text) => { await T.ev(`(()=>{const i=[...document.querySelectorAll('input')].find(x=>(x.placeholder||'').includes(${JSON.stringify(ph)}));i.focus();i.select();})()`); await T.send('Input.insertText', { text }); };
await fill(process.env.PH_TITLE || 'الرحيق', 'تاريخ الطبري تجربة'); await fill(process.env.PH_AUTHOR || 'المباركفوري', 'الطبري'); await sleep(3500);
console.log('status before reload:', JSON.stringify(await T.status()));
await T.send('Page.navigate', { url: 'http://localhost:3120/' }); await sleep(3500); await T.click('المكتبة'); await sleep(3500);
const vals = await T.ev(`JSON.stringify([...document.querySelectorAll('form input[type=text], form input:not([type])')].map(i=>i.value).filter(Boolean))`);
console.log('form visible after reload:', await T.ev(`!!document.querySelector('form input[type=file]')`), '| values:', vals);
console.log('banner:', JSON.stringify(await T.ev(`document.querySelector('[role=status]')?.innerText`)));
chrome.kill(); process.exit(0);
