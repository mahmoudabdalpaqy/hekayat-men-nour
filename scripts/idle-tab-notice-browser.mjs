// Real-browser test: an IDLE tab learns live when another tab of the same profile saves the same draft.
// Needs demo server on :3120. Covers: clean idle tab takes the text + notice; dirty idle tab keeps its text,
// gets the notice, and the other tab's copy lands in the conflict panel after it saves.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = '/tmp/hk-idletab'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9361', '--window-size=500,1100', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 40; i++) { try { tabs = await (await fetch('http://127.0.0.1:9361/json')).json(); if (tabs.length) break; } catch {} await sleep(250); }
async function attach(wsUrl) {
  const ws = new WebSocket(wsUrl); await new Promise((r) => (ws.onopen = r));
  let id = 0; const pend = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
  const click = (t) => ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.includes(${JSON.stringify(t)}));if(b){b.click();return true}return false})()`);
  const typeIn = async (text) => { await ev(`(()=>{const t=document.querySelector('textarea');t.focus();t.select();})()`); await send('Input.insertText', { text }); };
  return { send, ev, click, typeIn,
    open: async () => { await send('Page.enable'); await send('Page.navigate', { url: 'http://localhost:3120/' }); await sleep(3000); await click('تسجيل الدخول'); await sleep(2500); await click('إنشاء قصة بالذكاء'); await sleep(2000); },
    openScreen: async () => { await send('Page.enable'); await send('Page.navigate', { url: 'http://localhost:3120/' }); await sleep(3000); await click('إنشاء قصة بالذكاء'); await sleep(2500); },
    value: () => ev(`document.querySelector('textarea')?.value`),
    notice: () => ev(`document.querySelector('[data-testid=draft-status] [role=status]')?.innerText ?? ''`),
    panel: () => ev(`[...document.querySelectorAll('[data-testid=conflict-text]')].map(e=>e.innerText).filter(t=>t.length>8).join(' || ')`) };
}
const T1 = await attach(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl);
await T1.open();
const nt = await (await fetch('http://127.0.0.1:9361/json/new?about:blank', { method: 'PUT' })).json();
const T2 = await attach(nt.webSocketDebuggerUrl);
await T2.openScreen();

// Case 1: tab2 is clean/idle. Tab1 types and autosaves.
const X = 'قصة من التبويب الأول عن الصديق';
await T1.typeIn(X); await sleep(4500);
const t2v1 = await T2.value(); const t2n1 = await T2.notice();
console.log('case1 clean idle tab: took text:', t2v1 === X, '| notice:', JSON.stringify(t2n1));

// Case 2: tab2 is dirty now. Tab1 types something new and autosaves.
const Y = 'نص مختلف كتبته في التبويب الثاني';
const X2 = 'قصة جديدة كليا من التبويب الأول عن أبي بكر';
await T2.ev(`document.querySelector('[data-testid=draft-status] [role=status] button')?.click()`);
// make tab2's 500 ms autosave wait 8 s so the broadcast deterministically lands while tab2 is dirty
await T2.ev(`(()=>{const o=window.setTimeout;window.setTimeout=(f,d,...a)=>o(f,d===500?8000:d,...a);})()`);
await T2.typeIn(Y); await sleep(100); await T1.typeIn(X2); // tab1 autosaves first (500 ms), tab2 is still dirty when the broadcast arrives
await sleep(3000);
const t2v2 = await T2.value(); const t2n2 = await T2.notice();
console.log('case2 dirty idle tab: kept own text:', t2v2 === Y, '| notice:', JSON.stringify(t2n2));
// tab2's autosave of Y (with stale expectRev) should pin tab1's X2 as a conflict
await sleep(8000);
const t2p = (await T2.panel()) + ' ## ' + (await T1.panel());
console.log('case2 tab1 copy or tab2 copy kept in a conflict panel:', t2p.includes(X2) || t2p.includes(Y));
// tab1 still sees its own text
console.log('tab1 kept its text:', (await T1.value()) === X2);
console.log('DETAIL t2 value:', await T2.value(), '| t2 panel:', await T2.panel(), '| t1 value:', await T1.value(), '| t1 panel:', await T1.panel()); chrome.kill(); process.exit(0);
