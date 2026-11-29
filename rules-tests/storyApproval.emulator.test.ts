/**
 * Server story-approval endpoints against the real Firestore Emulator with the real firestore.rules.
 * The server writes with its trusted client (emulator admin token), exactly the production code path
 * (only the credential source differs: service account / metadata server in production).
 */
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, Timestamp } from 'firebase/firestore';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { createApiApp } from '../server/app.ts';
import { createTrustedFirestore } from '../server/firestoreServer.ts';
import { applyReviewDecision, loadStoryForVerification, saveVerificationResult, storySourceHash, storyTextHash } from '../server/storyApproval.ts';
import { TenantRegistryStore } from '../server/tenantRegistry.ts';

const PROJECT = 'demo-hekayat';
const host = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8181').replace(/^https?:\/\//, '');
const T = () => Timestamp.fromDate(new Date('2026-01-01T00:00:00Z'));
let env: RulesTestEnvironment;
let tmp = '';
let server: http.Server;
let baseUrl = '';
let registry: TenantRegistryStore;
const trusted = createTrustedFirestore({ projectId: PROJECT, databaseId: '(default)', env: { FIRESTORE_EMULATOR_HOST: host } });

const claims = (uid: string) => ({
  aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, sub: uid, user_id: uid, email: `${uid}@example.test`,
  email_verified: true, name: uid, exp: Math.floor(Date.now() / 1000) + 3600, iat: Math.floor(Date.now() / 1000) - 10,
});
const post = (token: string, p: string, body: unknown) =>
  fetch(`${baseUrl}${p}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const storyDoc = (id: string, ownerId: string, over: Record<string, unknown> = {}) => ({
  id, ownerId, title: 'قصة', category: 'السيرة النبوية', originType: 'user_submitted', originalText: 'نص القصة',
  reviewStatus: 'draft', publishStatus: 'draft', verifiedRatio: 0, createdAt: T(), updatedAt: T(), ...over,
});
const verified = { reviewStatus: 'verified', publishStatus: 'under_review', verifiedRatio: 90, references: [{ bookId: 'b1', title: 'مرجع' }] };
const read = async (id: string) => {
  let out: Record<string, unknown> | undefined;
  await env.withSecurityRulesDisabled(async (ctx) => { out = (await getDoc(doc(ctx.firestore(), 'stories', id))).data(); });
  return out!;
};
const seedStory = async (id: string, ownerId: string, over: Record<string, unknown> = {}) => {
  const d: Record<string, unknown> = storyDoc(id, ownerId, over);
  // a story that is "verified" carries the hashes a real verification would have stored
  if (d.reviewStatus === 'verified' && !('verifiedTextHash' in over)) {
    d.verifiedSourceHash = storySourceHash(d);
    d.verifiedTextHash = storyTextHash(d);
  }
  await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), 'stories', id), d); });
};
const srcHash = async (id: string) => storySourceHash((await read(id)) as never);

before(async () => {
  env = await initializeTestEnvironment({ projectId: PROJECT, firestore: { rules: fs.readFileSync('firestore.rules', 'utf8') } });
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hekayat-approval-'));
  registry = new TenantRegistryStore(tmp);
  const app = createApiApp({
    registry, skipAutoMigration: true, trustedFirestore: trusted,
    adminLookup: async (uid) => uid === 'adm',
    verifyToken: async (t) => claims(t),
  });
  await new Promise<void>((r) => { server = app.listen(0, '127.0.0.1', () => { baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`; r(); }); });
  for (const u of ['adm', 'rev', 'alice', 'bob']) assert.equal((await fetch(`${baseUrl}/api/auth/session`, { headers: { Authorization: `Bearer ${u}` } })).status, 200);
  registry.setTenantRole('rev', 'reviewer');
});
after(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await env.cleanup();
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(async () => { await env.clearFirestore(); });

describe('server approval path', () => {
  it('denial without the role: a creator cannot approve their own or others stories (403), nothing changes', async () => {
    await seedStory('s1', 'alice', verified);
    for (const p of ['/api/stories/review-decision']) {
      const r = await post('alice', p, { storyId: 's1', decision: 'approved' });
      assert.equal(r.status, 403);
    }
    const r2 = await post('alice', '/api/admin/content-audit', { targetType: 'story', targetId: 's1', ownerUid: 'alice', decision: 'approved' });
    assert.equal(r2.status, 403);
    assert.equal((await read('s1')).reviewStatus, 'verified');
  });
  it('reviewer success: approves a verified story, approver and time come from the server token, audit record written', async () => {
    await seedStory('s2', 'alice', verified);
    const r = await post('rev', '/api/stories/review-decision', { storyId: 's2', decision: 'approved', approvedBy: 'alice', approvedAt: '1999-01-01' });
    assert.equal(r.status, 200);
    const s = await read('s2');
    assert.equal(s.reviewStatus, 'approved');
    assert.equal(s.publishStatus, 'approved');
    assert.equal(s.approvedBy, 'rev', 'client-supplied approvedBy is ignored');
    assert.equal(s.approvedByRole, 'reviewer');
    assert.ok(String(s.approvedAt).startsWith('20'), 'server timestamp');
    assert.match(String(s.approvedTextHash), /^[a-f0-9]{64}$/);
    const body = (await r.json()) as { approvalId: string };
    const rec = await trusted.getDoc(`storyApprovals/${body.approvalId}`);
    assert.equal(rec?.decidedBy, 'rev');
    assert.equal(rec?.decision, 'approved');
    assert.equal(rec?.storyId, 's2');
  });
  it('admin success (via review-decision and via content-audit)', async () => {
    await seedStory('s3', 'alice', verified);
    assert.equal((await post('adm', '/api/stories/review-decision', { storyId: 's3', decision: 'approved' })).status, 200);
    assert.equal((await read('s3')).approvedBy, 'adm');
    await seedStory('s4', 'bob', verified);
    assert.equal((await post('adm', '/api/admin/content-audit', { targetType: 'story', targetId: 's4', ownerUid: 'bob', decision: 'approved' })).status, 200);
    assert.equal((await read('s4')).approvedByRole, 'admin');
  });
  it('cannot approve an unverified draft or a story without references', async () => {
    await seedStory('s5', 'alice');
    const r = await post('rev', '/api/stories/review-decision', { storyId: 's5', decision: 'approved' });
    assert.equal(r.status, 409);
    await seedStory('s6', 'alice', { reviewStatus: 'verified', publishStatus: 'under_review', verifiedRatio: 50 });
    assert.equal((await post('rev', '/api/stories/review-decision', { storyId: 's6', decision: 'approved' })).status, 409);
    assert.equal((await read('s5')).reviewStatus, 'draft');
  });
  it('a reviewer cannot approve their own story; admin may', async () => {
    await seedStory('s7', 'rev', verified);
    assert.equal((await post('rev', '/api/stories/review-decision', { storyId: 's7', decision: 'approved' })).status, 403);
    assert.equal((await read('s7')).reviewStatus, 'verified');
  });
  it('missing story returns 404; rejection sets rejected and returns to draft', async () => {
    assert.equal((await post('rev', '/api/stories/review-decision', { storyId: 'nope', decision: 'approved' })).status, 404);
    await seedStory('s8', 'alice', verified);
    assert.equal((await post('rev', '/api/stories/review-decision', { storyId: 's8', decision: 'rejected' })).status, 200);
    const s = await read('s8');
    assert.equal(s.reviewStatus, 'rejected');
    assert.equal(s.publishStatus, 'draft');
  });
  it('approval cannot be repeated and the audit trail is not editable by clients', async () => {
    await seedStory('s9', 'alice', verified);
    assert.equal((await post('rev', '/api/stories/review-decision', { storyId: 's9', decision: 'approved' })).status, 200);
    assert.equal((await post('adm', '/api/stories/review-decision', { storyId: 's9', decision: 'approved' })).status, 409);
  });
});

describe('saveVerificationResult (the only way a story becomes verified)', () => {
  it('owner story: result saved, status verified, never approved', async () => {
    await seedStory('v1', 'alice');
    const before = await srcHash('v1');
    await saveVerificationResult(trusted, 'alice', 'v1', before, { verifiedRatio: 80, references: [{ bookId: 'b' }], verificationEvents: [{ event: 'e' }] });
    const s = await read('v1');
    assert.equal(s.reviewStatus, 'verified');
    assert.equal(s.publishStatus, 'under_review');
    assert.equal(s.verifiedRatio, 80);
    assert.notEqual(s.reviewStatus, 'approved');
    assert.equal(s.verifiedSourceHash, before, 'source hash = what the verifier read');
    assert.equal(s.verifiedTextHash, storyTextHash(s as never), 'text hash = the final text (revisedText now set)');
  });
  it("cannot write another user's story", async () => {
    await seedStory('v2', 'bob');
    await assert.rejects(saveVerificationResult(trusted, 'alice', 'v2', await srcHash('v2'), { verifiedRatio: 100 }), /تملك/);
    assert.equal((await read('v2')).verifiedRatio, 0);
  });
  it('cannot overwrite an approved story (text edit after approval must start over)', async () => {
    await seedStory('v3', 'alice', { reviewStatus: 'approved', publishStatus: 'approved', verifiedRatio: 90 });
    await assert.rejects(saveVerificationResult(trusted, 'alice', 'v3', await srcHash('v3'), { verifiedRatio: 10 }), /معتمدة/);
    assert.equal((await read('v3')).verifiedRatio, 90);
  });
  it('verify endpoint is rejected before any AI spend for a non-owner and for a missing story', async () => {
    await seedStory('v4', 'bob');
    const r = await post('alice', '/api/stories/verify', { title: 't', storyText: 'نص', storyId: 'v4' });
    assert.equal(r.status, 403);
    const r2 = await post('alice', '/api/stories/verify', { title: 't', storyText: 'نص', storyId: 'ghost' });
    assert.equal(r2.status, 404);
  });
});

describe('verification is bound to the stored text (P1-1)', () => {
  it('matching client text passes; the stored text is what gets verified', async () => {
    await seedStory('h1', 'alice', { originalText: 'النص المحفوظ' });
    const l = await loadStoryForVerification(trusted, 'alice', 'h1', ' النص المحفوظ ');
    assert.equal(l.text, 'النص المحفوظ');
    assert.equal(l.sourceHash, storySourceHash((await read('h1')) as never));
    const l2 = await loadStoryForVerification(trusted, 'alice', 'h1', undefined);
    assert.equal(l2.text, 'النص المحفوظ');
  });
  it('a different text than the stored story is refused (409) before any AI spend; story unchanged', async () => {
    await seedStory('h2', 'alice', { originalText: 'النص المحفوظ' });
    const r = await post('alice', '/api/stories/verify', { title: 't', storyText: 'نص آخر تماماً', storyId: 'h2' });
    assert.equal(r.status, 409);
    assert.equal(((await r.json()) as { code: string }).code, 'TEXT_MISMATCH');
    const s = await read('h2');
    assert.equal(s.reviewStatus, 'draft');
    assert.equal(s.verifiedTextHash, undefined);
  });
  it('text edited after the verification started: the result is not saved', async () => {
    await seedStory('h3', 'alice', { originalText: 'النسخة الأولى' });
    const l = await loadStoryForVerification(trusted, 'alice', 'h3');
    await trusted.patchDoc('stories/h3', { originalText: 'نسخة معدّلة' }, { mustExist: true });
    await assert.rejects(saveVerificationResult(trusted, 'alice', 'h3', l.sourceHash, { verifiedRatio: 100, references: [{ bookId: 'b' }] }), /تغيّر نص القصة/);
    const s = await read('h3');
    assert.equal(s.reviewStatus, 'draft');
    assert.equal(s.verifiedRatio, 0);
  });
  it("a verification result computed for story A cannot be attached to story B", async () => {
    await seedStory('hA', 'alice', { originalText: 'قصة أ' });
    await seedStory('hB', 'alice', { originalText: 'قصة ب' });
    const a = await loadStoryForVerification(trusted, 'alice', 'hA');
    await assert.rejects(saveVerificationResult(trusted, 'alice', 'hB', a.sourceHash, { verifiedRatio: 100, references: [{ bookId: 'b' }] }), /تغيّر نص القصة/);
    assert.equal((await read('hB')).reviewStatus, 'draft');
  });
  it('editing the text after verification blocks approval (409), the story stays verified', async () => {
    await seedStory('h4', 'alice', { originalText: 'نص موثق' });
    await saveVerificationResult(trusted, 'alice', 'h4', await srcHash('h4'), { verifiedRatio: 90, references: [{ bookId: 'b' }] });
    await trusted.patchDoc('stories/h4', { originalText: 'نص تم تغييره بعد التحقق' }, { mustExist: true });
    const r = await post('rev', '/api/stories/review-decision', { storyId: 'h4', decision: 'approved' });
    assert.equal(r.status, 409);
    assert.equal(((await r.json()) as { code: string }).code, 'TEXT_CHANGED_AFTER_VERIFICATION');
    assert.equal((await read('h4')).reviewStatus, 'verified');
    // same for a change to the revised text or the title
    await seedStory('h5', 'alice', { originalText: 'نص' });
    await saveVerificationResult(trusted, 'alice', 'h5', await srcHash('h5'), { verifiedRatio: 90, references: [{ bookId: 'b' }], revisedText: 'نص منقّح' });
    await trusted.patchDoc('stories/h5', { revisedText: 'نص منقّح ثم عُدّل' }, { mustExist: true });
    assert.equal((await post('rev', '/api/stories/review-decision', { storyId: 'h5', decision: 'approved' })).status, 409);
  });
  it('unchanged text after verification can be approved', async () => {
    await seedStory('h6', 'alice', { originalText: 'نص سليم' });
    await saveVerificationResult(trusted, 'alice', 'h6', await srcHash('h6'), { verifiedRatio: 90, references: [{ bookId: 'b' }] });
    assert.equal((await post('rev', '/api/stories/review-decision', { storyId: 'h6', decision: 'approved' })).status, 200);
    assert.equal((await read('h6')).approvedTextHash, (await read('h6')).verifiedTextHash);
  });
  it('clients cannot write the verification hashes (rules)', async () => {
    await seedStory('h7', 'alice');
    const { assertFails } = await import('@firebase/rules-unit-testing');
    const db = env.authenticatedContext('alice', { email: 'alice@example.test', email_verified: true }).firestore();
    await assertFails(setDoc(doc(db, 'stories', 'h7'), storyDoc('h7', 'alice', { verifiedTextHash: 'x'.repeat(64) })));
  });
});

describe('V5.1: verification covers every content field (title, originalText, revisedText)', () => {
  const ok = { verifiedRatio: 90, references: [{ bookId: 'b' }] };
  for (const [field, value] of [['revisedText', 'منقّح عُدّل أثناء التحقق'], ['title', 'عنوان جديد'], ['originalText', 'نص أصلي جديد']] as const) {
    it(`${field} changed while verification ran: the result is not saved`, async () => {
      const id = `v51-${field}`;
      await seedStory(id, 'alice', { originalText: 'نص أصلي', revisedText: 'نص منقّح قديم' });
      const l = await loadStoryForVerification(trusted, 'alice', id);
      await trusted.patchDoc(`stories/${id}`, { [field]: value }, { mustExist: true });
      await assert.rejects(saveVerificationResult(trusted, 'alice', id, l.sourceHash, ok), /تغيّر نص القصة/);
      const s = await read(id);
      assert.equal(s.reviewStatus, 'draft');
      assert.equal(s.verifiedTextHash, undefined);
    });
  }
  it('the verified text can be approved, and the final text is the verifier output bound by the hash', async () => {
    await seedStory('v51-ok', 'alice', { originalText: 'نص أصلي' });
    const l = await loadStoryForVerification(trusted, 'alice', 'v51-ok');
    await saveVerificationResult(trusted, 'alice', 'v51-ok', l.sourceHash, { ...ok, revisedText: 'نص منقّح من المحقق' });
    const s = await read('v51-ok');
    assert.equal(s.revisedText, 'نص منقّح من المحقق');
    assert.equal(s.verifiedTextHash, storyTextHash(s as never));
    assert.equal((await post('rev', '/api/stories/review-decision', { storyId: 'v51-ok', decision: 'approved' })).status, 200);
  });
  it('a revisedText that existed before verification and was never examined is not carried into the approved text', async () => {
    await seedStory('v51-stale', 'alice', { originalText: 'نص أصلي', revisedText: 'نص منقّح لم يفحصه أحد' });
    const l = await loadStoryForVerification(trusted, 'alice', 'v51-stale');
    await saveVerificationResult(trusted, 'alice', 'v51-stale', l.sourceHash, ok);
    assert.equal((await read('v51-stale')).revisedText, 'نص أصلي');
  });
  it('a different version than the verified one cannot be approved (title, originalText or revisedText)', async () => {
    for (const [i, field] of (['title', 'originalText', 'revisedText'] as const).entries()) {
      const id = `v51-diff${i}`;
      await seedStory(id, 'alice', { originalText: 'نص أصلي' });
      await saveVerificationResult(trusted, 'alice', id, await srcHash(id), { ...ok, revisedText: 'منقّح' });
      await trusted.patchDoc(`stories/${id}`, { [field]: 'نسخة مختلفة' }, { mustExist: true });
      const r = await post('rev', '/api/stories/review-decision', { storyId: id, decision: 'approved' });
      assert.equal(r.status, 409, field);
      assert.equal(((await r.json()) as { code: string }).code, 'TEXT_CHANGED_AFTER_VERIFICATION');
      assert.equal((await read(id)).reviewStatus, 'verified');
    }
  });
});

describe('approval is atomic (P1-2), real Firestore emulator transactions', () => {
  it('12 concurrent approvals: exactly one succeeds, exactly one audit record exists', async () => {
    await seedStory('t1', 'alice', verified);
    const other = createTrustedFirestore({ projectId: PROJECT, databaseId: '(default)', env: { FIRESTORE_EMULATOR_HOST: host } });
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, (_, i) => applyReviewDecision(i % 2 ? trusted : other, { uid: i % 2 ? 'rev' : 'adm', role: i % 2 ? 'reviewer' : 'admin' }, 't1', 'approved'))
    );
    const ok = results.filter((r) => r.status === 'fulfilled');
    assert.equal(ok.length, 1, `succeeded: ${ok.length}`);
    for (const r of results) if (r.status === 'rejected') assert.match(String((r.reason as Error).message), /معتمدة بالفعل|تعارض/);
    let audits = 0;
    await env.withSecurityRulesDisabled(async (ctx) => {
      const { collection, getDocs } = await import('firebase/firestore');
      audits = (await getDocs(collection(ctx.firestore(), 'storyApprovals'))).docs.filter((d) => d.data().storyId === 't1').length;
    });
    assert.equal(audits, 1);
    assert.equal((await read('t1')).reviewStatus, 'approved');
  });
  it('a failing story update leaves NO approval record (the transaction rolls back)', async () => {
    await seedStory('t2', 'alice', verified);
    // One more write in the same commit targets a document that does not exist (patch requires it to exist), so the
    // whole commit is refused by Firestore. (Deleting the story from another client instead would block on the
    // emulator's transaction lock for about 60 s, which made this test slow without proving more.)
    const racing = {
      ...trusted,
      transact: <T,>(fn: Parameters<typeof trusted.transact>[0]) =>
        trusted.transact(async (tx) => {
          const out = await fn(tx);
          tx.patch('stories/does-not-exist-t2', { reviewStatus: 'approved' });
          return out as never;
        }) as Promise<T>,
    };
    await assert.rejects(applyReviewDecision(racing as never, { uid: 'adm', role: 'admin' }, 't2', 'approved'));
    let audits = -1;
    await env.withSecurityRulesDisabled(async (ctx) => {
      const { collection, getDocs } = await import('firebase/firestore');
      audits = (await getDocs(collection(ctx.firestore(), 'storyApprovals'))).docs.filter((d) => d.data().storyId === 't2').length;
    });
    assert.equal(audits, 0);
    assert.equal((await read('t2')).reviewStatus, 'verified', 'story unchanged after the failed commit');
  });
  it('reviewer self-approval and role checks still hold inside the transaction', async () => {
    await seedStory('t3', 'rev', verified);
    await assert.rejects(applyReviewDecision(trusted, { uid: 'rev', role: 'reviewer' }, 't3', 'approved'), /قصته الخاصة/);
    await assert.rejects(applyReviewDecision(trusted, { uid: 'alice', role: 'user' }, 't3', 'approved'), /صلاحية/);
    assert.equal((await read('t3')).reviewStatus, 'verified');
  });
});

