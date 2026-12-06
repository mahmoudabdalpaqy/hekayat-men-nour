// Real Chrome: what the user sees when the server goes away mid-session. Loads the app, signs in,
// then kills the server and triggers a library search and a story generation, capturing the visible text.
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = 9417; const profile = '/tmp/hk-failprof'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new','--no-sandbox','--disable-gpu',`--remote-debugging-port=${PORT}`,'--window-size=1280,1500',`--user-data-dir=${profile}`,'about:blank'], { stdio: 'ignore' });
let tabs; for (let i=0;i<80;i++){ try{ tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if(tabs.length) break; }catch{} await sleep(250); }
const ws = new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl); await new Promise(r=>ws.onopen=r);
let id=0; const pend=new Map();
ws.onmessage=(m)=>{ const d=JSON.parse(m.data); if(d.id&&pend.has(d.id)){pend.get(d.id)(d);pend.delete(d.id);} };
const send=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(JSON.stringify({id:i,method,params}));});
const ev=async(e)=>(await send('Runtime.evaluate',{expression:e,awaitPromise:true,returnByValue:true})).result?.result?.value;
const shot=async(n)=>{const s=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(n,Buffer.from(s.data??s.result.data,'base64'));};
const visibleText = () => ev(`(()=>{const m=document.querySelector('main')||document.body;
  const t=m.innerText.split('\\n').map(s=>s.trim()).filter(Boolean);
  const hits=t.filter(s=>/تعذر|فشل|خطأ|غير متصل|الاتصال|Failed|Network|error/i.test(s));
  return hits.slice(0,4);})()`);

await send('Page.enable'); await send('Runtime.enable');
await send('Page.navigate',{url:'http://127.0.0.1:3120/'}); await sleep(4000);
await ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.innerText.includes('تسجيل الدخول'));if(b)b.click();})()`);
await sleep(6000);
await ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.innerText.trim()==='المكتبة الإسلامية');if(b)b.click();})()`);
await sleep(3000);
console.log('BEFORE_KILL', JSON.stringify(await visibleText()));

// server goes away
try { execSync('pkill -f "tsx server.ts"'); } catch {}
await sleep(2000);
console.log('SERVER_HTTP', await ev(`fetch('http://127.0.0.1:3120/api/auth/session').then(r=>'status '+r.status).catch(e=>'threw '+e.message)`));

// 1) library search
await ev(`(()=>{const i=document.querySelector('input[type=search],input[placeholder*="بحث"]');if(!i)return false;
  const set=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set; set.call(i,'الوضوء'); i.dispatchEvent(new Event('input',{bubbles:true}));
  const b=[...document.querySelectorAll('button')].find(x=>/بحث دلالي/.test(x.innerText)); if(b)b.click(); return true;})()`);
await sleep(6000);
console.log('SEARCH_MSG', JSON.stringify(await visibleText()));
await shot('/tmp/fail-search.png');

// 2) story generation
await ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.innerText.trim()==='إنشاء قصة بالذكاء الاصطناعي');if(b)b.click();})()`);
await sleep(3000);
await ev(`(()=>{const ta=document.querySelector('textarea');if(!ta)return false;
  const set=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set; set.call(ta,'قصة عن الوضوء'); ta.dispatchEvent(new Event('input',{bubbles:true})); return true;})()`);
await sleep(800);
await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>/استخراج وتأليف/.test(x.innerText)&&!x.disabled);if(b){b.click();return true}return false})()`);
await sleep(9000);
console.log('STORY_MSG', JSON.stringify(await visibleText()));
await shot('/tmp/fail-story.png');
ws.close(); chrome.kill('SIGKILL'); process.exit(0);
