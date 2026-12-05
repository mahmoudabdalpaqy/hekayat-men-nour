// Real Chrome: the 12-stage video pipeline panel in the video library (demo build, :3120). Creates an auto and an interactive project, approves a stage, reloads the page.
// Proves item 24 (video): a book's summary becomes a video project inside the built app, with no model and with
// every scene carrying the page it came from. Real headless Chrome against the demo build on :3120.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = Number(process.env.CDP_PORT || 9409);
const profile = '/tmp/hk-vppprof'; fs.rmSync(profile, { recursive: true, force: true });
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
console.log('open video library:', await click('مكتبة الفيديوهات')); await sleep(4000);
console.log('panel present:', await waitFor(`!!document.querySelector('[data-testid=vp-panel]')`, 15000));
await waitFor(`document.querySelectorAll('[data-testid=vp-book] option').length>0`, 20000);
console.log('books in picker:', await ev(`document.querySelectorAll('[data-testid=vp-book] option').length`));
const stages = (i) => ev(`[...document.querySelectorAll('[data-testid=vp-project]')][${i}] ? [...document.querySelectorAll('[data-testid=vp-project]')][${i}].querySelectorAll('[data-testid=vp-stage]') && [...[...document.querySelectorAll('[data-testid=vp-project]')][${i}].querySelectorAll('[data-testid=vp-stage]')].map(e=>e.dataset.stage+':'+e.dataset.status).join(' ') : null`);
// auto project
console.log('create auto:', await clickSel('[data-testid=vp-create]'));
await waitFor(`document.querySelectorAll('[data-testid=vp-project]').length>=1`, 60000);
await sleep(1500);
const a = await stages(0); console.log('auto project stages:', a);
console.log('progress text:', await ev(`document.querySelector('[data-testid=vp-progress]')?.innerText`));
await shot('/tmp/vpp-1.png');
// interactive project: stops at script, approve moves on
await ev(`(()=>{const s=document.querySelector('[data-testid=vp-mode]');const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;set.call(s,'interactive');s.dispatchEvent(new Event('change',{bubbles:true}))})()`);
console.log('create interactive:', await clickSel('[data-testid=vp-create]'));
await waitFor(`document.querySelectorAll('[data-testid=vp-project]').length>=2`, 60000); await sleep(1500);
const i0 = await stages(0); console.log('interactive stages (newest first):', i0);
console.log('approve button text:', await ev(`document.querySelector('[data-testid=vp-project] [data-testid=vp-approve]')?.innerText`));
console.log('approve clicked:', await clickSel('[data-testid=vp-project] [data-testid=vp-approve]')); await sleep(1500);
console.log('run clicked:', await clickSel('[data-testid=vp-project] [data-testid=vp-run]')); await sleep(3000);
const i1 = await stages(0); console.log('interactive after approve+run:', i1);
// persistence: reload the whole page
await send('Page.navigate', { url: 'http://127.0.0.1:3120/' }); await sleep(4500);
await click('تسجيل الدخول'); await sleep(4000); await click('مكتبة الفيديوهات'); await sleep(4000);
await waitFor(`document.querySelectorAll('[data-testid=vp-project]').length>=2`, 20000);
const after = [await stages(0), await stages(1)]; console.log('after reload:', after.length, 'projects'); console.log(after[0]); console.log(after[1]);
await shot('/tmp/vpp-2.png');
// Open the automatic project (second in the list) in the studio: scenes arrive with their citations, quality starts at 480p.
console.log('open in studio:', await ev(`(()=>{const p=[...document.querySelectorAll('[data-testid=vp-project]')][1];const b=p&&p.querySelector('[data-testid=vp-open-studio]');if(b){b.click();return true}return false})()`));
await sleep(6000);
const sceneCount = await ev(`document.querySelectorAll('[data-testid=vs-scene-list] [data-testid=vs-scene]').length`);
const cites = await ev(`document.querySelectorAll('[data-testid=vs-scene-list] [data-testid=vs-scene-citation]').length`);
const q = await ev(`[...document.querySelectorAll('select')].find(s=>[...s.options].some(o=>o.value==='480p'))?.value`);
console.log('studio scenes:', sceneCount, '| with citations:', cites, '| quality select:', q);
await shot('/tmp/vpp-3.png');
const okStudio = sceneCount > 0 && sceneCount === cites && q === '480p';
const okAuto = (a || '').includes('scenes:done') && (a || '').includes('voice:skipped') && (a || '').includes('preview:needs_review') && (a || '').includes('export:pending');
const okInter = (i0 || '').includes('script:needs_review') && (i1 || '').includes('script:done') && (i1 || '').includes('scenes:needs_review');
const okReload = after.every((x) => x && x.includes('source:done'));
console.log(okAuto && okInter && okReload && okStudio ? 'PASS' : `FAIL auto=${okAuto} interactive=${okInter} reload=${okReload} studio=${okStudio}`);
chrome.kill(); process.exit(okAuto && okInter && okReload && okStudio ? 0 : 1);
