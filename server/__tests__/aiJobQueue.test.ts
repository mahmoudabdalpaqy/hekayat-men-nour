import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AiJobQueue } from '../ai/jobQueue.ts';
import { aiQueue, synthesizeRagAnswer } from '../ai/AIOrchestrator.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('AI job queue enforces the concurrency limit', () => {
  it('limit 1: two requests never overlap, and they run in arrival order', async () => {
    const q = new AiJobQueue(1); let active = 0; let maxActive = 0; const order: number[] = [];
    const job = (i: number) => q.run(async () => { active++; maxActive = Math.max(maxActive, active); order.push(i); await sleep(40); active--; return i; });
    const out = await Promise.all([job(1), job(2), job(3)]);
    assert.deepEqual(out, [1, 2, 3]); assert.deepEqual(order, [1, 2, 3]);
    assert.equal(maxActive, 1); assert.equal(q.peakRunning, 1); assert.equal(q.state.completed, 3);
  });
  it('limit 2: exactly two run at once, the third waits', async () => {
    const q = new AiJobQueue(2); let active = 0; let maxActive = 0;
    await Promise.all([1, 2, 3, 4].map(() => q.run(async () => { active++; maxActive = Math.max(maxActive, active); await sleep(40); active--; })));
    assert.equal(maxActive, 2);
  });
  it('a failing job frees its slot', async () => {
    const q = new AiJobQueue(1);
    await assert.rejects(() => q.run(async () => { throw new Error('boom'); }), /boom/);
    assert.equal(await q.run(async () => 'ok'), 'ok'); assert.equal(q.state.running, 0);
  });
  it('a full queue refuses instead of growing without bound', async () => {
    const q = new AiJobQueue(1, 1); const hold = q.run(() => sleep(60)); const waiting = q.run(async () => 1);
    await assert.rejects(() => q.run(async () => 2), /ممتلئ/);
    await Promise.all([hold, waiting]); assert.equal(q.state.rejected, 1);
  });
  it('the orchestrator uses one shared queue sized from the device, and a real wrapped call passes through it', async () => {
    assert.ok(aiQueue.state.limit >= 1 && aiQueue.state.limit <= 2);
    const before = aiQueue.state.completed;
    await synthesizeRagAnswer('x', []); // answers without a provider, but still goes through the wrapper
    assert.equal(aiQueue.state.completed, before + 1);
  });
});
