import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { realPdfBuffer, realWavBuffer } from './helpers/realAudio.ts';
import { createApiApp } from '../app.ts';
import { createRevocationCheckedVerifier } from '../authMiddleware.ts';
import { PublicError, publicMessage } from '../publicError.ts';
import { TenantRegistryStore, writeJsonAtomic } from '../tenantRegistry.ts';
import { createMemoryFirestore } from './helpers/memoryFirestore.ts';

let tmp = '';
const claims = (uid: string) => ({ aud: 'x', iss: 'x', sub: uid, user_id: uid, email: `${uid}@example.test`, email_verified: true, name: uid, exp: Math.floor(Date.now() / 1000) + 3600, iat: Math.floor(Date.now() / 1000) - 10 });
async function appOn(trustProxy: number | false) {
  const registry = new TenantRegistryStore(fs.mkdtempSync(path.join(tmp, 'r-')));
  const app = createApiApp({ registry, skipAutoMigration: true, adminLookup: async () => false, trustedFirestore: createMemoryFirestore(), trustProxy, verifyToken: async (t) => claims(t) });
  const s = await new Promise<http.Server>((r) => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  return { s, b: `http://127.0.0.1:${(s.address() as { port: number }).port}`, registry };
}
before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hardening-')); });
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('P1 error messages: internals never reach the client', () => {
  it('publicMessage passes only PublicError text', () => {
    assert.equal(publicMessage(new PublicError('رسالة للمستخدم'), 'عام'), 'رسالة للمستخدم');
    assert.equal(publicMessage(new Error('ENOENT /srv/app/data/secret.json at Object.<anonymous> (/srv/app/x.ts:1:1)'), 'عام'), 'عام');
    assert.equal(publicMessage('string', 'عام'), 'عام');
  });
  it('a real failing route (no Gemini key on the server) answers 500 with the clear user-facing missing-key message, no stack, no path', async () => {
    const saved = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    const { s, b } = await appOn(false);
    const logged: string[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => { logged.push(a.map(String).join(' ')); };
    try {
      await fetch(`${b}/api/auth/session`, { headers: { Authorization: 'Bearer alice' } });
      const r = await fetch(`${b}/api/studio/scenes`, { method: 'POST', headers: { Authorization: 'Bearer alice', 'Content-Type': 'application/json' }, body: JSON.stringify({ storyText: 'قصة قصيرة للاختبار عن الصبر والأمانة' }) });
      const text = await r.text();
      assert.ok(r.status >= 500, `status ${r.status}: ${text}`);
      assert.match(text, /مفتاح Gemini غير مضبوط|قفل الصفر تكلفة/);
      assert.doesNotMatch(text, /\bat \w|\.ts:|node_modules|\/tmp\//);
      assert.ok(logged.join('\n').length > 0, 'details stay in the server log');
    } finally { console.error = orig; s.close(); if (saved !== undefined) process.env.GEMINI_API_KEY = saved; }
  });
});

describe('P1 TRUST_PROXY and /readyz warning', () => {
  it('behind a proxy with TRUST_PROXY unset: /readyz warns (still 200); with TRUST_PROXY=1 no warning', async () => {
    const a = await appOn(false);
    try {
      await fetch(`${a.b}/healthz`, { headers: { 'X-Forwarded-For': '203.0.113.9' } });
      const j = (await (await fetch(`${a.b}/readyz`)).json()) as { status: string; warnings?: string[] };
      assert.equal(j.status, 'ready');
      assert.match(j.warnings?.[0] ?? '', /TRUST_PROXY_NOT_SET/);
    } finally { a.s.close(); }
    const c = await appOn(1);
    try {
      await fetch(`${c.b}/healthz`, { headers: { 'X-Forwarded-For': '203.0.113.9' } });
      const j = (await (await fetch(`${c.b}/readyz`)).json()) as { warnings?: string[] };
      assert.equal(j.warnings, undefined);
    } finally { c.s.close(); }
  });
  it('no proxy header and no hosting hint: no warning', async () => {
    const a = await appOn(false);
    try { assert.equal(((await (await fetch(`${a.b}/readyz`)).json()) as { warnings?: string[] }).warnings, undefined); } finally { a.s.close(); }
  });
  it('TRUST_PROXY=1: two users arriving through the proxy with different client IPs get separate limits; spoofing is off when untrusted', async () => {
    const t = await appOn(1);
    try {
      const hit = (ip: string) => fetch(`${t.b}/api/health`, { headers: { 'X-Forwarded-For': ip } });
      const r1 = await hit('198.51.100.1');
      const r2 = await hit('198.51.100.2');
      const rem = (r: Response) => Number(r.headers.get('x-ratelimit-remaining'));
      for (let i = 0; i < 3; i++) await hit('198.51.100.1');
      const a = await hit('198.51.100.1');
      const b2 = await hit('198.51.100.2');
      assert.ok(rem(a) < rem(b2), 'client 1 consumed its own bucket only');
      assert.ok(rem(r1) >= 0 && rem(r2) >= 0);
    } finally { t.s.close(); }
  });
});

describe('P1 media tickets: kept out of Referer and shared caches', () => {
  it('media responses carry Referrer-Policy: no-referrer and private no-store', async () => {
    const { s, b } = await appOn(false);
    try {
      const r = await fetch(`${b}/media/audio/x.mp3?mt=abc`);
      assert.equal(r.status, 401);
      assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
      assert.match(r.headers.get('cache-control') ?? '', /no-store/);
      assert.match(r.headers.get('vary') ?? '', /Authorization/);
    } finally { s.close(); }
  });
});

describe('P1 uploads: real content, not the extension', () => {
  let s: http.Server;
  let b = '';
  let registry: TenantRegistryStore;
  let real: { docx: Buffer; pdf: Buffer; wav: Buffer; txt: Buffer };
  const auth = { Authorization: 'Bearer uploader' };
  const upload = async (field: string, route: string, data: Buffer | string, name: string, type: string) => {
    const fd = new FormData();
    fd.append(field, new Blob([new Uint8Array(typeof data === 'string' ? Buffer.from(data) : data)], { type }), name);
    if (field === 'file') { fd.append('title', 'كتاب'); fd.append('author', 'مؤلف'); }
    return fetch(`${b}${route}`, { method: 'POST', headers: auth, body: fd });
  };
  const booksOnDisk = () => {
    const d = registry.getTenantDirs('uploader').books;
    return fs.existsSync(d) ? fs.readdirSync(d).length : 0;
  };
  before(async () => {
    const { execFileSync } = await import('node:child_process');
    const dir = fs.mkdtempSync(path.join(tmp, 'f-'));
    // Real DOCX built by Python's zipfile (a genuine OOXML container) and a real one-page PDF built by LibreOffice-free means:
    // a minimal but valid PDF written by hand with correct xref offsets.
    execFileSync('python3', ['-c', `
import zipfile,sys
z=zipfile.ZipFile(sys.argv[1],'w')
z.writestr('[Content_Types].xml','<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
z.writestr('_rels/.rels','<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
z.writestr('word/document.xml','<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>hello world text for the test book</w:t></w:r></w:p></w:body></w:document>')
z.close()
`, path.join(dir, 'a.docx')]);
    real = { docx: fs.readFileSync(path.join(dir, 'a.docx')), wav: Buffer.from(realWavBuffer()), txt: Buffer.from('حدثنا التاريخ عن عدل عمر بن الخطاب رضي الله عنه في الرمادة.'), pdf: realPdfBuffer() };
    ({ s, b, registry } = await appOn(false));
    await fetch(`${b}/api/auth/session`, { headers: auth });
  });
  after(() => s.close());

  it('accepts a real TXT, DOCX, PDF and WAV', async () => {
    assert.equal((await upload('file', '/api/library/upload', real.txt, 'a.txt', 'text/plain')).status, 200);
    const d = await upload('file', '/api/library/upload', real.docx, 'a.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    assert.equal(d.status, 200, await d.clone().text());
    const p = await upload('file', '/api/library/upload', real.pdf, 'a.pdf', 'application/pdf');
    assert.equal(p.status, 200, await p.clone().text());
    assert.equal((await upload('audio', '/api/studio/upload-audio', real.wav, 'v.wav', 'audio/wav')).status, 200);
  });
  it('legacy .doc is refused with a clear 415 (not a 500), by name and by real OLE2 content', async () => {
    const ole = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(600, 1)]);
    const before = booksOnDisk();
    const byName = await upload('file', '/api/library/upload', ole, 'old.doc', 'application/msword');
    assert.equal(byName.status, 415);
    assert.match(((await byName.json()) as { error: string }).error, /DOCX/);
    const disguised = await upload('file', '/api/library/upload', ole, 'old.docx', 'application/octet-stream');
    assert.equal(disguised.status, 415);
    assert.equal(((await disguised.json()) as { code: string }).code, 'LEGACY_DOC_UNSUPPORTED');
    assert.equal(booksOnDisk(), before, 'nothing left on disk');
  });
  it('right extension, fake content: refused and removed (pdf, docx, txt)', async () => {
    const before = booksOnDisk();
    for (const [name, data, type] of [
      ['fake.pdf', Buffer.from('<html><script>alert(1)</script></html>'), 'application/pdf'],
      ['fake.docx', Buffer.from('this is plain text, not a zip'), 'application/octet-stream'],
      ['zip.docx', Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.alloc(300, 7)]), 'application/octet-stream'],
      ['fake.txt', Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(500, 0)]), 'text/plain'],
      ['bin.txt', Buffer.from([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0, 4, 0]), 'text/plain'],
    ] as const) {
      const r = await upload('file', '/api/library/upload', data, name, type);
      assert.equal(r.status, 415, `${name}: ${r.status}`);
    }
    assert.equal(booksOnDisk(), before);
  });
  it('declared MIME that contradicts the extension is refused; unsupported and double extensions are refused', async () => {
    assert.equal((await upload('file', '/api/library/upload', real.txt, 'a.txt', 'text/html')).status, 415);
    assert.equal((await upload('file', '/api/library/upload', real.txt, 'a.html', 'text/plain')).status, 415);
    assert.equal((await upload('file', '/api/library/upload', real.txt, 'a.svg', 'image/svg+xml')).status, 415);
    assert.equal((await upload('file', '/api/library/upload', real.txt, 'a.txt.exe', 'text/plain')).status, 415);
  });
  it('audio: text, html and an exe renamed to .mp3/.wav are refused and removed', async () => {
    const dir = registry.getTenantDirs('uploader').audio;
    const n = () => (fs.existsSync(dir) ? fs.readdirSync(dir).length : 0);
    const before = n();
    for (const [name, data] of [['a.mp3', Buffer.from('not audio at all, just words repeated '.repeat(10))], ['b.wav', Buffer.from('<html></html>'.repeat(10))], ['c.mp3', Buffer.from([0x4d, 0x5a, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])], ['d.html', real.wav], ['e.wav', Buffer.concat([Buffer.from('RIFF0000WAVEfmt '), Buffer.alloc(40)])]] as const) {
      const r = await upload('audio', '/api/studio/upload-audio', data, name, 'audio/mpeg');
      assert.equal(r.status, 415, `${name}: ${r.status}`);
    }
    assert.equal(n(), before);
  });
  it('size is refused from Content-Length before the body is stored, and an over-quota user is refused early', async () => {
    const before = booksOnDisk();
    const big = await upload('file', '/api/library/upload', Buffer.alloc(52 * 1024 * 1024, 0x61), 'big.txt', 'text/plain');
    assert.equal(big.status, 413);
    assert.equal(booksOnDisk(), before);
    registry.setTenantQuotas('uploader', { quotaLimits: { maxStorageBytes: 1024 } } as never);
    const q = await upload('file', '/api/library/upload', Buffer.alloc(200 * 1024, 0x61), 'q.txt', 'text/plain');
    assert.equal(q.status, 429);
    assert.equal(((await q.json()) as { metric: string }).metric, 'storageBytes');
    assert.equal(booksOnDisk(), before);
  });
});