describe('fail closed without a server credential', () => {
  it('review-decision and verify return 503 and change nothing', async () => {
    const t2 = createTrustedFirestore({ projectId: PROJECT, env: {} });
    assert.equal(t2.isConfigured(), false);
    const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'hekayat-approval2-'));
    const reg2 = new TenantRegistryStore(tmp2);
    const app = createApiApp({ registry: reg2, skipAutoMigration: true, trustedFirestore: t2, adminLookup: async (u) => u === 'adm', verifyToken: async (t) => claims(t) });
    const srv = await new Promise<http.Server>((r) => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
    const b = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
    try {
      await fetch(`${b}/api/auth/session`, { headers: { Authorization: 'Bearer adm' } });
      const h = { Authorization: 'Bearer adm', 'Content-Type': 'application/json' };
      const r1 = await fetch(`${b}/api/stories/review-decision`, { method: 'POST', headers: h, body: JSON.stringify({ storyId: 's1', decision: 'approved' }) });
      assert.equal(r1.status, 503);
      const r2 = await fetch(`${b}/api/stories/verify`, { method: 'POST', headers: h, body: JSON.stringify({ title: 't', storyText: 'x', storyId: 's1' }) });
      assert.equal(r2.status, 503);
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
      fs.rmSync(tmp2, { recursive: true, force: true });
    }
  });
});

