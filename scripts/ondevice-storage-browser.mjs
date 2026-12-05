// Real-browser test of the on-device storage adapters: the bundled module is served to headless Chrome
// and exercised against Chrome's own IndexedDB (not a Node stand-in).
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const DIR = '/tmp/od';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const build = spawnSync('npx', ['esbuild', 'src/ondevice/indexedDbStorage.ts', '--bundle', '--format=esm', `--outfile=${DIR}/ondevice.mjs`, '--log-level=error'], { stdio: 'inherit' });
if (build.status !== 0) { console.log('BUILD FAILED'); process.exit(1); }

const html = `<!doctype html><meta charset="utf-8"><body><pre id="out">running</pre><script type="module">
import { IndexedDbBookIndexStorage, IndexedDbBookFileStorage } from './ondevice.mjs';
const log = [];
const book = { bookId: 'bk', ownerId: 'u1', bookTitle: 'كتاب', author: 'م', category: 'عام', edition: '', fileUrl: '', fileType: 'txt', totalPages: 1, ocrUsed: false, indexVersion: 2, embeddingModel: 'none', chunks: [{ chunkId: 'c1', bookId: 'bk', ownerId: 'u1', bookTitle: 'كتاب', author: 'م', category: 'عام', edition: '', volumeNumber: 1, pdfPageNumber: 1, printedPageNumber: null, fileUrl: '', text: 'نص', normalizedText: 'نص', embedding: [] }] };
try {
  const idx = new IndexedDbBookIndexStorage('browser-test');
  await idx.writeIndex(book);
  log.push('read:' + (await idx.readIndex('u1', 'bk'))?.bookTitle);
  log.push('other-tenant:' + (await idx.readIndex('u2', 'bk')));
  log.push('list:' + (await idx.listTenantIndexes('u1')).length);
  log.push('find:' + (await idx.findIndex('bk'))?.bookId);
  await idx.writePartial('u1', 'bk', { model: 'm', chunkCount: 1, sig: '1', vectors: [[1, 0]] });
  log.push('partial:' + (await idx.readPartial('u1', 'bk'))?.vectors.length);
  await idx.deleteIndex('u1', 'bk');
  log.push('after-delete:' + (await idx.readIndex('u1', 'bk')));
  log.push('partial-after-delete:' + (await idx.readPartial('u1', 'bk')));
  const files = new IndexedDbBookFileStorage('browser-test');
  await files.put('u1', 'b.txt', new TextEncoder().encode('hello book'));
  log.push('bytes:' + (await files.bytes('u1')));
  log.push('text:' + new TextDecoder().decode(await files.get('u1', 'b.txt')));
  log.push('other-tenant-bytes:' + (await files.bytes('u2')));
} catch (e) { log.push('ERROR:' + (e && e.message)); }
document.getElementById('out').textContent = log.join('\\n');
</script>`;
fs.writeFileSync(path.join(DIR, 'index.html'), html);

const server = http.createServer((req, res) => {
  const file = req.url === '/ondevice.mjs' ? 'ondevice.mjs' : 'index.html';
  res.setHeader('content-type', file.endsWith('.mjs') ? 'text/javascript' : 'text/html; charset=utf-8');
  res.end(fs.readFileSync(path.join(DIR, file)));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const profile = '/tmp/od/profile';
fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9381', '--window-size=500,700', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs;
for (let i = 0; i < 40; i++) {
  try { tabs = await (await fetch('http://127.0.0.1:9381/json')).json(); if (tabs.length) break; } catch {}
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
for (let i = 0; i < 60 && out === 'running'; i++) { await sleep(250); out = await ev(`document.getElementById('out')?.textContent`); }
console.log('--- IndexedDB in real Chrome ---');
console.log(out);
const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync('/tmp/ondevice-storage.png', Buffer.from(shot.data ?? shot.result.data, 'base64'));
chrome.kill('SIGKILL');
server.close();
process.exit(out.includes('ERROR') || out === 'running' ? 1 : 0);
