// Real Chrome: reader basics and personal library (demo server :3120): folders, bookmark, note with selected quote, last position, continue reading after reload, per-book export download.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = '/tmp/hk-sumoff'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9399', '--window-size=500,1400', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 40; i++) { try { tabs = await (await fetch('http://127.0.0.1:9399/json')).json(); if (tabs.length) break; } catch {} await sleep(250); }
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
const click = (t) => ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.includes(${JSON.stringify(t)}));if(b){b.click();return true}return false})()`);
const typeInto = async (sel, text) => { await ev(`(()=>{const t=document.querySelector(${JSON.stringify(sel)});t.focus();t.select();})()`); await send('Input.insertText', { text }); };


const dl='/tmp/hk-reader-dl'; fs.rmSync(dl,{recursive:true,force:true}); fs.mkdirSync(dl,{recursive:true});
await send('Page.enable'); await send('Runtime.enable');
await send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:dl});
await send('Page.navigate', { url: 'http://localhost:3127/' }); await sleep(3000);
await click('تسجيل الدخول'); await sleep(2500);
await click('المكتبة'); await sleep(2500);
// Seed one book through the real upload form (a 10-page text file made from repeated paragraphs).
await click('إضافة كتاب جديد'); await sleep(800);
console.log('summary-off note:', await ev(`document.querySelector('[data-testid=lib-summary-off]')?.innerText`)); console.log('buttons:', JSON.stringify(await ev(`[...document.querySelectorAll('button')].filter(b=>b.innerText.includes('لخّص')).map(b=>b.innerText+'|'+(b.closest('tr')?'row':'x'))`)));
ws.close(); chrome.kill(); process.exit(0);
