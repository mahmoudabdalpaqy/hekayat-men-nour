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

const W=Number(process.argv[2]||360);
await send('Emulation.setDeviceMetricsOverride',{width:W,height:740,deviceScaleFactor:2,mobile:true}); await send('Emulation.setTouchEmulationEnabled',{enabled:true}); await sleep(800);
const overlay=`(()=>{const o=[...document.querySelectorAll('div.fixed.inset-0.z-50')].pop(); if(!o) return null; const p=o.firstElementChild; const r=p.getBoundingClientRect(); const btns=[...o.querySelectorAll('button,a')].map(b=>{const q=b.getBoundingClientRect();return {t:(b.getAttribute('aria-label')||b.textContent||'').trim().slice(0,14),x:Math.round(q.left),y:Math.round(q.top),w:Math.round(q.width),h:Math.round(q.height),inside:q.left>=0&&q.top>=0&&q.right<=innerWidth&&q.bottom<=innerHeight}}); return {panel:{l:Math.round(r.left),t:Math.round(r.top),r:Math.round(r.right),b:Math.round(r.bottom)},vw:innerWidth,vh:innerHeight,panelInside:r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight,btnsOutside:btns.filter(b=>!b.inside),small:btns.filter(b=>b.w<44||b.h<44).map(b=>b.t+':'+b.w+'x'+b.h),n:btns.length,docScrollW:document.scrollingElement.scrollWidth}})()`;
await click('المكتبة'); await sleep(2500);
console.log('W',W,'buttons in library:', JSON.stringify(await ev(`[...document.querySelectorAll('button')].map(b=>b.textContent.trim()).filter(t=>/تصفح|فتح|صفحة|مصدر|عرض/.test(t)).slice(0,6)`)));
const opened = await click('تصفح'); await sleep(2500);
console.log('source-page modal opened:', opened, JSON.stringify(await ev(overlay)));
console.log('modal rows wider than their box:', JSON.stringify(await ev(`[...document.querySelectorAll('div.fixed.inset-0.z-50 *')].filter(e=>e.scrollWidth>e.clientWidth+1&&getComputedStyle(e).overflowX==='visible'&&e.clientWidth>0).slice(0,5).map(e=>e.tagName+'.'+String(e.className).slice(0,40)+' '+e.scrollWidth+'>'+e.clientWidth)`)));
console.log('outside buttons reachable by scrolling inside the panel:', JSON.stringify(await ev(`(()=>{const o=[...document.querySelectorAll('div.fixed.inset-0.z-50')].pop();return [...o.querySelectorAll('button,a')].filter(b=>{const q=b.getBoundingClientRect();return q.bottom>innerHeight||q.right>innerWidth||q.top<0||q.left<0}).map(b=>{let a=b.parentElement;while(a&&a!==o){const cs=getComputedStyle(a);if(/(auto|scroll)/.test(cs.overflowY)&&a.scrollHeight>a.clientHeight)break;a=a.parentElement}const sc=a&&a!==o;let ok=false;if(sc){b.scrollIntoView({block:'center'});const q=b.getBoundingClientRect();ok=q.top>=0&&q.bottom<=innerHeight}return {t:b.textContent.trim().slice(0,12),scrollContainer:sc,reachableAfterScroll:ok}})})()`)));
await send('Page.captureScreenshot',{}).then(r=>fs.writeFileSync('/tmp/m3-src-'+W+'.png',Buffer.from(r.result.data,'base64')));
await ev(`(()=>{const o=[...document.querySelectorAll('div.fixed.inset-0.z-50')].pop(); const b=o&&[...o.querySelectorAll('button')].find(x=>/إغلاق|close|×|✕/i.test((x.getAttribute('aria-label')||'')+x.textContent)); b&&b.click(); return !!b})()`); await sleep(800);
console.log('source modal closed by its close button:', (await ev(`document.querySelectorAll('div.fixed.inset-0.z-50').length`))===0);
ws.close(); chrome.kill(); process.exit(0);
