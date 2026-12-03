// Real Chrome: reader basics and personal library (demo server :3120): folders, bookmark, note with selected quote, last position, continue reading after reload, per-book export download.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = '/tmp/hk-reader'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9395', '--window-size=500,1400', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 40; i++) { try { tabs = await (await fetch('http://127.0.0.1:9395/json')).json(); if (tabs.length) break; } catch {} await sleep(250); }
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
const click = (t) => ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.includes(${JSON.stringify(t)}));if(b){b.click();return true}return false})()`);
const typeInto = async (sel, text) => { await ev(`(()=>{const t=document.querySelector(${JSON.stringify(sel)});t.focus();t.select();})()`); await send('Input.insertText', { text }); };


const dl='/tmp/hk-reader-dl'; fs.rmSync(dl,{recursive:true,force:true}); fs.mkdirSync(dl,{recursive:true});
await send('Page.enable'); await send('Runtime.enable');
await send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:dl});
await send('Page.navigate', { url: 'http://localhost:3120/' }); await sleep(3000);
await click('تسجيل الدخول'); await sleep(2500);
await click('المكتبة'); await sleep(2500);
// Seed one book through the real upload form (a 10-page text file made from repeated paragraphs).
await click('إضافة كتاب جديد'); await sleep(1000);
const inputs = await ev(`[...document.querySelectorAll('form input')].map((i,n)=>n+':'+i.type+':'+(i.placeholder||i.name||''))`); console.log('form inputs:', JSON.stringify(inputs));
console.log('ocr-off note:', await ev(`document.querySelector('[data-testid=lib-ocr-off]')?.innerText`), '| force-ocr checkbox disabled:', await ev(`document.querySelectorAll('form input[type=checkbox]')[0].disabled`));
const doc = await send('DOM.getDocument'); 
const fileNode = await send('DOM.querySelector',{nodeId:doc.result.root.nodeId, selector:'input[type=file]'});
await send('DOM.setFileInputFiles',{nodeId:fileNode.result.nodeId, files:['/tmp/testbook.pdf']});
const texts = await ev(`[...document.querySelectorAll('form input[type=text], form input:not([type])')].map(i=>i.placeholder)`); 
await ev(`(()=>{const ins=[...document.querySelectorAll('form input[type=text], form input:not([type])')];const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(ins[0],'كتاب اختبار');ins[0].dispatchEvent(new Event('input',{bubbles:true}));set.call(ins[1],'مؤلف');ins[1].dispatchEvent(new Event('input',{bubbles:true}));})()`);
await ev(`(()=>{const cs=document.querySelectorAll('form input[type=checkbox]');cs[1].click()})()`);
await sleep(500); await ev(`document.querySelector('form button[type=submit]').click()`); await sleep(10000);
console.log('upload msg:', JSON.stringify(await ev(`[...document.querySelectorAll('form [role=alert], form .text-red-700, form p')].map(e=>e.innerText).filter(Boolean).slice(-3)`)));
const rows = await ev(`document.querySelectorAll('tbody tr').length`); console.log('book rows:', rows);
if(!rows){ console.log('NO BOOKS in demo library'); chrome.kill(); process.exit(0); }
await typeInto('[data-testid=lib-new-folder]','سيرة'); await click('إضافة مجلد'); await sleep(1500);
console.log('folders:', JSON.stringify(await ev(`[...document.querySelectorAll('[data-testid=lib-folders] button')].map(b=>b.textContent.trim())`)));
// assign first book to the folder
console.log('assign:', await ev(`(()=>{const s=document.querySelector('[data-testid=lib-book-folder]');const o=[...s.options].find(o=>o.textContent==='سيرة');const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;set.call(s,o.value);s.dispatchEvent(new Event('change',{bubbles:true}));return o.value})()`)); await sleep(1500);
await click('سيرة'); await sleep(800);
console.log('rows in folder filter:', await ev(`document.querySelectorAll('tbody tr').length`));
await click('كل الكتب'); await sleep(500);
console.log('continue button before reading:', await ev(`!!document.querySelector('[data-testid=lib-continue]')`));
await click('تصفح'); await sleep(2500);
console.log('reader tools present:', await ev(`!!document.querySelector('[data-testid=reader-tools]')`));
await ev(`document.querySelector('[data-testid=rd-bookmark]').click()`); await sleep(1200);
console.log('bookmark list:', await ev(`document.querySelector('[data-testid=rd-bookmarks]')?.innerText`), '| button now:', await ev(`document.querySelector('[data-testid=rd-bookmark]').innerText`));
await ev(`(()=>{const el=[...document.querySelectorAll('div')].find(d=>d.className.includes('whitespace-pre-wrap')&&d.className.includes('leading-loose'));const r=document.createRange();r.selectNodeContents(el.firstChild);const w=getSelection();w.removeAllRanges();w.addRange(r);})()`);
await ev(`document.querySelector('[data-testid=rd-use-selection]').dispatchEvent(new MouseEvent('mousedown'));`);
await ev(`document.querySelector('[data-testid=rd-use-selection]').click()`); await sleep(300);
console.log('quote captured chars:', await ev(`document.querySelector('[data-testid=rd-quote]')?.innerText.length`));
await typeInto('[data-testid=rd-note-text]','ملاحظة اختبار المتصفح'); await ev(`document.querySelector('[data-testid=rd-add-note]').click()`); await sleep(1500);
console.log('notes:', await ev(`document.querySelector('[data-testid=rd-notes]')?.innerText.replace(/\\s+/g,' ')`));
await click('التالية'); await sleep(2000);
console.log('page after next:', await ev(`document.querySelector('.fixed strong')?.innerText`));
await ev(`location.reload()`); await sleep(3500);
await click('تسجيل الدخول'); await sleep(2500); await click('المكتبة'); await sleep(2500);
console.log('continue button after reload:', await ev(`document.querySelector('[data-testid=lib-continue]')?.innerText`));
await ev(`document.querySelector('[data-testid=lib-export-json]').click()`); await sleep(2000);
await ev(`document.querySelector('[data-testid=lib-export-txt]').click()`); await sleep(2000);
for (const f of fs.readdirSync(dl)) { const t=fs.readFileSync(dl+'/'+f,'utf8'); console.log('download', f, t.length, 'bytes | has my note:', t.includes('ملاحظة اختبار المتصفح')); }
chrome.kill(); process.exit(0);
