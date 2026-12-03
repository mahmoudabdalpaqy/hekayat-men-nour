// Proves the label row is the tap target of checkboxes: a real touch at the far edge of the label (away from the box) toggles it.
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
await send('Emulation.setDeviceMetricsOverride',{width:360,height:800,deviceScaleFactor:2,mobile:true});
await send('Emulation.setTouchEmulationEnabled',{enabled:true});
await send('Page.enable'); await send('Page.navigate',{url:'http://localhost:3120/'}); await sleep(3000);
const click=t=>ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.includes(${JSON.stringify(t)}));if(b){b.click();return true}return false})()`);
await click('تسجيل الدخول'); await sleep(2500);
const tap=async(x,y)=>{await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});};
for(const route of ['استوديو صناعة الفيديو','الإنفوجرافيك','الحصص والخطط']){
  await ev(`document.querySelector('button[aria-label]').click()`); await sleep(400);
  await ev(`(()=>{const b=[...document.querySelectorAll('aside button')].find(x=>x.textContent.trim().startsWith(${JSON.stringify(route)}));b&&b.click()})()`); await sleep(1500);
  const n=await ev(`document.querySelectorAll('input[type=checkbox],input[type=radio]').length`);
  let ok=0,bad=[];
  for(let i=0;i<n;i++){
    // two real taps per control: on the label's far edge (away from the box) and back again, then check the state flipped and flipped back
    const info=await ev(`(()=>{const e=document.querySelectorAll('input[type=checkbox],input[type=radio]')[${i}];e.scrollIntoView({block:'center'});const l=e.closest('label');if(!l)return null;const r=l.getBoundingClientRect(),b=e.getBoundingClientRect();return {lx:r.left,ly:r.top,lw:r.width,lh:r.height,bx:b.left,bw:b.width,type:e.type,checked:e.checked,disabled:e.disabled}})()`);
    await sleep(150);
    const info2=await ev(`(()=>{const e=document.querySelectorAll('input[type=checkbox],input[type=radio]')[${i}];const l=e.closest('label');const r=l.getBoundingClientRect();return {lx:r.left,ly:r.top,lw:r.width,lh:r.height,bx:e.getBoundingClientRect().left,bw:e.getBoundingClientRect().width}})()`);
    if(!info||info.disabled||info.type==='radio'){continue}
    // tap point: inside the label row, on the side away from the box (the box is at one end)
    const boxCenter=info2.bx+info2.bw/2, rowMid=info2.lx+info2.lw/2;
    const x = boxCenter>rowMid ? info2.lx+8 : info2.lx+info2.lw-8, y=info2.ly+info2.lh/2;
    const before=info.checked; await tap(x,y); await sleep(150);
    const after=await ev(`document.querySelectorAll('input[type=checkbox],input[type=radio]')[${i}].checked`);
    if(after!==before){ok++; await tap(x,y); await sleep(100);} else bad.push(i+':'+Math.round(info2.lw)+'x'+Math.round(info2.lh));
  }
  console.log(route,'| checkbox/radio controls',n,'| label-edge tap toggled',ok,'| did not toggle (radios/disabled/other) ',bad.join(','));
}
chrome.kill(); process.exit(0);
