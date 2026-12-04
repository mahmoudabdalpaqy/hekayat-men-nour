// Real Chrome: reader chapter index (mandate 9.2). Open a starter book, open the index panel,
// jump to a section, verify the page number changed; then upload a plain txt (no headings) and
// verify the empty-index message shows. Needs a demo server on :3121 with DATA_DIR=/tmp/hk-idx-data.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.writeFileSync('/tmp/book-plain.txt', 'نص عادي بلا عناوين فصول أو أبواب، مجرد كلام متصل للاختبار. '.repeat(120));
const profile = '/tmp/hk-rdridx'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9407', '--window-size=360,1400', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 40; i++) { try { tabs = await (await fetch('http://127.0.0.1:9407/json')).json(); if (tabs.length) break; } catch {} await sleep(250); }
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

// 1) open the chapter index panel
console.log('index button:', await ev(`(()=>{const b=document.querySelector('[data-testid="rd-index"]');if(b){b.click();return true}return false})()`));
let items = 0;
for (let i = 0; i < 30; i++) { items = await ev(`document.querySelectorAll('[data-testid="rd-index-item"]').length`); if (items > 0) break; await sleep(500); }
console.log('index items:', items);
const first = await ev(`(()=>{const b=document.querySelector('[data-testid="rd-index-item"]');return b?b.textContent:null})()`);
console.log('first item:', first);
await shot('/tmp/ridx-panel.png');

// 2) click the third item (or first if fewer) and verify the modal page changed
const target = await ev(`(()=>{const bs=[...document.querySelectorAll('[data-testid="rd-index-item"]')];const b=bs[Math.min(2,bs.length-1)];const m=b.textContent.match(/ص\\s*(\\d+)\\s*$/);b.click();return m?Number(m[1]):null})()`);
await sleep(2500);
const shown = await ev(`(()=>{const s=[...document.querySelectorAll('strong')].find(x=>/^\\d+$/.test(x.textContent));return s?Number(s.textContent):null})()`);
console.log('clicked section page:', target, '| modal now on page:', shown, '| match:', target === shown);
await shot('/tmp/ridx-jump.png');

// 3) plain txt upload -> empty-index message
await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.getAttribute('aria-label')||x.textContent.includes('إغلاق')||x.textContent==='×');if(b)b.click()})()`);
await sleep(800);
console.log('upload form:', await click('إضافة كتاب جديد')); await sleep(1500);
const fill = async (ph, text) => { await ev(`(()=>{const i=[...document.querySelectorAll('input')].find(x=>(x.placeholder||'').includes(${JSON.stringify(ph)}));if(i){i.focus();i.select()}})()`); await send('Input.insertText', { text }); };
await fill('الرحيق', 'كتاب بلا فهرس'); await fill('المباركفوري', 'مؤلف بلا فهرس'); await sleep(3000);
const doc = await send('DOM.getDocument');
const node = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: 'form input[type=file]' });
await send('DOM.setFileInputFiles', { nodeId: node.result.nodeId, files: ['/tmp/book-plain.txt'] });
await sleep(500);
await ev(`(()=>{const cs=[...document.querySelectorAll('form input[type=checkbox]')];cs.forEach(c=>{if(!c.checked)c.click()})})()`); await sleep(400);
console.log('submit:', await ev(`(()=>{const b=document.querySelector('form button[type=submit]');if(b&&!b.disabled){b.click();return true}return 'missing/disabled'})()`));
let listed = false;
for (let i = 0; i < 40; i++) { listed = await ev(`document.body.innerText.includes('كتاب بلا فهرس')`); if (listed) break; await sleep(1000); }
console.log('plain book listed:', listed); await sleep(2500);
// open it (last "تصفح الكتاب" belongs to the newest row - click via row lookup)
console.log('open plain book:', await ev(`(()=>{const rows=[...document.querySelectorAll('tr')];const r=rows.find(x=>x.textContent.includes('كتاب بلا فهرس'));const b=r&&[...r.querySelectorAll('button')].find(x=>x.textContent.includes('تصفح الكتاب'));if(b){b.click();return true}return false})()`));
await sleep(3000);
let rdBtn2 = false;
for (let i = 0; i < 30; i++) { rdBtn2 = await ev(`!!document.querySelector('[data-testid="rd-index"]')`); if (rdBtn2) break; await sleep(500); }
console.log('reader tools rendered (plain):', rdBtn2);
console.log('index button (plain):', await ev(`(()=>{const b=document.querySelector('[data-testid="rd-index"]');if(b){b.click();return true}return false})()`));
let emptyMsg = false;
for (let i = 0; i < 20; i++) { emptyMsg = await ev(`document.body.innerText.includes('لم يُتعرّف على فهرس')`); if (emptyMsg) break; await sleep(500); }
const plainItems = await ev(`document.querySelectorAll('[data-testid="rd-index-item"]').length`);
console.log('empty-index message shown:', emptyMsg, '| items:', plainItems);
await shot('/tmp/ridx-empty.png');
chrome.kill(); process.exit(0);
