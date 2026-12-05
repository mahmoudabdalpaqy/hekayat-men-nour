// Proves the discovery engine inside the built app: a real search in the library screen returns books with their
// licence state, a download link only where the licence allows it, and an honest line about which sources answered.
// Real headless Chrome against the demo build on :3120.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = Number(process.env.CDP_PORT || 9411);
const profile = '/tmp/hk-discprof'; fs.rmSync(profile, { recursive: true, force: true });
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
const panel = await waitFor(`!!document.querySelector('[data-testid=discovery-panel]')`, 25000);
console.log('discovery panel present:', panel);

// An empty search must say what is missing rather than call the server.
await ev(`document.querySelector('[data-testid=dsc-search]').click()`); await sleep(1200);
console.log('empty-query message:', await ev(`document.querySelector('[data-testid=dsc-msg]')?.innerText.trim() || null`));

// A real search on the bundled catalogue.
await setValue('[data-testid=dsc-title]', 'السيرة');
await sleep(500);
await ev(`document.querySelector('[data-testid=dsc-search]').click()`);
const gotResults = await waitFor(`document.querySelectorAll('[data-testid=dsc-item]').length > 0`, 45000);
const items = await ev(`[...document.querySelectorAll('[data-testid=dsc-item]')].map(e=>({
  title: e.querySelector('strong')?.innerText.trim(),
  state: e.querySelector('[data-testid=dsc-rights]')?.getAttribute('data-state'),
  note: e.querySelector('[data-testid=dsc-note]')?.innerText.trim(),
  fulltext: !!e.querySelector('[data-testid=dsc-fulltext]'),
  source: e.querySelector('[data-testid=dsc-source-link]')?.getAttribute('href'),
}))`);
console.log('results ready:', gotResults, '| count:', (items || []).length);
console.log('first three:', JSON.stringify((items || []).slice(0, 3)));
console.log('sources line:', await ev(`document.querySelector('[data-testid=dsc-adapters]')?.innerText.trim() || null`));
await shot('/tmp/discovery-1.png');

// The rule that matters: a download link never appears on a book whose licence does not allow it.
const badDownload = (items || []).filter((b) => b.state !== 'downloadable' && b.fulltext);
console.log('items offering a download without a download licence:', badDownload.length);
const states = [...new Set((items || []).map((b) => b.state))];
console.log('licence states seen:', JSON.stringify(states));

// A search that only the online sources could answer, to show failures are reported rather than hidden.
const firstBefore = (items || [])[0]?.title ?? null;
await setValue('[data-testid=dsc-title]', 'Quran');
await setValue('[data-testid=dsc-lang]', 'en');
await sleep(1000);
const clickedAgain = await ev(`(()=>{const b=document.querySelector('[data-testid=dsc-search]'); if(!b||b.disabled) return 'disabled'; b.click(); return 'clicked'})()`);
console.log('second search click:', clickedAgain);
await waitFor(`(()=>{const t=document.querySelector('[data-testid=dsc-item] strong'); return !t || t.innerText.trim() !== ${JSON.stringify(firstBefore)}})()`, 45000);
await sleep(1500);
console.log('second search message:', await ev(`document.querySelector('[data-testid=dsc-msg]')?.innerText.trim() || null`));
const english = await ev(`[...document.querySelectorAll('[data-testid=dsc-item]')].map(e=>({title:e.querySelector('strong')?.innerText.trim(), state:e.querySelector('[data-testid=dsc-rights]')?.getAttribute('data-state'), fulltext:!!e.querySelector('[data-testid=dsc-fulltext]')}))`);
console.log('english search count:', (english || []).length, '| sample:', JSON.stringify((english || []).slice(0, 3)));
console.log('sources line 2:', await ev(`document.querySelector('[data-testid=dsc-adapters]')?.innerText.trim() || null`));
await shot('/tmp/discovery-2.png');

const okPanel = panel === true;
const okResults = (items || []).length > 0;
const okRights = states.length > 0 && states.every((s) => ['downloadable', 'read_only', 'metadata_only', 'needs_purchase'].includes(s));
const okNoIllegalDownload = badDownload.length === 0;
console.log(`RESULT panel=${okPanel} results=${okResults} rights=${okRights} noIllegalDownload=${okNoIllegalDownload}`);
console.log(okPanel && okResults && okRights && okNoIllegalDownload ? 'PASS: discovery returns licensed results and never offers a download the licence forbids' : 'FAIL: see the flags above');
chrome.kill(); process.exit(0);
