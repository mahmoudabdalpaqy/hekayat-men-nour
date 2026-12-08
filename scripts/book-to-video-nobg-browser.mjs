// Real Chrome, AI locked: the whole offline path the owner actually needs.
// library -> summarise a real starter book (no model) -> scenes from the book's own sentences -> studio -> review -> MP4.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = 9423; const profile = '/tmp/hk-bookvideo'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new','--no-sandbox','--disable-gpu',`--remote-debugging-port=${PORT}`,'--window-size=1400,1400',`--user-data-dir=${profile}`,'about:blank'], { stdio: 'ignore' });
let tabs; for (let i=0;i<80;i++){ try{ tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if(tabs.length) break; }catch{} await sleep(250); }
const ws = new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl); await new Promise(r=>ws.onopen=r);
let id=0; const pend=new Map(); const net=[];
ws.onmessage=(m)=>{ const d=JSON.parse(m.data);
  if(d.method==='Network.responseReceived'&&d.params.response.url.includes('/api/')) net.push(d.params.response.url.split('/api')[1].split('?')[0]+' '+d.params.response.status);
  if(d.id&&pend.has(d.id)){pend.get(d.id)(d);pend.delete(d.id);} };
const send=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(JSON.stringify({id:i,method,params}));});
const ev=async(e)=>(await send('Runtime.evaluate',{expression:e,awaitPromise:true,returnByValue:true})).result?.result?.value;
const shot=async(n)=>{const s=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(n,Buffer.from(s.data??s.result.data,'base64'));};
const clickText = (re) => ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>new RegExp(${JSON.stringify(re)}).test(x.innerText)&&!x.disabled);if(b){b.click();return b.innerText.trim().slice(0,40)}return null})()`);

await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
await send('Page.navigate',{url:'http://127.0.0.1:3120/'}); await sleep(4000);
await ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.innerText.includes('تسجيل الدخول'));if(b)b.click();})()`);
await sleep(6000);
await clickText('^المكتبة الإسلامية$'); await sleep(4000);
console.log('LIB_BUTTONS', JSON.stringify(await ev(`[...document.querySelectorAll('main button')].map(b=>b.innerText.trim()).filter(Boolean).slice(0,30)`)));
// open the first starter book
const opened = await clickText('السيرة النبوية|فتح|ابن هشام');
console.log('OPENED', opened);
await sleep(4000);
console.log('AFTER_OPEN_BUTTONS', JSON.stringify(await ev(`[...document.querySelectorAll('main button')].map(b=>b.innerText.trim()).filter(Boolean).slice(0,30)`)));
const sum = await clickText('لخّص');
console.log('SUMMARISE', sum);
await sleep(9000);
const toVideo = await ev(`(()=>{const b=document.querySelector('[data-testid=lib-summary-to-video]');if(!b)return null;b.click();return b.innerText.trim()})()`);
console.log('TO_VIDEO', toVideo);
await sleep(12000);
console.log('STUDIO_STATE', JSON.stringify(await ev(`(()=>{const b=document.querySelector('[data-testid=vs-export-mp4]');
  const m=document.querySelector('main')||document.body;
  return {exportBtn:!!b, disabled:b?b.disabled:null, scenesShown:(m.innerText.match(/المشهد \\d+/g)||[]).length, err:(m.innerText.match(/تعذر[^\\n]{0,80}/)||[])[0]||null};})()`)));
await shot('/tmp/book-video-studio.png');
// switch the scene background to plain colour, which the frame review covers directly
const switched = await ev(`(()=>{const sel=document.querySelector('[data-testid=vs-backdrop-mode]');if(!sel)return 'no-select';
  const set=Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype,'value').set; set.call(sel,'none');
  sel.dispatchEvent(new Event('change',{bubbles:true})); return sel.value;})()`);
console.log('BACKDROP_MODE', switched);
const q = await ev(`(()=>{const sels=[...document.querySelectorAll('select')];
  const sel=sels.find(s=>[...s.options].some(o=>o.value==='480p'));if(!sel)return 'no-quality';
  const set=Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype,'value').set; set.call(sel,'480p');
  sel.dispatchEvent(new Event('change',{bubbles:true})); return sel.value;})()`);
console.log('QUALITY', q);
await sleep(3000);
await shot('/tmp/book-video-nobg.png');
const exported = await ev(`(()=>{const b=document.querySelector('[data-testid=vs-export-mp4]');if(!b||b.disabled)return false;b.click();return true})()`);
console.log('EXPORT_CLICKED', exported);
if (exported) {
  await sleep(15000);
  const dlg = await ev(`(()=>{const d=document.querySelector('[data-testid=vs-frame-review]');return d?{shown:true,frames:d.querySelectorAll('img').length}:{shown:false}})()`);
  console.log('DIALOG', JSON.stringify(dlg));
  await shot('/tmp/book-video-review.png');
  if (dlg.shown) {
    await ev(`document.querySelector('[data-testid=vs-frame-review-confirm]').click()`);
    await sleep(150000);
    console.log('DONE', JSON.stringify(await ev(`(()=>{const m=document.querySelector('main')||document.body;const t=m.innerText;
      return {done:!!document.querySelector('[data-testid=vs-export-done]'), mp4:(t.match(/[^\\s]*\\.mp4/)||[])[0]||null, err:(t.match(/تعذر|رُفض|غير معتمد[^\\n]{0,90}/)||[])[0]||null};})()`)));
    await shot('/tmp/book-video-done.png');
  }
}
console.log('NET', JSON.stringify(net.filter(n=>n.includes('studio')||n.includes('video-scenes')||n.includes('summarize'))));
ws.close(); chrome.kill('SIGKILL'); process.exit(0);
