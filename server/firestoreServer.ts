import crypto from 'crypto';
import fs from 'fs';
import firebaseConfig from '../firebase-applet-config.json' with { type: 'json' };

/**
 * Minimal trusted Firestore client for the server (REST, no extra dependency).
 *
 * Why it exists: some fields (review status, verification ratio, approval, publish state) must only be written
 * by the server, never by the browser. Firestore rules deny those writes to every client, and the server writes
 * them here with its own credentials, which bypass the rules.
 *
 * Credentials (first match wins):
 *  1. Firestore emulator (FIRESTORE_EMULATOR_HOST): admin bypass token, for tests and local development.
 *  2. FIREBASE_SERVICE_ACCOUNT_JSON (the JSON text) or GOOGLE_APPLICATION_CREDENTIALS (file path): a Firebase
 *     service-account key. Free, but it is a secret: keep it in the host's secret store, never in the repo.
 *  3. Google metadata server (Cloud Run / GCE service account) with no secret at all.
 * When none is available the client reports isConfigured() === false and every trusted write fails closed.
 */
export type FsValue = string | number | boolean | null | Date | FsValue[] | { [k: string]: FsValue };
export type FsDoc = { [k: string]: unknown };

export class FirestoreUnavailableError extends Error {
  status = 503;
  constructor(message = 'خدمة Firestore على الخادم غير مهيأة (مطلوب Service Account). لا يمكن تنفيذ هذه العملية.') {
    super(message);
  }
}
export class FirestoreConflictError extends Error {
  status = 409;
}
class TxAborted extends Error {}

/** A read-write transaction. Reads are consistent; writes are buffered and applied atomically at commit. */
export interface FsTransaction {
  get(path: string): Promise<FsDoc | null>;
  /** Updates only `fields`. The document must exist at commit time. */
  patch(path: string, fields: Record<string, FsValue>): void;
  /** Creates a new document. Fails the whole transaction if it already exists. */
  create(path: string, fields: Record<string, FsValue>): void;
}

export interface TrustedFirestore {
  /**
   * Runs `fn` in a Firestore transaction (all writes commit together or not at all). Retried when another
   * writer touched the same documents first. A thrown error aborts the transaction and nothing is written.
   */
  transact<T>(fn: (tx: FsTransaction) => Promise<T>): Promise<T>;
  isConfigured(): boolean;
  getDoc(path: string): Promise<FsDoc | null>;
  /** Writes only `fields` (others untouched). With `mustExist` the doc must already exist. */
  patchDoc(path: string, fields: Record<string, FsValue>, opts?: { mustExist?: boolean }): Promise<void>;
  setDoc(path: string, fields: Record<string, FsValue>): Promise<void>;
  deleteDoc(path: string): Promise<void>;
  /** Atomically adds `delta` to an integer field (creating the doc) and returns the new value. Shared across instances. */
  incrementDoc(path: string, field: string, delta: number, extra?: Record<string, FsValue>): Promise<number>;
}

export function encodeValue(v: FsValue): Record<string, unknown> {
  if (v === null) return { nullValue: null };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(encodeValue) } };
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, encodeValue(x as FsValue)])) } };
}

export function decodeValue(v: Record<string, unknown>): unknown {
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('nullValue' in v) return null;
  if ('arrayValue' in v) return ((v.arrayValue as { values?: Record<string, unknown>[] }).values ?? []).map(decodeValue);
  if ('mapValue' in v) return decodeFields((v.mapValue as { fields?: Record<string, Record<string, unknown>> }).fields ?? {});
  return undefined;
}
export function decodeFields(fields: Record<string, Record<string, unknown>>): FsDoc {
  return Object.fromEntries(Object.entries(fields).map(([k, x]) => [k, decodeValue(x)]));
}

type TokenProvider = () => Promise<string>;

function b64url(buf: Buffer | string): string {
  return Buffer.from(buf).toString('base64url');
}

