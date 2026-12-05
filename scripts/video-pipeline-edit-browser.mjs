// Real Chrome: interactive pipeline project, edit a scene's text in the panel, save, approve, skip the voice stage (demo build, :3120).
// Real Chrome: the 12-stage video pipeline panel in the video library (demo build, :3120). Creates an auto and an interactive project, approves a stage, reloads the page.
// Proves item 24 (video): a book's summary becomes a video project inside the built app, with no model and with
// every scene carrying the page it came from. Real headless Chrome against the demo build on :3120.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = Number(process.env.CDP_PORT || 9410);
const profile = '/tmp/hk-vpeprof'; fs.rmSync(profile, { recursive: true, force: true });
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
await waitFor(`document.querySelectorAll('[data-testid=vp-book] option').length>0`, 25000);
await ev(`(()=>{const s=document.querySelector('[data-testid=vp-mode]');const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;set.call(s,'interactive');s.dispatchEvent(new Event('change',{bubbles:true}))})()`);
console.log('create interactive:', await clickSel('[data-testid=vp-create]'));
await waitFor(`document.querySelector('[data-testid=vp-approve]')`, 60000); await sleep(1000);
const st = () => ev(`[...document.querySelectorAll('[data-testid=vp-project]')][0] && [...[...document.querySelectorAll('[data-testid=vp-project]')][0].querySelectorAll('[data-testid=vp-stage]')].map(e=>e.dataset.stage+':'+e.dataset.status).join(' ')`);
const stepApprove = async () => { await clickSel('[data-testid=vp-project] [data-testid=vp-approve]'); await sleep(1200); await clickSel('[data-testid=vp-project] [data-testid=vp-run]'); await sleep(2500); };
await stepApprove(); // script approved, run -> scenes wait
console.log('1:', await st());
console.log('edit button:', await clickSel('[data-testid=vp-edit]')); await waitFor(`document.querySelector('[data-testid=vp-editor]')`, 10000);
console.log('scenes in editor:', await ev(`document.querySelectorAll('[data-testid=vp-edit-scene]').length`));
await ev(`(()=>{const t=document.querySelector('[data-testid=vp-edit-text]');const set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set;set.call(t,'نص كتبه المالك في المحرر');t.dispatchEvent(new Event('input',{bubbles:true}))})()`);
await shot('/tmp/vpe-1.png');
console.log('save:', await clickSel('[data-testid=vp-edit-save]')); await sleep(2500);
console.log('editor closed:', await ev(`!document.querySelector('[data-testid=vp-editor]')`));
// the server must hold the edit, marked as the owner's
const srv = await ev(`(async()=>{const id=document.querySelector('[data-testid=vp-project]').dataset.projectId;const r=await fetch('/api/video-pipeline/'+id,{headers:{Authorization:'Bearer demo.demo-user'}});const j=await r.json();const s=j.artifacts.scenes[0];return JSON.stringify({text:s.narrationText,userEdited:s.userEdited,cite:s.sourceCitation,sub:j.stages.subtitles.status})})()`);
console.log('server scene 0:', srv);
await stepApprove(); // scenes approved -> voice waits
console.log('2:', await st());
console.log('skip voice button present:', await ev(`!!document.querySelector('[data-testid=vp-skip-voice]')`));
console.log('skip voice:', await clickSel('[data-testid=vp-skip-voice]')); await sleep(1500);
console.log('3:', await st());
await shot('/tmp/vpe-2.png');
const j = JSON.parse(srv || '{}'); const s3 = await st();
const ok = j.text === 'نص كتبه المالك في المحرر' && j.userEdited === true && /ص /.test(j.cite) && (s3 || '').includes('voice:skipped');
console.log(ok ? 'PASS' : 'FAIL'); chrome.kill(); process.exit(ok ? 0 : 1);
