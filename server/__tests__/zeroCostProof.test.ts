import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getGeminiClient, resetGeminiClientForTests } from '../gemini.ts';
import { resetCostPolicyUsage, zeroCostStatus } from '../costPolicy.ts';

// A LOCAL fake of the Gemini HTTP API. It counts every request that reaches it. Nothing here talks to Google and no real key is used.
async function fake(handler?: (n: number, url: string) => { status: number; body: unknown }) {
  const seen: string[] = [];
  const srv = http.createServer((req, res) => {
    seen.push(req.url ?? '');
    req.resume();
    const r = handler?.(seen.length, req.url ?? '') ?? { status: 200, body: { candidates: [{ content: { parts: [{ text: 'ok' }] } }] } };
    res.writeHead(r.status, { 'content-type': 'application/json' }); res.end(JSON.stringify(r.body));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  return { seen, url, close: () => new Promise((r) => { srv.closeAllConnections(); srv.close(r); }) };
}
const KEYS = ['GEMINI_API_KEY', 'ZERO_COST_LOCKED', 'ZERO_COST_ALLOW_EXTERNAL', 'ZERO_COST_GEMINI_MODELS', 'ZERO_COST_DAILY_CAP_GEMINI', 'ZERO_COST_STATE_DIR', 'GEMINI_TEST_BASE_URL', 'GEMINI_RETRY_BASE_MS'];
function setup(env: Record<string, string | undefined>) {
  for (const k of KEYS) delete process.env[k];
  process.env.GEMINI_API_KEY = 'FAKE-KEY-NOT-REAL';
  process.env.ZERO_COST_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-'));
  process.env.GEMINI_RETRY_BASE_MS = '1';
  for (const [k, v] of Object.entries(env)) if (v !== undefined) process.env[k] = v;
  resetCostPolicyUsage(); resetGeminiClientForTests();
}
const call = async (model: string) => getGeminiClient().models.generateContent({ model, contents: 'hi' });
const FB = 'gemini-3.5-flash,gemini-3.1-flash-lite'; // the default fallback models, listed as allowed so we can prove they are NOT tried on a quota stop

test('PROOF 1: locked (the default) with a key present: ZERO requests reach the provider', async () => {
  const f = await fake();
  setup({ GEMINI_TEST_BASE_URL: f.url, ZERO_COST_GEMINI_MODELS: `m1,${FB}` });
  for (let i = 0; i < 5; i++) await assert.rejects(async () => call('m1'), /قفل الصفر تكلفة/);
  assert.equal(f.seen.length, 0); await f.close();
});

test('PROOF 2: unlocked in a test, but a model the owner did not list is refused before any request (a paid-only model cannot be used by accident)', async () => {
  const f = await fake();
  setup({ GEMINI_TEST_BASE_URL: f.url, ZERO_COST_ALLOW_EXTERNAL: 'gemini', ZERO_COST_GEMINI_MODELS: 'm1' });
  await assert.rejects(() => call('some-paid-only-model'), /غير مدرج في ZERO_COST_GEMINI_MODELS/);
  assert.equal(f.seen.length, 0); await f.close();
});

test('PROOF 3: the daily cap counts REAL requests; after it, nothing reaches the provider, and a restart does not reset it', async () => {
  const f = await fake();
  setup({ GEMINI_TEST_BASE_URL: f.url, ZERO_COST_ALLOW_EXTERNAL: 'gemini', ZERO_COST_GEMINI_MODELS: 'm1', ZERO_COST_DAILY_CAP_GEMINI: '3' });
  for (let i = 0; i < 3; i++) await call('m1');
  assert.equal(f.seen.length, 3);
  for (let i = 0; i < 4; i++) await assert.rejects(() => call('m1'), /الحد اليومي/);
  assert.equal(f.seen.length, 3, 'requests after the cap: 0');
  // simulated restart: memory wiped, state read back from the file
  resetCostPolicyUsage(); resetGeminiClientForTests();
  await assert.rejects(() => call('m1'), /الحد اليومي/);
  assert.equal(f.seen.length, 3, 'still 3 after restart');
  assert.equal(zeroCostStatus().providers.find((p) => p.id === 'gemini')!.callsToday, 3);
  await f.close();
});

test('PROOF 4: Google answers 429 RESOURCE_EXHAUSTED: that is the LAST request. No retry, no fallback model, no other provider; later calls send nothing, also after a restart; the message is Arabic and says local features still work', async () => {
  const f = await fake((n) => (n >= 2 ? { status: 429, body: { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'quota exceeded' } } } : { status: 200, body: { candidates: [{ content: { parts: [{ text: 'ok' }] } }] } }));
  setup({ GEMINI_TEST_BASE_URL: f.url, ZERO_COST_ALLOW_EXTERNAL: 'gemini', ZERO_COST_GEMINI_MODELS: `m1,${FB}`, ZERO_COST_DAILY_CAP_GEMINI: '100' });
  await call('m1'); // request 1: ok
  await assert.rejects(() => call('m1'), /نفدت الحصة المجانية/); // request 2: 429
  assert.equal(f.seen.length, 2, 'exactly 2 requests: the 429 was not retried and no fallback model was tried');
  for (let i = 0; i < 5; i++) await assert.rejects(() => call('m1'), /نفدت الحصة المجانية/);
  assert.equal(f.seen.length, 2, 'after the stop: 0 requests');
  resetCostPolicyUsage(); resetGeminiClientForTests();
  await assert.rejects(() => call('m1'), /الميزات المحلية/);
  assert.equal(f.seen.length, 2, 'still 2 after restart');
  assert.deepEqual(zeroCostStatus().providers.find((p) => p.id === 'gemini')!.blockedBy, 'QUOTA_EXHAUSTED');
  await f.close();
});

test('PROOF 5: the next UTC day lifts the stop (the breaker is a day, not forever)', async () => {
  const f = await fake((n) => (n === 1 ? { status: 429, body: { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'x' } } } : { status: 200, body: { candidates: [{ content: { parts: [{ text: 'ok' }] } }] } }));
  setup({ GEMINI_TEST_BASE_URL: f.url, ZERO_COST_ALLOW_EXTERNAL: 'gemini', ZERO_COST_GEMINI_MODELS: 'm1' });
  await assert.rejects(() => call('m1'), /نفدت الحصة/);
  const { checkExternal } = await import('../costPolicy.ts');
  const tomorrow = () => Date.now() + 26 * 3600 * 1000;
  assert.equal(checkExternal('gemini', { now: tomorrow }).ok, true);
  await f.close();
});

test('PROOF 6: the test base URL is ignored unless it is loopback, so a key cannot be pointed at another host through it', async () => {
  setup({ GEMINI_TEST_BASE_URL: 'https://evil.example.test', ZERO_COST_ALLOW_EXTERNAL: 'gemini', ZERO_COST_GEMINI_MODELS: 'm1' });
  const c = getGeminiClient() as unknown as { apiClient?: { clientOptions?: { httpOptions?: { baseUrl?: string } } } };
  const base = JSON.stringify(c);
  assert.ok(!base.includes('evil.example.test'));
});
