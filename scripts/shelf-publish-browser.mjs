// Proves the public book shelf end to end in the built app: a starter book is listed on the shelf with its
// licence and source, a review is requested, an admin approves it with the copyright box ticked, the owner
// publishes it, and it then shows up in the public shelf list with only metadata and a read link.
// Real headless Chrome against the demo build on :3120. No model, no network.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = Number(process.env.CDP_PORT || 9409);
const profile = '/tmp/hk-shelfprof'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${PORT}`, '--window-size=1280,1600', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 80; i++) { try { tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if (tabs.length) break; } catch {} await sleep(250); }
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
const click = (t) => ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.trim().includes(${JSON.stringify(t)}));if(b){b.click();return true}return false})()`);
const clickSel = (sel) => ev(`(()=>{const b=document.querySelector(${JSON.stringify(sel)});if(b){b.click();return true}return false})()`);
const shot = async (name) => { const s = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(name, Buffer.from(s.data ?? s.result.data, 'base64')); };
const waitFor = async (expr, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(400); } return false; };
// React controlled inputs ignore a plain .value write, so drive them the way the browser does.
const setValue = (sel, value) => ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)}); if(!el) return false;
  const proto = el.tagName === 'SELECT' ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set; setter.call(el, ${JSON.stringify(value)});
  el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return el.value; })()`);

await send('Page.enable');
await send('Page.navigate', { url: 'http://127.0.0.1:3120/' }); await sleep(4000);
await ev(`window.confirm = () => true; window.alert = () => undefined; true`);
console.log('demo login:', await click('تسجيل الدخول')); await sleep(5000);

// Open the publishing view, where the shelf lives.
console.log('open publishing:', await click('المنشورات وجدول النشر'));
const shelfReady = await waitFor(`!!document.querySelector('[data-testid=shelf-panel]')`, 30000);
console.log('shelf panel present:', shelfReady);

// Pick a starter book and fill the legal metadata the shelf demands.
const picked = await ev(`(()=>{const s=document.querySelector('[data-testid=shf-pick]'); if(!s) return null;
  const opt=[...s.options].find(o=>o.value); return opt ? opt.value : null;})()`);
console.log('picked book id:', picked);
if (picked) await setValue('[data-testid=shf-pick]', picked);
await setValue('[data-testid=shf-author]', 'الإمام النووي');
await setValue('[data-testid=shf-source]', 'المكتبة الوقفية — نسخة مفتوحة');
await setValue('[data-testid=shf-license]', 'public-domain');
await setValue('[data-testid=shf-url]', 'https://example.org/read/riyad');
const created = await clickSel('[data-testid=shf-create]');
await sleep(3000);
let items = await ev(`[...document.querySelectorAll('[data-testid=shf-item]')].map(e=>({state:e.querySelector('[data-testid=shf-state]')?.innerText.trim(), title:e.querySelector('strong')?.innerText.trim()}))`);
console.log('create clicked:', created, '| items:', JSON.stringify(items));
console.log('msg after create:', await ev(`document.querySelector('[data-testid=shf-msg]')?.innerText || null`));

// Consent + rights, then ask for review.
const itemSel = '[data-testid=shf-item]';
const ticked = await ev(`(()=>{const i=document.querySelector('${itemSel}'); if(!i) return null;
  const c=i.querySelector('[data-testid=shf-consent]'), r=i.querySelector('[data-testid=shf-rights]');
  if(c&&!c.checked) c.click(); if(r&&!r.checked) r.click(); return {c:!!c?.checked, r:!!r?.checked};})()`);
console.log('consent/rights:', JSON.stringify(ticked));
console.log('request review:', await clickSel('[data-testid=shf-request]'));
await sleep(3500);
items = await ev(`[...document.querySelectorAll('[data-testid=shf-item]')].map(e=>e.querySelector('[data-testid=shf-state]')?.innerText.trim())`);
console.log('states after review request:', JSON.stringify(items));
await shot('/tmp/shelf-1-review.png');

// The admin side: approve with the copyright box ticked.
console.log('open admin content:', await click('مراقبة المحتوى'));
const admReady = await waitFor(`!!document.querySelector('[data-testid=admin-sharing]')`, 25000);
console.log('admin sharing panel present:', admReady);
await sleep(2000);
const reviewBefore = await ev(`document.querySelectorAll('[data-testid=adm-item]').length`);
await ev(`(()=>{const cb=document.querySelector('[data-testid=adm-copyright]'); if(cb&&!cb.checked) cb.click(); return !!cb;})()`);
await sleep(800);
console.log('approve clicked:', await clickSel('[data-testid=adm-approve]'));
await sleep(3500);
const reviewAfter = await ev(`document.querySelectorAll('[data-testid=adm-item]').length`);
console.log('review items before/after approve:', reviewBefore, '/', reviewAfter);
await shot('/tmp/shelf-2-admin.png');

// Back to the shelf: publish the approved book.
console.log('back to publishing:', await click('المنشورات وجدول النشر'));
await waitFor(`!!document.querySelector('[data-testid=shelf-panel]')`, 25000); await sleep(2500);
items = await ev(`[...document.querySelectorAll('[data-testid=shf-item]')].map(e=>e.querySelector('[data-testid=shf-state]')?.innerText.trim())`);
console.log('states before publish:', JSON.stringify(items));
const pubClicked = await clickSel('[data-testid=shf-publish]');
await sleep(4000);
items = await ev(`[...document.querySelectorAll('[data-testid=shf-item]')].map(e=>e.querySelector('[data-testid=shf-state]')?.innerText.trim())`);
console.log('publish clicked:', pubClicked, '| states after publish:', JSON.stringify(items));

// The public shelf list itself.
await sleep(1500);
const shelfBooks = await ev(`[...document.querySelectorAll('[data-testid=shf-list] [data-testid=shf-book]')].map(e=>e.innerText.replace(/\\s+/g,' ').trim())`);
console.log('shelf books:', JSON.stringify((shelfBooks || []).slice(0, 3)));
const readLinks = await ev(`[...document.querySelectorAll('[data-testid=shf-list] a')].map(a=>a.getAttribute('href')).slice(0,3)`);
console.log('read links:', JSON.stringify(readLinks));
await shot('/tmp/shelf-3-published.png');

// The search box filters the shelf, and a nonsense query empties it.
const beforeSearch = await ev(`document.querySelectorAll('[data-testid=shf-list] [data-testid=shf-book]').length`);
await setValue('[data-testid=shf-search]', 'الرياض');
await sleep(1200);
const hitSearch = await ev(`document.querySelectorAll('[data-testid=shf-list] [data-testid=shf-book]').length`);
await setValue('[data-testid=shf-search]', 'zzzzلايوجد');
await sleep(1200);
const missSearch = await ev(`document.querySelectorAll('[data-testid=shf-list] [data-testid=shf-book]').length`);
console.log('shelf count all/search hit/search miss:', beforeSearch, hitSearch, missSearch);
await setValue('[data-testid=shf-search]', ''); await sleep(800);

// What the shelf actually serves: metadata only, no book text and no file.
const payload = await ev(`(async()=>{ const r = await fetch('/api/shelf', { headers: { Authorization: 'Bearer demo.demo-user' } }); return { status: r.status, body: await r.text() }; })()`);
let shape = null;
try {
  const j = JSON.parse(payload.body);
  const b = (j.books || [])[0] || {};
  shape = { status: payload.status, count: (j.books || []).length, keys: Object.keys(b).sort(), hasText: /"text"|"content"|"body"/.test(payload.body), sample: { title: b.title, author: b.author, license: b.license, readUrl: b.readUrl } };
} catch { shape = { status: payload.status, raw: String(payload.body).slice(0, 200) }; }
console.log('shelf api:', JSON.stringify(shape));

const okPublish = (items || []).includes('منشور');
const okShelf = (shelfBooks || []).length > 0;
const okLinks = (readLinks || []).some((h) => typeof h === 'string' && h.startsWith('http'));
const okFilter = missSearch === 0 && beforeSearch > 0;
const okMetaOnly = !!shape && shape.status === 200 && shape.hasText === false;
console.log(`RESULT published=${okPublish} shelf=${okShelf} links=${okLinks} filter=${okFilter} metaOnly=${okMetaOnly}`);
console.log(okPublish && okShelf && okLinks && okFilter && okMetaOnly
  ? 'PASS: a licensed book is reviewed, published and served on the public shelf as metadata + link only'
  : 'FAIL: see the flags above');
chrome.kill(); process.exit(0);
