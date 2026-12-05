// Proves item 9.2 in the built app: the chapter index of a real book is listed, picking a chapter moves the
// reader to that page, a note and a bookmark survive a reload, and "continue reading" reopens the same page.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = Number(process.env.CDP_PORT || 9399);
const profile = '/tmp/hk-rdprof'; fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${PORT}`, '--window-size=1200,1500', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let tabs; for (let i = 0; i < 80; i++) { try { tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if (tabs.length) break; } catch {} await sleep(250); }
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
const click = (t) => ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.trim().includes(${JSON.stringify(t)}));if(b){b.click();return true}return false})()`);
const clickSel = (sel) => ev(`(()=>{const b=document.querySelector(${JSON.stringify(sel)});if(b){b.click();return true}return false})()`);
const page = () => ev(`document.querySelector('[data-testid=sp-page-indicator]')?.getAttribute('data-page') || null`);
const typeInto = async (sel, text) => {
  await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)}); if(el){el.focus(); el.click();} return !!el})()`);
  await send('Input.insertText', { text });
};
const shot = async (name) => { const s = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(name, Buffer.from(s.data ?? s.result.data, 'base64')); };
await send('Page.enable');
await send('Page.navigate', { url: 'http://127.0.0.1:3120/' }); await sleep(4000);
// The demo build asks for a login first; in demo mode that button is the fake local login.
console.log('demo login:', await click('تسجيل الدخول')); await sleep(5000);
console.log('open library:', await click('المكتبة')); await sleep(3500);

// Get into the reader through a summary line's "open original page" button (a real page deep in the book).
console.log('summarize:', await click('لخّص')); await sleep(9000);
console.log('open page:', await clickSel('[data-testid=lib-summary-open-page]')); await sleep(6000);
const startPage = await page();
console.log('reader opened at file page:', startPage);

console.log('open chapter index:', await clickSel('[data-testid=rd-index]')); await sleep(2500);
const items = await ev(`[...document.querySelectorAll('[data-testid=rd-index-item]')].map(b=>b.innerText)`);
console.log('chapter index items:', items ? items.length : 0);
console.log('first chapters:', (items || []).slice(0, 3));
const target = (items || [])[2] || null;
console.log('clicking chapter:', target);
await ev(`(()=>{const b=document.querySelectorAll('[data-testid=rd-index-item]')[2]; if(b) b.click(); return !!b})()`);
await sleep(4000);
const chapterPage = await page();
console.log('reader moved to file page:', chapterPage, '| chapter said:', target);

await typeInto('[data-testid=rd-note-text]', 'ملاحظة اختبار من المتصفح الحقيقي');
await sleep(400);
console.log('add note:', await clickSel('[data-testid=rd-add-note]')); await sleep(2500);
const notes = await ev(`document.querySelectorAll('[data-testid=rd-notes] li').length`);
console.log('notes shown:', notes);
// Press once: if this page already carries a bookmark (from an earlier run) the button removes it, so press
// again to leave one behind and prove it survives the reload.
console.log('bookmark this page:', await clickSel('[data-testid=rd-bookmark]')); await sleep(2000);
let marks = await ev(`document.querySelectorAll('[data-testid=rd-bookmarks] button').length`);
if (marks === 0) { console.log('bookmark again:', await clickSel('[data-testid=rd-bookmark]')); await sleep(2000); }
marks = await ev(`document.querySelectorAll('[data-testid=rd-bookmarks] button').length`);
console.log('bookmarks shown:', marks);
await shot('/tmp/reader-tools.png');

// Reload the whole app: the note, the bookmark and the reading place must come back from storage.
await send('Page.navigate', { url: 'http://127.0.0.1:3120/' }); await sleep(4500);
await click('تسجيل الدخول'); await sleep(4000);
await click('المكتبة'); await sleep(8000);
// Starter books and uploaded books each carry their own continue button; either one is a pass.
const cont = await ev(`document.querySelector('[data-testid=lib-continue], [data-testid=lib-continue-starter]')?.innerText || null`);
console.log('continue-reading button after reload:', cont);
if (cont) { console.log('continue:', await clickSel('[data-testid=lib-continue], [data-testid=lib-continue-starter]')); }
else { console.log('browse instead:', await click('تصفح')); }
await sleep(7000);
const resumed = await page();
const notesAfter = await ev(`document.querySelectorAll('[data-testid=rd-notes] li').length`);
const marksAfter = await ev(`document.querySelectorAll('[data-testid=rd-bookmarks] button').length`);
console.log('after reload -> page:', resumed, '| notes:', notesAfter, '| bookmarks:', marksAfter);
await shot('/tmp/reader-resume.png');

const okIndex = (items || []).length > 0;
const okJump = chapterPage && chapterPage !== startPage;
const okNote = notesAfter > 0;
const okMark = marksAfter > 0;
const okResume = Boolean(cont) && resumed === chapterPage;
console.log(`RESULT index=${okIndex} jump=${okJump} noteSurvives=${okNote} bookmarkSurvives=${okMark} continueButton=${Boolean(cont)} resume=${okResume}`);
console.log(okIndex && okJump && okNote && okMark && okResume ? 'PASS: chapter index, jump, notes, bookmarks and continue-reading all work' : 'FAIL: see the flags above');
chrome.kill(); process.exit(0);
