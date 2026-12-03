// Real Chrome, one demo user who is also the admin: share a story through the whole workflow (create, consent, request, approve with copyright check, publish, feed, report refused for own story, withdraw), then admin screen.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = '/tmp/hk-share'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9396', '--window-size=500,1400', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 40; i++) { try { tabs = await (await fetch('http://127.0.0.1:9396/json')).json(); if (tabs.length) break; } catch {} await sleep(250); }
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
const click = (t) => ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.includes(${JSON.stringify(t)}));if(b){b.click();return true}return false})()`);
const typeInto = async (sel, text) => { await ev(`(()=>{const t=document.querySelector(${JSON.stringify(sel)});t.focus();t.select();})()`); await send('Input.insertText', { text }); };


await send('Page.enable'); await send('Page.navigate', { url: 'http://localhost:3120/' }); await sleep(3000);
await click('تسجيل الدخول'); await sleep(2500);
await click('إنشاء قصة بالذكاء'); await sleep(2000);
await typeInto('textarea','الصبر'); await click('استخراج وتأليف القصة'); await sleep(5000);
await click('حفظ للمراجعة'); await sleep(4000);
await click('المنشورات وجدول النشر'); await sleep(3000);
await ev(`window.confirm=()=>true`);
const st=()=>ev(`[...document.querySelectorAll('[data-testid=sh-state]')].map(e=>e.innerText).join('|')`);
console.log('stories in picker:', await ev(`document.querySelector('[data-testid=sh-pick]').options.length-1`));
await ev(`(()=>{const s=document.querySelector('[data-testid=sh-pick]');const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;set.call(s,s.options[1].value);s.dispatchEvent(new Event('change',{bubbles:true}))})()`);
await ev(`document.querySelector('[data-testid=sh-create]').click()`); await sleep(1500);
console.log('after create:', await st(), '| msg:', await ev(`document.querySelector('[data-testid=sh-msg]')?.innerText`));
console.log('request button disabled before consent:', await ev(`document.querySelector('[data-testid=sh-request]').disabled`));
await ev(`document.querySelector('[data-testid=sh-consent]').click()`); await sleep(200);
console.log('still disabled with only consent:', await ev(`document.querySelector('[data-testid=sh-request]').disabled`));
await ev(`document.querySelector('[data-testid=sh-rights]').click()`); await sleep(200);
await ev(`document.querySelector('[data-testid=sh-request]').click()`); await sleep(1500);
console.log('after request:', await st(), '| unverified warning shown:', await ev(`document.querySelector('[data-testid=sharing-panel]').innerText.includes('لم يتم التحقق')`));
console.log('feed before approval:', await ev(`document.querySelector('[data-testid=sh-feed]').innerText`));
await click('مراقبة المحتوى'); await sleep(3000);
console.log('admin item present:', await ev(`!!document.querySelector('[data-testid=adm-item]')`), '| approve disabled before copyright tick:', await ev(`document.querySelector('[data-testid=adm-approve]').disabled`));
await ev(`document.querySelector('[data-testid=adm-copyright]').click()`); await sleep(200);
await ev(`document.querySelector('[data-testid=adm-approve]').click()`); await sleep(1500);
console.log('admin after approve:', await ev(`document.querySelector('[data-testid=adm-item]')?.innerText.replace(/\\s+/g,' ').slice(0,60)`));
await click('المنشورات وجدول النشر'); await sleep(2500);
console.log('owner sees:', await st());
await ev(`document.querySelector('[data-testid=sh-publish]').click()`); await sleep(1500);
console.log('after publish:', await st(), '| feed text chars:', await ev(`document.querySelector('[data-testid=sh-feed]').innerText.length`));
await ev(`document.querySelector('[data-testid=sh-withdraw]').click()`); await sleep(1500);
console.log('after withdraw:', await st(), '| feed:', await ev(`document.querySelector('[data-testid=sh-feed]').innerText`));
console.log('history:', await ev(`document.querySelector('[data-testid=sh-item] details').innerText.replace(/\\s+/g,' ')`));
chrome.kill(); process.exit(0);
