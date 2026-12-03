import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import firebaseConfig from '../firebase-applet-config.json' with { type: 'json' };
import {
  defaultTenantRegistry,
  getTenantPaths,
  isValidSafeTenantId,
  type AccountStatus,
  type MediaCategory,
  type TenantRegistryStore,
  type TenantRole,
} from './tenantRegistry.ts';

export interface VerifiedCaller {
  uid: string;
  email: string;
  emailVerified: boolean;
  displayName: string;
  role: TenantRole;
  accountStatus: AccountStatus;
}

declare global {
  namespace Express {
    interface Request {
      auth?: VerifiedCaller;
    }
  }
}

export interface FirebaseIdTokenClaims {
  aud: string;
  iss: string;
  sub: string;
  exp: number;
  iat: number;
  auth_time?: number;
  email?: string;
  email_verified?: boolean;
  name?: string;
  user_id?: string;
}

export type TokenVerifierFn = (token: string) => Promise<FirebaseIdTokenClaims>;

const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

let cachedCerts: { certs: Record<string, string>; expiresAtMs: number } | null = null;

async function fetchGooglePublicCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (cachedCerts && cachedCerts.expiresAtMs > now) {
    return cachedCerts.certs;
  }

  const response = await fetch(GOOGLE_CERTS_URL);
  if (!response.ok) {
    throw new Error(`فشل جلب مفاتيح التحقق العامة من Google (${response.status}).`);
  }

  const certs = (await response.json()) as Record<string, string>;
  const cacheControl = response.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Math.max(60, parseInt(maxAgeMatch[1], 10)) : 3600;

  cachedCerts = {
    certs,
    expiresAtMs: now + maxAgeSec * 1000,
  };
  return certs;
}

function decodeBase64UrlJson<T>(segment: string): T {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const jsonStr = Buffer.from(padded, 'base64').toString('utf8');
  return JSON.parse(jsonStr) as T;
}

function base64UrlToBuffer(segment: string): Buffer {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  return Buffer.from(padded, 'base64');
}

export function isValidSafeId(id: unknown): id is string {
  return isValidSafeTenantId(id);
}

export async function verifyFirebaseJwtWithPublicKeys(
  token: string,
  certsProvider: () => Promise<Record<string, string>> = fetchGooglePublicCerts,
  expectedProjectId = firebaseConfig.projectId
): Promise<FirebaseIdTokenClaims> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('صيغة رمز المصادقة غير صالحة.');
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  let header: { alg?: string; kid?: string };
  let claims: FirebaseIdTokenClaims;
  try {
    header = decodeBase64UrlJson<{ alg?: string; kid?: string }>(headerB64);
    claims = decodeBase64UrlJson<FirebaseIdTokenClaims>(payloadB64);
  } catch {
    throw new Error('تعذر قراءة بيانات رمز المصادقة.');
  }

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('خوارزمية توقيع التوكن غير معتمدة.');
  }

  const certs = await certsProvider();
  const certPem = certs[header.kid];
  if (!certPem) {
    if (certsProvider === fetchGooglePublicCerts) {
      cachedCerts = null;
    }
    const refreshed = await certsProvider();
    if (!refreshed[header.kid]) {
      throw new Error('مفتاح التوقيع غير موجود في قائمة شهادات Google المعتمدة.');
    }
    return verifySignatureAndClaims(
      header.kid,
      refreshed[header.kid],
      headerB64,
      payloadB64,
      signatureB64,
      claims,
      expectedProjectId
    );
  }

  return verifySignatureAndClaims(header.kid, certPem, headerB64, payloadB64, signatureB64, claims, expectedProjectId);
}

