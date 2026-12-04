// Real Chrome: admin views under data volume (60 tenants, 25 stories) at a phone width.
// Measures: page-level horizontal overflow, small touch targets, rows rendered, wall time per view.
// Usage: node scripts/m3-admin-volume-browser.mjs <width>
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';

const W = Number(process.argv[2] || 360);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitPort = (port, tries = 120) =>
  new Promise((res, rej) => {
    let n = 0;
    const t = setInterval(() => {
      const s = net.connect(port, '127.0.0.1');
      s.on('connect', () => { s.end(); clearInterval(t); res(true); });
      s.on('error', () => { if (++n > tries) { clearInterval(t); rej(new Error('port never opened')); } });
    }, 250);
  });

const DATA = '/tmp/hk-vol';
fs.rmSync(DATA, { recursive: true, force: true });
fs.mkdirSync(DATA + '/registry', { recursive: true });
const now = new Date().toISOString();
const quota = { maxBooks: 10, maxStorageBytes: 52428800, maxStories: 25, maxVerifications: 50, maxVideoProjects: 15, maxExports: 20 };
const usage = { booksCount: 0, storageBytes: 0, storiesCount: 0, verificationsCount: 0, videoProjectsCount: 0, exportsCount: 0 };
const tenants = {};
for (let i = 1; i <= 60; i++) {
  const uid = 'tenant-' + String(i).padStart(2, '0');
  tenants[uid] = { uid, email: uid + '@example.test', displayName: 'عميل رقم ' + i, role: i % 7 === 0 ? 'reviewer' : 'creator', accountStatus: i % 11 === 0 ? 'suspended' : 'active', planTier: 'free', quotaLimits: quota, usageCounters: usage, createdAt: now, updatedAt: now, lastSeenAt: now, lastActivityAt: now };
}
fs.writeFileSync(DATA + '/registry/tenants.json', JSON.stringify(tenants));

const srv = spawn('node_modules/.bin/tsx', ['server.ts'], {
  env: { ...process.env, DEMO_MODE: '1', EMBEDDING_PROVIDER: 'none', PORT: '3332', DATA_DIR: DATA },
  stdio: 'ignore',
});
await waitPort(3332);
for (let i = 0; i < 40; i++) { try { const r = await fetch('http://localhost:3332/readyz'); if (r.ok) break; } catch {} await sleep(300); }

const profile = '/tmp/hk-vol-' + W;
fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9403', '--window-size=500,1400', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 40; i++) { try { tabs = await (await fetch('http://127.0.0.1:9403/json')).json(); if (tabs.length) break; } catch {} await sleep(250); }
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
await send('Page.enable'); await send('Runtime.enable');

const stories = {};
for (let i = 1; i <= 25; i++) {
  const sid = 'story-vol-' + i;
  stories[sid] = { id: sid, ownerId: 'tenant-' + String((i % 60) + 1).padStart(2, '0'), title: 'قصة رقم ' + i + ' من سيرة المصطفى', category: 'seerah', originType: 'user_submitted', originalText: 'نص القصة رقم ' + i, reviewStatus: i % 3 === 0 ? 'verified' : i % 5 === 0 ? 'rejected' : 'under_review', publishStatus: 'draft', verifiedRatio: 0.5, createdAt: { __ts: Date.now() - i * 60000 } };
}
await send('Page.addScriptToEvaluateOnNewDocument', { source: `try{localStorage.setItem('hekayat-demo-firestore-v1', ${JSON.stringify(JSON.stringify({ stories }))})}catch(e){}` });

await send('Page.navigate', { url: 'http://localhost:3332/' }); await sleep(3000);
await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('تسجيل الدخول'));b&&b.click();return true})()`); await sleep(2500);
await send('Emulation.setDeviceMetricsOverride', { width: W, height: 740, deviceScaleFactor: 2, mobile: true });
await send('Emulation.setTouchEmulationEnabled', { enabled: true }); await sleep(800);

const openDrawer = async (label) => {
  await ev(`(()=>{if(!document.querySelector('aside button')){const h=document.querySelector('button[aria-label]');h&&h.click()}})()`); await sleep(500);
  await ev(`(()=>{const b=[...document.querySelectorAll('aside button')].find(x=>x.textContent.trim()===${JSON.stringify(label)});b&&b.click()})()`);
};
const measureView = `(()=>{const small=[];for(const e of document.querySelectorAll('button,a[href],select,input:not([type=hidden]),summary,[role=button],textarea')){const box=(e.type==='checkbox'||e.type==='radio')?(e.closest('label')||e):e;const r=box.getBoundingClientRect();const cs=getComputedStyle(e);if(r.width===0||r.height===0||cs.visibility==='hidden')continue;if(r.width<44||r.height<44)small.push((e.getAttribute('aria-label')||e.textContent||e.tagName).trim().slice(0,20)+' '+Math.round(r.width)+'x'+Math.round(r.height))}return {scrollW:document.documentElement.scrollWidth,vw:innerWidth,rows:document.querySelectorAll('tbody tr').length,small:small.slice(0,8),smallCount:small.length}})()`;

for (const [label, name, marker] of [['إدارة العملاء', 'customers', 'عميل رقم'], ['مراقبة المحتوى', 'content', 'قصة رقم']]) {
  const t0 = Date.now();
  await openDrawer(label);
  let rows = 0;
  for (let i = 0; i < 30; i++) {
    rows = await ev(`[...document.querySelectorAll('tbody tr')].filter(r=>r.textContent.includes(${JSON.stringify(marker)})).length`);
    if (rows > 2) break;
    await sleep(400);
  }
  const ms = Date.now() - t0;
  const m = await ev(measureView);
  console.log('W', W, name, JSON.stringify({ ms, ...m }));
  await send('Page.captureScreenshot', {}).then((x) => fs.writeFileSync(`/tmp/m3vol-${name}-${W}.png`, Buffer.from(x.result.data, 'base64')));
}

ws.close(); chrome.kill(); srv.kill();
await sleep(400); process.exit(0);
