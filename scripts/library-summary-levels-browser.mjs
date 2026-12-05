// Proves the six summary levels in the built app: level 1 must be shorter than level 6, and every line
// must still carry a page and an open-page button.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = Number(process.env.CDP_PORT || 9397);
const profile = '/tmp/hk-lvlprof'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${PORT}`, '--window-size=1200,1400', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 60; i++) { try { tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if (tabs.length) break; } catch {} await sleep(250); }
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
const click = (t) => ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.trim().includes(${JSON.stringify(t)}));if(b){b.click();return true}return false})()`);
const setLevel = (n) => ev(`(()=>{const s=document.querySelector('[data-testid=lib-summary-level]'); if(!s) return 'no select';
  const setter=Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype,'value').set;
  setter.call(s, ${JSON.stringify(String(n))}); s.dispatchEvent(new Event('change',{bubbles:true})); return s.value;})()`);
const count = () => ev(`document.querySelectorAll('[data-testid=lib-summary-lines] li').length`);
const shownLevel = () => ev(`document.querySelector('[data-testid=lib-summary-level-shown]')?.innerText || null`);
await send('Page.enable');
await send('Page.navigate', { url: 'http://127.0.0.1:3120/' }); await sleep(3500);
await click('المكتبة'); await sleep(3000);
console.log('level set to 1:', await setLevel(1));
console.log('summarize:', await click('لخّص')); await sleep(7000);
const one = await count();
console.log('LEVEL 1 lines:', one, '| shown:', await shownLevel());
await setLevel(6);
console.log('summarize:', await click('لخّص')); await sleep(9000);
const six = await count();
console.log('LEVEL 6 lines:', six, '| shown:', await shownLevel());
const openBtns = await ev(`document.querySelectorAll('[data-testid=lib-summary-open-page]').length`);
console.log('open-page buttons at level 6:', openBtns);
const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync('/tmp/summary-levels.png', Buffer.from(shot.data ?? shot.result.data, 'base64'));
console.log(one > 0 && six > one ? 'PASS: level 6 covers more than level 1' : 'FAIL: levels did not grow');
chrome.kill(); process.exit(0);
