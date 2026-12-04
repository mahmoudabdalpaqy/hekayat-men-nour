// Real Chrome: after a successful book upload the upload-form draft must NOT bring the old
// metadata back on the next visit (the "stale upload draft" quirk). The draft itself must still
// exist (pristine), older versions kept. Needs a demo server on :3120.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.writeFileSync('/tmp/book-test.txt', 'في سبيل الله قام الرجال الصادقون، فنشروا العلم في كل مكان. '.repeat(80));
const profile = '/tmp/hk-upload'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9406', '--window-size=500,1400', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 40; i++) { try { tabs = await (await fetch('http://127.0.0.1:9406/json')).json(); if (tabs.length) break; } catch {} await sleep(250); }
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
console.log('open form:', await click('إضافة كتاب جديد')); await sleep(1500);
await fill('الرحيق', 'كتاب اختبار الحذف'); await fill('المباركفوري', 'مؤلف الاختبار'); await sleep(3500);
console.log('draft status after typing:', JSON.stringify(await ev(`(document.querySelector('form').innerText.match(/تم الحفظ[^\\n]*/)||[''])[0]`)));

const doc = await send('DOM.getDocument');
const node = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: 'form input[type=file]' });
await send('DOM.setFileInputFiles', { nodeId: node.result.nodeId, files: ['/tmp/book-test.txt'] });
await sleep(500);
await ev(`(()=>{const cs=[...document.querySelectorAll('form input[type=checkbox]')];cs.forEach(c=>{if(!c.checked)c.click()})})()`); await sleep(400);
console.log('submit:', await ev(`(()=>{const b=document.querySelector('form button[type=submit]');if(b&&!b.disabled){b.click();return true}return 'missing/disabled'})()`));
let listed = false;
for (let i = 0; i < 40; i++) { listed = await ev(`document.body.innerText.includes('كتاب اختبار الحذف')`); if (listed) break; await sleep(1000); }
console.log('book listed after upload:', listed);
await sleep(2500); // saveFinal sync

// reload and revisit the library: the stale draft must NOT reopen the form with old values
await send('Page.navigate', { url: 'http://localhost:3120/' }); await sleep(3500);
await click('المكتبة'); await sleep(3000);
const formOpen = await ev(`!!document.querySelector('form input[type=file]')`);
const vals = await ev(`JSON.stringify([...document.querySelectorAll('form input[type=text], form input:not([type])')].map(i=>i.value).filter(Boolean))`);
const notice = await ev(`document.body.innerText.includes('استعدنا مسودتك')`);
console.log('after reload: upload form auto-opened:', formOpen, '| field values:', vals, '| restore notice shown:', notice);

// the draft must still exist (nothing deleted), with pristine head content
const head = await ev(`(async()=>{const db=await new Promise((res,rej)=>{const r=indexedDB.open('hekayat-drafts');r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)});const tx=db.transaction('heads').objectStore('heads').getAll();const heads=await new Promise((res)=>{tx.onsuccess=()=>res(tx.result)});const h=heads.find(x=>String(x.key).includes('library-upload'));if(!h)return null;const st=db.transaction('versions').objectStore('versions');const all=await new Promise((res)=>{const q=st.getAll();q.onsuccess=()=>res(q.result)});const mine=all.filter(v=>v.key===h.key);return JSON.stringify({headRev:h.head,versions:mine.length,headText:(mine.find(v=>v.rev===h.head)||{}).text})})()`);
console.log('draft record after upload:', head);
chrome.kill(); process.exit(0);
