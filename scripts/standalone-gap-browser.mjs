// Measures what the bundled standalone build still needs from a server: serves dist-standalone with no
// API behind it, loads it in real headless Chrome, and lists every request that failed plus what rendered.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const ROOT = path.resolve('dist-standalone');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

const server = http.createServer((req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0]);
  if (url.startsWith('/api/')) { res.statusCode = 404; res.end('{"error":"no server in a standalone build"}'); return; }
  let file = path.join(ROOT, url === '/' ? 'index.html' : url);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(ROOT, 'index.html');
  res.setHeader('content-type', types[path.extname(file)] ?? 'application/octet-stream');
  res.end(fs.readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const profile = '/tmp/standalone-gap-profile';
fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9391', '--window-size=420,900', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs;
for (let i = 0; i < 40; i++) {
  try { tabs = await (await fetch('http://127.0.0.1:9391/json')).json(); if (tabs.length) break; } catch {}
  await sleep(250);
}
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map(); const failed = new Set(); const errors = [];
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); return; }
  if (d.method === 'Network.responseReceived' && d.params.response.status >= 400) failed.add(`${d.params.response.status} ${d.params.response.url}`);
  if (d.method === 'Network.loadingFailed') failed.add(`FAILED ${d.params.errorText}`);
  if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') errors.push(d.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300));
  if (d.method === 'Runtime.exceptionThrown') errors.push('EXC ' + (d.params.exceptionDetails?.exception?.description ?? '').slice(0, 300));
};
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;

await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
await send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
await sleep(6000);
// the landing page is behind a login gate; the interesting part is what happens after it
const clicked = await ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.includes('تسجيل الدخول'));if(b){b.click();return b.textContent.trim()}return null})()`);
console.log('--- clicked ---');
console.log(clicked ?? '(no login button found)');
await sleep(9000);
const text = (await ev(`document.body.innerText`)) ?? '';
console.log('--- rendered text (first 700) ---');
console.log(text.slice(0, 700));
console.log('--- failed requests ---');
console.log([...failed].join('\n') || '(none)');
console.log('--- console errors ---');
console.log([...new Set(errors)].slice(0, 12).join('\n') || '(none)');
const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync('/tmp/standalone-gap.png', Buffer.from(shot.data ?? shot.result.data, 'base64'));
chrome.kill('SIGKILL');
server.close();
