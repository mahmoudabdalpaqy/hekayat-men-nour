import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import express from 'express';
import multer from 'multer';
import { partDiskStorage, sweepPartFiles } from '../partStorage.ts';

function makeServer(dir: string) {
  const up = multer({ storage: partDiskStorage({ destination: dir, filename: (_r, f, cb) => cb(null, 'up_' + f.originalname) }) });
  const app = express();
  app.post('/u', up.single('file'), (req, res) => res.json({ path: req.file!.path, name: req.file!.filename }));
  return http.createServer(app);
}

test('completed upload ends under its final name, no .part left', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'part-'));
  const srv = makeServer(dir);
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as { port: number }).port;
  const fd = new FormData();
  fd.append('file', new Blob([Buffer.alloc(200000, 7)]), 'a.pdf');
  const res = await fetch(`http://127.0.0.1:${port}/u`, { method: 'POST', body: fd });
  const j = (await res.json()) as { name: string };
  srv.closeAllConnections(); srv.close();
  assert.equal(j.name, 'up_a.pdf');
  assert.deepEqual(fs.readdirSync(dir), ['up_a.pdf']);
  assert.equal(fs.statSync(path.join(dir, 'up_a.pdf')).size, 200000);
});

test('SIGKILL mid-upload leaves only a .part file, and the sweep removes it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'part-'));
  const script = path.resolve('server/__tests__/_partserver_' + Date.now() + '.ts');
  fs.writeFileSync(script, `
import http from 'node:http'; import express from 'express'; import multer from 'multer';
import { partDiskStorage } from ${JSON.stringify(path.resolve('server/partStorage.ts'))};
const up = multer({ storage: partDiskStorage({ destination: ${JSON.stringify(dir)}, filename: (_r, f, cb) => cb(null, 'up_' + f.originalname) }) });
const app = express(); app.post('/u', up.single('file'), (_q, r) => r.end('ok'));
http.createServer(app).listen(0, '127.0.0.1', function () { console.log('PORT ' + (this.address() as any).port); });
`);
  const child = spawn(process.execPath, ['--import', 'tsx', script], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port: number = await new Promise((res) => child.stdout.on('data', (d) => { const m = /PORT (\d+)/.exec(String(d)); if (m) res(Number(m[1])); }));
  // raw half upload: declare 5 MB, send ~300 KB, then kill the server
  const boundary = 'XB';
  const head = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="b.pdf"\r\nContent-Type: application/pdf\r\n\r\n`;
  const total = 5_000_000;
  const sock = (await import('node:net')).connect(port, '127.0.0.1');
  sock.write(`POST /u HTTP/1.1\r\nHost: x\r\nContent-Type: multipart/form-data; boundary=${boundary}\r\nContent-Length: ${total}\r\n\r\n${head}`);
  sock.write(Buffer.alloc(300000, 1));
  await new Promise((r) => setTimeout(r, 700));
  child.kill('SIGKILL');
  await new Promise((r) => child.on('exit', r));
  sock.destroy();
  const left = fs.readdirSync(dir);
  assert.deepEqual(left, ['up_b.pdf.part'], 'only a .part file exists after the kill');
  assert.equal(sweepPartFiles(dir), 1);
  assert.deepEqual(fs.readdirSync(dir), []);
  fs.unlinkSync(script);
});
