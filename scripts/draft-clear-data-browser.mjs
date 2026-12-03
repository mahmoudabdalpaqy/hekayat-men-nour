// Real-browser test: clear-all-data restore. Needs demo server on :3120.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = '/tmp/hk-clear'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9361', '--window-size=500,1100', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 40; i++) { try { tabs = await (await fetch('http://127.0.0.1:9361/json')).json(); if (tabs.length) break; } catch {} await sleep(250); }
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
const T = await attach(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl);
await T.open();
const TXT = 'نص يجب أن ينجو من مسح بيانات المتصفح: قصة الأمانة';
await T.typeIn(TXT); await sleep(3500);
console.log('before clear: status:', JSON.stringify(await T.status()));
// Same as the user choosing "clear browsing data" for the site: cookies, storage, IndexedDB.
const ob = await T.ev('location.origin');
await T.send('Storage.clearDataForOrigin', { origin: ob, storageTypes: 'indexeddb,local_storage,cache_storage,service_workers' });
const idbNames = await T.ev(`indexedDB.databases().then(d=>JSON.stringify(d.map(x=>x.name)))`);
console.log('IndexedDB databases after clear:', idbNames);
await T.send('Page.navigate', { url: 'http://localhost:3120/' }); await sleep(3500);
console.log('login needed after clear:', await T.click('تسجيل الدخول')); await sleep(2500);
await T.click('إنشاء قصة بالذكاء'); await sleep(3500);
console.log('textarea after clear+reload:', await T.value());
console.log('restored exactly:', (await T.value()) === TXT);
console.log('banner:', JSON.stringify(await T.ev(`document.querySelector('[role=status]')?.innerText`)));
console.log('status:', JSON.stringify(await T.status()));
chrome.kill(); process.exit(0);
