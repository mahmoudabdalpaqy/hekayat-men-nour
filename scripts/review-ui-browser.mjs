// Real Chrome, rebuilt demo build on :3120, AI locked: the owner-facing review step.
// Seeds are already in place (a video-studio draft with two code-drawn scenes). Clicks تصدير MP4 and proves the
// review dialog shows the drawn frames, then confirms it and watches the approvals and the export.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = 9422; const profile = '/tmp/hk-reviewui'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new','--no-sandbox','--disable-gpu',`--remote-debugging-port=${PORT}`,'--window-size=1280,1200',`--user-data-dir=${profile}`,'about:blank'], { stdio: 'ignore' });
let tabs; for (let i=0;i<80;i++){ try{ tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if(tabs.length) break; }catch{} await sleep(250); }
const ws = new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl); await new Promise(r=>ws.onopen=r);
let id=0; const pend=new Map(); const net=[];
ws.onmessage=(m)=>{ const d=JSON.parse(m.data);
  if(d.method==='Network.responseReceived'&&d.params.response.url.includes('/api/studio/')) net.push(d.params.response.url.split('/api')[1]+' '+d.params.response.status);
  if(d.id&&pend.has(d.id)){pend.get(d.id)(d);pend.delete(d.id);} };
const send=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(JSON.stringify({id:i,method,params}));});
const ev=async(e)=>(await send('Runtime.evaluate',{expression:e,awaitPromise:true,returnByValue:true})).result?.result?.value;
const shot=async(n)=>{const s=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(n,Buffer.from(s.data??s.result.data,'base64'));};

await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
await send('Page.navigate',{url:'http://127.0.0.1:3120/'}); await sleep(4000);
await ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.innerText.includes('تسجيل الدخول'));if(b)b.click();})()`);
await sleep(6000);
await ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.innerText.trim()==='استوديو صناعة الفيديو');if(b)b.click();})()`);
await sleep(6000);
const before = await ev(`(()=>{const b=document.querySelector('[data-testid=vs-export-mp4]');
  return {hasButton:!!b, disabled:b?b.disabled:null, text:b?b.innerText.trim():null};})()`);
console.log('EXPORT_BUTTON', JSON.stringify(before));
if (before.hasButton && !before.disabled) {
  await ev(`document.querySelector('[data-testid=vs-export-mp4]').click()`);
  await sleep(12000);
  const dialog = await ev(`(()=>{const d=document.querySelector('[data-testid=vs-frame-review]');
    if(!d)return {shown:false};
    const imgs=[...d.querySelectorAll('img')].map(i=>({w:i.naturalWidth,h:i.naturalHeight,src:i.src.slice(0,30)}));
    return {shown:true, images:imgs, text:d.innerText.split('\\n').filter(Boolean).slice(0,3)};})()`);
  console.log('DIALOG', JSON.stringify(dialog));
  await shot('/tmp/review-dialog.png');
  if (dialog.shown) {
    await ev(`document.querySelector('[data-testid=vs-frame-review-confirm]').click()`);
    await sleep(30000);
    console.log('NET', JSON.stringify(net));
    const done = await ev(`(()=>{const m=document.querySelector('main')||document.body;const t=m.innerText;
      return {done:!!document.querySelector('[data-testid=vs-export-done]'), err:(t.match(/تعذر|رُفض|غير معتمد|خطأ[^\\n]{0,90}/)||[])[0]||null,
              hasVideo:/(\\.mp4)/.test(t)};})()`);
    console.log('AFTER_CONFIRM', JSON.stringify(done));
    await shot('/tmp/review-after.png');
  }
}
ws.close(); chrome.kill('SIGKILL'); process.exit(0);
