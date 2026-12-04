// M9: real Chrome. With navigator.storage.estimate mocked low, a local-model download is refused
// with a message and NO pull request is made. With normal storage, a consent dialog stating the
// size appears first; accepting it runs the pull (against a stub Ollama + stub registry).
// Needs a demo server on :3120 with OLLAMA_REGISTRY=http://127.0.0.1:11435.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MODEL_SIZE = 1 * 1024 ** 3;

// stub Ollama (tags + pull) and stub registry (manifest size lookup)
let pullCalls = 0;
const ollama = http.createServer((req, res) => {
  if (req.url === '/api/tags') { res.end(JSON.stringify({ models: [] })); return; }
  if (req.url === '/api/pull') { pullCalls++; res.end(JSON.stringify({ status: 'success' })); return; }
  res.statusCode = 404; res.end('{}');
});
await new Promise((r) => ollama.listen(11434, '127.0.0.1', r));
const registry = http.createServer((req, res) => {
  if (req.url.startsWith('/v2/')) { res.end(JSON.stringify({ layers: [{ size: MODEL_SIZE - 100 }], config: { size: 100 } })); return; }
  res.statusCode = 404; res.end('{}');
});
await new Promise((r) => registry.listen(11435, '127.0.0.1', r));

const runProfile = async (name, lowQuota) => {
  const profile = '/tmp/hk-m9-' + name; fs.rmSync(profile, { recursive: true, force: true });
  const port = name === 'low' ? 9408 : 9409;
  const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${port}`, '--window-size=500,1400', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
  let tabs; for (let i = 0; i < 40; i++) { try { tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); if (tabs.length) break; } catch {} await sleep(250); }
  const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  let id = 0; const pend = new Map();
  const events = [];
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } else if (d.method) events.push(d); };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
  const click = (t) => ev(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes(${JSON.stringify(t)}));if(b){b.click();return true}return false})()`);
  await send('Page.enable'); await send('Network.enable');
  if (lowQuota) await send('Page.addScriptToEvaluateOnNewDocument', { source: `navigator.storage.estimate = async () => ({ quota: ${400 * 1024 ** 2}, usage: ${50 * 1024 ** 2} });` });
  await send('Page.navigate', { url: 'http://localhost:3120/' }); await sleep(3000);
  await click('تسجيل الدخول'); await sleep(2500);
  await click('مراقبة المحتوى'); await sleep(2500);
  console.log(name, '| ollama section present:', await ev(`!!document.querySelector('[data-testid=pull-box]')`));
  const typeName = async (t) => { await ev(`(()=>{const i=document.querySelector('[data-testid=pull-box] input');i.focus();i.select();})()`); await send('Input.insertText', { text: t }); };
  await typeName('qwen2.5:1.5b'); await sleep(300);
  await click('اعرض الحجم'); await sleep(2500);
  console.log(name, '| quote shown:', await ev(`(()=>{const b=document.querySelector('[data-testid=pull-box]');return b.innerText.replace(/\\s+/g,' ').slice(0,90)})()`));
  const before = pullCalls;
  await ev(`document.querySelector('[data-testid=pull-now]').click()`); await sleep(2500);
  // answer any confirm dialog
  const dlg = events.find((e) => e.method === 'Page.javascriptDialogOpening');
  if (dlg) { console.log(name, '| consent dialog:', JSON.stringify(dlg.params.message.slice(0, 110))); await send('Page.handleJavaScriptDialog', { accept: true }); await sleep(3500); }
  const msg = await ev(`document.querySelector('[data-testid=local-ai-panel] [role=status]')?.innerText ?? '<none>'`);
  const pullFetch = events.filter((e) => e.method === 'Network.requestWillBeSent' && e.params.request.url.includes('/api/admin/ai-local/pull')).length;
  console.log(name, '| msg:', JSON.stringify(msg), '| pull POSTs to app server:', pullFetch, '| ollama /api/pull calls:', pullCalls - before);
  ws.close(); chrome.kill(); await sleep(400);
};

await runProfile('low', true);
await runProfile('normal', false);
ollama.close(); registry.close(); process.exit(0);