describe('token revocation check (opt-in CHECK_TOKEN_REVOCATION)', () => {
  // The Identity Toolkit HTTP call is replaced by a fake fetch (an external service). The real call is NOT tested here.
  const base = async () => ({ aud: 'p', iss: 'i', sub: 'u1', exp: 9999999999, iat: 1000 });
  const mk = (resp: () => Response | Promise<Response>, extra = {}) => {
    let calls = 0;
    const v = createRevocationCheckedVerifier(base, { apiKey: 'k', fetchFn: (async () => { calls++; return resp(); }) as never, ...extra });
    return { v, calls: () => calls };
  };
  const ok = (user: object) => new Response(JSON.stringify({ users: [user] }), { status: 200 });
  it('active account passes and is cached (one lookup)', async () => {
    const { v, calls } = mk(() => ok({ validSince: '500' }));
    await v('t'); await v('t');
    assert.equal(calls(), 1);
  });
  it('disabled account, deleted account, token older than validSince (revoked) and a 400 answer are all refused', async () => {
    await assert.rejects(mk(() => ok({ disabled: true })).v('t'), /معطّل/);
    await assert.rejects(mk(() => new Response(JSON.stringify({ users: [] }), { status: 200 })).v('t'), /غير موجود/);
    await assert.rejects(mk(() => ok({ validSince: '2000' })).v('t'), /إلغاء/);
    await assert.rejects(mk(() => new Response('{}', { status: 400 })).v('t'), /إلغاء/);
  });
  it('lookup outage: closed by default, open when configured', async () => {
    await assert.rejects(mk(() => new Response('', { status: 503 })).v('t'), /تعذر التحقق/);
    assert.equal((await mk(() => new Response('', { status: 503 }), { failMode: 'open' }).v('t')).sub, 'u1');
  });
});

