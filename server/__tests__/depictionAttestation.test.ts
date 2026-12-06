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

const ENV = { NODE_ENV: 'test' } as NodeJS.ProcessEnv;
const ON = { NODE_ENV: 'test', DEPICTION_OWNER_ATTESTATION: 'on' } as NodeJS.ProcessEnv;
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
  it('is OFF by default and only ON when the owner sets it', () => {
    assert.equal(ownerAttestationEnabled(ENV), false);
    assert.equal(ownerAttestationEnabled({ NODE_ENV: 'test', DEPICTION_OWNER_ATTESTATION: 'yes' } as NodeJS.ProcessEnv), false);
    assert.equal(ownerAttestationEnabled(ON), true);
  });

  it('still refuses the frame when the scan cannot run and no attestation is allowed', async () => {
    const img = await inspectImageDataUrl(`data:image/png;base64,${png.toString('base64')}`);
    await assert.rejects(scanAndApprove(img, 'u1', 'canvas-frame', failingScanner, ENV), (e: unknown) => {
      assert.ok(e instanceof ImageApprovalError);
      assert.equal((e as ImageApprovalError).code, 'IMAGE_SCAN_FAILED');
      return true;
    });
  });

  it('an attested approval is valid only while the setting is on, and names the scenes it covered', async () => {
    const img = await inspectImageDataUrl(`data:image/png;base64,${png.toString('base64')}`);
    const { token } = issueAttestedApproval(img, 'u1', 'canvas-frame', { noImportedImage: true, sceneNumbers: [1, 2, 3] }, ON);
    assert.equal(verifyApproval(token, img.buffer, 'u1', ON).ok, true);
    // Turning the owner's setting off invalidates attested tokens that were already handed out.
    const off = verifyApproval(token, img.buffer, 'u1', ENV);
    assert.equal(off.ok, false);
    assert.equal((off as { reason: string }).reason, 'not-passed');
  });

  it('an attested approval is still bound to the exact bytes, the owner and the expiry', async () => {
    const img = await inspectImageDataUrl(`data:image/png;base64,${png.toString('base64')}`);
    const { token } = issueAttestedApproval(img, 'u1', 'canvas-frame', { noImportedImage: true, sceneNumbers: [1] }, ON);
    assert.equal(verifyApproval(token, img.buffer, 'someone-else', ON).ok, false);
    const other = Buffer.from(png);
    other[other.length - 20] = other[other.length - 20] ^ 0xff;
    assert.equal(verifyApproval(token, other, 'u1', ON).ok, false);
    assert.equal(verifyApproval(token, img.buffer, 'u1', ON, Date.now() + 30 * 24 * 60 * 60 * 1000).ok, false);
  });

  it('the message shown when the scan cannot run says why and what the owner can do', () => {
    assert.match(DEPICTION_SCAN_UNAVAILABLE_MESSAGE, /صفر التكلفة/);
    assert.match(DEPICTION_SCAN_UNAVAILABLE_MESSAGE, /شهادة المشاهد المرسومة/);
  });
});
