# Registry to Firestore: design only (not implemented)

Why: the JSON registry in `DATA_DIR` allows one writer. Lost updates were measured with 4 processes (see V5_1_FINAL_FIXES.md). A multi-instance deploy needs a shared store.

Proposal
- Collections: `tenants/{uid}` (profile, role, quota counters), `tenants/{uid}/events/{id}` (activity, capped by TTL policy on `expireAt`), `meta/registry` (schema version).
- Counters (quota, activity) use `FieldValue.increment` or transactions, never read-modify-write of a whole document.
- Dual-write phase: write JSON then Firestore, compare in a background check, log mismatches. Read from JSON.
- Switch reads to Firestore behind `REGISTRY_BACKEND=firestore`; JSON kept as a read-only rollback for one release.
- Rules: server-only via REST with the service identity; clients get no access to `tenants` except their own read-only profile.
- Uploads and media blobs stay in `BlobStore` (local disk or GCS), unchanged.
Risks: Firestore cost per event write (use batching), quota docs hot-spotting at about 1 write per second per doc, migration of existing data (idempotent script keyed by uid). Not started: no data was moved in V5.1.

## Status (V5.3)
Phase 1 (dual-write) is implemented for tenant profiles only: `server/registryMirror.ts`, hooked in `TenantRegistryStore.saveTenants`. Enable with `REGISTRY_DUAL_WRITE=1` plus trusted Firestore credentials; off by default and never blocks a request. One-time copy and check: `tsx scripts/migrateRegistry.ts` and `--compare`. Reads still use JSON. NOT done: quota counters via increment/transactions, events, audit, media/project/story owner maps, the read switch (`REGISTRY_BACKEND=firestore`), Firestore rules for `tenants`. Not tested against real Firestore (fake client only).

V5.4: quota commits also `increment` a shared counter document `tenants/{uid}/counters/usage` (same flag, best effort, JSON still enforces limits). `scripts/migrateRegistry.ts` seeds it once; `--compare` reports drift. Limits are still enforced from JSON, so multi-instance quota safety is NOT achieved yet: that needs the read switch.
