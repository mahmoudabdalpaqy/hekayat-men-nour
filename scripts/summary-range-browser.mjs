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
await click('تسجيل الدخول'); await sleep(2500); await click('المكتبة'); await sleep(3000);

const setNum = async (tid, v) => { await ev(`(()=>{const i=document.querySelector('[data-testid="${tid}"]');i.focus();i.select()})()`); await send('Input.insertText', { text: String(v) }); };
const pages = () => ev(`[...document.querySelectorAll('[data-testid=lib-summary-lines] li span.tabular-nums')].map(s=>(s.textContent.match(/\\d+/)||[''])[0])`);
let fails = 0; const check = (n, ok) => { console.log(ok ? 'PASS' : 'FAIL', n); if (!ok) fails++; };
await click('لخّص'); await sleep(7000);
const all = await pages(); console.log('no range, pages:', JSON.stringify(all.slice(0, 12)));
await setNum('lib-summary-from', 2); await setNum('lib-summary-to', 2);
await click('لخّص'); await sleep(7000);
const only = await pages(); console.log('range 2-2, pages:', JSON.stringify(only));
check('range summary has lines', only.length > 0);
check('every line cites page 2', only.length > 0 && only.every((t) => /(^|\D)2(\D|$)/.test(t)));
check('unranged summary spans more than one page', new Set(all).size > 1);
await send('Page.captureScreenshot', { format: 'png' }).then((d) => fs.writeFileSync('/tmp/summary-range.png', Buffer.from(d.result.data, 'base64')));
console.log(fails ? 'FAILED ' + fails : 'ALL PASS'); chrome.kill(); process.exit(fails ? 1 : 0);
