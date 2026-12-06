// Verified in Chrome: upload of a real Arabic PDF through the UI, the book still listed after a full reload (the library
// now merges the server's on-disk list), the reader modal opening on a page, in-book search hits, and returning to the
// saved page after a reload.
//
// Real Chrome, demo build on :3120: the core first-ten-minutes loop with a REAL Arabic PDF (Arabic Wikipedia,
// downloaded from ar.wikipedia.org, 33 pages, real text layer - not the repo's synthetic fixture).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PDF = '/tmp/ar-wiki.pdf';
const PORT = Number(process.env.CDP_PORT || 9412);
const profile = '/tmp/hk-coreprof'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new','--no-sandbox','--disable-gpu',`--remote-debugging-port=${PORT}`,'--window-size=1280,1600',`--user-data-dir=${profile}`,'about:blank'], { stdio: 'ignore' });
let tabs; for (let i=0;i<80;i++){ try{ tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if(tabs.length) break; }catch{} await sleep(250); }
const ws = new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl); await new Promise(r=>ws.onopen=r);
let id=0; const pend=new Map();
ws.onmessage=(m)=>{ const d=JSON.parse(m.data); if(d.id&&pend.has(d.id)){pend.get(d.id)(d);pend.delete(d.id);} };
const send=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(JSON.stringify({id:i,method,params}));});
const ev=async(e)=>(await send('Runtime.evaluate',{expression:e,awaitPromise:true,returnByValue:true})).result?.result?.value;
const click=(t)=>ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.trim().includes(${JSON.stringify(t)}));if(b){b.click();return true}return false})()`);
const clickSel=(sel)=>ev(`(()=>{const b=document.querySelector(${JSON.stringify(sel)});if(b){b.click();return true}return false})()`);
const shot=async(n)=>{const s=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(n,Buffer.from(s.data??s.result.data,'base64'));};
const waitFor=async(expr,ms=20000)=>{const t0=Date.now();while(Date.now()-t0<ms){if(await ev(expr))return true;await sleep(500);}return false;};
const setFile=async(selector,path)=>{
  const doc=await send('DOM.getDocument',{depth:-1});
  const q=await send('DOM.querySelector',{nodeId:doc.result.root.nodeId,selector});
  if(!q.result.nodeId) return false;
  await send('DOM.setFileInputFiles',{files:[path],nodeId:q.result.nodeId});
  return true;
};
const typeInto=async(placeholderOrLabel,value)=>{
  return ev(`(()=>{const els=[...document.querySelectorAll('input[type=text],textarea')];const el=els.find(e=>(e.placeholder||'').includes(${JSON.stringify(placeholderOrLabel)}));if(!el)return false;const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(el,${JSON.stringify(value)});el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
};

await send('Page.enable'); await send('DOM.enable');
await send('Page.navigate',{url:'http://127.0.0.1:3120/'}); await sleep(4000);
console.log('login:', await click('تسجيل الدخول')); await sleep(5000);
console.log('open library:', await click('المكتبة')); await sleep(4000);
const title = 'اللغة العربية - ويكيبيديا';
console.log('open upload form:', await click('إضافة كتاب جديد')); await sleep(2000);
console.log('title field:', await typeInto('الرحيق', title));
console.log('author field:', await typeInto('صفي', 'ويكيبيديا'));
console.log('file set:', await setFile('input[type=file]', PDF));
// copyright confirmation is the enabled checkbox in the form
console.log('rights checked:', await ev(`(()=>{const cs=[...document.querySelectorAll('input[type=checkbox]')].filter(c=>!c.disabled);const c=cs[cs.length-1];if(!c)return false;if(!c.checked)c.click();return c.checked})()`));
await sleep(500);
console.log('submit:', await ev(`(()=>{const f=document.querySelector('form');const b=f&&f.querySelector('button[type=submit]');if(b){b.click();return true}return false})()`));
const uploaded = await waitFor(`[...document.querySelectorAll('[data-testid=lib-book-row]')].some(r=>r.innerText.includes('اللغة العربية'))`, 240000);
console.log('book appears in library:', uploaded);
await shot('/tmp/core-1.png');
const row = `[...document.querySelectorAll('[data-testid=lib-book-row]')].find(r=>r.innerText.includes('اللغة العربية'))`;
console.log('row text:', await ev(`(()=>{const r=${row};return r?r.innerText.replace(/\\n/g,' | ').slice(0,180):null})()`));
// open it
console.log('open book:', await ev(`(()=>{const r=${row};const b=r&&[...r.querySelectorAll('button')].find(x=>x.innerText.includes('تصفح الكتاب'));if(b){b.click();return true}return false})()`));
await waitFor(`!!document.querySelector('[data-testid=sp-page-indicator]')`, 60000);
await sleep(1500);
const pageText = await ev(`document.querySelector('[data-testid=sp-page-indicator]') ? document.body.innerText.slice(0,4000) : ''`);
console.log('reader has Arabic text:', /اللغة العربية/.test(pageText||''));
console.log('reader excerpt:', (pageText||'').replace(/\n/g,' | ').slice(0,160));
await shot('/tmp/core-2.png');
// in-book search
console.log('find input:', await ev(`(()=>{const i=document.querySelector('[data-testid=rd-find-input]');if(!i)return false;const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(i,'العربية');i.dispatchEvent(new Event('input',{bubbles:true}));return true})()`));
await sleep(500);
console.log('find click:', await clickSel('[data-testid=rd-find-btn]'));
const gotHits = await waitFor(`document.querySelectorAll('[data-testid=rd-find-hit]').length>0`, 60000);
console.log('search hits:', gotHits ? await ev(`document.querySelectorAll('[data-testid=rd-find-hit]').length`) : 0);
console.log('first hit:', await ev(`document.querySelector('[data-testid=rd-find-hit]')?.innerText.replace(/\\n/g,' | ').slice(0,140) || null`));
await shot('/tmp/core-3.png');
// jump to a later hit, remember the page text, then reload and resume
console.log('jump to 3rd hit:', await ev(`(()=>{const h=[...document.querySelectorAll('[data-testid=rd-find-hit]')][2];if(h){h.click();return true}return false})()`));
await sleep(4000);
const pageLeft = await ev(`document.querySelector('[data-testid=sp-page-indicator]')?.dataset.page || null`);
const beforeReload = await ev(`document.body.innerText.replace(/\\s+/g,' ').slice(0,200)`);
console.log('page after jump:', pageLeft);
await send('Page.navigate',{url:'http://127.0.0.1:3120/'}); await sleep(4500);
await click('تسجيل الدخول'); await sleep(4500);
await click('المكتبة'); await sleep(4000);
const row2 = `[...document.querySelectorAll('[data-testid=lib-book-row]')].find(r=>r.innerText.includes('اللغة العربية'))`;
const continueText = await ev(`(()=>{const r=${row2};const b=r&&r.querySelector('[data-testid=lib-continue]');return b?b.innerText:null})()`);
console.log('continue control after reload:', continueText);
console.log('click continue:', await ev(`(()=>{const r=${row2};const b=r&&r.querySelector('[data-testid=lib-continue]');if(b){b.click();return true}return false})()`));
await sleep(5000);
await waitFor(`!!document.querySelector('[data-testid=sp-page-indicator]')`, 60000);
const afterPage = await ev(`document.querySelector('[data-testid=sp-page-indicator]')?.dataset.page || null`);
console.log('page after resume:', afterPage, '| page we left:', pageLeft);
const resumed = !!afterPage && String(afterPage) === String(pageLeft);
console.log('resume matched the page we left:', resumed);
await shot('/tmp/core-4.png');
const ok = uploaded && /اللغة العربية/.test(pageText||'') && gotHits && !!continueText && resumed;
console.log(ok ? 'PASS: upload a real Arabic PDF, read, search inside, resume the page' : 'FAIL');
ws.close(); chrome.kill('SIGKILL'); process.exit(ok?0:1);
