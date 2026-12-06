// Real Chrome, demo build on :3120, AI locked (owner's machine state): does story creation actually work with no AI key?
// Types a topic, clicks the generate button, waits, and reports what the screen shows (title, references, error).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = 9416; const profile = '/tmp/hk-storyprof'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new','--no-sandbox','--disable-gpu',`--remote-debugging-port=${PORT}`,'--window-size=1280,1700',`--user-data-dir=${profile}`,'about:blank'], { stdio: 'ignore' });
let tabs; for (let i=0;i<80;i++){ try{ tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if(tabs.length) break; }catch{} await sleep(250); }
const ws = new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl); await new Promise(r=>ws.onopen=r);
let id=0; const pend=new Map(); const net=[];
ws.onmessage=(m)=>{ const d=JSON.parse(m.data);
  if(d.method==='Network.responseReceived'&&d.params.response.url.includes('/api/')) net.push(d.params.response.url.replace('http://127.0.0.1:3120','')+' '+d.params.response.status);
  if(d.id&&pend.has(d.id)){pend.get(d.id)(d);pend.delete(d.id);} };
const send=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(JSON.stringify({id:i,method,params}));});
const ev=async(e)=>(await send('Runtime.evaluate',{expression:e,awaitPromise:true,returnByValue:true})).result?.result?.value;
const shot=async(n)=>{const s=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(n,Buffer.from(s.data??s.result.data,'base64'));};

await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
await send('Page.navigate',{url:'http://127.0.0.1:3120/'}); await sleep(4000);
await ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.innerText.includes('تسجيل الدخول'));if(b)b.click();})()`);
await sleep(6000);
// open the story screen
await ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.innerText.trim()==='إنشاء قصة بالذكاء الاصطناعي');if(b)b.click();})()`);
await sleep(3000);
// type a topic into the first textarea
const typed = await ev(`(()=>{const ta=document.querySelector('textarea');if(!ta)return 'no-textarea';
  const set=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
  set.call(ta,'قصة عن صبر الإمام أحمد بن حنبل في المحنة'); ta.dispatchEvent(new Event('input',{bubbles:true})); return ta.value;})()`);
await sleep(1000);
const btnLabels = await ev(`[...document.querySelectorAll('button')].map(b=>b.innerText.trim()).filter(Boolean).slice(0,12)`);
const clicked = await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>/استخراج وتأليف|توليد/.test(x.innerText)&&!x.disabled);if(b){b.innerText.trim();b.click();return b.innerText.trim()}return null})()`);
await sleep(20000);
const after = await ev(`(()=>{const main=document.querySelector('main')||document.body;const txt=main.innerText;
  const err=(txt.match(/(خطأ|تعذر|فشل|مفتاح Gemini|غير مضبوط)[^\\n]{0,120}/)||[])[0]||null;
  return {err, hasSave:[...document.querySelectorAll('button')].some(b=>/حفظ|اعتماد|مراجعة/.test(b.innerText)), tail: txt.slice(-600)};})()`);
await shot('/tmp/ten-story-result.png');
console.log(JSON.stringify({typed, btnLabels, clicked, after, net}, null, 1));
ws.close(); chrome.kill('SIGKILL'); process.exit(0);
