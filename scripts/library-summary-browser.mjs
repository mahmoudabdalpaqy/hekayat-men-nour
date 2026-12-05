// Real-browser check of the extractive summary: the library shows lines copied from the book,
// each with its page number, and "فتح الصفحة الأصلية" opens that page in the reader.
// Needs a demo server on :3120 serving the built app.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = Number(process.env.CDP_PORT || 9381);
const profile = '/tmp/hk-sumprof'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${PORT}`, '--window-size=1200,1400', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 60; i++) { try { tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if (tabs.length) break; } catch {} await sleep(250); }
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
const click = (t) => ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.trim().includes(${JSON.stringify(t)}));if(b){b.click();return true}return false})()`);
const shot = async (f) => { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(f, Buffer.from(r.data ?? r.result.data, 'base64')); };
await send('Page.enable');
await send('Page.navigate', { url: 'http://127.0.0.1:3120/' }); await sleep(3500);
console.log('login:', await click('تسجيل الدخول')); await sleep(3000);
console.log('library:', await click('المكتبة')); await sleep(3000);
const buttons = await ev(`[...document.querySelectorAll('button')].map(b=>b.textContent.trim()).filter(Boolean)`);
console.log('buttons:', JSON.stringify(buttons).slice(0, 700));
const clicked = await click('لخّص');
console.log('summarize click:', clicked);
await sleep(7000);
const lines = await ev(`document.querySelector('[data-testid=lib-summary-lines]')?.innerText || null`);
const openBtns = await ev(`document.querySelectorAll('[data-testid=lib-summary-open-page]').length`);
const method = await ev(`document.querySelector('[data-testid=lib-summary-method]')?.innerText || null`);
console.log('LINES PRESENT:', lines !== null, '| open-page buttons:', openBtns);
console.log('LINES TEXT:\n' + (lines || '(none)').slice(0, 1200));
console.log('METHOD NOTE:', method);
await shot('/tmp/summary-ui.png');
// "منين؟": open the page of the first summary line
const firstPageLabel = await ev(`document.querySelector('[data-testid=lib-summary-lines] li')?.innerText || null`);
console.log('FIRST LINE:', (firstPageLabel || '').replace(/\n/g, ' | ').slice(0, 300));
const opened = await ev(`(()=>{const b=document.querySelector('[data-testid=lib-summary-open-page]'); if(!b) return false; b.click(); return true;})()`);
console.log('open page click:', opened); await sleep(4000);
const readerText = await ev(`document.body.innerText`);
console.log('AFTER OPEN PAGE (tail):', (readerText || '').slice(0, 600).replace(/\n+/g, ' | '));
await shot('/tmp/summary-open-page.png');
chrome.kill(); process.exit(0);
