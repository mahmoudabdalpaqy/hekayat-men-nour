import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { detectOllama, modelFit, recommendTier, resolveOllamaUrl, concurrencyLimit } from '../ai/localAi.ts';

const serve = (handler: http.RequestListener) => new Promise<{ url: string; close: () => void; hits: string[] }>((res) => {
  const hits: string[] = [];
  const s = http.createServer((q, r) => { hits.push(`${q.method} ${q.url}`); handler(q, r); });
  s.listen(0, '127.0.0.1', () => res({ url: `http://127.0.0.1:${(s.address() as { port: number }).port}`, close: () => s.close(), hits }));
});

describe('local AI discovery (read-only)', () => {
  it('reads models from a real HTTP server standing in for Ollama, sends only GET /api/tags', async () => {
    const s = await serve((_q, r) => { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ models: [{ name: 'small:1b', size: 700 * 1048576 }, { name: 'big:70b', size: 40 * 1024 ** 3 }, { size: 5 }] })); });
    try {
      const rep = await detectOllama({ env: { OLLAMA_HOST: s.url } as NodeJS.ProcessEnv, totalMemoryMB: 8192 });
      assert.equal(rep.available, true);
      assert.deepEqual(rep.models.map((m) => [m.name, m.fit]), [['small:1b', 'fits'], ['big:70b', 'too-large']]);
      assert.deepEqual(s.hits, ['GET /api/tags']);
    } finally { s.close(); }
  });
  it('nothing listening: reports not available, not an exception', async () => {
    const rep = await detectOllama({ env: { OLLAMA_HOST: 'http://127.0.0.1:1' } as NodeJS.ProcessEnv, totalMemoryMB: 8192 });
    assert.equal(rep.available, false); assert.ok(rep.error);
  });
  it('a non-200 answer and a hang are both reported', async () => {
    const bad = await serve((_q, r) => { r.statusCode = 500; r.end(); });
    const hang = await serve(() => { /* never answers */ });
    try {
      assert.match((await detectOllama({ env: { OLLAMA_HOST: bad.url } as NodeJS.ProcessEnv, totalMemoryMB: 8192 })).error ?? '', /500/);
      const h = await detectOllama({ env: { OLLAMA_HOST: hang.url } as NodeJS.ProcessEnv, totalMemoryMB: 8192, timeoutMs: 200 });
      assert.equal(h.available, false);
    } finally { bad.close(); hang.close(); }
  });
  it('a non-local Ollama address is refused without any request, unless the owner opts in', async () => {
    let called = false;
    const spy = (async () => { called = true; return new Response('{}'); }) as unknown as typeof fetch;
    const rep = await detectOllama({ env: { OLLAMA_HOST: 'http://192.168.1.50:11434' } as NodeJS.ProcessEnv, totalMemoryMB: 8192, fetchImpl: spy });
    assert.equal(rep.refusedRemote, true); assert.equal(called, false);
    assert.equal(resolveOllamaUrl({ OLLAMA_HOST: '192.168.1.50:11434', OLLAMA_ALLOW_REMOTE: '1' } as NodeJS.ProcessEnv).allowed, true);
    assert.equal(resolveOllamaUrl({} as NodeJS.ProcessEnv).allowed, true);
  });
  it('tier, fit and concurrency follow RAM (estimates, stated as such)', () => {
    assert.equal(recommendTier(2048).tier, 0); assert.equal(recommendTier(8192).tier, 1); assert.equal(recommendTier(32768).tier, 2);
    assert.equal(modelFit(2 * 1024 ** 3, 8192), 'fits'); assert.equal(modelFit(4.5 * 1024 ** 3, 8192), 'tight'); assert.equal(modelFit(7 * 1024 ** 3, 8192), 'too-large');
    assert.equal(concurrencyLimit(2048, 8), 1); assert.equal(concurrencyLimit(8192, 4), 2); assert.equal(concurrencyLimit(8192, 2), 1);
  });
});
