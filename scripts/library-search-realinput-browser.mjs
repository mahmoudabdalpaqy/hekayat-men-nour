// Same question, real input this time: focus the box, insert text with CDP (real key events), click with the mouse.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = Number(process.env.CDP_PORT || 9392);
const profile = '/tmp/hk-srchprof2'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${PORT}`, '--window-size=1200,1400', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 60; i++) { try { tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if (tabs.length) break; } catch {} await sleep(250); }
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map(); const net = []; const logs = [];
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); return; } if (d.method === 'Network.requestWillBeSent' && d.params?.request?.url?.includes('/api/library/search')) net.push(`${d.params.request.method} ${d.params.request.url}`);
  if (d.method === 'Runtime.consoleAPICalled') logs.push((d.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ')); };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
const clickText = (t) => ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.trim().includes(${JSON.stringify(t)}));if(b){b.click();return true}return false})()`);
const mouseClick = async (sel) => {
  const r = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)}); if(!el) return null; const b=el.getBoundingClientRect(); return {x:Math.round(b.x+b.width/2), y:Math.round(b.y+b.height/2)};})()`);
  if (!r) return false;
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', clickCount: 1 });
  return true;
};
await send('Page.enable'); await send('Network.enable'); await send('Runtime.enable');
await send('Page.navigate', { url: 'http://127.0.0.1:3120/' }); await sleep(3500);
console.log('library:', await clickText('المكتبة')); await sleep(3000);
console.log('waiting for the on-device starter index...');
await sleep(Number(process.env.INDEX_WAIT_MS || 30000));
const sel = 'input[placeholder*="الهجرة"]';
console.log('focus box:', await mouseClick(sel)); await sleep(400);
await send('Input.insertText', { text: 'غزوة بدر' }); await sleep(600);
console.log('value now:', await ev(`document.querySelector('${sel}').value`));
const btnBox = await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='بحث دلالي'||x.textContent.trim()==='بحث'); if(!b) return null; const r=b.getBoundingClientRect(); return {x:Math.round(r.x+r.width/2), y:Math.round(r.y+r.height/2)};})()`);
console.log('search button box:', JSON.stringify(btnBox));
// JS click on the search button itself, so an open upload panel cannot swallow the click.
console.log('js click:', await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='بحث دلالي'||x.textContent.trim()==='بحث'); if(!b) return 'no button'; b.click(); return 'clicked ' + b.textContent.trim();})()`));
await sleep(10000);
console.log('NETWORK to /api/library/search:', net.length ? net.join(' | ') : 'NONE');
console.log('CONSOLE (all):', logs.join(' || ').slice(0, 1200) || 'none');
const state = await ev(`JSON.stringify({ resultCards: (document.body.innerText.match(/صفحة الملف \\(PDF\\)/g) || []).length, error: document.querySelector('[data-testid=lib-search-error]')?.innerText || null, tail: document.body.innerText.slice(-900) })`);
console.log('DOM STATE:', state);
const sw = await ev(`navigator.serviceWorker && navigator.serviceWorker.controller ? 'controlled' : 'not controlled'`);
console.log('SW:', sw);
const body = await ev(`document.body.innerText`);
const idx = (body || '').indexOf('نتائج');
console.log('PAGE (around results):', (body || '').replace(/\n+/g, ' | ').slice(Math.max(0, idx - 200), idx + 1200));
const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync('/tmp/search-ui-real.png', Buffer.from(shot.data ?? shot.result.data, 'base64'));
chrome.kill(); process.exit(0);
