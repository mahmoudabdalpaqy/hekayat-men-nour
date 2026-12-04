// Real Chrome: admin confirm modals executed end-to-end (demo server + Firestore emulator).
// Seeds a second tenant and two stories, then drives: suspend confirm, role-change confirm,
// story approve confirm, story reject confirm. Verifies the server actually wrote each change.
// Usage: node scripts/m3-admin-confirm-browser.mjs <width>
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import crypto from 'node:crypto';
import net from 'node:net';

const W = Number(process.argv[2] || 360);
const HOME = process.env.HOME;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitPort = (port, tries = 120) =>
  new Promise((res, rej) => {
    let n = 0;
    const t = setInterval(() => {
      const s = net.connect(port, '127.0.0.1');
      s.on('connect', () => { s.end(); clearInterval(t); res(true); });
      s.on('error', () => { if (++n > tries) { clearInterval(t); rej(new Error('port ' + port + ' never opened')); } });
    }, 250);
  });

// ---- 1. seed registry data dir ----
const DATA = '/tmp/hk-seed';
fs.rmSync(DATA, { recursive: true, force: true });
fs.mkdirSync(DATA + '/registry', { recursive: true });
const now = new Date().toISOString();
const quota = { maxBooks: 10, maxStorageBytes: 52428800, maxStories: 25, maxVerifications: 50, maxVideoProjects: 15, maxExports: 20 };
const usage = { booksCount: 0, storageBytes: 0, storiesCount: 0, verificationsCount: 0, videoProjectsCount: 0, exportsCount: 0 };
const mkTenant = (uid) => ({ uid, email: uid + '@example.test', displayName: uid, role: 'creator', accountStatus: 'active', planTier: 'free', quotaLimits: quota, usageCounters: usage, createdAt: now, updatedAt: now, lastSeenAt: now, lastActivityAt: now });
fs.writeFileSync(DATA + '/registry/tenants.json', JSON.stringify({ 'customer-a': mkTenant('customer-a'), 'customer-b': mkTenant('customer-b') }, null, 2));

// ---- 2. Firestore emulator ----
const emu = spawn(HOME + '/jdk21/bin/java', ['-jar', HOME + '/.cache/firebase/emulators/cloud-firestore-emulator-v1.22.0.jar', '--host=127.0.0.1', '--port=8380'], { stdio: 'ignore' });
await waitPort(8380);