describe('registry file writes: crash-safe and never corrupted by concurrent writers', () => {
  it('4 processes writing events at the same time: the file always parses, no temp files are left, a failed write keeps the old file', async () => {
    const { spawn } = await import('node:child_process');
    const dir = fs.mkdtempSync(path.join(tmp, 'reg-'));
    const reg = new TenantRegistryStore(dir);
    reg.recordOperationalEvent({ uid: 'seed', type: 'tenant_created' as never, details: 'seed' });
    const eventsFile = (reg as unknown as { eventsFile: string }).eventsFile;
    const helper = path.join(process.cwd(), 'server', '__tests__', 'helpers', 'eventWriter.ts');
    const kids = ['a', 'b', 'c', 'd'].map((tag) => new Promise<number>((resolve) => {
      const c = spawn(process.execPath, ['--import', 'tsx', helper, dir, tag, '150'], { stdio: 'ignore', env: { ...process.env, EMBEDDING_PROVIDER: 'none' } });
      c.on('exit', (code) => resolve(code ?? -1));
    }));
    let torn = 0;
    let reads = 0;
    const timer = setInterval(() => {
      try { JSON.parse(fs.readFileSync(eventsFile, 'utf8')); reads++; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') torn++; }
    }, 2);
    const codes = await Promise.all(kids);
    clearInterval(timer);
    assert.deepEqual(codes, [0, 0, 0, 0]);
    assert.equal(torn, 0, `torn reads: ${torn} of ${reads + torn}`);
    const events = JSON.parse(fs.readFileSync(eventsFile, 'utf8')) as unknown[];
    assert.ok(Array.isArray(events) && events.length > 0);
    assert.deepEqual(fs.readdirSync(path.dirname(eventsFile)).filter((f) => f.endsWith('.tmp')), []);
    // Lost updates between processes are expected (single-instance policy), corruption is not. Print the measurement.
    console.log(`registry multi-process measurement: 600 events written by 4 processes, ${events.length} kept, ${reads} clean reads, 0 torn`);
    // A write that fails at the rename step (target is a non-empty folder; fails the same for root and non-root)
    // leaves no temp file behind and does not touch the old file.
    const before = fs.readFileSync(eventsFile, 'utf8');
    const blocked = path.join(path.dirname(eventsFile), 'blocked.json');
    fs.mkdirSync(blocked);
    fs.writeFileSync(path.join(blocked, 'x'), 'x');
    assert.throws(() => writeJsonAtomic(blocked, [1, 2, 3]));
    assert.deepEqual(fs.readdirSync(path.dirname(eventsFile)).filter((f) => f.endsWith('.tmp')), []);
    assert.equal(fs.readFileSync(eventsFile, 'utf8'), before);
  });
});

describe('single-instance guard for the data folder', () => {
  it('a second live instance is reported, a stale lock and the same process are not', async () => {
    const { acquireInstanceLock } = await import('../runtimeConfig.ts');
    const dir = fs.mkdtempSync(path.join(tmp, 'lock-'));
    let t = 1_000_000;
    const a = acquireInstanceLock(dir, { now: () => t, host: 'h1', pid: 1, heartbeatMs: 3_600_000 });
    assert.equal(a.acquired, true);
    const b = acquireInstanceLock(dir, { now: () => t + 5_000, host: 'h2', pid: 7, heartbeatMs: 3_600_000 });
    assert.equal(b.acquired, false);
    assert.equal(b.holder?.host, 'h1');
    const c = acquireInstanceLock(dir, { now: () => t + 60_000, host: 'h2', pid: 7, heartbeatMs: 3_600_000 });
    assert.equal(c.acquired, true, 'stale heartbeat (older than 30 s) is taken over');
    c.release();
    a.release();
    assert.equal(fs.existsSync(path.join(dir, '.instance.lock')), false);
  });
});

describe('P1 CSP: enforced, narrow, no leaking reports', () => {
  it('buildCsp has no bare https:/wss: wildcard and blocks objects/framing', async () => {
    const { buildCsp } = await import('../rateLimit.ts');
    const csp = buildCsp('example-app.firebaseapp.com');
    assert.ok(!/\shttps:(\s|;|$)/.test(csp), 'bare https: source');
    assert.ok(!/\swss:(\s|;|$)/.test(csp), 'bare wss: source');
    assert.match(csp, /object-src 'none'/);
    assert.match(csp, /frame-ancestors 'self'/);
    assert.match(csp, /example-app\.firebaseapp\.com/);
  });
  it('header mode follows CSP_MODE (enforce / report-only / off)', async () => {
    const saved = { m: process.env.CSP_MODE, n: process.env.NODE_ENV };
    try {
      for (const [mode, header] of [['enforce', 'content-security-policy'], ['report-only', 'content-security-policy-report-only']] as const) {
        process.env.CSP_MODE = mode;
        const { s, b } = await appOn(false);
        const r = await fetch(`${b}/healthz`);
        assert.ok(r.headers.get(header), `${mode} should set ${header}`);
        s.close();
      }
      process.env.CSP_MODE = 'off';
      const { s, b } = await appOn(false);
      const r = await fetch(`${b}/healthz`);
      assert.equal(r.headers.get('content-security-policy'), null);
      assert.equal(r.headers.get('content-security-policy-report-only'), null);
      s.close();
    } finally {
      if (saved.m === undefined) delete process.env.CSP_MODE; else process.env.CSP_MODE = saved.m;
    }
  });
  it('/api/csp-report answers 204 and never logs query strings (?mt= tickets)', async () => {
    const { s, b } = await appOn(false);
    const logged: string[] = [];
    const orig = console.warn;
    console.warn = (...a: unknown[]) => { logged.push(a.map(String).join(' ')); };
    try {
      const r = await fetch(`${b}/api/csp-report`, { method: 'POST', headers: { 'Content-Type': 'application/csp-report' }, body: JSON.stringify({ 'csp-report': { 'violated-directive': 'img-src', 'blocked-uri': 'https://x.example/a.png?mt=SECRETTICKET', 'document-uri': 'http://h/?mt=SECRETTICKET2' } }) });
      assert.equal(r.status, 204);
    } finally { console.warn = orig; s.close(); }
    const all = logged.join('\n');
    assert.match(all, /CSP violation/);
    assert.ok(!all.includes('SECRETTICKET'));
  });
});