function verifySignatureAndClaims(
  _kid: string,
  certOrPem: string,
  headerB64: string,
  payloadB64: string,
  signatureB64: string,
  claims: FirebaseIdTokenClaims,
  expectedProjectId: string
): FirebaseIdTokenClaims {
  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();

  const signature = base64UrlToBuffer(signatureB64);
  const valid = verifier.verify(certOrPem, signature);
  if (!valid) {
    throw new Error('توقيع التوكن غير صحيح.');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const expectedIssuer = `https://securetoken.google.com/${expectedProjectId}`;

  if (claims.aud !== expectedProjectId) {
    throw new Error('معرّف المشروع (aud) في التوكن غير مطابق.');
  }
  if (claims.iss !== expectedIssuer) {
    throw new Error('مصدر التوكن (iss) غير مطابق.');
  }
  if (!isValidSafeId(claims.sub)) {
    throw new Error('معرّف المستخدم (sub) غير صالح.');
  }
  if (typeof claims.exp !== 'number' || claims.exp <= nowSec) {
    throw new Error('انتهت صلاحية جلسة المصادقة. يرجى تحديث الجلسة.');
  }
  if (typeof claims.iat !== 'number' || claims.iat > nowSec + 300) {
    throw new Error('توقيت إصدار التوكن غير صالح.');
  }
  if (typeof claims.auth_time === 'number' && claims.auth_time > nowSec + 300) {
    throw new Error('توقيت المصادقة غير صالح.');
  }
  if (claims.email_verified !== true) {
    throw new Error('البريد الإلكتروني للحساب غير موثق.');
  }

  return claims;
}

/**
 * Optional revocation and disabled-account check for ID tokens, without adding the firebase-admin SDK.
 * After the local signature/aud/iss/exp check, it asks the Identity Toolkit REST API (accounts:lookup, public web API
 * key) whether the account still exists, is not disabled, and the token was issued after the account's `validSince`
 * (set when refresh tokens are revoked). Results are cached per uid and token issue time for `ttlMs` so it costs
 * one lookup per user per minute, not one per request. Fail mode when the lookup itself fails: 'closed' (default,
 * refuse) or 'open' (accept the locally verified token).
 */
export function createRevocationCheckedVerifier(
  base: TokenVerifierFn,
  opts: { apiKey: string; fetchFn?: typeof fetch; ttlMs?: number; failMode?: 'closed' | 'open'; now?: () => number }
): TokenVerifierFn {
  const fetchFn = opts.fetchFn ?? fetch;
  const ttl = opts.ttlMs ?? 60_000;
  const now = opts.now ?? Date.now;
  const cache = new Map<string, number>();
  return async (token) => {
    const claims = await base(token);
    const key = `${claims.sub}:${claims.iat}`;
    const hit = cache.get(key);
    if (hit && hit > now()) return claims;
    let user: { disabled?: boolean; validSince?: string } | undefined;
    try {
      const res = await fetchFn(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(opts.apiKey)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: token }),
        signal: AbortSignal.timeout(5000),
      });
      if (res.status === 400) {
        // Identity Toolkit answers 400 for a revoked, expired or disabled-user token (INVALID_ID_TOKEN, USER_NOT_FOUND, USER_DISABLED).
        throw new Error('تم إلغاء جلسة المصادقة أو تعطيل الحساب. سجّل الدخول من جديد.');
      }
      if (!res.ok) throw new LookupUnavailable(`lookup ${res.status}`);
      user = ((await res.json()) as { users?: Array<{ disabled?: boolean; validSince?: string }> }).users?.[0];
    } catch (e) {
      if (!(e instanceof LookupUnavailable) && e instanceof Error && e.message.startsWith('تم إلغاء')) throw e;
      if ((opts.failMode ?? 'closed') === 'open') return claims;
      throw new Error('تعذر التحقق من حالة الحساب الآن. حاول بعد قليل.');
    }
    if (!user) throw new Error('الحساب غير موجود.');
    if (user.disabled) throw new Error('هذا الحساب معطّل.');
    const validSince = Number(user.validSince ?? 0);
    if (validSince && claims.iat < validSince) throw new Error('تم إلغاء جلسة المصادقة. سجّل الدخول من جديد.');
    cache.set(key, now() + ttl);
    if (cache.size > 5000) for (const [k, v] of cache) if (v <= now()) cache.delete(k);
    return claims;
  };
}
class LookupUnavailable extends Error {}

export interface MediaTicketPayload {
  uid: string;
  mediaType: MediaCategory;
  fileName: string;
  exp: number;
}

