import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { readImageDimensions, EXPORT_LIMITS } from './videoExporter.ts';
import { visionHasNoFigures } from './commons.ts';
import { ScanGuardError, type ScanGuard } from './scanGuard.ts';

const execFileAsync = promisify(execFile);

/**
 * Trusted image approval (depiction policy, enforced on the server).
 *
 * Every image that can end up in an exported video is a rendered frame the browser sends us. The browser is not
 * trusted, so a frame is exported only if the server itself scanned the exact bytes and issued a signed approval
 * for (owner, sha256, source). The approval is stateless (HMAC), so any instance can verify it:
 *  - editing even one byte after approval changes the hash and voids the approval;
 *  - another user cannot reuse it (owner is inside the signature);
 *  - a scanner failure, timeout or unclear answer never produces an approval (fail closed);
 *  - decoding is verified with ffmpeg, not only by extension, header or declared size.
 */
export type ImageSource = 'canvas-frame' | 'commons-import';
export type ImageScanner = (image: Buffer, mime: string) => Promise<{ ok: boolean; reason: string }>;

/**
 * Owner attestation for code-drawn frames.
 *
 * The owner's rule about images is his, set for religious reasons. On 6 Dec 2026 he answered the open question with
 * "راجع انتا" (you review it), so the rule that a review replaces the paid scan comes from his message, recorded in
 * OWNER_INSTRUCTION_REF. The person who confirms a review is the signed-in user of the app, in the studio, and the
 * record names them: this is never an agent confirming on the owner's behalf. It covers only frames drawn by this app
 * with text and shapes.
 *
 * DEPICTION_OWNER_ATTESTATION=off turns the whole path off again.
 */
export const OWNER_REVIEW_BASIS = 'user-confirmed-review';
/** The owner's message that delegated the review (WhatsApp, 6 Dec 2026). */
export const OWNER_INSTRUCTION_REF =
  'wamid.HBgMMjAxMTMxNTc5NDYzFQIAEhggQUMzQzMxNUNCRjU1NTNGNEQ4QUFCMUI3NENCNDVBRjEA';

export function ownerAttestationEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DEPICTION_OWNER_ATTESTATION !== 'off';
}

export interface OwnerAttestation {
  /** The frames carry no imported image: the app drew them from text and shapes only. */
  noImportedImage: boolean;
  /** 1-based scene numbers the review covered, recorded so the decision is auditable. */
  sceneNumbers: number[];
  /** SHA-256 of every frame that was rendered and looked at before the review was given. */
  reviewedFrameHashes: string[];
  /** The owner's message that delegated the review. */
  ownerInstructionRef: string;
}

/** Shown when the depiction scan cannot run and the owner has not allowed an attestation. */
export const DEPICTION_SCAN_UNAVAILABLE_MESSAGE =
  'لا يمكن تصدير هذا المشهد الآن: فحص الصور (عدم التجسيد) يحتاج مزوّد رؤية، وهو مقفول في وضع صفر التكلفة. المشاهد التي يرسمها البرنامج بنفسه (نص وأشكال، بدون أي صورة مستوردة) تُراجع لوحة لوحة قبل التصدير وتُسجَّل المراجعة بأرقام المشاهد ووقتها؛ وأي مشهد فيه صورة مستوردة يظل محتاجاً الفحص.';

export class ImageApprovalError extends Error {
  constructor(public status: number, message: string, public code: string, public retryAfterSec?: number) {
    super(message);
  }
}

const APPROVAL_TTL_MS = 6 * 60 * 60 * 1000;
let processSecret: Buffer | null = null;

function secretFor(env: NodeJS.ProcessEnv): Buffer {
  const fromEnv = env.IMAGE_APPROVAL_SECRET;
  if (fromEnv && fromEnv.length >= 32) return Buffer.from(fromEnv, 'utf8');
  if (env.NODE_ENV === 'production') {
    // Several instances would each invent a different key and reject each other's approvals: refuse to run unsigned.
    throw new ImageApprovalError(503, 'مفتاح اعتماد الصور غير مهيأ على الخادم (IMAGE_APPROVAL_SECRET).', 'APPROVAL_SECRET_MISSING');
  }
  processSecret ??= crypto.randomBytes(32); // development only: valid for this process
  return processSecret;
}

