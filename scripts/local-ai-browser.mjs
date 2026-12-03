// Real Chrome, one demo user who is also the admin: share a story through the whole workflow (create, consent, request, approve with copyright check, publish, feed, report refused for own story, withdraw), then admin screen.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = '/tmp/hk-localai'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9397', '--window-size=500,1400', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 40; i++) { try { tabs = await (await fetch('http://127.0.0.1:9397/json')).json(); if (tabs.length) break; } catch {} await sleep(250); }
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
const click = (t) => ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.includes(${JSON.stringify(t)}));if(b){b.click();return true}return false})()`);
const typeInto = async (sel, text) => { await ev(`(()=>{const t=document.querySelector(${JSON.stringify(sel)});t.focus();t.select();})()`); await send('Input.insertText', { text }); };



import http from 'node:http';
const MB=1048576; const models=[{name:'tiny:1b',size:700*MB},{name:'big:7b',size:4300*MB}]; const hits=[];
const reg = http.createServer((q,r)=>{hits.push('REG '+q.url); r.end(JSON.stringify({layers:[{size:(q.url.includes('huge')?5000:400)*MB}]}));}).listen(3131);
const ol = http.createServer((q,r)=>{hits.push(q.method+' '+q.url);
  if(q.url==='/api/tags') return r.end(JSON.stringify({models}));
  if(q.url==='/api/delete'){ models.splice(0,1); return r.end(); }
  if(q.url==='/api/pull'){ models.push({name:'new:1b',size:400*MB}); return r.end('{"status":"success"}'); }
  r.statusCode=404;r.end();}).listen(3130);
await send('Page.enable'); await send('Page.navigate', { url: 'http://localhost:3125/' }); await sleep(3000);
await click('تسجيل الدخول'); await sleep(2500);
await click('مراقبة المحتوى'); await sleep(3000);
const txt=()=>ev(`document.querySelector('[data-testid=local-ai-panel]')?.innerText.replace(/\\s+/g,' ')`);
console.log('PANEL:', await txt());
console.log('hits before any press:', JSON.stringify(hits));
await ev(`window.confirm=()=>true`);
await typeInto('[data-testid=pull-box] input','huge:70b'); await click('اعرض الحجم'); await sleep(1500);
console.log('input value:', await ev(`document.querySelector('[data-testid=pull-box] input').value`), '| btn disabled:', await ev(`[...document.querySelectorAll('button')].find(b=>b.textContent.includes('اعرض الحجم')).disabled`), '| msg:', await ev(`document.querySelector('[role=status]')?.innerText`));
console.log('huge quote:', await ev(`document.querySelector('[data-testid=pull-box]').innerText.replace(/\\s+/g,' ')`));
await typeInto('[data-testid=pull-box] input','new:1b'); await click('اعرض الحجم'); await sleep(1500);
console.log('quote:', await ev(`document.querySelector('[data-testid=pull-box]').innerText.replace(/\\s+/g,' ')`));
console.log('pulls so far:', hits.filter(h=>h.includes('/api/pull')).length);
await click('نزّل الآن'); await sleep(2000);
console.log('after pull models:', await ev(`[...document.querySelectorAll('[data-testid=local-models] tbody tr td:first-child')].map(x=>x.innerText).join(',')`));
await click('حذف'); await sleep(2000);
console.log('after delete models:', await ev(`[...document.querySelectorAll('[data-testid=local-models] tbody tr td:first-child')].map(x=>x.innerText).join(',')`), '| msg:', await ev(`document.querySelector('[role=status]')?.innerText`));
console.log('ollama hits:', JSON.stringify(hits));
await send('Page.captureScreenshot',{}).then(r=>fs.writeFileSync('/tmp/localai.png',Buffer.from(r.result.data,'base64')));
ol.close(); reg.close(); ws.close(); chrome.kill(); process.exit(0);
