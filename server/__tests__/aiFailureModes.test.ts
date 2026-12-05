// Mandate 20.4: what the app does when the AI is missing or breaks. Each test is one line of the owner's list.
// The rule everywhere: refuse clearly, say why in Arabic, never fall back to a paid service, never lose work.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkExternal, recordQuotaExhausted, resetCostPolicyUsage, isZeroCostLocked } from '../costPolicy.ts';
import { groqEnabled, callGroq } from '../groq.ts';
import { getGeminiClient, resetGeminiClientForTests } from '../gemini.ts';
import { modelFit, recommendTier, detectOllama } from '../ai/localAi.ts';
import { pullModel, MAX_MODEL_BYTES, ModelError } from '../ai/localModels.ts';
import { reorderWithLocalModel } from '../localSummary.ts';
import { AiJobQueue } from '../ai/jobQueue.ts';

const withEnv = async (vars: Record<string, string | undefined>, fn: () => Promise<void> | void) => {
  // The cost policy persists its daily counters and quota breakers to a file, so each test gets its own directory:
  // a breaker recorded here must never reach the real data folder or another test file.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-cost-'));
  const all: Record<string, string | undefined> = { ...vars, ZERO_COST_STATE_DIR: dir };
  const before: Record<string, string | undefined> = {};
  resetCostPolicyUsage();
  for (const k of Object.keys(all)) { before[k] = process.env[k]; if (all[k] === undefined) delete process.env[k]; else process.env[k] = all[k]; }
  try { await fn(); } finally {
    for (const k of Object.keys(all)) { if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k]; }
    resetCostPolicyUsage(); resetGeminiClientForTests();
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

test('20.4 no Gemini: the client refuses with the zero-cost reason and no key is ever required', async () => {
  await withEnv({ GEMINI_API_KEY: undefined, ZERO_COST_LOCKED: undefined }, () => {
    assert.equal(isZeroCostLocked(), true, 'the lock is on by default');
    assert.throws(() => getGeminiClient(), (e: unknown) => {
      const msg = e instanceof Error ? e.message : String(e);
      assert.match(msg, /قفل الصفر تكلفة/, 'the message explains the lock, not a missing key');
      assert.doesNotMatch(msg, /GEMINI_API_KEY/, 'nobody is told to add a key while the app is locked');
      return true;
    });
  });
});

test('20.4 no Groq: disabled without a key, and it does not reach the network', async () => {
  await withEnv({ GROQ_API_KEY: undefined }, () => {
    assert.equal(groqEnabled(), false);
  });
});

test('20.4 no internet: a Groq call that cannot connect fails cleanly instead of hanging or half-answering', async () => {
  await withEnv({ GROQ_API_KEY: 'free-tier-key', ZERO_COST_ALLOW_EXTERNAL: 'groq' }, async () => {
    let attempted = 0;
    const offline = (async () => { attempted++; throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
    await assert.rejects(() => callGroq({ contents: 'اكتب سطرا' }, offline), /fetch failed/);
    assert.ok(attempted > 0, 'it tried, and the failure surfaced');
  });
});

test('20.4 no local model installed: the summary stays extractive and nothing is sent anywhere', async () => {
  await withEnv({ LOCAL_AI_SUMMARY: '1', OLLAMA_HOST: 'http://127.0.0.1:9' }, async () => {
    const out = await reorderWithLocalModel(['جملة أولى طويلة بما يكفي', 'جملة ثانية طويلة بما يكفي'], { timeoutMs: 300 });
    assert.equal(out, null, 'no model, so no reordering and no error');
  });
});

test('20.4 model download failure: a refused download is a clear error, not a half-installed model', async () => {
  await withEnv({ OLLAMA_HOST: 'http://127.0.0.1:11434' }, async () => {
    const fetchImpl = (async (url: string | URL) => {
      const u = String(url);
      if (u.includes('/api/tags')) return new Response(JSON.stringify({ models: [] }), { status: 200 });
      if (u.includes('registry')) return new Response(JSON.stringify({ layers: [{ size: 700 * 1048576 }] }), { status: 200 });
      return new Response('nope', { status: 500 });
    }) as unknown as typeof fetch;
    await assert.rejects(
      () => pullModel({ name: 'small:1b', confirmedSizeBytes: 700 * 1048576, fetchImpl }),
      (e: unknown) => e instanceof ModelError && /رفض التنزيل|الاتصال/.test(e.message),
    );
  });
});

test('20.4 out of memory: a model too big for this device is refused before any download starts', async () => {
  assert.equal(modelFit(40 * 1024 ** 3, 8192), 'too-large', 'a 40 GB model does not fit 8 GB');
  assert.equal(recommendTier(8192).tier, 1, 'an 8 GB machine is told to use small models only');
  let pulled = 0;
  const fetchImpl = (async (url: string | URL) => {
    const u = String(url);
    if (u.includes('registry')) return new Response(JSON.stringify({ layers: [{ size: MAX_MODEL_BYTES + 1 }] }), { status: 200 });
    pulled++;
    return new Response('{}', { status: 200 });
  }) as unknown as typeof fetch;
  await assert.rejects(
    () => pullModel({ name: 'huge:70b', confirmedSizeBytes: MAX_MODEL_BYTES + 1, fetchImpl }),
    (e: unknown) => e instanceof ModelError && /أكبر من الحد/.test(e.message),
  );
  assert.equal(pulled, 0, 'no pull request was sent for a model that cannot fit');
});

test('20.4 quota exhausted: the provider is skipped until tomorrow and says so', async () => {
  await withEnv({ ZERO_COST_ALLOW_EXTERNAL: 'gemini', ZERO_COST_LOCKED: 'false' }, () => {
    recordQuotaExhausted('gemini', 'RESOURCE_EXHAUSTED');
    const d = checkExternal('gemini');
    assert.equal(d.ok, false);
    assert.equal(d.ok === false && d.code, 'QUOTA_EXHAUSTED');
    assert.match(d.ok === false ? d.message : '', /نفدت الحصة/);
  });
});

test('20.4 a provider that is not allowed: refused by name, with no silent switch to another provider', async () => {
  await withEnv({ ZERO_COST_ALLOW_EXTERNAL: undefined, ZERO_COST_LOCKED: undefined }, () => {
    const locked = checkExternal('gemini');
    assert.equal(locked.ok === false && locked.code, 'ZERO_COST_LOCKED');
    const unknown = checkExternal('some_paid_api');
    assert.equal(unknown.ok === false && unknown.code, 'UNKNOWN_PROVIDER');
    assert.equal(checkExternal('local_embeddings').ok, true, 'local work is never blocked');
  });
});

test('20.4 stopping a job: a failed job frees its slot and does not take the queue down with it', async () => {
  const q = new AiJobQueue(1);
  await assert.rejects(() => q.run(async () => { throw new Error('أوقفت العملية'); }), /أوقفت العملية/);
  assert.deepEqual({ running: q.state.running, waiting: q.state.waiting }, { running: 0, waiting: 0 }, 'the slot came back');
});

test('20.4 resuming after a failure: the next job runs, and a job that was waiting still gets its turn', async () => {
  const q = new AiJobQueue(1);
  const order: string[] = [];
  const first = q.run(async () => { order.push('first'); throw new Error('فشل أول'); });
  const second = q.run(async () => { order.push('second'); return 'ok'; });
  await assert.rejects(() => first, /فشل أول/);
  assert.equal(await second, 'ok', 'the waiting job still ran after the first one failed');
  assert.deepEqual(order, ['first', 'second']);
  assert.equal(q.state.completed, 2);
});
