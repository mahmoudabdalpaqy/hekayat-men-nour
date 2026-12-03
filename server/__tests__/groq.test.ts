import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGroqMessages, callGroq, isGroqCompatible } from '../groq.ts';

test('groq: only plain-text requests are routed, schema is passed as instruction', () => {
  assert.equal(isGroqCompatible({ contents: 'نص' }), true);
  assert.equal(isGroqCompatible({ contents: { parts: [{ text: 'a' }] } }), true);
  assert.equal(isGroqCompatible({ contents: { parts: [{ inlineData: { data: 'x', mimeType: 'application/pdf' } }, { text: 'a' }] } }), false);
  assert.equal(isGroqCompatible({ contents: 'x', config: { responseModalities: ['AUDIO'] } }), false);
  const msgs = buildGroqMessages({
    contents: 'لخّص',
    config: { systemInstruction: 'التزم بالمصادر', responseMimeType: 'application/json', responseSchema: { type: 'OBJECT' } },
  });
  assert.equal(msgs[0].role, 'system');
  assert.match(msgs[1].content, /JSON/);
});

test('groq: callGroq sends bearer key, falls to second model, returns Gemini-shaped result', async () => {
  process.env.GROQ_API_KEY = 'test-key'; process.env.ZERO_COST_ALLOW_EXTERNAL = 'groq';
  const seen: string[] = [];
  const fake = (async (_u: string, init: any) => {
    const body = JSON.parse(init.body);
    seen.push(body.model);
    assert.equal(init.headers.Authorization, 'Bearer test-key');
    if (seen.length === 1) return new Response('rate limited', { status: 429 });
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }], usage: { total_tokens: 42 } }), { status: 200 });
  }) as unknown as typeof fetch;
  const r = await callGroq({ contents: 'x', config: { responseMimeType: 'application/json' } }, fake);
  assert.equal(r.text, '{"ok":true}');
  assert.equal(r.usageMetadata.totalTokenCount, 42);
  assert.equal(seen.length, 2);
  delete process.env.GROQ_API_KEY; delete process.env.ZERO_COST_ALLOW_EXTERNAL;
});
