// Real Chrome, demo build on :3120, AI locked (the owner's machine state): a walk of every main screen, read-only.
// For each screen it records the heading, how many primary buttons are disabled, whether the AI-off banner is shown,
// and any console error. Purpose: find what actually stops a user in the first ten minutes, in plain terms.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = Number(process.env.CDP_PORT || 9415);
const profile = '/tmp/hk-tenprof'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new','--no-sandbox','--disable-gpu',`--remote-debugging-port=${PORT}`,'--window-size=1280,1600',`--user-data-dir=${profile}`,'about:blank'], { stdio: 'ignore' });
let tabs; for (let i=0;i<80;i++){ try{ tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if(tabs.length) break; }catch{} await sleep(250); }
const ws = new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl); await new Promise(r=>ws.onopen=r);
let id=0; const pend=new Map(); let errors=[];
ws.onmessage=(m)=>{ const d=JSON.parse(m.data);
  if(d.method==='Runtime.exceptionThrown') errors.push(String(JSON.stringify(d.params.exceptionDetails)).slice(0,160));
  if(d.method==='Runtime.consoleAPICalled'&&d.params.type==='error') errors.push((d.params.args||[]).map(a=>a.value??a.description).join(' ').slice(0,160));
  if(d.id&&pend.has(d.id)){pend.get(d.id)(d);pend.delete(d.id);} };
const send=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(JSON.stringify({id:i,method,params}));});
const ev=async(e)=>(await send('Runtime.evaluate',{expression:e,awaitPromise:true,returnByValue:true})).result?.result?.value;
const shot=async(n)=>{const s=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(n,Buffer.from(s.data??s.result.data,'base64'));};

const screens = ['الرئيسية','المكتبة الإسلامية','المصحف المقروء والمسموع','مراجعة القصص والتحقق منها','إنشاء قصة بالذكاء الاصطناعي','استوديو صناعة الفيديو','الإنفوجرافيك','مكتبة الفيديوهات','المنشورات وجدول النشر','الإشعارات والتذكيرات','الإعدادات'];

await send('Page.enable'); await send('Runtime.enable');
await send('Page.navigate',{url:'http://127.0.0.1:3120/'}); await sleep(4000);
await ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.innerText.includes('تسجيل الدخول'));if(b)b.click();})()`);
await sleep(6000);
const rows = [];
for (const name of screens) {
  errors = [];
  const clicked = await ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.innerText.trim()===${JSON.stringify(name)});if(b){b.click();return true}return false})()`);
  await sleep(4000);
  const info = await ev(`(()=>{
    const main=document.querySelector('main')||document.body;
    const btns=[...main.querySelectorAll('button')];
    const disabled=btns.filter(b=>b.disabled);
    const aiOff=!!document.querySelector('[data-testid=vs-ai-off],[data-testid=lib-ocr-off]');
    const heads=[...main.querySelectorAll('h1,h2')].map(h=>h.innerText.trim()).filter(Boolean).slice(0,2).join(' / ');
    const warn=(main.innerText.match(/(مقفول|غير متاح|غير مفعّل|لا يمكن|محتاج إنترنت|غير متصل)[^\\n]{0,80}/)||[])[0]||null;
    return {head:heads, buttons:btns.length, disabled:disabled.length, disabledLabels:disabled.slice(0,4).map(b=>b.innerText.trim().slice(0,30)), aiOff, warn};
  })()`);
  rows.push({ screen: name, clicked, ...info, errors: errors.slice(0,2) });
  console.log(JSON.stringify(rows[rows.length-1]));
  if (name === 'إنشاء قصة بالذكاء الاصطناعي') await shot('/tmp/ten-story.png');
  if (name === 'الإعدادات') await shot('/tmp/ten-settings.png');
}
fs.writeFileSync('/tmp/first-ten-minutes.json', JSON.stringify(rows, null, 1));
console.log('DONE rows=' + rows.length);
ws.close(); chrome.kill('SIGKILL'); process.exit(0);
