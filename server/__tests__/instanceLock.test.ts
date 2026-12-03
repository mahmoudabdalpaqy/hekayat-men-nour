import net from 'node:net';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { acquireInstanceLock } from '../runtimeConfig.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-lock-'));
const d = (n: string) => fs.mkdtempSync(path.join(tmp, n));
const opt = { heartbeatMs: 3_600_000 };

describe('V6.3 instance lock refuses a second live instance', () => {
  it('creation is exclusive: a lock file already present from a live holder blocks, nothing is overwritten', () => {
    const dir = d('a-');
    const a = acquireInstanceLock(dir, { ...opt, now: () => 1000, host: 'h1', pid: 1 });
    assert.equal(a.acquired, true);
    const before = fs.readFileSync(path.join(dir, '.instance.lock'), 'utf8');
    const b = acquireInstanceLock(dir, { ...opt, now: () => 2000, host: 'h2', pid: 2 });
    assert.equal(b.acquired, false);
    assert.equal(b.holder?.host, 'h1');
    assert.equal(fs.readFileSync(path.join(dir, '.instance.lock'), 'utf8'), before, 'the holder file is untouched');
    b.release(); // a refused instance must not delete the holder's lock
    assert.equal(fs.existsSync(path.join(dir, '.instance.lock')), true);
    a.release();
    assert.equal(fs.existsSync(path.join(dir, '.instance.lock')), false);
  });
  it('same host, holder pid is dead: taken over at once; holder pid alive: refused', () => {
    const dir = d('b-');
    const host = os.hostname();
    const a = acquireInstanceLock(dir, { ...opt, now: () => 1000, host, pid: 111 });
    assert.equal(a.acquired, true);
    const alive = acquireInstanceLock(dir, { ...opt, now: () => 1500, host, pid: 222, isAlive: () => true });
    assert.equal(alive.acquired, false);
    const dead = acquireInstanceLock(dir, { ...opt, now: () => 1500, host, pid: 222, isAlive: () => false });
    assert.equal(dead.acquired, true, 'crashed instance: no 30 s wait');
    dead.release();
  });
  it('a pre-V6.3 lock file (no token) still blocks while fresh', () => {
    const dir = d('c-');
    fs.writeFileSync(path.join(dir, '.instance.lock'), JSON.stringify({ host: 'old', pid: 9, heartbeat: 5000 }));
    assert.equal(acquireInstanceLock(dir, { ...opt, now: () => 6000, host: 'h', pid: 1 }).acquired, false);
    assert.equal(acquireInstanceLock(dir, { ...opt, now: () => 90_000, host: 'h', pid: 1 }).acquired, true);
  });
  it('if another owner takes the lock, the heartbeat reports it (onLost) and the old owner stops writing', async () => {
    const dir = d('d-');
    let lost = 0;
    const a = acquireInstanceLock(dir, { now: () => 1000, host: 'h1', pid: 1, heartbeatMs: 20, onLost: () => { lost++; } });
    assert.equal(a.acquired, true);
    fs.writeFileSync(path.join(dir, '.instance.lock'), JSON.stringify({ host: 'h2', pid: 2, heartbeat: 1000, token: 'someone-else' }));
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(lost, 1, 'onLost fires exactly once');
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, '.instance.lock'), 'utf8')).token, 'someone-else', 'we did not overwrite the new owner');
    a.release();
    assert.equal(fs.existsSync(path.join(dir, '.instance.lock')), true, 'release by a non-owner removes nothing');
  });
  it('two real server processes on one DATA_DIR: the second one exits non-zero and says why, the first keeps serving', async () => {
    const dir = d('e-');
    const env = (port: number) => ({ PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', PORT: String(port), NODE_ENV: 'production', EMBEDDING_PROVIDER: 'none', IMAGE_APPROVAL_SECRET: 'x'.repeat(40), DATA_DIR: dir });
    const freePort = () => new Promise<number>((res) => { const srv = net.createServer(); srv.listen(0, '127.0.0.1', () => { const p = (srv.address() as net.AddressInfo).port; srv.close(() => res(p)); }); });
    const p1 = await freePort();
    const p2 = await freePort();
    // Detached so the whole npx -> tsx -> node tree can be killed; killing only npx leaves the server running.
    const killTree = (c: ReturnType<typeof spawn>) => { try { if (c.pid) process.kill(-c.pid, 'SIGKILL'); } catch { /* already gone */ } };
    const first = spawn('npx', ['tsx', 'server.ts'], { env: env(p1), stdio: 'ignore', detached: true });
    try {
      let up = false;
      for (let i = 0; i < 240 && !up; i++) {
        try { up = (await fetch(`http://127.0.0.1:${p1}/healthz`)).ok; } catch { await new Promise((r) => setTimeout(r, 250)); }
      }
      assert.ok(up, 'first instance came up');
      let err = '';
      const second = spawn('npx', ['tsx', 'server.ts'], { env: env(p2), stdio: ['ignore', 'ignore', 'pipe'], detached: true });
      second.stderr.on('data', (c) => { err += String(c); });
      const code: number | null = await new Promise((res) => { const t = setTimeout(() => { killTree(second); res(-1); }, 90_000); second.on('exit', (c) => { clearTimeout(t); res(c); }); });
      assert.equal(code, 1);
      assert.match(err, /Refusing to start/);
      assert.equal((await fetch(`http://127.0.0.1:${p1}/healthz`)).ok, true, 'first instance unaffected');
    } finally { killTree(first); }
  });
});
