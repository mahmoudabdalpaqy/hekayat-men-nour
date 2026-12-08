import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  DEPICTION_SCAN_UNAVAILABLE_MESSAGE,
  ImageApprovalError,
  inspectImageDataUrl,
  issueAttestedApproval,
  ownerAttestationEnabled,
  scanAndApprove,
  verifyApproval,
} from '../imageApproval.ts';

const OFF = { NODE_ENV: 'test', DEPICTION_OWNER_ATTESTATION: 'off' } as NodeJS.ProcessEnv;
const ENV = { NODE_ENV: 'test' } as NodeJS.ProcessEnv; // the path is on unless it is switched off
const REF = 'wamid.HBgMMjAxMTMxNTc5NDYzFQIAEhggQUMzQzMxNUNCRjU1NTNGNEQ4QUFCMUI3TkNCNDVBRjEA';
let tmp = '';
let png = Buffer.alloc(0);

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hekayat-attest-'));
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x0D5C46:s=320x180', '-frames:v', '1', path.join(tmp, 'a.png')]);
  png = fs.readFileSync(path.join(tmp, 'a.png'));
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const failingScanner = async () => ({ ok: false, reason: 'vision check failed: ZERO_COST_LOCKED' });

describe('owner attestation for code-drawn frames', () => {
  it('is ON after the owner delegated the review, and only an explicit off turns it off', () => {
    assert.equal(ownerAttestationEnabled(ENV), true);
    assert.equal(ownerAttestationEnabled(OFF), false);
  });

  it('still refuses the frame when the scan cannot run and no attestation is allowed', async () => {
    const img = await inspectImageDataUrl(`data:image/png;base64,${png.toString('base64')}`);
    await assert.rejects(scanAndApprove(img, 'u1', 'canvas-frame', failingScanner, OFF), (e: unknown) => {
      assert.ok(e instanceof ImageApprovalError);
      assert.equal((e as ImageApprovalError).code, 'IMAGE_SCAN_FAILED');
      return true;
    });
  });

  const reviewed = (img: { sha256: string }, extra: Partial<Parameters<typeof issueAttestedApproval>[3]> = {}) => ({
    noImportedImage: true as const,
    sceneNumbers: [1, 2, 3],
    reviewedFrameHashes: [img.sha256],
    ownerInstructionRef: REF,
    ...extra,
  });

  it('an attested approval stands for reviewed frames and dies when the path is switched off', async () => {
    const img = await inspectImageDataUrl(`data:image/png;base64,${png.toString('base64')}`);
    const { token } = issueAttestedApproval(img, 'u1', 'canvas-frame', reviewed(img), ENV);
    assert.equal(verifyApproval(token, img.buffer, 'u1', ENV).ok, true);
    // Switching the path off invalidates attested tokens that were already handed out.
    const off = verifyApproval(token, img.buffer, 'u1', OFF);
    assert.equal(off.ok, false);
    assert.equal((off as { reason: string }).reason, 'not-passed');
  });

  it('refuses an attested approval for a frame that was never in the reviewed list', async () => {
    const img = await inspectImageDataUrl(`data:image/png;base64,${png.toString('base64')}`);
    const unseen = 'f'.repeat(64);
    // The check moved from verification to issuance: the token now carries the review as one constant-size digest
    // instead of the whole hash list (a twenty-frame review made a 2,300-character token the verifier refused), so
    // the list is only known where the token is minted. The property is unchanged: an unreviewed frame gets no token.
    assert.throws(
      () => issueAttestedApproval(img, 'u1', 'canvas-frame', reviewed(img, { reviewedFrameHashes: [unseen] }), ENV),
      (e: unknown) => (e as { code?: string }).code === 'IMAGE_NOT_REVIEWED'
    );
  });

  it('refuses an attested approval with no owner instruction reference or no scenes', async () => {
    const img = await inspectImageDataUrl(`data:image/png;base64,${png.toString('base64')}`);
    const noRef = issueAttestedApproval(img, 'u1', 'canvas-frame', reviewed(img, { ownerInstructionRef: '' }), ENV);
    assert.equal((verifyApproval(noRef.token, img.buffer, 'u1', ENV) as { reason: string }).reason, 'no-instruction');
    const noScenes = issueAttestedApproval(img, 'u1', 'canvas-frame', reviewed(img, { sceneNumbers: [] }), ENV);
    assert.equal((verifyApproval(noScenes.token, img.buffer, 'u1', ENV) as { reason: string }).reason, 'no-scenes');
  });

  it('an attested approval is still bound to the exact bytes, the owner and the expiry', async () => {
    const img = await inspectImageDataUrl(`data:image/png;base64,${png.toString('base64')}`);
    const { token } = issueAttestedApproval(img, 'u1', 'canvas-frame', reviewed(img), ENV);
    assert.equal(verifyApproval(token, img.buffer, 'someone-else', ENV).ok, false);
    const other = Buffer.from(png);
    other[other.length - 20] = other[other.length - 20] ^ 0xff;
    assert.equal(verifyApproval(token, other, 'u1', ENV).ok, false);
    assert.equal(verifyApproval(token, img.buffer, 'u1', ENV, Date.now() + 30 * 24 * 60 * 60 * 1000).ok, false);
  });

  it('the message shown when the scan cannot run says why and what the owner can do', () => {
    assert.match(DEPICTION_SCAN_UNAVAILABLE_MESSAGE, /صفر التكلفة/);
    assert.match(DEPICTION_SCAN_UNAVAILABLE_MESSAGE, /شهادة المشاهد المرسومة|مراجعة/);
  });
});
