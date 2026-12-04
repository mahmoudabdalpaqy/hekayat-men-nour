// M13: real Chrome under 4x CPU throttle + Slow 4G network profile.
// Measures: time to first paint / load / login button interactive, time from login click to home
// interactive, and long tasks (>200ms and all) during a scripted reader scroll.
// Emulation on a desktop-class sandbox CPU, not a real low-end phone. Usage: node scripts/m13-throttle-browser.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = '/tmp/hk-m13'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9404', '--window-size=390,800', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 40; i++) { try { tabs = await (await fetch('http://127.0.0.1:9404/json')).json(); if (tabs.length) break; } catch {} await sleep(250); }
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
await send('Page.enable'); await send('Runtime.enable');

// Lighthouse Slow 4G preset: RTT 150ms, 1.6 Mbps down, 750 kbps up. CPU throttle 4x.
await send('Network.enable');
await send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 });
await send('Emulation.setCPUThrottlingRate', { rate: 4 });
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 2, mobile: true });
await send('Emulation.setTouchEmulationEnabled', { enabled: true });

const t0 = Date.now();
await send('Page.navigate', { url: 'http://localhost:3333/' });
let loginAt = 0;
for (let i = 0; i < 120; i++) {
  loginAt = await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('تسجيل الدخول'));return b?Date.now():0})()`);
  if (loginAt) break;
  await sleep(500);
}
const paint = await ev(`JSON.stringify((()=>{const nav=performance.getEntriesByType('navigation')[0]||{};const paints=Object.fromEntries(performance.getEntriesByType('paint').map(p=>[p.name,Math.round(p.startTime)]));return {domContentLoaded:Math.round(nav.domContentLoadedEventEnd||0),load:Math.round(nav.loadEventEnd||0),...paints}})())`);
console.log('first screen: login button interactive at', loginAt - t0, 'ms; paint/nav:', paint);

const tLogin = Date.now();
await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('تسجيل الدخول'));b&&b.click();return true})()`);
let homeAt = 0;
for (let i = 0; i < 120; i++) {
  homeAt = await ev(`(()=>{const h=document.querySelector('button[aria-label]');return h?Date.now():0})()`);
  if (homeAt) break;
  await sleep(500);
}
console.log('home interactive (drawer button) at', homeAt - tLogin, 'ms after login click');

// starter book into the reader
const click = (t) => ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.includes(${JSON.stringify(t)}));if(b){b.click();return true}return false})()`);
await click('المكتبة'); await sleep(2500);
console.log('add book form:', await click('إضافة كتاب جديد')); await sleep(1500);
await ev(`(()=>{const cs=document.querySelectorAll('form input[type=checkbox]');cs[1]&&cs[1].click()})()`); await sleep(500);
await ev(`document.querySelector('form button[type=submit]').click()`);
for (let i = 0; i < 60; i++) { const done = await ev(`!!document.querySelector('[data-testid=lib-export-json]')`); if (done) break; await sleep(1000); }
console.log('book added; opening reader:', await click('تصفح')); await sleep(4000);

// scripted reader scroll with longtask observation
await ev(`window.__lt=[];new PerformanceObserver((l)=>{for(const e of l.getEntries())window.__lt.push(Math.round(e.duration))}).observe({entryTypes:['longtask']});`);
const scroller = await ev(`(()=>{const cands=[...document.querySelectorAll('main *')].filter(e=>e.scrollHeight>e.clientHeight+200);const el=cands.sort((a,b)=>b.scrollHeight-a.scrollHeight)[0]||document.scrollingElement;window.__sc=el;return {tag:el.tagName,h:el.scrollHeight}})()`);
console.log('scroller:', JSON.stringify(scroller));
for (let i = 0; i < 25; i++) { await ev(`window.__sc.scrollTop = ${'' + 0} + window.__sc.scrollTop + 400`); await sleep(180); }
await sleep(1200);
const lt = await ev(`JSON.stringify(window.__lt)`);
const arr = JSON.parse(lt || '[]');
console.log('longtasks during scroll:', lt, '| over 200ms:', arr.filter((d) => d > 200).length, '| max:', arr.length ? Math.max(...arr) : 0);

ws.close(); chrome.kill(); process.exit(0);
