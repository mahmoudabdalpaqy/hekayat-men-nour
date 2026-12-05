// 480p export proof (13.4), built on the item 24 flow:: a book's summary becomes a video project inside the built app, with no model and with
// every scene carrying the page it came from. Real headless Chrome against the demo build on :3120.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = Number(process.env.CDP_PORT || 9408);
const profile = '/tmp/hk-480prof'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${PORT}`, '--window-size=1280,1500', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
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

await send('Page.enable');
await send('Page.navigate', { url: 'http://127.0.0.1:3120/' }); await sleep(4000);
console.log('demo login:', await click('تسجيل الدخول')); await sleep(5000);
console.log('open library:', await click('المكتبة')); await sleep(4000);

// Summarize one of the starter books (the OpenITI books in the demo library).
await waitFor(`document.querySelector('[data-testid=lib-summarize-starter], [data-testid=lib-summarize]')`, 25000);
const summaryStarted = await ev(`(()=>{const b=document.querySelector('[data-testid=lib-summarize-starter]') || document.querySelector('[data-testid=lib-summarize]'); if(!b) return 0; b.click(); return 1})()`);
console.log('summarize buttons found:', summaryStarted);
const gotSummary = await waitFor(`document.querySelectorAll('[data-testid=lib-summary-lines] li').length > 0`, 30000);
const summaryLines = await ev(`document.querySelectorAll('[data-testid=lib-summary-lines] li').length`);
console.log('summary ready:', gotSummary, '| lines:', summaryLines);

// The new button: turn that summary into a video project.
console.log('make video:', await clickSel('[data-testid=lib-summary-to-video]'));
const gotMsg = await waitFor(`!!document.querySelector('[data-testid=lib-summary-to-video-msg]')`, 40000);
const msg = await ev(`document.querySelector('[data-testid=lib-summary-to-video-msg]')?.innerText || null`);
console.log('message:', msg);
await shot('/tmp/video-resume-1.png');

// The studio should open on the new project with the scenes already there.
await sleep(4000);
const studioOpen = await ev(`document.body.innerText.includes('استوديو') || !!document.querySelector('[data-testid=vs-scene-list]')`);
const sceneCount = await ev(`document.querySelectorAll('[data-testid=vs-scene-list] [data-testid=vs-scene]').length`);
const citations = await ev(`[...document.querySelectorAll('[data-testid=vs-scene-list] [data-testid=vs-scene-citation]')].map(e=>e.innerText.trim())`);
const narrations = await ev(`[...document.querySelectorAll('[data-testid=vs-scene-list] [data-testid=vs-scene]')].map(e=>e.innerText.slice(0,120))`);
console.log('studio open:', studioOpen, '| scenes shown:', sceneCount);
console.log('citations:', (citations || []).slice(0, 4));
console.log('first scene text:', (narrations || [])[0]);
await shot('/tmp/video-resume-2.png');

// The project must be saved, not only in memory: reload and find it in the video library.
await send('Page.navigate', { url: 'http://127.0.0.1:3120/' }); await sleep(4500);
await click('تسجيل الدخول'); await sleep(4000);
await click('مكتبة الفيديو'); await sleep(5000);
const savedTitles = await ev(`[...document.querySelectorAll('h3, h4, .font-bold, p')].map(e=>e.innerText).filter(t=>t.includes('الملخص إلى فيديو')).slice(0,5)`);
console.log('saved projects mentioning video:', savedTitles);
await shot('/tmp/video-resume-3.png');


// Resume: from the video library press "continue" on that project and see whether its scenes come back.
console.log('continue clicked:', await click('استكمال وتصدير')); await sleep(6000);
const back = await ev(`document.querySelectorAll('[data-testid=vs-scene-list] [data-testid=vs-scene]').length`);
const backCit = await ev(`document.querySelectorAll('[data-testid=vs-scene-list] [data-testid=vs-scene-citation]').length`);
console.log('RESUME scenes back:', back, '| with citations:', backCit, '| first 100 chars:', (await ev(`document.body.innerText.slice(0,100)`)));
await shot('/tmp/video-resume-4.png');

// 480p: pick it in the studio, spy on the export request, press export, then probe the real mp4.
const picked = await ev(`(()=>{const sel=[...document.querySelectorAll('select')].find(s=>[...s.options].some(o=>o.value==='480p'));if(!sel)return 'no-select';const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;set.call(sel,'480p');sel.dispatchEvent(new Event('change',{bubbles:true}));return sel.value})()`);
console.log('quality select now:', picked);
// In the locked demo the MP4 export button is disabled on purpose (ZERO_COST_LOCKED banner), so the export itself is NOT proven here.
const exportDisabled = await ev(`[...document.querySelectorAll('button')].find(b=>b.textContent.includes('تصدير MP4'))?.disabled`);
console.log('export MP4 button disabled in locked demo:', exportDisabled);
await shot('/tmp/video-480-1.png');
const ok = picked === '480p';
console.log(ok ? 'PASS (UI only): 480p option exists in the real studio and can be selected; MP4 export NOT exercised' : 'FAIL: 480p option missing');
chrome.kill(); process.exit(ok ? 0 : 1);