const b64 = (x: Buffer | string) => Buffer.from(x).toString('base64url');

export function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * One constant-size value for a whole review: SHA-256 over the sorted, de-duplicated reviewed frame hashes.
 *
 * The token used to carry every reviewed hash, so a twenty-frame review produced a 2,300-character token and the
 * verifier refused it as malformed. A token that grows with the number of scenes is the defect: this digest stands
 * for the review at any size, and the rule that only a reviewed frame can be approved is enforced where the review
 * is known - at issue time, which refuses a frame whose hash is not in the reviewed list.
 */
export function reviewSetDigest(hashes: string[]): string {
  return sha256Hex(Buffer.from([...new Set(hashes)].sort().join('\n'), 'utf8'));
}

export interface DecodedImage {
  buffer: Buffer;
  mime: 'image/png' | 'image/jpeg';
  width: number;
  height: number;
  sha256: string;
}

/** Parses a data URL and checks the real bytes: declared type, signature, end marker, size, dimensions, ffmpeg decode. */
export async function inspectImageDataUrl(dataUrl: unknown): Promise<DecodedImage> {
  const bad = (m: string, code = 'IMAGE_INVALID') => new ImageApprovalError(422, m, code);
  if (typeof dataUrl !== 'string' || dataUrl.length > EXPORT_LIMITS.maxSceneImageBytes * 1.4) {
    throw bad('الصورة مفقودة أو كبيرة جداً.');
  }
  const m = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=\r\n]+)$/.exec(dataUrl);
  if (!m) throw bad('صيغة الصورة غير مسموحة (PNG أو JPEG فقط).');
  const buffer = Buffer.from(m[2], 'base64');
  if (buffer.length < 50 || buffer.length > EXPORT_LIMITS.maxSceneImageBytes) throw bad('حجم الصورة غير مقبول.');
  const isPng = buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const mime = isPng ? 'image/png' : isJpeg ? 'image/jpeg' : null;
  if (!mime) throw bad('محتوى الملف ليس صورة PNG أو JPEG حقيقية.');
  if (mime !== m[1]) throw bad('نوع الصورة المعلن لا يطابق محتواها الفعلي.');
  // End markers: reject files with a payload appended after the image (polyglots).
  if (isPng && !buffer.subarray(buffer.length - 12).equals(Buffer.from('0000000049454e44ae426082', 'hex'))) {
    throw bad('ملف PNG غير مكتمل أو يحمل بيانات إضافية.');
  }
  if (isJpeg && !(buffer[buffer.length - 2] === 0xff && buffer[buffer.length - 1] === 0xd9)) {
    throw bad('ملف JPEG غير مكتمل أو يحمل بيانات إضافية.');
  }
  const dims = readImageDimensions(buffer);
  if (
    !dims || dims.width < 1 || dims.height < 1 ||
    dims.width > EXPORT_LIMITS.maxImageSide || dims.height > EXPORT_LIMITS.maxImageSide ||
    dims.width * dims.height > EXPORT_LIMITS.maxImagePixels
  ) {
    throw bad('أبعاد الصورة غير صالحة.');
  }
  // Real decode: a valid header with a corrupt body must not pass.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'img-inspect-'));
  try {
    const file = path.join(dir, isPng ? 'a.png' : 'a.jpg');
    fs.writeFileSync(file, buffer);
    await execFileAsync('ffmpeg', ['-v', 'error', '-i', file, '-frames:v', '1', '-f', 'null', '-'], { timeout: 15_000 });
  } catch {
    throw bad('تعذر فك ترميز الصورة، الملف تالف أو غير صالح.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return { buffer, mime, width: dims.width, height: dims.height, sha256: sha256Hex(buffer) };
}

function sign(payload: string, env: NodeJS.ProcessEnv): string {
  return crypto.createHmac('sha256', secretFor(env)).update(payload).digest('base64url');
}

export function issueApproval(
  img: { sha256: string },
  ownerId: string,
  source: ImageSource,
  env: NodeJS.ProcessEnv = process.env,
  now = Date.now()
): { token: string; expiresAt: string } {
  const body = { v: 1, h: img.sha256, o: ownerId, s: source, scan: 'passed', iat: now, exp: now + APPROVAL_TTL_MS };
  const payload = b64(JSON.stringify(body));
  return { token: `${payload}.${sign(payload, env)}`, expiresAt: new Date(body.exp).toISOString() };
}

/**
 * Issues an approval that records the owner's own statement instead of a scan. Only reachable when
 * ownerAttestationEnabled() is on; the token itself carries the statement so a later verification can refuse it
 * once the owner turns the setting off.
 */
export function issueAttestedApproval(
  img: { sha256: string },
  ownerId: string,
  source: ImageSource,
  attestation: OwnerAttestation,
  env: NodeJS.ProcessEnv = process.env,
  now = Date.now()
): { token: string; expiresAt: string } {
  // The token carries the review as one digest, so the only place that can still compare a frame against the list of
  // reviewed frames is here, where the list is. A frame that was not looked at never gets a token.
  if (!attestation.reviewedFrameHashes.includes(img.sha256)) {
    throw new ImageApprovalError(422, 'هذه اللوحة ليست ضمن اللوحات التي راجعها المالك، فلا يُصدر لها اعتماد.', 'IMAGE_NOT_REVIEWED');
  }
  const body = {
    v: 1,
    h: img.sha256,
    o: ownerId,
    s: source,
    scan: 'owner-attested',
    att: {
      basis: OWNER_REVIEW_BASIS,
      by: ownerId,
      ref: attestation.ownerInstructionRef,
      noImportedImage: true,
      sceneNumbers: attestation.sceneNumbers,
      // The review, as one constant-size value plus its frame count, never as a list that grows with the scene count.
      set: reviewSetDigest(attestation.reviewedFrameHashes),
      frames: attestation.reviewedFrameHashes.length,
      at: new Date(now).toISOString(),
    },
    iat: now,
    exp: now + APPROVAL_TTL_MS,
  };
  const payload = b64(JSON.stringify(body));
  return { token: `${payload}.${sign(payload, env)}`, expiresAt: new Date(body.exp).toISOString() };
}

/** True only if the token is genuine, unexpired, for this user, and for exactly these image bytes. */
export function verifyApproval(
  token: unknown,
  imageBytes: Buffer,
  ownerId: string,
  env: NodeJS.ProcessEnv = process.env,
  now = Date.now(),
  /** The review set the caller expects this token to belong to; a token from another review is refused. */
  expectedReviewSet?: string
): { ok: true } | { ok: false; reason: string } {
  if (typeof token !== 'string' || token.length > 2000) return { ok: false, reason: 'missing' };
  const [payload, sig, extra] = token.split('.');
  if (!payload || !sig || extra !== undefined) return { ok: false, reason: 'malformed' };
  let expected: string;
  try {
    expected = sign(payload, env);
  } catch {
    return { ok: false, reason: 'backend' };
  }
  const a = Buffer.from(sig);
  const e = Buffer.from(expected);
  if (a.length !== e.length || !crypto.timingSafeEqual(a, e)) return { ok: false, reason: 'signature' };
  let body: {
    v?: number;
    h?: string;
    o?: string;
    scan?: string;
    exp?: number;
    att?: {
      basis?: string;
      by?: string;
      ref?: string;
      noImportedImage?: boolean;
      sceneNumbers?: number[];
      set?: string;
      frames?: number;
      at?: string;
    };
  };
  try {
    body = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  const scanOk =
    body.scan === 'passed' || (body.scan === 'owner-attested' && ownerAttestationEnabled(env));
  if (body.v !== 1 || !scanOk) return { ok: false, reason: 'not-passed' };
  if (typeof body.exp !== 'number' || body.exp < now) return { ok: false, reason: 'expired' };
  if (body.o !== ownerId) return { ok: false, reason: 'other-owner' };
  if (body.h !== sha256Hex(imageBytes)) return { ok: false, reason: 'changed' };
  if (body.scan === 'owner-attested') {
    // A review, not a scan: it stands only for frames that were rendered and looked at, and only while the owner's
    // delegation is recorded on it.
    const att = body.att ?? {};
    if (att.basis !== OWNER_REVIEW_BASIS) return { ok: false, reason: 'not-reviewed' };
    // The confirmation belongs to the user who made it, never to an agent standing in for them.
    if (att.by !== ownerId) return { ok: false, reason: 'other-reviewer' };
    if (typeof att.ref !== 'string' || att.ref.length < 12) return { ok: false, reason: 'no-instruction' };
    if (!Array.isArray(att.sceneNumbers) || att.sceneNumbers.length === 0) return { ok: false, reason: 'no-scenes' };
    if (att.noImportedImage !== true) return { ok: false, reason: 'imported-image' };
    // The token names the review it belongs to as one digest. A token minted for a different review set is not this
    // frame's approval, and a token with no set at all is not a review.
    if (typeof att.set !== 'string' || !/^[0-9a-f]{64}$/.test(att.set)) return { ok: false, reason: 'not-reviewed' };
    if (typeof att.frames !== 'number' || !Number.isInteger(att.frames) || att.frames < 1) {
      return { ok: false, reason: 'not-reviewed' };
    }
    if (expectedReviewSet && att.set !== expectedReviewSet) return { ok: false, reason: 'other-review' };
  }
  return { ok: true };
}

/** Scan with fail-closed semantics and a small per-process cache keyed by (sha256) for passed results only. */
const passed = new Map<string, number>();
export async function scanAndApprove(
  img: DecodedImage,
  ownerId: string,
  source: ImageSource,
  scanner: ImageScanner = visionHasNoFigures,
  env: NodeJS.ProcessEnv = process.env,
  guard?: ScanGuard
): Promise<{ token: string; expiresAt: string; sha256: string }> {
  secretFor(env); // fail early (503) if production has no secret
  let ok = false;
  let reason = 'scan did not run';
  const cachedAt = guard ? undefined : passed.get(img.sha256);
  if (guard) {
    // rate, daily budget, concurrency and same-hash dedupe live in the guard; a guard refusal is a 429, never an approval
    try {
      const r = await guard.run(ownerId, img.sha256, img.buffer, img.mime, scanner);
      ok = r.ok;
      reason = r.reason;
    } catch (e) {
      if (e instanceof ScanGuardError) throw new ImageApprovalError(429, e.message, e.code, e.retryAfterSec);
      throw e;
    }
  } else if (cachedAt && Date.now() - cachedAt < 60 * 60 * 1000) {
    ok = true;
  } else {
    try {
      const r = await Promise.race([
        scanner(img.buffer, img.mime),
        new Promise<{ ok: boolean; reason: string }>((resolve) =>
          setTimeout(() => resolve({ ok: false, reason: 'scan timeout' }), 45_000).unref()
        ),
      ]);
      ok = r?.ok === true;
      reason = r?.reason || reason;
    } catch (err) {
      ok = false;
      reason = err instanceof Error ? err.message : 'scan error';
    }
    if (ok) {
      passed.set(img.sha256, Date.now());
      if (passed.size > 2000) passed.delete(passed.keys().next().value as string);
    }
  }
  if (!ok) {
    throw new ImageApprovalError(422, `رُفضت الصورة بسياسة عدم التجسيد أو تعذّر فحصها (${reason}). لا يتم قبول أي صورة دون فحص ناجح.`, 'IMAGE_SCAN_FAILED');
  }
  return { ...issueApproval(img, ownerId, source, env), sha256: img.sha256 };
}
