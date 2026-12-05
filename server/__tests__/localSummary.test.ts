import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { applyOrder, localSummaryEnabled, parseOrder, reorderWithLocalModel } from '../localSummary.ts';

const serve = (answer: (body: string) => string) =>
  new Promise<{ url: string; close: () => void; hits: string[]; bodies: string[] }>((res) => {
    const hits: string[] = [];
    const bodies: string[] = [];
    const s = http.createServer((q, r) => {
      hits.push(`${q.method} ${q.url}`);
      let raw = '';
      q.on('data', (c) => { raw += c; });
      q.on('end', () => {
        r.setHeader('content-type', 'application/json');
        if (q.url === '/api/tags') {
          r.end(JSON.stringify({ models: [{ name: 'small:1b', size: 700 * 1048576 }] }));
          return;
        }
        bodies.push(raw);
        r.end(JSON.stringify({ response: answer(raw) }));
      });
    });
    s.listen(0, '127.0.0.1', () => res({ url: `http://127.0.0.1:${(s.address() as { port: number }).port}`, close: () => s.close(), hits, bodies }));
  });

const SENTENCES = ['الأولى عن الصبر', 'الثانية عن الهجرة', 'الثالثة عن بدر'];

describe('local summary pass keeps the book as the only source', () => {
  it('takes sentence numbers only, and drops anything out of range or repeated', () => {
    assert.deepEqual(parseOrder('3, 1, 2', 3), [2, 0, 1]);
    assert.deepEqual(parseOrder('2,2,9,0,-1,1', 3), [1, 0]);
    assert.deepEqual(parseOrder('الجملة الأولى هي الأهم', 3), []);
  });

  it('applies an order without inventing or duplicating a line', () => {
    const lines = SENTENCES.map((text, i) => ({ text, page: i + 1 }));
    assert.deepEqual(applyOrder(lines, [2, 0]).map((l) => l.page), [3, 1]);
    assert.deepEqual(applyOrder(lines, []).map((l) => l.page), [1, 2, 3]);
    assert.deepEqual(applyOrder(lines, [7]).map((l) => l.page), [1, 2, 3]);
  });

  it('is off unless asked for, and refuses an address that is not this machine', () => {
    assert.equal(localSummaryEnabled({} as NodeJS.ProcessEnv).enabled, false);
    assert.equal(localSummaryEnabled({ LOCAL_AI_SUMMARY: '1' } as NodeJS.ProcessEnv).enabled, true);
    const remote = localSummaryEnabled({ LOCAL_AI_SUMMARY: '1', OLLAMA_HOST: 'http://10.0.0.9:11434' } as NodeJS.ProcessEnv);
    assert.equal(remote.enabled, false);
    assert.match(remote.why ?? '', /ليس على هذا الجهاز/);
  });

  it('reorders through a real local server, and sends the numbered sentences with it', async () => {
    const s = await serve(() => '3, 1, 2');
    try {
      const out = await reorderWithLocalModel(SENTENCES, { env: { LOCAL_AI_SUMMARY: '1', OLLAMA_HOST: s.url } as NodeJS.ProcessEnv });
      assert.deepEqual(out?.order, [2, 0, 1]);
      assert.equal(out?.model, 'small:1b');
      assert.deepEqual(s.hits, ['GET /api/tags', 'POST /api/generate']);
      const sent = JSON.parse(s.bodies[0]) as { prompt: string; stream: boolean };
      assert.equal(sent.stream, false);
      assert.match(sent.prompt, /1\. الأولى عن الصبر/);
      assert.match(sent.prompt, /ممنوع تمامًا كتابة أي كلمة من عندك/);
    } finally { s.close(); }
  });

  it('falls back to the extractive order when the model writes prose instead of numbers', async () => {
    const s = await serve(() => 'أهم جملة هي التي تتحدث عن الصبر والهجرة معًا.');
    try {
      const out = await reorderWithLocalModel(SENTENCES, { env: { LOCAL_AI_SUMMARY: '1', OLLAMA_HOST: s.url } as NodeJS.ProcessEnv });
      assert.equal(out, null);
    } finally { s.close(); }
  });

  it('falls back when Ollama is not running at all', async () => {
    const out = await reorderWithLocalModel(SENTENCES, { env: { LOCAL_AI_SUMMARY: '1', OLLAMA_HOST: 'http://127.0.0.1:9' } as NodeJS.ProcessEnv, timeoutMs: 400 });
    assert.equal(out, null);
  });

  it('does nothing when the pass is switched off, and never calls out', async () => {
    const s = await serve(() => '1, 2, 3');
    try {
      const out = await reorderWithLocalModel(SENTENCES, { env: { OLLAMA_HOST: s.url } as NodeJS.ProcessEnv });
      assert.equal(out, null);
      assert.deepEqual(s.hits, []);
    } finally { s.close(); }
  });
});
