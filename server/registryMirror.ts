/**
 * Phase 1 of docs/REGISTRY_FIRESTORE_MIGRATION_DESIGN.md: dual-write of tenant profiles to Firestore.
 * The JSON registry stays the source of truth and the only thing reads use. Mirroring is best effort:
 * it never blocks or fails a request, and a Firestore error is only counted and logged.
 * Off unless REGISTRY_DUAL_WRITE=1 AND the trusted Firestore client has credentials.
 * Only profile, role, status, plan and quota data go to Firestore. No media secret, no file paths.
 */
import type { FsValue, TrustedFirestore } from './firestoreServer.ts';
import type { TenantRecord } from './tenantRegistry.ts';

export interface MirrorStats {
  written: number;
  failed: number;
  lastError?: string;
}

export function tenantToFsFields(t: TenantRecord): Record<string, FsValue> {
  return JSON.parse(JSON.stringify({
    uid: t.uid,
    email: t.email,
    displayName: t.displayName,
    role: t.role,
    accountStatus: t.accountStatus,
    planTier: t.planTier,
    quotaLimits: t.quotaLimits,
    usageCounters: t.usageCounters,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    lastSeenAt: t.lastSeenAt,
    lastActivityAt: t.lastActivityAt,
  })) as Record<string, FsValue>;
}

/**
 * Order-independent JSON text. Firestore returns map fields sorted by key, so comparing JSON.stringify of a
 * local object (insertion order) with a document read back from Firestore reports false differences on nested maps
 * such as quotaLimits and usageCounters.
 */
export function canonicalJson(v: unknown): string {
  const norm = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(norm);
    if (x && typeof x === 'object') {
      return Object.fromEntries(
        Object.entries(x as Record<string, unknown>)
          .filter(([, y]) => y !== undefined)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([k, y]) => [k, norm(y)])
      );
    }
    return x;
  };
  return JSON.stringify(norm(v));
}

export class TenantMirror {
  readonly stats: MirrorStats = { written: 0, failed: 0 };
  private readonly last = new Map<string, string>();
  private readonly inflight = new Set<Promise<void>>();

  constructor(private readonly fs: TrustedFirestore, private readonly log: (msg: string) => void = console.warn) {}

  /** Mirror every tenant whose content changed since the last call. Never throws, never awaited by callers. */
  sync(tenants: Record<string, TenantRecord>): void {
    for (const [uid, rec] of Object.entries(tenants)) {
      const fields = tenantToFsFields(rec);
      const key = canonicalJson(fields);
      if (this.last.get(uid) === key) continue;
      this.last.set(uid, key);
      const p = this.fs
        .setDoc(`tenants/${uid}`, fields)
        .then(() => {
          this.stats.written += 1;
        })
        .catch((err: unknown) => {
          this.last.delete(uid); // retry on the next change
          this.stats.failed += 1;
          this.stats.lastError = err instanceof Error ? err.message : String(err);
          this.log(`registry mirror: write failed for a tenant (${this.stats.lastError})`);
        })
        .finally(() => {
          this.inflight.delete(p);
        });
      this.inflight.add(p);
    }
  }

  /**
   * Atomic shared counter in a SEPARATE document (tenants/{uid}/counters/usage), so it never fights the profile
   * write above. Uses Firestore increment: safe when several instances run. Best effort like everything here.
   */
  increment(uid: string, field: string, delta: number): void {
    if (!Number.isInteger(delta) || delta <= 0) return;
    const p = this.fs
      .incrementDoc(`tenants/${uid}/counters/usage`, field, delta, { uid, updatedAt: new Date().toISOString() })
      .then(() => {
        this.stats.written += 1;
      })
      .catch((err: unknown) => {
        this.stats.failed += 1;
        this.stats.lastError = err instanceof Error ? err.message : String(err);
        this.log(`registry mirror: counter increment failed (${this.stats.lastError})`);
      })
      .finally(() => {
        this.inflight.delete(p);
      });
    this.inflight.add(p);
  }

