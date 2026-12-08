import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { createApiApp } from '../app.ts';
import { TenantRegistryStore } from '../tenantRegistry.ts';
import { createMemoryFirestore } from './helpers/memoryFirestore.ts';
import { issueAttestedApproval, reviewSetDigest, verifyApproval, OWNER_INSTRUCTION_REF } from '../imageApproval.ts';

// The approval token stands for one reviewed frame. It used to carry every reviewed hash, so a twenty-plate review
// produced a 2,300-character token that the verifier refused as "missing" - a frame the owner had approved was
// reported as not approved. These tests hold the replacement: a token whose size does not depend on the review size,
// which still refuses another review's token, still refuses changed bytes, and is still only issued for a frame that
// was in the reviewed set.

const ENV = { ...process.env, IMAGE_APPROVAL_SECRET: 'test-secret-'.repeat(4) };

const hash = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const hashesOf = (n: number) => Array.from({ length: n }, (_, i) => hash(`frame-${i}`));

const attestationFor = (hashes: string[], sceneNumbers: number[]) => ({
  noImportedImage: true as const,
  sceneNumbers,
  reviewedFrameHashes: hashes,
  ownerInstructionRef: OWNER_INSTRUCTION_REF,
});

describe('review token', () => {
  it('does not grow with the size of the review', () => {
    const measured: Record<number, number> = {};
    for (const n of [1, 20, 40, 100]) {
      const hashes = hashesOf(n);
      const token = issueAttestedApproval({ sha256: hashes[0] }, 'demo-user', 'canvas-frame', attestationFor(hashes, [1]), ENV).token;
      measured[n] = token.length;
      assert.ok(token.length < 1200, `token at ${n} frames is ${token.length} chars, must stay under 1200`);
    }
    assert.ok(measured[100] - measured[1] <= 40, `token grew from ${measured[1]} to ${measured[100]} chars`);
    console.log('token length by reviewed frames:', JSON.stringify(measured));
  });

  it('verifies the frame it was issued for, and refuses changed bytes', () => {
    const hashes = hashesOf(20);
    const bytes = Buffer.from('frame-0');
    const token = issueAttestedApproval({ sha256: hashes[0] }, 'demo-user', 'canvas-frame', attestationFor(hashes, [1]), ENV).token;
    assert.deepEqual(verifyApproval(token, bytes, 'demo-user', ENV, Date.now(), reviewSetDigest(hashes)), { ok: true });
    assert.deepEqual(verifyApproval(token, Buffer.from('frame-0-tampered'), 'demo-user', ENV), { ok: false, reason: 'changed' });
    assert.deepEqual(verifyApproval(token, bytes, 'someone-else', ENV), { ok: false, reason: 'other-owner' });
  });

  it('refuses a token that belongs to a different review set', () => {
    const reviewed = hashesOf(20);
    const token = issueAttestedApproval({ sha256: reviewed[0] }, 'demo-user', 'canvas-frame', attestationFor(reviewed, [1]), ENV).token;
    const otherReview = hashesOf(19).concat([hash('a-different-frame')]);
    assert.deepEqual(verifyApproval(token, Buffer.from('frame-0'), 'demo-user', ENV, Date.now(), reviewSetDigest(otherReview)), {
      ok: false,
      reason: 'other-review',
    });
  });
});

async function startApp(dataDir: string) {
  const claims = (u: string) => ({
    aud: 'x', iss: 'x', sub: u, user_id: u, email: `${u}@example.test`, email_verified: true, name: u,
    exp: Math.floor(Date.now() / 1000) + 3600, iat: Math.floor(Date.now() / 1000) - 10,
  });
  const app = createApiApp({
    registry: new TenantRegistryStore(dataDir),
    skipAutoMigration: true,
    adminLookup: async () => false,
    trustedFirestore: createMemoryFirestore(),
    trustProxy: false,
    verifyToken: async (t) => claims(t),
    imageScanner: async () => ({ ok: false, reason: 'no vision provider' }),
  } as Parameters<typeof createApiApp>[0]);
  const server = await new Promise<http.Server>((r) => {
    const x = app.listen(0, '127.0.0.1', () => r(x));
  });
  return { server, base: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
}

const frame = (() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-revtok-'));
  const p = path.join(dir, 'f.png');
  execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=0x0D5C46:s=320x180', '-frames:v', '1', p]);
  return `data:image/png;base64,${fs.readFileSync(p).toString('base64')}`;
})();

describe('review token issuance', () => {
  it('issues a token for a reviewed frame and refuses one that was not in the reviewed set', async () => {
    const dataDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hk-revtok-app-')), 'data');
    const { server, base } = await startApp(dataDir);
    const uid = 'demo-user';
    const post = (body: unknown) =>
      fetch(`${base}/api/studio/approve-frame`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${uid}` },
        body: JSON.stringify(body),
      });
    try {
      const frameBytes = Buffer.from(frame.split(',')[1], 'base64');
      const frameHash = crypto.createHash('sha256').update(frameBytes).digest('hex');
      const reviewed = [frameHash, hash('another-scene')];

      const okRes = await post({ pngDataUrl: frame, attestation: attestationFor(reviewed, [1]) });
      assert.equal(okRes.status, 200, 'لوحة كانت في المراجعة تُعتمد');
      const okBody = (await okRes.json()) as { approvalToken?: string; attested?: boolean };
      assert.equal(okBody.attested, true);
      // The route signs with the running process's secret, so verification here uses the same env it signed with.
      assert.deepEqual(verifyApproval(okBody.approvalToken, frameBytes, uid, process.env, Date.now(), reviewSetDigest(reviewed)), { ok: true });

      const notReviewed = await post({ pngDataUrl: frame, attestation: attestationFor([hash('some-other-frame')], [1]) });
      assert.equal(notReviewed.status, 422, 'لوحة ليست في المراجعة لا تُعتمد');
      const notReviewedBody = (await notReviewed.json()) as { code?: string };
      assert.equal(notReviewedBody.code, 'IMAGE_SCAN_FAILED');
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
