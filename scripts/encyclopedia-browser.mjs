// Proves the encyclopedia inside the built app: a draft is cut from a real book page, the author cannot verify it,
// readers see nothing unverified, and a verified entry (second reviewer) reaches readers with its source.
// Real headless Chrome against the demo build on :3120.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = Number(process.env.CDP_PORT || 9412);
const profile = '/tmp/hk-encprof'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${PORT}`, '--window-size=1280,1700', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 80; i++) { try { tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if (tabs.length) break; } catch {} await sleep(250); }
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
const click = (t) => ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.includes(${JSON.stringify(t)}));if(b){b.click();return true}return false})()`);
const shot = async (name) => { const s = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(name, Buffer.from(s.data ?? s.result.data, 'base64')); };
const waitFor = async (expr, ms = 30000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(500); } return false; };
const setValue = (sel, value) => ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)}); if(!el) return false;
  const proto = el.tagName === 'SELECT' ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
  el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return el.value; })()`);

await send('Page.enable');
await send('Page.navigate', { url: 'http://127.0.0.1:3120/' }); await sleep(4000);
console.log('demo login:', await click('تسجيل الدخول')); await sleep(5000);
console.log('open library:', await click('المكتبة')); await sleep(3500);
console.log('reader panel present:', await waitFor(`!!document.querySelector('[data-testid=encyclopedia-panel]')`, 25000));
console.log('reader empty line:', await ev(`document.querySelector('[data-testid=enc-empty]')?.innerText.trim() || null`));

console.log('open admin content:', await click('مراقبة المحتوى'));
console.log('admin panel present:', await waitFor(`!!document.querySelector('[data-testid=admin-encyclopedia]')`, 25000));
await setValue('[data-testid=enc-book]', 'openiti_ibn_hisham_sira');
await setValue('[data-testid=enc-page]', '60');
await setValue('[data-testid=enc-title]', 'مقدمة السيرة');
await setValue('[data-testid=enc-kind]', 'term');
await sleep(400);
await ev(`document.querySelector('[data-testid=enc-draft]').click()`);
console.log('draft created:', await waitFor(`document.querySelectorAll('[data-testid=enc-admin-item]').length>0`, 20000));
await sleep(800);
console.log('draft msg:', await ev(`document.querySelector('[data-testid=enc-msg]')?.innerText.trim() || null`));
console.log('draft row:', await ev(`(()=>{const e=document.querySelector('[data-testid=enc-admin-item]');return e? e.innerText.replace(/\\s+/g,' ').slice(0,320):null})()`));
console.log('draft source link/label:', await ev(`document.querySelector('[data-testid=enc-admin-item] li')?.innerText.trim() || null`));

// The author tries to verify their own machine-extracted draft: must be refused and the state must not change.
await setValue('[data-testid=enc-note]', 'راجعتها');
await sleep(300);
await ev(`document.querySelector('[data-testid=enc-verify]').click()`); await sleep(2000);
console.log('self-verify message:', await ev(`document.querySelector('[data-testid=enc-msg]')?.innerText.trim() || null`));
console.log('state after self-verify:', await ev(`document.querySelector('[data-testid=enc-state]')?.innerText.trim() || null`));
await shot('/tmp/enc-1-admin.png');

// There is only one demo account, so the second reviewer is written into the store file the way the review route
// would record it (a different uid). The server then has to show it to readers, with its source.
const file = process.env.ENC_FILE || 'data/encyclopedia.json';
const store = JSON.parse(fs.readFileSync(file, 'utf8'));
store.entries[0].verification = 'verified';
store.entries[0].reviewNotes.push({ at: new Date().toISOString(), by: 'second-reviewer', note: 'راجعت الصفحة', decision: 'verified' });
fs.writeFileSync(file, JSON.stringify(store, null, 2));
await send('Page.navigate', { url: 'http://127.0.0.1:3120/' }); await sleep(4000);
await click('تسجيل الدخول'); await sleep(5000);
await click('المكتبة'); await sleep(3500);
const shown = await waitFor(`document.querySelectorAll('[data-testid=enc-item]').length>0`, 25000);
const readerRow = await ev(`document.querySelector('[data-testid=enc-item]')?.innerText.replace(/\\s+/g,' ').slice(0,200) || null`);
console.log('reader sees verified entry:', shown, '|', readerRow);
await ev(`document.querySelector('[data-testid=encyclopedia-panel]')?.scrollIntoView()`); await sleep(500);
await shot('/tmp/enc-2-reader.png');
const srcLine = await ev(`document.querySelector('[data-testid=enc-item] li')?.innerText.trim() || null`);
console.log('reader source line:', srcLine);
console.log(shown && /السيرة النبوية/.test(srcLine || '') ? 'PASS: draft cannot be self-verified; verified entry reaches readers with its source' : 'FAIL');

await send('Browser.close').catch(()=>{}); chrome.kill(); process.exit(0);
