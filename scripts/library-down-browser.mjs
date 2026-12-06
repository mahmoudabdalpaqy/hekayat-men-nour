// Real Chrome: upload a real book, wait for indexing, then kill the server and run an in-library search,
// to see the exact words the user gets when the server is gone mid-search.
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = 9419; const profile = '/tmp/hk-libfail'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new','--no-sandbox','--disable-gpu',`--remote-debugging-port=${PORT}`,'--window-size=1280,1400',`--user-data-dir=${profile}`,'about:blank'], { stdio: 'ignore' });
let tabs; for (let i=0;i<80;i++){ try{ tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if(tabs.length) break; }catch{} await sleep(250); }
const ws = new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl); await new Promise(r=>ws.onopen=r);
let id=0; const pend=new Map();
ws.onmessage=(m)=>{ const d=JSON.parse(m.data); if(d.id&&pend.has(d.id)){pend.get(d.id)(d);pend.delete(d.id);} };
const send=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(JSON.stringify({id:i,method,params}));});
const ev=async(e)=>(await send('Runtime.evaluate',{expression:e,awaitPromise:true,returnByValue:true})).result?.result?.value;
const shot=async(n)=>{const s=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(n,Buffer.from(s.data??s.result.data,'base64'));};
const msg = () => ev(`(()=>{const m=document.querySelector('main')||document.body;
  return m.innerText.split('\\n').map(s=>s.trim()).filter(s=>/تعذر|فشل|خطأ|غير متصل|الاتصال|Failed|Network/i.test(s)).slice(0,4);})()`);

await send('Page.enable'); await send('Runtime.enable'); await send('DOM.enable');
await send('Page.navigate',{url:'http://127.0.0.1:3120/'}); await sleep(4000);
await ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.innerText.includes('تسجيل الدخول'));if(b)b.click();})()`);
await sleep(6000);
await ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.innerText.trim()==='المكتبة الإسلامية');if(b)b.click();})()`);
await sleep(2500);
// upload the real Arabic PDF through the page's file input
const doc = await send('DOM.getDocument',{depth:-1});
const nodes = await send('DOM.querySelectorAll',{nodeId:doc.result.root.nodeId,selector:'input[type=file]'});
console.log('FILE_INPUTS', nodes.result.nodeIds.length);
if (nodes.result.nodeIds.length) {
  await send('DOM.setFileInputFiles',{nodeId:nodes.result.nodeIds[0],files:['/tmp/ar-wiki.pdf']});
}
await sleep(25000);
console.log('AFTER_UPLOAD', JSON.stringify(await ev(`(()=>{const m=document.querySelector('main')||document.body;return m.innerText.split('\\n').map(s=>s.trim()).filter(Boolean).slice(0,14);})()`)));
await shot('/tmp/libfail-after-upload.png');
// server goes away
try { execSync('pkill -f "tsx server.ts"'); } catch {}
await sleep(2000);
await ev(`(()=>{const i=document.querySelector('input[placeholder*="مثال"],input[type=search]');if(!i)return false;
  const set=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set; set.call(i,'اللغة العربية'); i.dispatchEvent(new Event('input',{bubbles:true}));
  const b=[...document.querySelectorAll('button')].find(x=>/بحث دلالي/.test(x.innerText)); if(b){b.click();return true} return false;})()`);
await sleep(8000);
console.log('SEARCH_MSG', JSON.stringify(await msg()));
await shot('/tmp/libfail-search.png');
ws.close(); chrome.kill('SIGKILL'); process.exit(0);
