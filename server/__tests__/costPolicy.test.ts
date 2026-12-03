import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { PublicError } from '../publicError.ts';
import { authorizeExternal, checkExternal, isZeroCostLocked, resetCostPolicyUsage, zeroCostStatus, PROVIDERS } from '../costPolicy.ts';
import { getGeminiClient } from '../gemini.ts';
import { callGroq, groqEnabled } from '../groq.ts';
import { GcsBlobStore } from '../storage/gcsBlobStore.ts';

const env = (o: Record<string, string>) => o as unknown as NodeJS.ProcessEnv;
beforeEach(() => resetCostPolicyUsage());

describe('ZERO_COST_LOCKED central policy', () => {
  it('is locked by default and only an exact "false" unlocks (typos fail safe)', () => {
    assert.equal(isZeroCostLocked(env({})), true);
    for (const v of ['', '0', 'no', 'flase', 'off', 'true', '1']) assert.equal(isZeroCostLocked(env({ ZERO_COST_LOCKED: v })), true, v);
    assert.equal(isZeroCostLocked(env({ ZERO_COST_LOCKED: 'false' })), false);
  });
  it('locked: billable-capable providers refused even with a key; local and no-cost public data allowed', () => {
    const e = env({ GEMINI_API_KEY: 'k', GROQ_API_KEY: 'k' });
    for (const id of ['gemini', 'groq', 'gcs']) {
      const d = checkExternal(id, { env: e });
      assert.equal(d.ok, false, id);
      assert.equal(!d.ok && d.code, 'ZERO_COST_LOCKED');
    }
    for (const id of ['local_embeddings', 'whisper_cpp', 'quran_com', 'mp3quran', 'wikimedia_commons']) assert.equal(checkExternal(id, { env: e }).ok, true, id);
    assert.equal(checkExternal('some-new-provider', { env: e }).ok, false, 'unknown providers are refused, not allowed by default');
  });
  it('explicit owner opt-in allows only the listed provider; gcs stays refused', () => {
    const e = env({ ZERO_COST_ALLOW_EXTERNAL: 'gemini' });
    assert.equal(checkExternal('gemini', { env: e }).ok, true);
    assert.equal(checkExternal('groq', { env: e }).ok, false);
    assert.equal(checkExternal('gcs', { env: e }).ok, false);
  });
  it('daily cap stops the operation (no silent continue) and resets the next UTC day', () => {
    const e = env({ ZERO_COST_ALLOW_EXTERNAL: 'gemini', ZERO_COST_DAILY_CAP_GEMINI: '2' });
    let t = Date.UTC(2026, 11, 3, 10);
    const o = { env: e, now: () => t };
    authorizeExternal('gemini', o); authorizeExternal('gemini', o);
    assert.throws(() => authorizeExternal('gemini', o), (err: unknown) => err instanceof PublicError && /الحد اليومي/.test((err as Error).message));
    assert.equal(zeroCostStatus(o).providers.find((p) => p.id === 'gemini')?.refusedToday, 1);
    t += 24 * 3600 * 1000;
    authorizeExternal('gemini', o);
  });
  it('every external provider records its terms status; nothing is marked verified without a date', () => {
    for (const p of Object.values(PROVIDERS)) if (p.execution === 'external') assert.ok(p.privacyNote.length > 10, p.id);
    assert.ok(Object.values(PROVIDERS).every((p) => p.termsVerifiedAt === null), 'no terms were verified in V6.3 yet: stays null until recorded');
  });
});

describe('the policy is wired into the real call paths', () => {
  it('getGeminiClient with a key but locked throws the lock message and never builds a client', () => {
    const saved = { k: process.env.GEMINI_API_KEY, a: process.env.ZERO_COST_ALLOW_EXTERNAL, l: process.env.ZERO_COST_LOCKED };
    process.env.GEMINI_API_KEY = 'fake-key'; delete process.env.ZERO_COST_ALLOW_EXTERNAL; delete process.env.ZERO_COST_LOCKED;
    try {
      assert.throws(() => getGeminiClient(), (e: unknown) => e instanceof PublicError && /قفل الصفر تكلفة/.test((e as Error).message));
    } finally {
      if (saved.k === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = saved.k;
      if (saved.a !== undefined) process.env.ZERO_COST_ALLOW_EXTERNAL = saved.a;
      if (saved.l !== undefined) process.env.ZERO_COST_LOCKED = saved.l;
    }
  });
  it('Groq: disabled and refused while locked, no network call attempted', async () => {
    const saved = { k: process.env.GROQ_API_KEY, a: process.env.ZERO_COST_ALLOW_EXTERNAL };
    process.env.GROQ_API_KEY = 'fake'; delete process.env.ZERO_COST_ALLOW_EXTERNAL;
    let calls = 0;
    try {
      assert.equal(groqEnabled(), false);
      await assert.rejects(callGroq({ contents: 'x' }, (async () => { calls++; return new Response('{}'); }) as unknown as typeof fetch));
      assert.equal(calls, 0, 'no request left the server');
    } finally {
      if (saved.k === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = saved.k;
      if (saved.a !== undefined) process.env.ZERO_COST_ALLOW_EXTERNAL = saved.a;
    }
  });
  it('real Google Cloud Storage endpoint refused while locked; a local fake endpoint (tests) is not', () => {
    assert.throws(() => new GcsBlobStore({ bucket: 'b', getToken: async () => 't' }), /قفل الصفر تكلفة/);
    assert.doesNotThrow(() => new GcsBlobStore({ bucket: 'b', getToken: async () => 't', baseUrl: 'http://127.0.0.1:1' }));
  });
});
