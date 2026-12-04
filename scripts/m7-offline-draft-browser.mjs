// M7: real Chrome. Draft typed in the story generator, saved on server; then OFFLINE reload:
// the shell must load from the service worker and the draft text must be restored (no silent loss).
// Then back online: reload and the text must still be there and sync back to the server.
// Usage: node scripts/m7-offline-draft-browser.mjs   (needs a demo server on :3120)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = '/tmp/hk-m7'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9405', '--window-size=500,1400', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 40; i++) { try { tabs = await (await fetch('http://127.0.0.1:9405/json')).json(); if (tabs.length) break; } catch {} await sleep(250); }
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
const click = (t) => ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.includes(${JSON.stringify(t)}));if(b){b.click();return true}return false})()`);
const typeInto = async (sel, text) => { await ev(`(()=>{const t=document.querySelector(${JSON.stringify(sel)});t.focus();t.select();})()`); await send('Input.insertText', { text }); };
const DRAFT = 'قصة عن الصدق في العهد والأمانة بين الناس';

await send('Page.enable'); await send('Network.enable');
await send('Page.navigate', { url: 'http://localhost:3120/' }); await sleep(3000);
await click('تسجيل الدخول'); await sleep(2500);
console.log('open generator:', await click('إنشاء قصة بالذكاء الاصطناعي')); await sleep(2500);
await typeInto('form textarea', DRAFT); await sleep(500);
let status = '';
for (let i = 0; i < 24; i++) {
  status = await ev(`(document.querySelector('form').innerText.match(/تم الحفظ[^\\n]*/)||[''])[0]`);
  if (status.includes('الخادم')) break;
  await sleep(500);
}
console.log('online status after typing:', JSON.stringify(status));
const typed = await ev(`document.querySelector('form textarea').value`);
console.log('textarea holds draft:', typed === DRAFT);

for (let i = 0; i < 20; i++) { if (await ev(`navigator.serviceWorker.ready.then(r=>!!r.active)`)) break; await sleep(500); }
await ev(`location.reload()`); await sleep(3500);
console.log('sw controlling page:', await ev(`!!navigator.serviceWorker.controller`));
await click('إنشاء قصة بالذكاء الاصطناعي'); await sleep(2000);
console.log('draft present before offline (post-reload):', (await ev(`document.querySelector('form textarea').value`)) === DRAFT);

await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
await send('Page.reload'); await sleep(4000);
console.log('OFFLINE shell rendered:', await ev(`!!document.querySelector('#root')?.children.length`));
console.log('OFFLINE login/home visible:', await ev(`document.body.innerText.replace(/\\s+/g,' ').slice(0,100)`));
// after offline reload the app must come up; sign-in state may persist in demo via localStorage
await click('إنشاء قصة بالذكاء الاصطناعي'); await sleep(2500);
const offVal = await ev(`(document.querySelector('form textarea')||{value:'<no textarea>'}).value`);
console.log('OFFLINE draft restored:', offVal === DRAFT, '| value:', JSON.stringify((offVal || '').slice(0, 60)));
const offStatus = await ev(`(document.querySelector('form')||{innerText:'<no form>'}).innerText.replace(/\\s+/g,' ').slice(0,200)`);
console.log('OFFLINE form status text:', JSON.stringify(offStatus));

await send('Network.emulateNetworkConditions', { offline: false, latency: 40, downloadThroughput: 4 * 1024 * 1024, uploadThroughput: 1024 * 1024 });
await send('Page.reload'); await sleep(4000);
await click('إنشاء قصة بالذكاء الاصطناعي'); await sleep(2500);
const onVal = await ev(`(document.querySelector('form textarea')||{value:'<no textarea>'}).value`);
console.log('ONLINE again, draft still present:', onVal === DRAFT);
let finalStatus = '';
for (let i = 0; i < 20; i++) {
  finalStatus = await ev(`(document.querySelector('form')||{innerText:''}).innerText.replace(/\\s+/g,' ').slice(0,220)`);
  if (finalStatus.includes('الخادم')) break;
  await sleep(500);
}
console.log('ONLINE final form text:', JSON.stringify(finalStatus));
const serverDraft = await ev(`fetch('/api/drafts',{headers:{Authorization:'Bearer demo.demo-user'}}).then(r=>r.status).catch(e=>'ERR')`);
console.log('drafts API reachable after reconnect:', serverDraft);
chrome.kill(); process.exit(0);
