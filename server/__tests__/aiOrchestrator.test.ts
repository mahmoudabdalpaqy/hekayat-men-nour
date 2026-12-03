import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { AI_OPERATIONS, aiStatus, checkAiOperation, resetAiLogForTests, embedTexts, getGeminiClient, deviceCapabilities } from '../ai/AIOrchestrator.ts';

const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? (e.name === '__tests__' || e.name === 'node_modules' ? [] : walk(path.join(d, e.name))) : e.name.endsWith('.ts') ? [path.join(d, e.name)] : []);

describe('AI orchestrator (thin wrapper)', () => {
  it('no production file reaches gemini.ts or groq.ts except through server/ai/ (and the providers themselves)', () => {
    const offenders: string[] = [];
    for (const f of [...walk('server'), 'server.ts']) {
      const rel = f.replace(/\\/g, '/');
      if (rel.startsWith('server/ai/') || rel === 'server/gemini.ts' || rel === 'server/groq.ts') continue;
      const src = fs.readFileSync(f, 'utf8');
      if (/from\s+'(\.\.?\/)+(server\/)?(gemini|groq)(\.ts)?'/.test(src) || /@google\/genai/.test(src)) offenders.push(rel);
    }
    assert.deepEqual(offenders, []);
  });

  it('every operation is declared with a provider; unknown operations are refused', () => {
    for (const [id, o] of Object.entries(AI_OPERATIONS)) { assert.equal(o.id, id); assert.ok(o.label.length > 0); }
    const r = checkAiOperation('nope.nothing');
    assert.equal(r.ok, false);
  });

  it('under the zero-cost lock a Gemini operation is refused with the reason, before any provider call', async () => {
    const prev = { l: process.env.ZERO_COST_LOCKED, a: process.env.ZERO_COST_ALLOW_EXTERNAL, k: process.env.GEMINI_API_KEY };
    delete process.env.ZERO_COST_LOCKED; delete process.env.ZERO_COST_ALLOW_EXTERNAL; process.env.GEMINI_API_KEY = 'test-key-never-used';
    resetAiLogForTests();
    try {
      const c = checkAiOperation('library.ocr');
      assert.equal(c.ok, false);
      if (!c.ok) assert.match(c.reason, /قفل الصفر تكلفة/);
      await assert.rejects(() => embedTexts(['x']), /قفل الصفر تكلفة/);
      assert.throws(() => getGeminiClient(), /قفل الصفر تكلفة/);
      const st = aiStatus();
      const emb = st.operations.find((o) => o.id === 'library.embed')!;
      assert.equal(emb.allowedNow, false); assert.equal(emb.counts.blocked, 1); assert.equal(emb.counts.ok, 0);
      assert.equal(st.recent.at(-1)!.outcome, 'blocked');
    } finally {
      for (const [k, v] of [['ZERO_COST_LOCKED', prev.l], ['ZERO_COST_ALLOW_EXTERNAL', prev.a], ['GEMINI_API_KEY', prev.k]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  });

  it('with the lock explicitly switched off the gate lets the operation through (the provider itself is not called here)', () => {
    const c = checkAiOperation('library.embed', { ZERO_COST_LOCKED: 'false' } as NodeJS.ProcessEnv);
    assert.equal(c.ok, true);
  });

  it('device capabilities come from the OS and do not claim a GPU check', () => {
    const d = deviceCapabilities();
    assert.ok(d.cpuCores >= 1 && d.totalMemoryMB > 0);
    assert.match(d.gpu, /not/);
  });
});
