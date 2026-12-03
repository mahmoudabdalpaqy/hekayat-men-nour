import { authorizeExternal } from '../costPolicy.ts';
import crypto from 'node:crypto';
import { assertSafeKey, assertSafeOwner, sha256, StorageError, type BlobInfo, type BlobStore } from './blobStore.ts';

/**
 * Google Cloud Storage / Firebase Storage adapter (JSON API over fetch, no extra dependency).
 *
 * STATUS: written to the interface and tested only against a local protocol fake (server/__tests__/storage.test.ts).
 * A real-bucket test exists (server/__tests__/gcs.real.test.ts) but is skipped until a bucket and token are provided.
 * It has NOT been run against a real bucket. Cloud Storage buckets for Firebase projects require the Blaze plan
 * (billing), which this project does not enable; see docs/STORAGE_DESIGN.md. Do not call cloud storage "ready"
 * until it is configured and tested on a real bucket.
 *
 * Objects live at `tenants/{uid}/{key}`. Every write (put and replace) uploads to a unique temp name, verifies size,
 * md5 and sha256, backs up the current object, then overwrites with a generation precondition (ifGenerationMatch).
 * Any failure keeps or restores the previous object. Leftover tmp-/bak- objects after a crash are harmless and hidden
 * from list(); add a bucket lifecycle rule to expire them.
 */
interface ObjectMeta {
  generation: number;
  size?: number;
  md5Hash?: string;
}
const bakKept = new Set<string>();
const toMeta = (j: unknown): ObjectMeta => {
  const o = (j ?? {}) as { generation?: string | number; size?: string | number; md5Hash?: string };
  return { generation: Number(o.generation ?? 0), ...(o.size !== undefined ? { size: Number(o.size) } : {}), ...(o.md5Hash ? { md5Hash: o.md5Hash } : {}) };
};
const md5b64 = (b: Buffer) => crypto.createHash('md5').update(b).digest('base64');

