// Real Chrome: the admin services + zero-cost panel (mandate 16) renders real server data at phone width.
// Usage: node scripts/admin-services-browser.mjs <width>   (demo server on :3120)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const W = Number(process.argv[2] || 360);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = '/tmp/hk-svc-' + W; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9410', '--window-size=500,1400', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 40; i++) { try { tabs = await (await fetch('http://127.0.0.1:9410/json')).json(); if (tabs.length) break; } catch {} await sleep(250); }
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
await send('Page.enable'); await send('Runtime.enable');
await send('Page.navigate', { url: 'http://localhost:3120/' }); await sleep(3000);
await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('تسجيل الدخول'));b&&b.click();return true})()`); await sleep(2500);
await send('Emulation.setDeviceMetricsOverride', { width: W, height: 740, deviceScaleFactor: 2, mobile: true });
await send('Emulation.setTouchEmulationEnabled', { enabled: true }); await sleep(800);
await ev(`(()=>{if(!document.querySelector('aside button')){const h=document.querySelector('button[aria-label]');h&&h.click()}})()`); await sleep(500);
await ev(`(()=>{const b=[...document.querySelectorAll('aside button')].find(x=>x.textContent.trim()==='لوحة تحكم الإدارة');b&&b.click()})()`); await sleep(3500);
const out = await ev(`(()=>{const p=document.querySelector('[data-testid=admin-services]');if(!p)return {present:false};const r=p.getBoundingClientRect();return {present:true,inside:r.left>=0&&r.right<=innerWidth,scrollW:document.documentElement.scrollWidth,vw:innerWidth,services:p.querySelector('[data-testid=services-list]').innerText.replace(/\\s+/g,' ').slice(0,300),providers:p.querySelectorAll('[data-testid=providers-table] tbody tr').length,ops:p.querySelectorAll('[data-testid=ai-ops-table] tbody tr').length}})()`);
console.log('W', W, JSON.stringify(out));
// direct API proof
const api = await ev(`(async()=>{const h={Authorization:'Bearer demo.demo-user'};const s=await (await fetch('/api/admin/services',{headers:h})).json();const z=await (await fetch('/api/admin/zero-cost',{headers:h})).json();return JSON.stringify({locked:z.locked,allowExternal:z.allowExternal,providers:z.providers.map(p=>p.id+':'+(p.allowedNow?'Y':'N:'+p.blockedBy)),services:s})})()`);
console.log('API:', api.slice(0, 600));
await send('Page.captureScreenshot', {}).then((x) => fs.writeFileSync(`/tmp/svc-${W}.png`, Buffer.from(x.result.data, 'base64')));
ws.close(); chrome.kill(); process.exit(0);