// ---- 3. seed two stories in the emulator ----
const sField = (v) => ({ stringValue: v });
const titleA = 'قصة الإخلاص والسراج المنير';
const origA = 'كان سيدنا محمد صلى الله عليه وسلم يتأمل في غار حراء.';
const revA = 'كان رسول الله صلى الله عليه وسلم يتعبد في غار حراء قبل البعثة.';
const hashA = crypto.createHash('sha256').update(JSON.stringify([titleA, origA, revA])).digest('hex');
const emuBase = 'http://127.0.0.1:8380/v1/projects/hekayat-men-nour/databases/(default)/documents';
const postDoc = async (col, id, fields) => {
  const r = await fetch(`${emuBase}/${col}?documentId=${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' }, body: JSON.stringify({ fields }) });
  if (!r.ok) throw new Error('emulator seed failed ' + r.status + ' ' + (await r.text()));
};
await postDoc('stories', 'story-seed-approve', {
  title: sField(titleA), ownerId: sField('customer-a'), category: sField('seerah'),
  originType: sField('user_submitted'), originalText: sField(origA), revisedText: sField(revA),
  reviewStatus: sField('verified'), publishStatus: sField('draft'),
  verifiedRatio: { doubleValue: 1 }, verifiedTextHash: sField(hashA),
  references: { arrayValue: { values: [{ mapValue: { fields: { type: sField('book'), title: sField('الرحيق المختوم') } } }] } },
  createdAt: { timestampValue: now }, updatedAt: { timestampValue: now },
});
await postDoc('stories', 'story-seed-reject', {
  title: sField('قصة بلا مصدر'), ownerId: sField('customer-b'), category: sField('seerah'),
  originType: sField('user_submitted'), originalText: sField('نص بلا توثيق.'),
  reviewStatus: sField('under_review'), publishStatus: sField('draft'),
  verifiedRatio: { doubleValue: 0 },
  createdAt: { timestampValue: now }, updatedAt: { timestampValue: now },
});

// ---- 4. demo server ----
const srv = spawn('node_modules/.bin/tsx', ['server.ts'], {
  env: { ...process.env, DEMO_MODE: '1', EMBEDDING_PROVIDER: 'none', PORT: '3331', DATA_DIR: DATA, FIRESTORE_EMULATOR_HOST: '127.0.0.1:8380' },
  stdio: 'ignore',
});
await waitPort(3331);
for (let i = 0; i < 40; i++) { try { const r = await fetch('http://localhost:3331/readyz'); if (r.ok) break; } catch {} await sleep(300); }

// ---- 5. Chrome ----
const profile = '/tmp/hk-m3c-' + W;
fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9402', '--window-size=500,1400', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 40; i++) { try { tabs = await (await fetch('http://127.0.0.1:9402/json')).json(); if (tabs.length) break; } catch {} await sleep(250); }
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
await send('Page.enable'); await send('Runtime.enable');

// seed the demo in-browser Firestore before the app bundle runs
const lsSeed = { stories: {
  'story-seed-approve': { id: 'story-seed-approve', ownerId: 'customer-a', title: titleA, category: 'seerah', originType: 'user_submitted', originalText: origA, revisedText: revA, reviewStatus: 'verified', publishStatus: 'draft', verifiedRatio: 1, references: [{ type: 'book', title: 'الرحيق المختوم' }], createdAt: { __ts: Date.now() } },
  'story-seed-reject': { id: 'story-seed-reject', ownerId: 'customer-b', title: 'قصة بلا مصدر', category: 'seerah', originType: 'user_submitted', originalText: 'نص بلا توثيق.', reviewStatus: 'under_review', publishStatus: 'draft', verifiedRatio: 0, createdAt: { __ts: Date.now() } },
} };
await send('Page.addScriptToEvaluateOnNewDocument', { source: `try{localStorage.setItem('hekayat-demo-firestore-v1', ${JSON.stringify(JSON.stringify(lsSeed))})}catch(e){}` });

await send('Page.navigate', { url: 'http://localhost:3331/' }); await sleep(3000);
await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('تسجيل الدخول'));b&&b.click();return true})()`); await sleep(2500);
await send('Emulation.setDeviceMetricsOverride', { width: W, height: 740, deviceScaleFactor: 2, mobile: true });
await send('Emulation.setTouchEmulationEnabled', { enabled: true }); await sleep(800);

const overlay = `(()=>{const o=[...document.querySelectorAll('div.fixed.inset-0.z-50')].pop(); if(!o) return null; const p=o.firstElementChild; const r=p.getBoundingClientRect(); const btns=[...o.querySelectorAll('button,a')].map(b=>{const q=b.getBoundingClientRect();return {t:(b.getAttribute('aria-label')||b.textContent||'').trim().slice(0,16),w:Math.round(q.width),h:Math.round(q.height),inside:q.left>=0&&q.top>=0&&q.right<=innerWidth&&q.bottom<=innerHeight}}); return {panelInside:r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight,panel:{l:Math.round(r.left),r:Math.round(r.right)},vw:innerWidth,small:btns.filter(b=>b.w<44||b.h<44).map(b=>b.t+':'+b.w+'x'+b.h),outside:btns.filter(b=>!b.inside).map(b=>b.t)}})()`;
const shot = (name) => send('Page.captureScreenshot', {}).then((x) => fs.writeFileSync(`/tmp/m3c-${name}-${W}.png`, Buffer.from(x.result.data, 'base64')));
const openDrawer = async (label) => {
  await ev(`(()=>{if(!document.querySelector('aside button')){const h=document.querySelector('button[aria-label]');h&&h.click()}})()`); await sleep(500);
  await ev(`(()=>{const b=[...document.querySelectorAll('aside button')].find(x=>x.textContent.trim()===${JSON.stringify(label)});b&&b.click()})()`); await sleep(2500);
};
const confirmOverlay = async (btnText) => {
  await ev(`(()=>{const o=[...document.querySelectorAll('div.fixed.inset-0.z-50')].pop();const b=o&&[...o.querySelectorAll('button')].find(x=>x.textContent.trim()===${JSON.stringify(btnText)});b&&b.click();return !!b})()`);
};

// ---- flow 1: suspend customer-a ----
await openDrawer('إدارة العملاء');
console.log('suspend btn:', await ev(`(()=>{const tr=[...document.querySelectorAll('tr')].find(r=>r.textContent.includes('customer-a'));const b=tr&&[...tr.querySelectorAll('button')].find(x=>x.textContent.includes('إيقاف'));b&&b.click();return !!b})()`));
await sleep(800);
console.log('W', W, 'suspend-modal:', JSON.stringify(await ev(overlay))); await shot('suspend');
await confirmOverlay('تأكيد الإجراء'); await sleep(2500);

// ---- flow 2: role change customer-b -> reviewer ----
console.log('role select:', await ev(`(()=>{const tr=[...document.querySelectorAll('tr')].find(r=>r.textContent.includes('customer-b'));const s=tr&&tr.querySelector('select[aria-label="دور المستخدم"]');if(!s)return 'no-select';const set=Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype,'value').set;set.call(s,'reviewer');s.dispatchEvent(new Event('change',{bubbles:true}));return true})()`));
await sleep(800);
console.log('W', W, 'role-modal:', JSON.stringify(await ev(overlay))); await shot('role');
await confirmOverlay('تأكيد الإجراء'); await sleep(2500);

// ---- flow 3: approve story A ----
await openDrawer('مراقبة المحتوى'); await sleep(1500);
console.log('stories listed:', await ev(`[...document.querySelectorAll('tr')].filter(r=>r.textContent.includes('قصة')).length`));
console.log('approve btn:', await ev(`(()=>{const tr=[...document.querySelectorAll('tr')].find(r=>r.textContent.includes('قصة الإخلاص'));const b=tr&&[...tr.querySelectorAll('button')].find(x=>x.textContent.trim()==='اعتماد');b&&b.click();return !!b})()`));
await sleep(800);
console.log('W', W, 'approve-modal:', JSON.stringify(await ev(overlay))); await shot('approve');
await confirmOverlay('تأكيد القرار'); await sleep(3000);

// ---- flow 4: reject story B ----
console.log('reject btn:', await ev(`(()=>{const tr=[...document.querySelectorAll('tr')].find(r=>r.textContent.includes('قصة بلا مصدر'));const b=tr&&[...tr.querySelectorAll('button')].find(x=>x.textContent.trim()==='رفض');b&&b.click();return !!b})()`));
await sleep(800);
console.log('W', W, 'reject-modal:', JSON.stringify(await ev(overlay))); await shot('reject');
await confirmOverlay('تأكيد القرار'); await sleep(3000);

// ---- server-side verification ----
const getDoc = async (p) => { const r = await fetch(`${emuBase}/${p}`, { headers: { Authorization: 'Bearer owner' } }); return r.ok ? await r.json() : null; };
const docA = await getDoc('stories/story-seed-approve');
const docB = await getDoc('stories/story-seed-reject');
console.log('emulator story A reviewStatus:', docA?.fields?.reviewStatus?.stringValue, '| story B:', docB?.fields?.reviewStatus?.stringValue);
const tenants = JSON.parse(fs.readFileSync(DATA + '/registry/tenants.json', 'utf8'));
console.log('registry customer-a:', tenants['customer-a']?.accountStatus, '| customer-b role:', tenants['customer-b']?.role);
try { console.log('registry stories:', fs.readFileSync(DATA + '/registry/stories.json', 'utf8').replace(/\s+/g, ' ')); } catch (e) { console.log('registry stories: MISSING'); }
try { const audit = JSON.parse(fs.readFileSync(DATA + '/registry/admin_audit.json', 'utf8')); console.log('audit actions:', JSON.stringify(Object.values(audit).map((a) => a.action))); } catch (e) { console.log('audit: MISSING', e.message); }
const approvals = await fetch(`${emuBase}/storyApprovals`, { headers: { Authorization: 'Bearer owner' } }).then((r) => r.json()).catch(() => null);
console.log('storyApprovals docs:', approvals?.documents?.length ?? 'none');

ws.close(); chrome.kill(); srv.kill(); emu.kill();
await sleep(500); process.exit(0);
