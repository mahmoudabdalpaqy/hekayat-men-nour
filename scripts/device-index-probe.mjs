// Reads the on-device index (IndexedDB hekayat-device) in the built standalone app and says what is there.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = Number(process.env.CDP_PORT || 9395);
const profile = '/tmp/hk-idxprof'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${PORT}`, '--window-size=1200,1400', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 60; i++) { try { tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if (tabs.length) break; } catch {} await sleep(250); }
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map(); const logs = [];
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); return; } if (d.method === 'Runtime.consoleAPICalled') logs.push((d.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ')); };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
await send('Page.enable'); await send('Runtime.enable');
await send('Page.navigate', { url: 'http://127.0.0.1:3120/' }); await sleep(4000);
await ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.trim().includes('المكتبة'));if(b)b.click();})()`);
console.log('waiting', process.env.WAIT_MS || 45000, 'ms for the on-device index');
await sleep(Number(process.env.WAIT_MS || 45000));
const probe = await ev(`(async () => {
  const open = () => new Promise((res, rej) => { const r = indexedDB.open('hekayat-device'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const db = await open();
  const names = [...db.objectStoreNames];
  const rows = await new Promise((res, rej) => { const tx = db.transaction('indexes', 'readonly'); const rq = tx.objectStore('indexes').getAll(); rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); });
  const est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null;
  return JSON.stringify({
    stores: names,
    indexRows: rows.map((r) => ({ owner: r.ownerId, bookId: r.book && r.book.bookId, chunks: r.book && r.book.chunks ? r.book.chunks.length : 0, norm: !!(r.book && r.book.chunks && r.book.chunks[0] && r.book.chunks[0].normalizedText) })),
    quota: est ? Math.round((est.usage || 0) / 1048576) + 'MB / ' + Math.round((est.quota || 0) / 1048576) + 'MB' : null,
  });
})()`);
console.log('INDEXDB:', probe);
const manifest = await ev(`fetch('/starter/index.json').then(r => r.ok ? r.json() : 'HTTP ' + r.status).then(j => Array.isArray(j) ? j.map(e => e.bookId + ':' + e.chunks) : j)`);
console.log('MANIFEST:', JSON.stringify(manifest));
chrome.kill(); process.exit(0);
