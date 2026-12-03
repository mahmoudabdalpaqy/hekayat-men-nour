// Mobile gate M15/M16 measurement (docs/MOBILE_ACCEPTANCE.md). Needs the demo server running and google-chrome.
//   DEMO_MODE=1 EMBEDDING_PROVIDER=none PORT=3120 npx tsx server.ts &  then  node scripts/mobile-measure.mjs 360
// Prints, per route, controls under 44x44 CSS px (checkbox/radio are measured by their label row) and horizontal overflow.
// Pass = small=0 and scrollW equals the viewport width on every route. It stops after the 17 routes of the drawer.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const PORT=9334, W=Number(process.argv[2]||360);
const chrome=spawn('google-chrome',['--headless=new','--no-sandbox','--disable-gpu',`--remote-debugging-port=${PORT}`,'--user-data-dir=/tmp/hk-measure-profile','about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let tabs; for(let i=0;i<40;i++){ try{ tabs=await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if(tabs.length) break;}catch{} await sleep(250);}
const ws=new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl); await new Promise(r=>ws.onopen=r);
let id=0; const pend=new Map(); ws.onmessage=m=>{const d=JSON.parse(m.data); if(d.id&&pend.has(d.id)){pend.get(d.id)(d);pend.delete(d.id);}};
const send=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(JSON.stringify({id:i,method,params}));});
const ev=async e=>(await send('Runtime.evaluate',{expression:e,awaitPromise:true,returnByValue:true})).result?.result?.value;
const shot=async n=>{const r=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(`${process.env.SHOT_DIR||'/tmp'}/${n}.png`,Buffer.from(r.result.data,'base64'));};
await send('Emulation.setDeviceMetricsOverride',{width:W,height:800,deviceScaleFactor:2,mobile:true});
await send('Emulation.setTouchEmulationEnabled',{enabled:true});
await send('Page.enable'); await send('Page.navigate',{url:'http://localhost:3120/'}); await sleep(3000);
const click=t=>ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.includes(${JSON.stringify(t)}));if(b){b.click();return true}return false})()`);
await click('تسجيل الدخول'); await sleep(2500);
const measure=`(()=>{const out=[];for(const e of document.querySelectorAll('button,a[href],select,input:not([type=hidden]),summary,[role=button],[role=tab],textarea')){const box=(e.type==='checkbox'||e.type==='radio')?(e.closest('label')||e):e;const r=box.getBoundingClientRect();const cs=getComputedStyle(e);if(r.width===0||r.height===0||cs.visibility==='hidden')continue;if(r.width<44||r.height<44)out.push((e.getAttribute('aria-label')||e.textContent||e.tagName).trim().slice(0,24)+' '+Math.round(r.width)+'x'+Math.round(r.height))}return {total:document.querySelectorAll('button,a[href],select,input:not([type=hidden]),summary,[role=button],textarea').length,small:out,scrollW:document.documentElement.scrollWidth,vw:innerWidth}})()`;
console.log('dashboard',JSON.stringify(await ev(measure)));
await shot('t-dash');
const n=await ev(`(()=>{document.querySelector('button[aria-label]').click();return document.querySelectorAll('aside nav button, aside button').length})()`);
await sleep(400);
const labels=await ev(`[...document.querySelectorAll('aside button')].map(b=>b.textContent.trim()).filter(Boolean)`);
console.log('drawer buttons',labels.length);
const results=[];
for(let i=0;i<18;i++){
  await ev(`(()=>{if(!document.querySelector('aside button')) document.querySelector('button[aria-label]').click()})()`); await sleep(300);
  const lab=labels[i];
  await ev(`(()=>{const b=[...document.querySelectorAll('aside button')].find(x=>x.textContent.trim()===${JSON.stringify(lab)});b&&b.click()})()`); await sleep(1500);
  const m=await ev(measure);
  results.push(lab.slice(0,22)+' | small='+m.small.length+'/'+m.total+' scrollW='+m.scrollW+(m.small.length?' '+m.small.slice(0,4).join('; '):''));
  await ev(`document.body.style.overflow`);
}
console.log(results.join('\n'));
chrome.kill(); process.exit(0);
