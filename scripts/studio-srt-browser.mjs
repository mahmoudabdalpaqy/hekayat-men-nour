// Proves the subtitle button in the built app: after a book summary becomes a video project, the studio writes
// a real .srt file from the scenes. Real headless Chrome on the demo build on :3120, downloads captured to disk.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = Number(process.env.CDP_PORT || 9411);
const DL = '/tmp/hk-srt-downloads'; fs.rmSync(DL, { recursive: true, force: true }); fs.mkdirSync(DL, { recursive: true });
const profile = '/tmp/hk-srtprof'; fs.rmSync(profile, { recursive: true, force: true });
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
const waitFor = async (expr, ms = 25000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(400); } return false; };

await send('Page.enable');
await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DL }).catch(() => {});
await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DL }).catch(() => {});
await send('Page.navigate', { url: 'http://127.0.0.1:3120/' }); await sleep(4000);
console.log('login:', await click('تسجيل الدخول')); await sleep(5000);
console.log('library:', await click('المكتبة')); await sleep(4000);
await waitFor(`document.querySelector('[data-testid=lib-summarize-starter]')`, 25000);
console.log('summarize:', await clickSel('[data-testid=lib-summarize-starter]'));
await waitFor(`document.querySelectorAll('[data-testid=lib-summary-lines] li').length > 0`, 30000);
console.log('summary lines:', await ev(`document.querySelectorAll('[data-testid=lib-summary-lines] li').length`));
console.log('make video:', await clickSel('[data-testid=lib-summary-to-video]'));
const gotScenes = await waitFor(`document.querySelectorAll('[data-testid=vs-scene]').length > 0`, 40000);
console.log('scenes in studio:', await ev(`document.querySelectorAll('[data-testid=vs-scene]').length`));

console.log('download srt:', await clickSel('[data-testid=vs-download-srt]'));
const gotMsg = await waitFor(`!!document.querySelector('[data-testid=vs-srt-msg]')`, 25000);
const msg = await ev(`document.querySelector('[data-testid=vs-srt-msg]')?.innerText || null`);
console.log('message:', msg);
await shot('/tmp/srt-button.png');
await sleep(2500);

const files = fs.existsSync(DL) ? fs.readdirSync(DL) : [];
console.log('downloaded files:', files);
let srtText = '';
const srtFile = files.find((f) => f.endsWith('.srt'));
if (srtFile) srtText = fs.readFileSync(`${DL}/${srtFile}`, 'utf8');
const cues = (srtText.match(/-->/g) || []).length;
console.log('srt file:', srtFile, '| cues:', cues);
console.log('first 3 lines:', srtText.split('\n').slice(0, 4));
console.log(`RESULT scenes=${gotScenes} message=${Boolean(msg)} file=${Boolean(srtFile)} cues=${cues}`);
console.log(gotScenes && srtFile && cues > 0 ? 'PASS: the studio writes a real srt file from the book-built scenes' : 'FAIL: see the flags above');
chrome.kill(); process.exit(0);
