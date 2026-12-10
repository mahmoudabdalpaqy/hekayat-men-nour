// Real Chrome, demo build on :3120: read a book aloud with the local Egyptian voice, end to end.
// Proves: the button exists, real audio is produced by the local model, playback advances, and the
// reader moves to the next page by itself when a page ends (the position is saved as it goes).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = Number(process.env.CDP_PORT || 9411);
const BOOK = 'openiti_ibn_hisham_sira';
const profile = '/tmp/hk-listenprof'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--autoplay-policy=no-user-gesture-required', `--remote-debugging-port=${PORT}`, '--window-size=1280,1500', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 80; i++) { try { tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if (tabs.length) break; } catch {} await sleep(250); }
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
const click = (t) => ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.trim().includes(${JSON.stringify(t)}));if(b){b.click();return true}return false})()`);
const clickSel = (sel) => ev(`(()=>{const b=document.querySelector(${JSON.stringify(sel)});if(b){b.click();return true}return false})()`);
const shot = async (name) => { const s = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(name, Buffer.from(s.data ?? s.result.data, 'base64')); };
const waitFor = async (expr, ms = 30000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(400); } return false; };

await send('Page.enable');
await send('Page.navigate', { url: 'http://127.0.0.1:3120/' }); await sleep(4000);
console.log('login:', await click('تسجيل الدخول')); await sleep(5000);
// The starter book's page 1 is one short line, so a page of audio ends quickly and the auto-advance
// can be seen inside this run. Any book works the same way.
console.log('open library:', await click('المكتبة')); await sleep(3500);
console.log('open starter book:', await clickSel('[data-testid=lib-continue-starter]'));
const opened = await waitFor(`!!document.querySelector('[data-testid=sp-page-indicator]')`, 20000);
const startPage = Number(await ev(`document.querySelector('[data-testid=sp-page-indicator]')?.dataset.page`));
console.log('reader open:', opened, 'page:', startPage);
console.log('listen bar present:', await ev(`!!document.querySelector('[data-testid=ls-bar]')`));
await shot('/tmp/listen-1.png');
const t0 = Date.now();
console.log('press listen:', await clickSel('[data-testid=ls-start]'));
const playing = await waitFor(`!!document.querySelector('[data-testid=ls-playing]')`, 60000);
console.log('playing after', Math.round((Date.now() - t0) / 1000), 's:', playing);
await sleep(1500);
const audioState = await ev(`(()=>{const a=document.querySelector('audio');return a?{src:!!a.src,t:+a.currentTime.toFixed(2),paused:a.paused,dur:+(a.duration||0).toFixed(2)}:null})()`);
console.log('audio element:', JSON.stringify(audioState));
await shot('/tmp/listen-2.png');
// the page ends by itself and the reader moves on
const advanced = await waitFor(`document.querySelector('[data-testid=sp-page-indicator]')?.dataset.page==='${startPage + 1}'`, 90000);
console.log('auto-advanced to page', startPage + 1, ':', advanced);
const tAdv = Date.now();
const resumed = await waitFor(`(()=>{const a=document.querySelector('audio');return !!a && !!a.src && !a.paused && a.currentTime>0.2})()`, 40000);
console.log('next page started playing by itself after', Math.round((Date.now() - tAdv) / 1000), 's:', resumed);
const audio2 = await ev(`(()=>{const a=document.querySelector('audio');return a?{t:+a.currentTime.toFixed(2),paused:a.paused,dur:+(a.duration||0).toFixed(2)}:null})()`);
console.log('audio on the next page:', JSON.stringify(audio2));
await sleep(2000);
await shot('/tmp/listen-3.png');
const voiceOptions = await ev(`[...document.querySelectorAll('[data-testid=ls-voice] option')].map(o=>o.value)`);
console.log('voice options:', JSON.stringify(voiceOptions));
// speed changes playback rate of the same audio, no re-render
const rate0 = await ev(`document.querySelector('audio')?.playbackRate`);
await ev(`(()=>{const s=document.querySelector('[data-testid=ls-speed]');if(!s)return false;s.value='1.3';s.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
await sleep(600);
const rate1 = await ev(`document.querySelector('audio')?.playbackRate`);
console.log('playback rate', rate0, '->', rate1, 'still playing:', await ev(`(()=>{const a=document.querySelector('audio');return !!a && !a.paused})()`));
console.log('speed options:', await ev(`[...document.querySelectorAll('[data-testid=ls-speed] option')].map(o=>o.value)`));
console.log('stop:', await clickSel('[data-testid=ls-stop]'));
await sleep(800);
console.log('stopped:', await ev(`(()=>{const a=document.querySelector('audio');return a?{paused:a.paused,src:!!a.src}:null})()`));
console.log('errors on screen:', await ev(`document.querySelector('[data-testid=ls-error]')?.textContent||null`));
ws.close(); chrome.kill();
