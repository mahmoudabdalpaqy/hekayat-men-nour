// Real Chrome: the video studio shows the zero-cost "switched off" banner and the three AI buttons are disabled (demo server :3120).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = '/tmp/hk-vs'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9392', '--window-size=500,1400', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 40; i++) { try { tabs = await (await fetch('http://127.0.0.1:9392/json')).json(); if (tabs.length) break; } catch {} await sleep(250); }
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
const click = (t) => ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.includes(${JSON.stringify(t)}));if(b){b.click();return true}return false})()`);
const typeInto = async (sel, text) => { await ev(`(()=>{const t=document.querySelector(${JSON.stringify(sel)});t.focus();t.select();})()`); await send('Input.insertText', { text }); };
await send('Page.enable'); await send('Page.navigate', { url: 'http://localhost:3120/' }); await sleep(3000);
await click('تسجيل الدخول'); await sleep(2500); await click('إنشاء قصة بالذكاء'); await sleep(2000);
await click('استوديو صناعة الفيديو'); await sleep(3000);
console.log('banner present:', await ev(`!!document.querySelector('[data-testid=vs-ai-off]')`));
console.log('banner text:', await ev(`document.querySelector('[data-testid=vs-ai-off]')?.innerText`));
console.log('buttons (label -> disabled):', JSON.stringify(await ev(`[...document.querySelectorAll('button')].filter(b=>/المشاهد|تصدير|صوت|ذكاء/.test(b.textContent)).map(b=>b.textContent.trim().slice(0,30)+' -> '+b.disabled)`)));
chrome.kill(); process.exit(0);
