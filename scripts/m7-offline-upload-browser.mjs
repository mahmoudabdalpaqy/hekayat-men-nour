// M7 secondary clause: a library upload attempted OFFLINE must show a clear failed state, never
// silent success, and the typed metadata must not be lost. Needs a demo server on :3120.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.writeFileSync('/tmp/book-test2.txt', 'قال تعالى: وقولوا للناس حسنا. '.repeat(100));
const profile = '/tmp/hk-m7up'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9407', '--window-size=500,1400', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 40; i++) { try { tabs = await (await fetch('http://127.0.0.1:9407/json')).json(); if (tabs.length) break; } catch {} await sleep(250); }
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
const click = (t) => ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.includes(${JSON.stringify(t)}));if(b){b.click();return true}return false})()`);
const fill = async (ph, text) => { await ev(`(()=>{const i=[...document.querySelectorAll('input')].find(x=>(x.placeholder||'').includes(${JSON.stringify(ph)}));i.focus();i.select();})()`); await send('Input.insertText', { text }); };

await send('Page.enable'); await send('Network.enable'); await send('DOM.enable');
await send('Page.navigate', { url: 'http://localhost:3120/' }); await sleep(3000);
await click('تسجيل الدخول'); await sleep(2500);
await click('المكتبة'); await sleep(2000);
await click('إضافة كتاب جديد'); await sleep(1500);
await fill('الرحيق', 'كتاب المحاولة دون اتصال'); await fill('المباركفوري', 'مؤلف المحاولة'); await sleep(3000);
const doc = await send('DOM.getDocument');
const node = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: 'form input[type=file]' });
await send('DOM.setFileInputFiles', { nodeId: node.result.nodeId, files: ['/tmp/book-test2.txt'] });
await ev(`(()=>{const cs=[...document.querySelectorAll('form input[type=checkbox]')];cs.forEach(c=>{if(!c.checked)c.click()})})()`); await sleep(400);

await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
await sleep(500);
console.log('submit offline:', await ev(`(()=>{const b=document.querySelector('form button[type=submit]');if(b&&!b.disabled){b.click();return true}return 'missing/disabled'})()`));
await sleep(4000);
const errText = await ev(`(()=>{const f=document.querySelector('form');const m=f.innerText.match(/[^\\n]*(اتصال|تعذر|فشل|خطأ)[^\\n]*/);return m?m[0]:'<none>'})()`);
console.log('OFFLINE error shown:', JSON.stringify(errText));
console.log('no silent success (book not listed):', await ev(`!document.body.innerText.includes('كتاب اختبار الحذف')`));
console.log('metadata kept after failed attempt:', await ev(`(()=>{const i=[...document.querySelectorAll('form input')].find(x=>(x.placeholder||'').includes('الرحيق'));return i&&i.value})()`));

await send('Network.emulateNetworkConditions', { offline: false, latency: 40, downloadThroughput: 4 * 1024 * 1024, uploadThroughput: 1024 * 1024 });
await sleep(2000);
console.log('submit online after reconnect:', await ev(`(()=>{const b=document.querySelector('form button[type=submit]');if(b&&!b.disabled){b.click();return true}return 'missing/disabled'})()`));
let listed = false;
for (let i = 0; i < 40; i++) { listed = await ev(`document.body.innerText.includes('كتاب المحاولة دون اتصال')`); if (listed) break; await sleep(1000); }
console.log('book listed after reconnect + resubmit:', listed);
chrome.kill(); process.exit(0);
