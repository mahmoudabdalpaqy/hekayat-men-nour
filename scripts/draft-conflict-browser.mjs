// Real-browser test for the two-version conflict case (docs/DRAFTS_TEST_REPORT.md). Two separate Chrome profiles = two devices, same demo account.
// Needs the demo server on :3120 (DEMO_MODE=1 EMBEDDING_PROVIDER=none PORT=3120 npx tsx server.ts) and google-chrome.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const OUT = process.env.SHOT_DIR || '/tmp';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function launch(port, profile) {
  fs.rmSync(profile, { recursive: true, force: true });
  const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${port}`, '--window-size=500,1100', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
  let tabs; for (let i = 0; i < 40; i++) { try { tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); if (tabs.length) break; } catch {} await sleep(250); }
  const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  let id = 0; const pend = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
  const shot = async (n) => { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(`${OUT}/${n}.png`, Buffer.from(r.data ?? r.result.data, 'base64')); };
  const click = (t) => ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.includes(${JSON.stringify(t)}));if(b){b.click();return true}return false})()`);
  const typeIn = async (text) => { await ev(`(()=>{const t=document.querySelector('textarea');t.focus();t.select();})()`); await send('Input.insertText', { text }); };
  const open = async () => { await send('Page.enable'); await send('Page.navigate', { url: 'http://localhost:3120/' }); await sleep(3000); await click('تسجيل الدخول'); await sleep(2500); await click('إنشاء قصة بالذكاء'); await sleep(2000); };
  const status = () => ev(`document.querySelector('[data-testid=draft-status]')?.innerText`);
  const value = () => ev(`document.querySelector('textarea')?.value`);
  const idb = (js) => ev(`(async()=>{const db=await new Promise((r,j)=>{const q=indexedDB.open('hekayat-drafts');q.onsuccess=()=>r(q.result);q.onerror=()=>j(q.error)});const h=await new Promise(r=>{const q=db.transaction('heads').objectStore('heads').getAll();q.onsuccess=()=>r(q.result)});return JSON.stringify(${js})})()`);
  return { chrome, send, ev, shot, click, typeIn, open, status, value, idb };
}
const A = await launch(9341, '/tmp/hk-conf-A'); const B = await launch(9342, '/tmp/hk-conf-B');
const TA = 'نص الجهاز أ: قصة عن الصدق، النسخة الأولى';
const TB = 'نص الجهاز ب: قصة مختلفة تماماً عن الأمانة';
await B.open(); // B opens first and sees no server draft
await A.open();
await A.typeIn(TA); await sleep(2800);
console.log('A after typing :', JSON.stringify(await A.status()));
await B.typeIn(TB); await sleep(3500);
console.log('B status       :', JSON.stringify(await B.status()));
console.log('B textarea     :', await B.value());
console.log('B panel texts  :', await B.ev(`[...document.querySelectorAll('[data-testid=conflict-text]')].map(e=>e.innerText).join(' || ')`));
console.log('B pinned (idb) :', await B.idb(`h.map(x=>(x.conflicts||[]).map(c=>JSON.parse(c.text)))`));
await B.shot('conflict-1-B-sees');
// B's 12 more edits: far more than the 5-version ring
for (let i = 0; i < 12; i++) { await B.typeIn(TB + ' ' + i); await sleep(700); }
console.log('B after 12 more edits, pinned still:', await B.idb(`h.map(x=>(x.conflicts||[]).length)`));
// B adopts the other copy
console.log('B click adopt  :', await B.click('استخدم هذه النسخة')); await sleep(2500);
console.log('B textarea now :', await B.value());
console.log('B panel after  :', await B.ev(`[...document.querySelectorAll('[data-testid=conflict-text]')].map(e=>e.innerText).join(' || ')`));
await B.shot('conflict-2-B-adopted');
// A reloads: what does the losing side (A) see?
await A.send('Page.navigate', { url: 'http://localhost:3120/' }); await sleep(3500); await A.click('إنشاء قصة بالذكاء'); await sleep(3000);
console.log('A after reload textarea:', await A.value());
console.log('A status/banner:', JSON.stringify(await A.status()));
console.log('A pinned (idb) :', await A.idb(`h.map(x=>(x.conflicts||[]).map(c=>JSON.parse(c.text)))`));
await A.shot('conflict-3-A-after-reload');

const net = (X, offline) => X.send('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
await A.send('Network.enable'); await B.send('Network.enable');
const panel = (X) => X.ev(`[...document.querySelectorAll('[data-testid=conflict-text]')].map(e=>e.innerText).filter(t=>t.length>12).join(' || ')`);
const reload = async (X) => { await X.send('Page.navigate', { url: 'http://localhost:3120/' }); await sleep(3500); await X.click('إنشاء قصة بالذكاء'); await sleep(3500); };
// Scenario 2: A edits OFFLINE (unsynced, older), B saves to the server later (newer). A reloads online: the server copy must win and A must be told, with A's words kept.
await net(A, true); await A.typeIn('A-OFFLINE: نص أ غير المرسل'); await sleep(2000);
await B.typeIn('B-NEWER: نص ب الأحدث على الخادم'); await sleep(3000);
await net(A, false); await reload(A);
console.log('S2 A textarea :', await A.value());
console.log('S2 A banner   :', JSON.stringify(await A.ev(`document.querySelector('[role=status]')?.innerText`)));
console.log('S2 A other copy shown:', await panel(A));
await A.shot('conflict-4-A-server-won');
// Scenario 3: A saves to the server (older), B edits OFFLINE later (newer, unsynced). B reloads online: B's copy must win, server copy kept.
await A.typeIn('A-SERVER-OLDER: نص أ على الخادم'); await sleep(3000);
await net(B, true); await B.typeIn('B-LOCAL-NEWEST: نص ب المحلي الأحدث'); await sleep(2500); await net(B, false);
await reload(B);
console.log('S3 B textarea :', await B.value());
console.log('S3 B banner   :', JSON.stringify(await B.ev(`document.querySelector('[role=status]')?.innerText`)));
console.log('S3 B other copy shown:', await panel(B));
await B.shot('conflict-5-B-local-won');
A.chrome.kill(); B.chrome.kill(); process.exit(0);
