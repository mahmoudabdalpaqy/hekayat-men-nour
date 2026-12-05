// Real Chrome: reader chapter index (mandate 9.2). Open a starter book, open the index panel,
// jump to a section, verify the page number changed; then upload a plain txt (no headings) and
// verify the empty-index message shows. Needs a demo server on :3121 with DATA_DIR=/tmp/hk-idx-data.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
//(, 'نص عادي بلا عناوين فصول أو أبواب، مجرد كلام متصل للاختبار. '.repeat(120));
const profile = '/tmp/hk-rdfind'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9408', '--window-size=360,1400', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 40; i++) { try { tabs = await (await fetch('http://127.0.0.1:9408/json')).json(); if (tabs.length) break; } catch {} await sleep(250); }
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
const click = (t) => ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.includes(${JSON.stringify(t)}));if(b){b.click();return true}return false})()`);
const shot = async (f) => { const d = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(f, Buffer.from(d.result.data, 'base64')); };

await send('Page.enable'); await send('DOM.enable');
await send('Page.navigate', { url: 'http://localhost:3121/' }); await sleep(3000);
await click('تسجيل الدخول'); await sleep(2500);
await click('المكتبة'); await sleep(2500);
console.log('open first starter book:', await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='تصفح'&&!x.disabled);if(b){b.click();return true}return false})()`));
let rdBtn = false;
for (let i = 0; i < 30; i++) { rdBtn = await ev(`!!document.querySelector('[data-testid="rd-index"]')`); if (rdBtn) break; await sleep(500); }
console.log('reader tools rendered:', rdBtn);


let fails = 0; const check = (n, ok) => { console.log(ok ? 'PASS' : 'FAIL', n); if (!ok) fails++; };
const shownPage = () => ev(`(()=>{const s=[...document.querySelectorAll('strong')].find(x=>/^\\d+$/.test(x.textContent));return s?Number(s.textContent):null})()`);
const setInput = async (tid, text) => { await ev(`(()=>{const i=document.querySelector('[data-testid="${tid}"]');i.focus();i.select()})()`); await send('Input.insertText', { text }); };
const tid = (t) => `document.querySelector('[data-testid="${t}"]')`;
// 1) search
await setInput('rd-find-input', 'الله'); await sleep(300);
await ev(`${tid('rd-find-btn')}.click()`);
let n = 0; for (let i = 0; i < 20; i++) { n = await ev(`document.querySelectorAll('[data-testid="rd-find-hit"]').length`); if (n) break; await sleep(500); }
check('search "الله" returns pages (' + n + ')', n > 0);
const hitPage = await ev(`(()=>{const b=document.querySelector('[data-testid="rd-find-hit"]');const m=b.textContent.match(/ص\\s*(\\d+)/);return m?Number(m[1]):null})()`);
console.log('first hit snippet:', (await ev(`document.querySelector('[data-testid="rd-find-hit"]').textContent`)).slice(0, 140));
await shot('/tmp/rfind-results.png');
await ev(`${tid('rd-find-hit')}.click()`); await sleep(2500);
const sp = await shownPage(); check(`clicking the hit opens its page (hit ${hitPage}, shown ${sp})`, hitPage !== null && hitPage === sp);
await setInput('rd-find-input', 'zzzqqq'); await ev(`${tid('rd-find-btn')}.click()`); await sleep(1500);
check('a word not in the book shows the no-results message', await ev(`document.body.innerText.includes('لا توجد نتائج في هذا الكتاب')`));
// 2) manual index
await ev(`${tid('rd-index')}.click()`); await sleep(2000);
await ev(`${tid('rd-idx-edit')}.click()`); await sleep(500);
await setInput('rd-idx-new-title', 'عنوان أضفته بنفسي'); await ev(`${tid('rd-idx-add')}.click()`); await sleep(300);
await ev(`${tid('rd-idx-save')}.click()`); await sleep(2000);
check('saved: panel says it is the user\'s own index', await ev(`document.body.innerText.includes('هذا فهرسك أنت')`));
check('the added heading is listed', await ev(`[...document.querySelectorAll('[data-testid="rd-index-item"]')].some(b=>b.textContent.includes('عنوان أضفته بنفسي'))`));
await shot('/tmp/ridx-custom.png');
await ev(`${tid('rd-idx-reset')}.click()`); await sleep(2000);
check('reset returns to the automatic index', await ev(`!document.body.innerText.includes('هذا فهرسك أنت') && ![...document.querySelectorAll('[data-testid="rd-index-item"]')].some(b=>b.textContent.includes('عنوان أضفته بنفسي'))`));
console.log(fails ? `FAILED ${fails}` : 'ALL PASS');
chrome.kill(); process.exit(fails ? 1 : 0);