export interface GcsOptions {
  bucket: string;
  getToken: () => Promise<string>;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export class GcsBlobStore implements BlobStore {
  readonly kind = 'gcs';
  private readonly base: string;
  private readonly f: typeof fetch;
  constructor(private readonly o: GcsOptions) {
    if (!o.bucket) throw new StorageError('Bucket not configured.', 'NOT_CONFIGURED');
    if (!o.baseUrl) authorizeExternal('gcs'); // real Google endpoint only: billable, refused while ZERO_COST_LOCKED
    this.base = o.baseUrl ?? 'https://storage.googleapis.com';
    this.f = o.fetchImpl ?? fetch;
  }
  private name(ownerId: string, key: string): string {
    assertSafeOwner(ownerId);
    assertSafeKey(key);
    return `tenants/${ownerId}/${key}`;
  }
  private async call(method: string, url: string, body?: Buffer, headers: Record<string, string> = {}): Promise<Response> {
    const token = await this.o.getToken();
    return this.f(url, { method, headers: { Authorization: `Bearer ${token}`, ...headers }, ...(body ? { body: new Uint8Array(body) } : {}), signal: AbortSignal.timeout(60_000) });
  }
  private obj(name: string) {
    return `${this.base}/storage/v1/b/${encodeURIComponent(this.o.bucket)}/o/${encodeURIComponent(name)}`;
  }
  private async upload(name: string, data: Buffer): Promise<ObjectMeta> {
    // ifGenerationMatch=0: a staging object is always brand new, never an overwrite of anything.
    const res = await this.call('POST', `${this.base}/upload/storage/v1/b/${encodeURIComponent(this.o.bucket)}/o?uploadType=media&ifGenerationMatch=0&name=${encodeURIComponent(name)}`, data, { 'Content-Type': 'application/octet-stream' });
    if (!res.ok) throw new StorageError(`Upload failed (${res.status}).`, 'BACKEND');
    return toMeta(await res.json().catch(() => ({})));
  }
  private async meta(name: string): Promise<ObjectMeta | null> {
    const res = await this.call('GET', this.obj(name));
    if (res.status === 404) return null;
    if (!res.ok) throw new StorageError(`Lookup failed (${res.status}).`, 'BACKEND');
    return toMeta(await res.json());
  }
  /** Server-side copy. `destGen` is the generation the destination must currently have (0 = must not exist). */
  private async copy(srcName: string, dstName: string, destGen: number, srcGen?: number): Promise<ObjectMeta> {
    const qs = new URLSearchParams({ ifGenerationMatch: String(destGen), ...(srcGen !== undefined ? { ifSourceGenerationMatch: String(srcGen) } : {}) });
    const res = await this.call('POST', `${this.obj(srcName)}/copyTo/b/${encodeURIComponent(this.o.bucket)}/o/${encodeURIComponent(dstName)}?${qs.toString()}`);
    if (res.status === 412) throw new StorageError('The object changed while it was being replaced; nothing was overwritten.', 'CONFLICT');
    if (!res.ok) throw new StorageError(`Copy failed (${res.status}).`, 'BACKEND');
    return toMeta(await res.json());
  }
  private async download(name: string): Promise<Buffer | null> {
    const res = await this.call('GET', `${this.obj(name)}?alt=media`);
    if (res.status === 404) return null;
    if (!res.ok) throw new StorageError(`Download failed (${res.status}).`, 'BACKEND');
    return Buffer.from(await res.arrayBuffer());
  }
  private async remove(name: string): Promise<boolean> {
    const res = await this.call('DELETE', this.obj(name));
    if (res.status === 404) return false;
    if (!res.ok) throw new StorageError(`Delete failed (${res.status}).`, 'BACKEND');
    return true;
  }
  private async removeQuietly(name: string): Promise<void> {
    try {
      await this.remove(name);
    } catch (e) {
      console.error('GCS temp cleanup failed (object kept, harmless):', name, (e as Error).message);
    }
  }

  /** Uploads to a unique temp name and verifies size, md5 (from GCS) and sha256 (read back). Only the temp object is ever touched. */
  private async stage(ownerId: string, key: string, data: Buffer): Promise<{ tmpName: string; meta: ObjectMeta }> {
    const tmpName = this.name(ownerId, `${key}.tmp-${crypto.randomBytes(6).toString('hex')}`);
    try {
      const m = await this.upload(tmpName, data);
      if ((m.size !== undefined && m.size !== data.length) || (m.md5Hash !== undefined && m.md5Hash !== md5b64(data))) {
        throw new StorageError('Stored copy does not match the original (size or md5).', 'VERIFY_FAILED');
      }
      const back = await this.download(tmpName);
      if (!back || back.length !== data.length || sha256(back) !== sha256(data)) {
        throw new StorageError('Stored copy does not match the original (sha256).', 'VERIFY_FAILED');
      }
      const meta = (await this.meta(tmpName)) ?? m;
      return { tmpName, meta };
    } catch (e) {
      await this.removeQuietly(tmpName); // only the temp object; the real object is never touched here
      throw e;
    }
  }

  /**
   * Safe overwrite. Order: stage+verify under a unique temp name; copy the current object to a backup; copy the temp
   * over the real name only if its generation is still the one we saw (precondition); verify the result; on any
   * failure after the overwrite, restore the backup. The old object is never deleted before the new one is verified.
   */
  private async safeWrite(ownerId: string, key: string, data: Buffer): Promise<BlobInfo> {
    const name = this.name(ownerId, key);
    const { tmpName, meta: tmpMeta } = await this.stage(ownerId, key, data);
    let bakName: string | null = null;
    try {
      const old = await this.meta(name);
      if (old) {
        bakName = this.name(ownerId, `${key}.bak-${crypto.randomBytes(6).toString('hex')}`);
        await this.copy(name, bakName, 0, old.generation);
      }
      let written: ObjectMeta;
      try {
        written = await this.copy(tmpName, name, old?.generation ?? 0);
      } catch (e) {
        // A conflict or error means the real object was not overwritten (precondition). If the outcome is unclear, check.
        if (!(e instanceof StorageError && e.code === 'CONFLICT') && old) {
          const now = await this.meta(name).catch(() => null);
          if (now && now.generation !== old.generation && bakName) await this.restore(bakName, name, now.generation);
        }
        throw e;
      }
      if ((written.size !== undefined && written.size !== tmpMeta.size) || (written.md5Hash !== undefined && written.md5Hash !== tmpMeta.md5Hash)) {
        if (bakName) await this.restore(bakName, name, written.generation);
        else await this.removeQuietly(name);
        throw new StorageError('Stored copy does not match the verified upload; the previous object was restored.', 'VERIFY_FAILED');
      }
      return { key, size: data.length, sha256: sha256(data) };
    } finally {
      await this.removeQuietly(tmpName);
      if (bakName && !bakKept.has(bakName)) await this.removeQuietly(bakName);
    }
  }
  private async restore(bakName: string, name: string, currentGen: number): Promise<void> {
    try {
      await this.copy(bakName, name, currentGen);
    } catch (e) {
      // keep the backup object so nothing is lost; surface loudly
      bakKept.add(bakName);
      console.error('GCS restore of previous object failed; backup kept at', bakName, (e as Error).message);
      throw e;
    }
  }

  async put(ownerId: string, key: string, data: Buffer): Promise<BlobInfo> {
    return this.safeWrite(ownerId, key, data);
  }
  async get(ownerId: string, key: string) {
    return this.download(this.name(ownerId, key));
  }
  async exists(ownerId: string, key: string) {
    const res = await this.call('GET', this.obj(this.name(ownerId, key)));
    if (res.status === 404) return false;
    if (!res.ok) throw new StorageError(`Lookup failed (${res.status}).`, 'BACKEND');
    return true;
  }
  async replace(ownerId: string, key: string, data: Buffer): Promise<BlobInfo> {
    return this.safeWrite(ownerId, key, data);
  }
  async delete(ownerId: string, key: string) {
    return this.remove(this.name(ownerId, key));
  }
  private async listPrefix(prefix: string, delimiter?: string): Promise<{ items: string[]; prefixes: string[] }> {
    const items: string[] = [];
    const prefixes: string[] = [];
    let page = '';
    do {
      const qs = new URLSearchParams({ prefix, ...(delimiter ? { delimiter } : {}), ...(page ? { pageToken: page } : {}) });
      const res = await this.call('GET', `${this.base}/storage/v1/b/${encodeURIComponent(this.o.bucket)}/o?${qs.toString()}`);
      if (!res.ok) throw new StorageError(`List failed (${res.status}).`, 'BACKEND');
      const j = (await res.json()) as { items?: Array<{ name: string }>; prefixes?: string[]; nextPageToken?: string };
      items.push(...(j.items ?? []).map((i) => i.name));
      prefixes.push(...(j.prefixes ?? []));
      page = j.nextPageToken ?? '';
    } while (page);
    return { items, prefixes };
  }
  async list(ownerId: string) {
    assertSafeOwner(ownerId);
    const p = `tenants/${ownerId}/`;
    return (await this.listPrefix(p)).items.map((n) => n.slice(p.length)).filter((k) => !/\.(tmp|bak)-[a-f0-9]+$/.test(k)).sort();
  }
  async listOwners() {
    return (await this.listPrefix('tenants/', '/')).prefixes.map((p) => p.slice('tenants/'.length, -1)).sort();
  }
}
