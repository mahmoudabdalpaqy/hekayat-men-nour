// Measures first-run starter indexing in real headless Chrome: builds the slim bundle, serves it with the
// bundled on-device modules, and times writing all three books into Chrome's IndexedDB.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const DIR = '/tmp/od-starter';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });

const build = (entry, out) => spawnSync('npx', ['esbuild', entry, '--bundle', '--format=esm', `--outfile=${path.join(DIR, out)}`, '--log-level=error'], { stdio: 'inherit' });
build('src/ondevice/indexedDbStorage.ts', 'storage.mjs');
build('server/libraryCore.ts', 'core.mjs');
const bundle = spawnSync('node', ['scripts/buildStarterBundle.mjs', path.join(DIR, 'starter')], { encoding: 'utf8' });
console.log(bundle.stdout.trim());

const html = `<!doctype html><meta charset="utf-8"><body><pre id="out">running</pre><script type="module">
import { IndexedDbBookIndexStorage } from './storage.mjs';
import { normalizeArabic } from './core.mjs';
const files = ${JSON.stringify(fs.readdirSync(path.join(DIR, 'starter')).filter((f) => f.endsWith('.json')))};
const log = [];
const storage = new IndexedDbBookIndexStorage('starter-bench');
const t0 = performance.now();
let chunks = 0;
for (const f of files) {
  const raw = await (await fetch('./starter/' + f)).json();
  const t = performance.now();
  for (const c of raw.chunks) { c.normalizedText = normalizeArabic(c.text); }
  const tNorm = performance.now() - t;
  const t2 = performance.now();
  await storage.writeIndex({ ...raw, embeddingModel: 'none', ownerId: 'starter' });
  const tWrite = performance.now() - t2;
  chunks += raw.chunks.length;
  log.push(f + ': chunks=' + raw.chunks.length + ' normalize=' + tNorm.toFixed(0) + 'ms write=' + tWrite.toFixed(0) + 'ms');
}
log.push('TOTAL indexing=' + (performance.now() - t0).toFixed(0) + 'ms for ' + chunks + ' chunks');
const books = await storage.listTenantIndexes('starter');
log.push('books in IndexedDB=' + books.length + ' chunks=' + books.reduce((n, b) => n + b.chunks.length, 0));
document.getElementById('out').textContent = log.join('\\n');
</script>`;
fs.writeFileSync(path.join(DIR, 'index.html'), html);

const types = { '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html; charset=utf-8' };
const server = http.createServer((req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0]);
  const file = path.join(DIR, url === '/' ? 'index.html' : url);
  if (!file.startsWith(DIR) || !fs.existsSync(file)) { res.statusCode = 404; res.end('nope'); return; }
  res.setHeader('content-type', types[path.extname(file)] ?? 'application/octet-stream');
  res.end(fs.readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const profile = '/tmp/od-starter-profile';
fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9401', '--window-size=420,900', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs;
for (let i = 0; i < 40; i++) {
  try { tabs = await (await fetch('http://127.0.0.1:9401/json')).json(); if (tabs.length) break; } catch {}
  await sleep(250);
}
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;

await send('Page.enable');
await send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
let out = 'running';
for (let i = 0; i < 240 && out === 'running'; i++) { await sleep(500); out = await ev(`document.getElementById('out')?.textContent`); }
console.log('--- starter indexing in real Chrome ---');
console.log(out);
chrome.kill('SIGKILL');
server.close();
process.exit(out.startsWith('running') ? 1 : 0);