export function signMediaTicket(
  payload: Omit<MediaTicketPayload, 'exp'>,
  secret: string,
  ttlSeconds = 600
): string {
  const fullPayload: MediaTicketPayload = {
    uid: payload.uid,
    mediaType: payload.mediaType,
    fileName: path.basename(payload.fileName),
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const encoded = Buffer.from(JSON.stringify(fullPayload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyMediaTicket(token: string, secret: string): MediaTicketPayload {
  const parts = token.split('.');
  if (parts.length !== 2) {
    throw new Error('تذكرة الوسائط غير صالحة.');
  }
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    throw new Error('توقيع تذكرة الوسائط غير صحيح.');
  }

  const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as MediaTicketPayload;
  const nowSec = Math.floor(Date.now() / 1000);
  if (!isValidSafeId(parsed.uid) || !parsed.mediaType || !parsed.fileName || parsed.exp <= nowSec) {
    throw new Error('انتهت صلاحية تذكرة الوصول للملف.');
  }
  return parsed;
}

/**
 * Single source of truth for "who is an admin": the Firestore document admins/{uid}, the same document
 * firestore.rules checks. The server reads it AS THE CALLER (their own ID token), which the rules allow
 * (owner get), so no service-account secret is needed. Fails closed: any error means "not confirmed".
 * Positive answers are cached briefly; negative answers for a shorter time so a new admin works fast.
 */
export type AdminLookupFn = (uid: string, idToken: string) => Promise<boolean>;

export function createFirestoreAdminLookup(opts?: {
  fetchImpl?: typeof fetch;
  /** Override for the Firestore emulator (e.g. http://127.0.0.1:8181). Production uses Google's endpoint. */
  baseUrl?: string;
  projectId?: string;
  databaseId?: string;
  positiveTtlMs?: number;
  negativeTtlMs?: number;
  now?: () => number;
}): AdminLookupFn {
  const doFetch = opts?.fetchImpl ?? fetch;
  const baseUrl = (opts?.baseUrl ?? (process.env.FIRESTORE_EMULATOR_HOST ? `http://${process.env.FIRESTORE_EMULATOR_HOST}` : 'https://firestore.googleapis.com')).replace(/\/$/, '');
  const projectId = opts?.projectId ?? firebaseConfig.projectId;
  const databaseId = opts?.databaseId ?? (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId ?? '(default)';
  const posTtl = opts?.positiveTtlMs ?? 60_000; // revoking admins/{uid} takes effect within this time
  const negTtl = opts?.negativeTtlMs ?? 30_000;
  const now = opts?.now ?? Date.now;
  const cache = new Map<string, { value: boolean; until: number }>();
  return async (uid, idToken) => {
    if (!isValidSafeId(uid)) return false;
    const hit = cache.get(uid);
    if (hit && hit.until > now()) return hit.value;
    let value = false;
    try {
      const url = `${baseUrl}/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents/admins/${encodeURIComponent(uid)}`;
      const res = await doFetch(url, { headers: { Authorization: `Bearer ${idToken}` } });
      value = res.status === 200;
    } catch {
      value = false;
    }
    if (cache.size > 5000) cache.clear();
    cache.set(uid, { value, until: now() + (value ? posTtl : negTtl) });
    return value;
  };
}

export function createSecurityMiddleware(options?: {
  adminLookup?: AdminLookupFn;
  registry?: TenantRegistryStore;
  verifyToken?: TokenVerifierFn;
}) {
  const registry = options?.registry ?? defaultTenantRegistry;
  const adminLookup = options?.adminLookup;
  const localVerifier: TokenVerifierFn = (token) => verifyFirebaseJwtWithPublicKeys(token);
  const verifyToken: TokenVerifierFn =
    options?.verifyToken ??
    (process.env.CHECK_TOKEN_REVOCATION === 'true'
      ? createRevocationCheckedVerifier(localVerifier, {
          apiKey: firebaseConfig.apiKey,
          failMode: process.env.TOKEN_REVOCATION_FAIL_MODE === 'open' ? 'open' : 'closed',
        })
      : localVerifier);

  async function authenticateBearer(req: Request, allowSuspended = false): Promise<VerifiedCaller> {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      const err = new Error('مطلوب تسجيل الدخول وتمرير رمز المصادقة (Bearer Token).') as Error & { status?: number };
      err.status = 401;
      throw err;
    }

    const token = header.slice('Bearer '.length).trim();
    if (!token) {
      const err = new Error('رمز المصادقة فارغ.') as Error & { status?: number };
      err.status = 401;
      throw err;
    }

    let claims: FirebaseIdTokenClaims;
    try {
      claims = await verifyToken(token);
    } catch (verifyErr) {
      const err = new Error(
        verifyErr instanceof Error ? verifyErr.message : 'فشل التحقق من رمز المصادقة.'
      ) as Error & { status?: number };
      err.status = 401;
      throw err;
    }

    const tenant = registry.resolveOrCreateTenant({
      uid: claims.sub,
      email: claims.email || '',
      emailVerified: Boolean(claims.email_verified),
      displayName: claims.name,
    });

    if (!allowSuspended && tenant.accountStatus === 'suspended') {
      const err = new Error('تم تعطيل هذا الحساب من قبل إدارة المنصة ولا يمكنه الوصول إلى الخدمة.') as Error & {
        status?: number;
        code?: string;
      };
      err.status = 403;
      err.code = 'ACCOUNT_SUSPENDED';
      throw err;
    }

    // Effective role. Admin is decided ONLY by the admins/{uid} document (single source of truth),
    // checked for every verified caller. The local registry role is never a precondition and a stored
    // 'admin' value is ignored. Without a lookup nobody is admin (fail closed).
    const isAdminConfirmed = adminLookup ? await adminLookup(tenant.uid, token) : false;
    const effectiveRole: TenantRole = isAdminConfirmed ? 'admin' : tenant.role === 'admin' ? 'creator' : tenant.role;

    return {
      uid: tenant.uid,
      email: tenant.email,
      emailVerified: Boolean(claims.email_verified),
      displayName: tenant.displayName,
      role: effectiveRole,
      accountStatus: tenant.accountStatus,
    };
  }

  function requireAuth(allowSuspended = false) {
    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        if (req.auth) { next(); return; } // already authenticated earlier in this request (user-keyed limiter)
        req.auth = await authenticateBearer(req, allowSuspended);
        next();
      } catch (err) {
        const e = err as Error & { status?: number; code?: string };
        res.status(e.status || 401).json({
          error: e.message || 'غير مصرح بالوصول.',
          ...(e.code ? { code: e.code } : {}),
        });
      }
    };
  }

  function requireRole(...allowedRoles: TenantRole[]) {
    return (req: Request, res: Response, next: NextFunction): void => {
      if (!req.auth) {
        res.status(401).json({ error: 'مطلوب تسجيل الدخول.' });
        return;
      }
      if (req.auth.accountStatus === 'suspended') {
        res.status(403).json({ error: 'الحساب معطل.', code: 'ACCOUNT_SUSPENDED' });
        return;
      }
      if (!allowedRoles.includes(req.auth.role)) {
        res.status(403).json({
          error: 'ليست لديك الصلاحية الكافية لتنفيذ هذا الإجراء.',
          requiredRoles: allowedRoles,
          currentRole: req.auth.role,
        });
        return;
      }
      next();
    };
  }

  function assertMediaOwnership(
    mediaType: MediaCategory,
    fileName: string,
    caller: VerifiedCaller
  ): boolean {
    const asset = registry.getMediaAsset(mediaType, fileName);
    if (!asset) {
      return false;
    }
    if (asset.ownerId === caller.uid) return true;
    if (caller.role === 'admin') {
      registry.logAdminAccess({
        adminUid: caller.uid,
        adminEmail: caller.email,
        action: 'SUPPORT_MEDIA_ACCESS',
        targetTenantUid: asset.ownerId,
        details: `${mediaType}/${path.basename(fileName)}`,
      });
      return true;
    }
    return false;
  }

  function resolveTenantMediaFilePath(
    mediaType: MediaCategory,
    fileName: string,
    ownerId: string
  ): string | null {
    if (!isValidSafeId(ownerId)) return null;
    const tenantDirs = getTenantPaths(registry.getDataDir(), ownerId);
    const targetDir = tenantDirs[mediaType];
    return resolveSafeFilePath(targetDir, fileName);
  }

  function parseMediaUrlParts(
    rawUrl: string
  ): { mediaType: MediaCategory; fileName: string } | null {
    const clean = rawUrl.split('?')[0].trim();
    const match = clean.match(/^\/media\/(books|audio|videos|images|exports)\/([^/\\]+)$/);
    if (!match) return null;
    const mediaType = match[1] as MediaCategory;
    const fileName = match[2];
    if (!fileName || fileName.includes('..') || fileName.includes('\0')) return null;
    return { mediaType, fileName };
  }

  function resolveSafeFilePath(baseDir: string, rawFileName: string): string | null {
    if (
      !rawFileName ||
      rawFileName.includes('..') ||
      rawFileName.includes('/') ||
      rawFileName.includes('\\') ||
      rawFileName.includes('\0')
    ) {
      return null;
    }
    const baseResolved = path.resolve(baseDir);
    const target = path.resolve(baseResolved, rawFileName);
    if (!target.startsWith(baseResolved + path.sep)) {
      return null;
    }
    return target;
  }

  async function resolveMediaCaller(
    req: Request,
    mediaType: MediaCategory,
    fileName: string
  ): Promise<VerifiedCaller> {
    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
      return authenticateBearer(req, false);
    }

    const mt = typeof req.query.mt === 'string' ? req.query.mt : '';
    if (!mt) {
      const err = new Error('الوصول المباشر للوسائط مرفوض. مطلوب مصادقة.') as Error & { status?: number };
      err.status = 401;
      throw err;
    }

    let payload: MediaTicketPayload;
    try {
      payload = verifyMediaTicket(mt, registry.getMediaTicketSecret());
    } catch (tErr) {
      const err = new Error(tErr instanceof Error ? tErr.message : 'تذكرة وسائط غير صالحة.') as Error & {
        status?: number;
      };
      err.status = 401;
      throw err;
    }

    if (payload.mediaType !== mediaType || path.basename(payload.fileName) !== path.basename(fileName)) {
      const err = new Error('تذكرة الوسائط لا تطابق الملف المطلوب.') as Error & { status?: number };
      err.status = 403;
      throw err;
    }

    const tenant = registry.getTenant(payload.uid);
    if (!tenant) {
      const err = new Error('الحساب غير مسجل أو انتهت الجلسة.') as Error & { status?: number };
      err.status = 401;
      throw err;
    }

    if (tenant.accountStatus === 'suspended') {
      const err = new Error('تم تعطيل هذا الحساب ولا يمكنه الوصول إلى الملفات.') as Error & {
        status?: number;
        code?: string;
      };
      err.status = 403;
      err.code = 'ACCOUNT_SUSPENDED';
      throw err;
    }

    return {
      uid: tenant.uid,
      email: tenant.email,
      emailVerified: true,
      displayName: tenant.displayName,
      role: tenant.role,
      accountStatus: tenant.accountStatus,
    };
  }

  return {
    registry,
    requireAuth,
    requireRole,
    assertMediaOwnership,
    resolveTenantMediaFilePath,
    parseMediaUrlParts,
    resolveSafeFilePath,
    resolveMediaCaller,
    signTicketForCaller: (caller: VerifiedCaller, mediaType: MediaCategory, fileName: string) =>
      signMediaTicket(
        { uid: caller.uid, mediaType, fileName: path.basename(fileName) },
        registry.getMediaTicketSecret(),
        600
      ),
  };
}

