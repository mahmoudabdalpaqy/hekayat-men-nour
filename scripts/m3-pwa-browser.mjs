// Real Chrome: reader basics and personal library (demo server :3120): folders, bookmark, note with selected quote, last position, continue reading after reload, per-book export download.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = '/tmp/hk-m3'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9400', '--window-size=500,1400', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 40; i++) { try { tabs = await (await fetch('http://127.0.0.1:9400/json')).json(); if (tabs.length) break; } catch {} await sleep(250); }
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
const click = (t) => ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.includes(${JSON.stringify(t)}));if(b){b.click();return true}return false})()`);
const typeInto = async (sel, text) => { await ev(`(()=>{const t=document.querySelector(${JSON.stringify(sel)});t.focus();t.select();})()`); await send('Input.insertText', { text }); };


const dl='/tmp/hk-reader-dl'; fs.rmSync(dl,{recursive:true,force:true}); fs.mkdirSync(dl,{recursive:true});
await send('Page.enable'); await send('Runtime.enable');
await send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:dl});
await send('Page.navigate', { url: 'http://localhost:3128/' }); await sleep(3000);
await click('تسجيل الدخول'); await sleep(2500);
const W=Number(process.argv[2]||360);
await send('Emulation.setDeviceMetricsOverride',{width:W,height:740,deviceScaleFactor:2,mobile:true}); await send('Emulation.setTouchEmulationEnabled',{enabled:true}); await sleep(800);

const overlay=`(()=>{const o=[...document.querySelectorAll('div.fixed.inset-0.z-50')].pop(); if(!o) return null; const p=o.firstElementChild; const r=p.getBoundingClientRect(); const btns=[...o.querySelectorAll('button,a')].map(b=>{const q=b.getBoundingClientRect();return {t:(b.getAttribute('aria-label')||b.textContent||'').trim().slice(0,14),x:Math.round(q.left),y:Math.round(q.top),w:Math.round(q.width),h:Math.round(q.height),inside:q.left>=0&&q.top>=0&&q.right<=innerWidth&&q.bottom<=innerHeight}}); return {panel:{l:Math.round(r.left),t:Math.round(r.top),r:Math.round(r.right),b:Math.round(r.bottom)},vw:innerWidth,vh:innerHeight,panelInside:r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight,btnsOutside:btns.filter(b=>!b.inside),small:btns.filter(b=>b.w<44||b.h<44).map(b=>b.t+':'+b.w+'x'+b.h),n:btns.length,docScrollW:document.scrollingElement.scrollWidth}})()`;
console.log('install buttons:', JSON.stringify(await ev(`[...document.querySelectorAll('button')].filter(b=>/تثبيت|install/i.test((b.getAttribute('aria-label')||'')+b.textContent)).map(b=>{const r=b.getBoundingClientRect();return (b.getAttribute('aria-label')||b.textContent).trim().slice(0,14)+':'+Math.round(r.width)+'x'+Math.round(r.height)})`)));
await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>/تثبيت|install/i.test((b.getAttribute('aria-label')||'')+b.textContent)); b&&b.click()})()`); await sleep(1200);
console.log('pwa modal:', JSON.stringify(await ev(overlay)));
await send('Page.captureScreenshot',{}).then(r=>fs.writeFileSync('/tmp/m3-pwa-'+W+'.png',Buffer.from(r.result.data,'base64')));
ws.close(); chrome.kill(); process.exit(0);
