// Real Chrome, real app on :3120, AI locked: proves the review path on the live API with the app's own session.
// 1) approve-frame with no review record -> 422 with the plain Arabic reason
// 2) approve-frame with a review record naming this frame's hash -> 200 attested
// 3) approve-frame with a review record naming a different hash -> 422 IMAGE_NOT_REVIEWED
// 4) export-mp4 with the attested token on a scene marked as carrying an imported image -> 403
// 5) export-mp4 with the attested token on a code-drawn scene -> 200 and a real MP4 url
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = 9421; const profile = '/tmp/hk-attest2'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new','--no-sandbox','--disable-gpu',`--remote-debugging-port=${PORT}`,'--window-size=1280,1000',`--user-data-dir=${profile}`,'about:blank'], { stdio: 'ignore' });
let tabs; for (let i=0;i<80;i++){ try{ tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if(tabs.length) break; }catch{} await sleep(250); }
const ws = new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl); await new Promise(r=>ws.onopen=r);
let id=0; const pend=new Map(); let bearer=null;
ws.onmessage=(m)=>{ const d=JSON.parse(m.data);
  if(d.method==='Network.requestWillBeSent'&&d.params.request.url.includes('/api/')){
    const h=d.params.request.headers||{}; const a=h.Authorization||h.authorization; if(a&&a.startsWith('Bearer ')) bearer=a;
  }
  if(d.id&&pend.has(d.id)){pend.get(d.id)(d);pend.delete(d.id);} };
const send=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(JSON.stringify({id:i,method,params}));});
const ev=async(e)=>(await send('Runtime.evaluate',{expression:e,awaitPromise:true,returnByValue:true})).result?.result?.value;

await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
await send('Page.navigate',{url:'http://127.0.0.1:3120/'}); await sleep(4000);
await ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.innerText.includes('تسجيل الدخول'));if(b)b.click();})()`);
await sleep(6000);
for (let i=0;i<20&&!bearer;i++){ await ev(`fetch('/api/drafts').then(r=>r.status).catch(()=>0)`); await sleep(500); }
console.log('BEARER_CAPTURED', Boolean(bearer));
if (!bearer) { ws.close(); chrome.kill('SIGKILL'); process.exit(1); }

const REF = 'wamid.HBgMMjAxMTMxNTc5NDYzFQIAEhggQUMzQzMxNUNCRjU1NTNGNEQ4QUFCMUI3TkNCNDVBRjEA';
const script = `(async () => {
  const out = {};
  const H = { 'Content-Type': 'application/json', 'Authorization': ${JSON.stringify(bearer)} };
  const c = document.createElement('canvas'); c.width = 640; c.height = 360;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#0D5C46'; ctx.fillRect(0,0,640,360);
  ctx.fillStyle = '#fff'; ctx.font = '28px sans-serif'; ctx.fillText('حكايات من نور - مشهد تجريبي', 60, 180);
  const url = c.toDataURL('image/png');
  const bin = atob(url.split(',')[1]); const bytes = new Uint8Array(bin.length);
  for (let i=0;i<bin.length;i++) bytes[i]=bin.charCodeAt(i);
  const dg = await crypto.subtle.digest('SHA-256', bytes);
  const hash = [...new Uint8Array(dg)].map(b=>b.toString(16).padStart(2,'0')).join('');
  const post = async (path, body) => {
    const r = await fetch(path, { method:'POST', headers: H, body: JSON.stringify(body) });
    const j = await r.json().catch(()=>({}));
    return { status: r.status, error: j.error, code: j.code, attested: j.attested, token: j.approvalToken, videoUrl: j.videoUrl, reason: j.reason };
  };
  out.noReview = await post('/api/studio/approve-frame', { pngDataUrl: url });
  const att = { noImportedImage: true, sceneNumbers: [1], reviewedFrameHashes: [hash], ownerInstructionRef: ${JSON.stringify(REF)} };
  const ok = await post('/api/studio/approve-frame', { pngDataUrl: url, attestation: att });
  out.reviewed = { status: ok.status, attested: ok.attested, hasToken: !!ok.token };
  out.unseen = await post('/api/studio/approve-frame', { pngDataUrl: url, attestation: { ...att, reviewedFrameHashes: ['f'.repeat(64)] } });
  const slide = { pngDataUrl: url, durationSec: 3, approvalToken: ok.token };
  out.importedExport = await post('/api/studio/export-mp4', { projectId: 'proj_attest_test_a', width: 640, height: 360, scenes: [{ ...slide, hasImportedImage: true }] });
  out.cleanExport = await post('/api/studio/export-mp4', { projectId: 'proj_attest_test_b', width: 640, height: 360, scenes: [slide] });
  out.hash = hash;
  return out;
})()`;
const res = await ev(script);
console.log(JSON.stringify(res, null, 1));
ws.close(); chrome.kill('SIGKILL'); process.exit(0);