export function streamMediaFileWithRange(req: Request, res: Response, filePath: string): void {
  if (!fs.existsSync(filePath)) {
    res.status(404).json({ error: 'الملف المطلوب غير موجود.' });
    return;
  }

  const stat = fs.statSync(filePath);
  if (!stat.isFile()) {
    res.status(404).json({ error: 'المسار المطلوب ليس ملفاً.' });
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const mimeMap: Record<string, string> = {
    '.pdf': 'application/pdf',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.doc': 'application/msword',
    '.txt': 'text/plain; charset=utf-8',
    '.wav': 'audio/wav',
    '.mp3': 'audio/mpeg',
    '.m4a': 'audio/mp4',
    '.ogg': 'audio/ogg',
    '.mp4': 'video/mp4',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
  };
  const contentType = mimeMap[ext] || 'application/octet-stream';
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Accept-Ranges', 'bytes');

  const range = req.headers.range;
  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end >= stat.size || start > end) {
      res.status(416).setHeader('Content-Range', `bytes */${stat.size}`).end();
      return;
    }
    const chunkSize = end - start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Content-Length': chunkSize,
      'Content-Type': contentType,
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, {
    'Content-Length': stat.size,
    'Content-Type': contentType,
  });
  fs.createReadStream(filePath).pipe(res);
}