function serviceAccountTokenProvider(sa: { client_email: string; private_key: string; token_uri?: string }): TokenProvider {
  let cached: { token: string; exp: number } | null = null;
  return async () => {
    const now = Math.floor(Date.now() / 1000);
    if (cached && cached.exp - 60 > now) return cached.token;
    const tokenUri = sa.token_uri || 'https://oauth2.googleapis.com/token';
    const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claim = b64url(
      JSON.stringify({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/datastore', aud: tokenUri, iat: now, exp: now + 3600 })
    );
    const sig = crypto.createSign('RSA-SHA256').update(`${header}.${claim}`).sign(sa.private_key).toString('base64url');
    const res = await fetch(tokenUri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${header}.${claim}.${sig}` }),
    });
    if (!res.ok) throw new FirestoreUnavailableError(`تعذر الحصول على توكن Service Account (${res.status}).`);
    const json = (await res.json()) as { access_token: string; expires_in: number };
    cached = { token: json.access_token, exp: now + json.expires_in };
    return cached.token;
  };
}

function metadataTokenProvider(): TokenProvider {
  let cached: { token: string; exp: number } | null = null;
  return async () => {
    const now = Math.floor(Date.now() / 1000);
    if (cached && cached.exp - 60 > now) return cached.token;
    const res = await fetch('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', {
      headers: { 'Metadata-Flavor': 'Google' },
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) throw new FirestoreUnavailableError();
    const json = (await res.json()) as { access_token: string; expires_in: number };
    cached = { token: json.access_token, exp: now + json.expires_in };
    return cached.token;
  };
}

export function createTrustedFirestore(opts?: {
  projectId?: string;
  databaseId?: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}): TrustedFirestore {
  const env = opts?.env ?? process.env;
  const doFetch = opts?.fetchImpl ?? fetch;
  const projectId = opts?.projectId ?? firebaseConfig.projectId;
  const databaseId = opts?.databaseId ?? (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId ?? '(default)';

  let base = 'https://firestore.googleapis.com';
  let tokenProvider: TokenProvider | null = null;
  if (env.FIRESTORE_EMULATOR_HOST) {
    base = `http://${env.FIRESTORE_EMULATOR_HOST.replace(/^https?:\/\//, '')}`;
    tokenProvider = async () => 'owner';
  } else if (env.FIREBASE_SERVICE_ACCOUNT_JSON || env.GOOGLE_APPLICATION_CREDENTIALS) {
    try {
      const raw = env.FIREBASE_SERVICE_ACCOUNT_JSON || fs.readFileSync(env.GOOGLE_APPLICATION_CREDENTIALS as string, 'utf8');
      const sa = JSON.parse(raw) as { client_email?: string; private_key?: string; token_uri?: string };
      if (sa.client_email && sa.private_key) {
        tokenProvider = serviceAccountTokenProvider({ client_email: sa.client_email, private_key: sa.private_key, token_uri: sa.token_uri });
      }
    } catch {
      tokenProvider = null;
    }
  } else if (env.K_SERVICE || env.FIRESTORE_USE_METADATA_TOKEN === '1') {
    tokenProvider = metadataTokenProvider();
  }

  const docUrl = (p: string) => {
    if (!/^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/.test(p) || p.split('/').length % 2 !== 0) {
      throw new Error('Invalid Firestore document path.');
    }
    return `${base}/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents/${p}`;
  };

  async function call(method: string, url: string, body?: unknown): Promise<Response> {
    if (!tokenProvider) throw new FirestoreUnavailableError();
    let token: string;
    try {
      token = await tokenProvider();
    } catch (e) {
      throw e instanceof FirestoreUnavailableError ? e : new FirestoreUnavailableError();
    }
    return doFetch(url, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15_000),
    });
  }

  const dbName = `projects/${projectId}/databases/${databaseId}`;
  const dbUrl = `${base}/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}`;

  return {
    isConfigured: () => tokenProvider !== null,
    async transact<T>(fn: (tx: FsTransaction) => Promise<T>): Promise<T> {
      const MAX_ATTEMPTS = 10;
      for (let attempt = 1; ; attempt++) {
        const begin = await call('POST', `${dbUrl}/documents:beginTransaction`, { options: { readWrite: {} } });
        if (!begin.ok) throw new Error(`Firestore transaction start failed (${begin.status}).`);
        const txId = ((await begin.json()) as { transaction: string }).transaction;
        const writes: Array<Record<string, unknown>> = [];
        const tx: FsTransaction = {
          async get(p) {
            docUrl(p);
            const res = await call('POST', `${dbUrl}/documents:batchGet`, { documents: [`${dbName}/documents/${p}`], transaction: txId });
            if (res.status === 409) throw new TxAborted();
            if (!res.ok) {
              if (/ABORTED/.test(await res.text())) throw new TxAborted();
              throw new Error(`Firestore read failed (${res.status}).`);
            }
            const rows = (await res.json()) as Array<{ found?: { fields?: Record<string, Record<string, unknown>> } }>;
            const found = rows.find((r) => r.found)?.found;
            return found ? decodeFields(found.fields ?? {}) : null;
          },
          patch(p, fields) {
            docUrl(p);
            const keys = Object.keys(fields);
            writes.push({
              update: { name: `${dbName}/documents/${p}`, fields: Object.fromEntries(keys.map((k) => [k, encodeValue(fields[k])])) },
              updateMask: { fieldPaths: keys },
              currentDocument: { exists: true },
            });
          },
          create(p, fields) {
            docUrl(p);
            writes.push({
              update: { name: `${dbName}/documents/${p}`, fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, encodeValue(v)])) },
              currentDocument: { exists: false },
            });
          },
        };
        let result: T;
        try {
          result = await fn(tx);
        } catch (e) {
          await call('POST', `${dbUrl}/documents:rollback`, { transaction: txId }).catch(() => undefined);
          if (e instanceof TxAborted && attempt < MAX_ATTEMPTS) {
            await new Promise((r) => setTimeout(r, 20 * attempt + Math.random() * 30));
            continue;
          }
          throw e instanceof TxAborted ? new FirestoreConflictError('تعذر إتمام العملية بسبب تعارض، أعد المحاولة.') : e;
        }
        const commit = await call('POST', `${dbUrl}/documents:commit`, { writes, transaction: txId });
        if (commit.ok) return result;
        const text = await commit.text();
        if ((commit.status === 409 || /ABORTED/.test(text)) && attempt < MAX_ATTEMPTS) {
          await new Promise((r) => setTimeout(r, 20 * attempt + Math.random() * 30));
          continue;
        }
        if (commit.status === 409 || commit.status === 400 || commit.status === 404) {
          if (/ALREADY_EXISTS|FAILED_PRECONDITION|NOT_FOUND/i.test(text)) throw new FirestoreConflictError('تعارض في الكتابة: حالة المستند تغيّرت.');
        }
        throw new Error(`Firestore commit failed (${commit.status}).`);
      }
    },
    async getDoc(p) {
      const res = await call('GET', docUrl(p));
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`Firestore read failed (${res.status}).`);
      const json = (await res.json()) as { fields?: Record<string, Record<string, unknown>> };
      return decodeFields(json.fields ?? {});
    },
    async patchDoc(p, fields, o) {
      const keys = Object.keys(fields);
      const qs = new URLSearchParams();
      for (const k of keys) qs.append('updateMask.fieldPaths', k);
      if (o?.mustExist) qs.set('currentDocument.exists', 'true');
      const res = await call('PATCH', `${docUrl(p)}?${qs.toString()}`, {
        fields: Object.fromEntries(keys.map((k) => [k, encodeValue(fields[k])])),
      });
      if (res.status === 404 || res.status === 400 || res.status === 409) {
        const t = await res.text();
        if (o?.mustExist && /NOT_FOUND|not exist|exists/i.test(t)) throw new FirestoreConflictError('المستند غير موجود.');
        throw new Error(`Firestore write failed (${res.status}).`);
      }
      if (!res.ok) throw new Error(`Firestore write failed (${res.status}).`);
    },
    async setDoc(p, fields) {
      const res = await call('PATCH', docUrl(p), { fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, encodeValue(v)])) });
      if (!res.ok) throw new Error(`Firestore write failed (${res.status}).`);
    },
    async incrementDoc(p, field, delta, extra) {
      const name = `projects/${projectId}/databases/${databaseId}/documents/${p}`;
      docUrl(p); // validates the path
      const res = await call('POST', `${base}/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents:commit`, {
        writes: [
          {
            update: { name, fields: Object.fromEntries(Object.entries(extra ?? {}).map(([k, v]) => [k, encodeValue(v)])) },
            updateMask: { fieldPaths: Object.keys(extra ?? {}) },
            updateTransforms: [{ fieldPath: field, increment: { integerValue: String(delta) } }],
          },
        ],
      });
      if (!res.ok) throw new Error(`Firestore increment failed (${res.status}).`);
      const json = (await res.json()) as { writeResults?: Array<{ transformResults?: Array<{ integerValue?: string }> }> };
      const v = json.writeResults?.[0]?.transformResults?.[0]?.integerValue;
      if (v === undefined) throw new Error('Firestore increment returned no value.');
      return Number(v);
    },
    async deleteDoc(p) {
      const res = await call('DELETE', docUrl(p));
      if (!res.ok && res.status !== 404) throw new Error(`Firestore delete failed (${res.status}).`);
    },
  };
}