  /** For tests and graceful shutdown. */
  async flush(): Promise<void> {
    while (this.inflight.size) await Promise.allSettled([...this.inflight]);
  }
}

export interface MigrationResult {
  copied: number;
  skippedUpToDate: number;
  failed: string[];
}

/** Idempotent: copies a tenant only when Firestore has no document or an older updatedAt. Safe to re-run. */
export async function migrateTenantsToFirestore(
  tenants: TenantRecord[],
  fs: TrustedFirestore
): Promise<MigrationResult> {
  const res: MigrationResult = { copied: 0, skippedUpToDate: 0, failed: [] };
  for (const t of tenants) {
    try {
      const existing = await fs.getDoc(`tenants/${t.uid}`);
      if (existing && typeof existing.updatedAt === 'string' && existing.updatedAt >= t.updatedAt) {
        res.skippedUpToDate += 1;
        continue;
      }
      await fs.setDoc(`tenants/${t.uid}`, tenantToFsFields(t));
      res.copied += 1;
    } catch (err) {
      res.failed.push(`${t.uid}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return res;
}

export interface MirrorMismatch {
  uid: string;
  problem: 'missing_in_firestore' | 'field_differs' | 'only_in_firestore';
  fields?: string[];
}

/** Read-only comparison used before switching reads (the design's "compare in a background check"). */
export async function compareTenants(tenants: TenantRecord[], fs: TrustedFirestore): Promise<MirrorMismatch[]> {
  const out: MirrorMismatch[] = [];
  for (const t of tenants) {
    const doc = await fs.getDoc(`tenants/${t.uid}`);
    if (!doc) {
      out.push({ uid: t.uid, problem: 'missing_in_firestore' });
      continue;
    }
    const want = tenantToFsFields(t);
    const diff = Object.keys(want).filter((k) => canonicalJson(want[k]) !== canonicalJson((doc as Record<string, unknown>)[k]));
    if (diff.length) out.push({ uid: t.uid, problem: 'field_differs', fields: diff });
  }
  return out;
}

export const COUNT_FIELDS = ['booksCount', 'storiesCount', 'verificationsCount', 'videoProjectsCount', 'exportsCount'] as const;

/** Seeds the shared counters from the JSON values, only where the counter document does not exist yet. */
export async function seedCounters(tenants: TenantRecord[], fs: TrustedFirestore): Promise<{ seeded: number; skipped: number }> {
  let seeded = 0;
  let skipped = 0;
  for (const t of tenants) {
    const path = `tenants/${t.uid}/counters/usage`;
    if (await fs.getDoc(path)) {
      skipped += 1;
      continue;
    }
    const fields: Record<string, FsValue> = { uid: t.uid, updatedAt: new Date().toISOString() };
    for (const f of COUNT_FIELDS) fields[f] = t.usageCounters[f] ?? 0;
    await fs.setDoc(path, fields);
    seeded += 1;
  }
  return { seeded, skipped };
}

export interface CounterDrift {
  uid: string;
  field: string;
  json: number;
  firestore: number;
}

/** Reports counters where JSON and the shared Firestore counter disagree (a missing shared counter counts as 0). */
export async function compareCounters(tenants: TenantRecord[], fs: TrustedFirestore): Promise<CounterDrift[]> {
  const out: CounterDrift[] = [];
  for (const t of tenants) {
    const doc = (await fs.getDoc(`tenants/${t.uid}/counters/usage`)) as Record<string, unknown> | null;
    for (const f of COUNT_FIELDS) {
      const json = t.usageCounters[f] ?? 0;
      const remote = typeof doc?.[f] === 'number' ? (doc[f] as number) : 0;
      if (json !== remote) out.push({ uid: t.uid, field: f, json, firestore: remote });
    }
  }
  return out;
}
