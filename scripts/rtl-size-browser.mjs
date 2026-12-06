// Real Chrome: RTL and window-size pass. For each main screen at two window sizes it reports
// horizontal overflow (page wider than the window), clipped text, and any element wider than the viewport.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = 9418; const profile = '/tmp/hk-rtlprof'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new','--no-sandbox','--disable-gpu',`--remote-debugging-port=${PORT}`,'--window-size=1024,760',`--user-data-dir=${profile}`,'about:blank'], { stdio: 'ignore' });
let tabs; for (let i=0;i<80;i++){ try{ tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if(tabs.length) break; }catch{} await sleep(250); }
const ws = new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl); await new Promise(r=>ws.onopen=r);
let id=0; const pend=new Map();
ws.onmessage=(m)=>{ const d=JSON.parse(m.data); if(d.id&&pend.has(d.id)){pend.get(d.id)(d);pend.delete(d.id);} };
const send=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(JSON.stringify({id:i,method,params}));});
const ev=async(e)=>(await send('Runtime.evaluate',{expression:e,awaitPromise:true,returnByValue:true})).result?.result?.value;
const shot=async(n)=>{const s=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(n,Buffer.from(s.data??s.result.data,'base64'));};
const probe = () => ev(`(()=>{
  const w=window.innerWidth, doc=document.documentElement;
  const wide=[...document.querySelectorAll('main *')].filter(el=>{const r=el.getBoundingClientRect();return r.width>w+2&&r.height>0;}).slice(0,4)
    .map(el=>el.tagName.toLowerCase()+':'+(el.innerText||'').trim().slice(0,24));
  const rtl=getComputedStyle(document.body).direction;
  const clipped=[...document.querySelectorAll('main h1,main h2,main p,main button')].filter(el=>el.scrollWidth>el.clientWidth+2).slice(0,4).map(el=>(el.innerText||'').trim().slice(0,30));
  return {w, hScroll: doc.scrollWidth>w+2, scrollW: doc.scrollWidth, rtl, wide, clipped};})()`);

const screens = ['الرئيسية','المكتبة الإسلامية','إنشاء قصة بالذكاء الاصطناعي','استوديو صناعة الفيديو','الإعدادات'];
await send('Page.enable'); await send('Runtime.enable');
for (const size of [{w:1024,h:760,n:'small'},{w:1920,h:1080,n:'big'}]) {
  await send('Emulation.setDeviceMetricsOverride',{width:size.w,height:size.h,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url:'http://127.0.0.1:3120/'}); await sleep(3500);
  await ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.innerText.includes('تسجيل الدخول'));if(b)b.click();})()`);
  await sleep(6000);
  for (const name of screens) {
    await ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.innerText.trim()===${JSON.stringify(name)});if(b)b.click();})()`);
    await sleep(2500);
    const p = await probe();
    console.log(JSON.stringify({size:size.n, screen:name, ...p}));
    if (p.hScroll || p.wide.length) await shot(`/tmp/rtl-${size.n}-${screens.indexOf(name)}.png`);
  }
}
ws.close(); chrome.kill('SIGKILL'); process.exit(0);
