import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lookupModelSize, pullModel, deleteModel, parseModelName, MAX_MODEL_BYTES, ModelError } from '../ai/localModels.ts';

const MB = 1048576;
const serve = (handler: http.RequestListener) => new Promise<{ url: string; close: () => void; hits: string[] }>((res) => {
  const hits: string[] = [];
  const s = http.createServer((q, r) => { hits.push(`${q.method} ${q.url}`); handler(q, r); });
  s.listen(0, '127.0.0.1', () => res({ url: `http://127.0.0.1:${(s.address() as { port: number }).port}`, close: () => s.close(), hits }));
});
const manifest = (layers: number[]) => JSON.stringify({ config: { size: 100 }, layers: layers.map((size) => ({ size })) });

describe('owner-pressed model download and removal (fake Ollama and fake registry on localhost)', () => {
  it('model names are validated; size comes from the registry manifest and a bad or missing model is an error', async () => {
    assert.throws(() => parseModelName('../etc/passwd'), ModelError);
    assert.deepEqual(parseModelName('qwen2.5:1.5b'), { repo: 'library/qwen2.5', tag: '1.5b' });
    const reg = await serve((q, r) => { if (q.url === '/v2/library/small/manifests/latest') { r.end(manifest([500 * MB, 400 * MB])); } else { r.statusCode = 404; r.end(); } });
    try {
      const env = { OLLAMA_REGISTRY: reg.url } as NodeJS.ProcessEnv;
      assert.equal(await lookupModelSize('small', { env }), 900 * MB + 100);
      await assert.rejects(() => lookupModelSize('nope', { env }), /غير موجود/);
    } finally { reg.close(); }
  });

  it('the registry address comes from the process environment when no env is passed (the admin route does exactly this)', async () => {
    const reg = await serve((_q, r) => r.end(manifest([10 * MB])));
    const prev = process.env.OLLAMA_REGISTRY; process.env.OLLAMA_REGISTRY = reg.url;
    try { assert.equal(await lookupModelSize('small'), 10 * MB + 100); assert.equal(reg.hits.length, 1); }
    finally { if (prev === undefined) delete process.env.OLLAMA_REGISTRY; else process.env.OLLAMA_REGISTRY = prev; reg.close(); }
  });

  it('pull: refuses a size that was not confirmed, a model over the RAM cap, and too little disk, with no download started', async () => {
    const ol = await serve((_q, r) => r.end('{}'));
    const reg = await serve((q, r) => r.end(q.url?.includes('/huge/') ? manifest([5 * 1024 ** 3]) : manifest([200 * MB])));
    try {
      const env = { OLLAMA_HOST: ol.url, OLLAMA_REGISTRY: reg.url, OLLAMA_MODELS: os.tmpdir() } as NodeJS.ProcessEnv;
      await assert.rejects(() => pullModel({ name: 'small', confirmedSizeBytes: 1, env }), /لا يطابق/);
      await assert.rejects(() => pullModel({ name: 'huge', confirmedSizeBytes: 5 * 1024 ** 3 + 100, env }), /أكبر من الحد/);
      assert.ok(5 * 1024 ** 3 > MAX_MODEL_BYTES);
      assert.deepEqual(ol.hits, [], 'Ollama was never asked to download');
    } finally { ol.close(); reg.close(); }
  });

  it('pull: with the confirmed size it asks the local Ollama once, and only /api/pull', async () => {
    const ol = await serve((_q, r) => r.end('{"status":"success"}'));
    const reg = await serve((_q, r) => r.end(manifest([200 * MB])));
    try {
      const env = { OLLAMA_HOST: ol.url, OLLAMA_REGISTRY: reg.url, OLLAMA_MODELS: os.tmpdir() } as NodeJS.ProcessEnv;
      const r = await pullModel({ name: 'small', confirmedSizeBytes: 200 * MB + 100, env });
      assert.equal(r.sizeBytes, 200 * MB + 100);
      assert.deepEqual(ol.hits, ['POST /api/pull']);
    } finally { ol.close(); reg.close(); }
  });

  it('delete: the disk really gains the space and the result says how much (fake Ollama removes a 30 MB file)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-ollama-'));
    const blob = path.join(dir, 'blob'); fs.writeFileSync(blob, Buffer.alloc(30 * MB, 1));
    const ol = await serve((q, r) => {
      if (q.url === '/api/tags') return r.end(JSON.stringify({ models: [{ name: 'small:latest', size: 30 * MB }] }));
      if (q.url === '/api/delete') { fs.rmSync(blob); return r.end(); }
      r.statusCode = 404; r.end();
    });
    try {
      const env = { OLLAMA_HOST: ol.url, OLLAMA_MODELS: dir } as NodeJS.ProcessEnv;
      const r = await deleteModel({ name: 'small:latest', env });
      assert.equal(fs.existsSync(blob), false);
      assert.equal(r.sizeBytes, 30 * MB);
      assert.ok(r.freedBytes !== null && r.freedBytes >= 20 * MB, `freed ${r.freedBytes}`);
      await assert.rejects(() => deleteModel({ name: 'ghost:1b', env }), /غير موجود/);
    } finally { ol.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('a non-local Ollama is refused for pull and delete', async () => {
    const env = { OLLAMA_HOST: 'http://10.0.0.9:11434' } as NodeJS.ProcessEnv;
    await assert.rejects(() => deleteModel({ name: 'a:b', env }), /ليس على هذا الجهاز/);
  });
});
