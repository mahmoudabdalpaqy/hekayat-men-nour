// Real Chrome: the admin dashboard's "waiting for review" panel (mandate 16) shows counts that match the server.
// Seeds one encyclopedia draft through the real API first. Demo server on :3120.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const W = 1100;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = '/tmp/hk-acs-' + W; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9414', '--window-size=500,1400', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 40; i++) { try { tabs = await (await fetch('http://127.0.0.1:9414/json')).json(); if (tabs.length) break; } catch {} await sleep(250); }
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
await send('Page.enable'); await send('Runtime.enable');
await send('Page.navigate', { url: 'http://localhost:3120/' }); await sleep(3000);
await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('تسجيل الدخول'));b&&b.click();return true})()`); await sleep(2500);
const seeded = await ev(`(async()=>{const h={Authorization:'Bearer demo.demo-user','Content-Type':'application/json'};const r=await fetch('/api/admin/encyclopedia/draft',{method:'POST',headers:h,body:JSON.stringify({bookId:'openiti_ibn_hisham_sira',page:60,kind:'term',title:'اختبار'})});return r.status})()`);
console.log('seed draft status:', seeded);
await send('Emulation.setDeviceMetricsOverride', { width: W, height: 1300, deviceScaleFactor: 1, mobile: false }); await sleep(800);
await ev(`(()=>{const b=[...document.querySelectorAll('aside button')].find(x=>x.textContent.trim()==='لوحة تحكم الإدارة');b&&b.click()})()`); await sleep(4000);
const api = await ev(`fetch('/api/admin/content-summary',{headers:{Authorization:'Bearer demo.demo-user'}}).then(r=>r.json()).then(j=>JSON.stringify(j))`);
console.log('API:', api);
const ui = await ev(`(()=>{const p=document.querySelector('[data-testid=admin-content-summary]');return p?p.innerText.replace(/\\s+/g,' '):null})()`);
console.log('panel:', ui);
await send('Page.captureScreenshot', {}).then((x) => fs.writeFileSync('/tmp/acs-1.png', Buffer.from(x.result.data, 'base64')));
const j = JSON.parse(api || '{}');
const ok = !!ui && j.encyclopedia?.byState?.draft >= 1 && ui.includes(`مسودات ${j.encyclopedia.byState.draft}`) && ui.includes(`بلاغات مفتوحة على المشاركات: ${j.shares.openReports}`);
console.log(ok ? 'PASS: dashboard panel matches the server counts' : 'FAIL');
ws.close(); chrome.kill(); process.exit(0);
