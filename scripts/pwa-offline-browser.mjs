// Real Chrome: service worker installs, caches hold no /api or auth data, offline reload shows the app shell (demo server :3120).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = '/tmp/hk-pwa'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9394', '--window-size=500,1400', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 40; i++) { try { tabs = await (await fetch('http://127.0.0.1:9394/json')).json(); if (tabs.length) break; } catch {} await sleep(250); }
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
const click = (t) => ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.includes(${JSON.stringify(t)}));if(b){b.click();return true}return false})()`);
const typeInto = async (sel, text) => { await ev(`(()=>{const t=document.querySelector(${JSON.stringify(sel)});t.focus();t.select();})()`); await send('Input.insertText', { text }); };

let cur='login'; const log={};
const add=(k,v)=>{(log[cur]??=[]).push(k+': '+v)};
ws.addEventListener('message',(m)=>{const d=JSON.parse(m.data);
 if(d.method==='Runtime.exceptionThrown')add('EXC',(d.params.exceptionDetails.exception?.description||d.params.exceptionDetails.text).slice(0,160));
 if(d.method==='Runtime.consoleAPICalled'&&d.params.type==='error')add('console.error',d.params.args.map(a=>a.value??a.description).join(' ').slice(0,160));
 if(d.method==='Network.responseReceived'&&d.params.response.status>=400)add('HTTP '+d.params.response.status,d.params.response.url.replace('http://localhost:3120',''));});
await send('Page.enable'); await send('Network.enable');
await send('Page.navigate', { url: 'http://localhost:3120/' }); await sleep(3000);
await click('تسجيل الدخول'); await sleep(2500);
await ev(`fetch('/api/auth/session',{headers:{Authorization:'Bearer demo.demo-user'}}).then(r=>r.status)`);
await click('المصحف'); await sleep(2500);
for (let i=0;i<20;i++){ if (await ev(`navigator.serviceWorker.ready.then(r=>!!r.active)`)) break; await sleep(500); }
await ev(`location.reload()`); await sleep(3000);
console.log('sw controlling page:', await ev(`!!navigator.serviceWorker.controller`));
const caches = await ev(`(async()=>{const o={};for(const n of await caches.keys()){const c=await caches.open(n);o[n]=(await c.keys()).map(r=>new URL(r.url).pathname)}return o})()`);
for (const [n,k] of Object.entries(caches)) console.log('cache', n, 'entries:', k.length, '| /api or /media or auth entries:', k.filter(p=>/^\/(api|media|__)/.test(p)).length);
const hdr = await ev(`(async()=>{let bad=0;for(const n of await caches.keys()){const c=await caches.open(n);for(const r of await c.keys()){if(r.headers.get('authorization'))bad++}}return bad})()`);
console.log('cached requests carrying an Authorization header:', hdr);
await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
await send('Page.reload'); await sleep(3500);
const t = await ev(`document.body.innerText.replace(/\\s+/g,' ').slice(0,160)`);
console.log('offline reload text:', JSON.stringify(t));
console.log('offline: app root rendered:', await ev(`!!document.querySelector('#root')?.children.length`));
chrome.kill(); process.exit(0);