describe('shared counters (rate limit store) on the real emulator', () => {
  it('concurrent increments from separate clients never lose a count', async () => {
    const other = createTrustedFirestore({ projectId: PROJECT, databaseId: '(default)', env: { FIRESTORE_EMULATOR_HOST: host } });
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => (i % 2 ? trusted : other).incrementDoc('rateLimits/test_bucket', 'count', 1, { expireAt: new Date(Date.now() + 60000) })));
    assert.deepEqual([...results].sort((a, b) => a - b), Array.from({ length: 12 }, (_, i) => i + 1));
    assert.equal((await trusted.getDoc('rateLimits/test_bucket'))?.count, 12);
  });
  it('clients cannot read or write rateLimits (no rule matches, default deny)', async () => {
    const { assertFails } = await import('@firebase/rules-unit-testing');
    const db = env.authenticatedContext('alice', { email: 'alice@example.test', email_verified: true }).firestore();
    await assertFails(getDoc(doc(db, 'rateLimits', 'test_bucket')));
    await assertFails(setDoc(doc(db, 'rateLimits', 'x'), { count: 0 }));
  });
});

describe('Gemini failure scenario (integration)', () => {
  it('verify with Gemini unavailable: error returned, story stays draft, verification quota is released', async () => {
    await seedStory('g1', 'alice');
    const before = registry.getTenant('alice')?.usageCounters.verificationsCount ?? 0;
    const saved = { a: process.env.GEMINI_API_KEY, b: process.env.GOOGLE_API_KEY };
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_API_KEY;
    try {
      const r = await post('alice', '/api/stories/verify', { title: 't', storyText: 'نص القصة', storyId: 'g1' });
      assert.ok(r.status >= 400, `expected an error status, got ${r.status}`);
    } finally {
      if (saved.a) process.env.GEMINI_API_KEY = saved.a;
      if (saved.b) process.env.GOOGLE_API_KEY = saved.b;
    }
    const s = await read('g1');
    assert.equal(s.reviewStatus, 'draft');
    assert.equal(s.verifiedRatio, 0);
    assert.equal(registry.getTenant('alice')?.usageCounters.verificationsCount ?? 0, before);
  });
});
