# Storage audit and design (Phase 4)

## What persists today (audit)
| Data | Where | Writer | Problem for hosting |
|---|---|---|---|
| Tenants, quotas, usage, roles | `data/registry/tenants.json` | `tenantRegistry.ts` | Local disk. Lost on redeploy on hosts with ephemeral disk (Render free, Cloud Run). |
| Media index, projects, stories mirror, admin audit, events, plan templates | `data/registry/*.json` | `tenantRegistry.ts` (atomic write via temp+rename) | Same. One writer assumed. |
| Media ticket signing secret | `data/registry/.media_secret` | `tenantRegistry.ts` | Without `MEDIA_TICKET_SECRET` each instance creates its own secret, so tickets fail across instances. Set the env variable (already supported). |
| Quota reservation lock | in-process `tenantLocks`, `pendingCounts`, `pendingBytes` | `tenantRegistry.ts` | Not shared between instances: two instances can both pass a quota check. |
| Books, indexes, embeddings | `data/tenants/{uid}/...` | `libraryStore.ts`, `migration.ts` | Local disk. |
| Audio (TTS, uploads), images (Commons), exported MP4 | `data/tenants/{uid}/{audio,images,videos}` | `app.ts`, `commons.ts`, `videoExporter.ts` | Local disk, large files. |
| Stories, video projects, posts, activity, profiles | Firestore (client) | browser, and the server for approval fields | Already durable. |
| Rate limit counters | heavy routes: Firestore `rateLimits/*` (shared, atomic); general API ceiling: in-process | `rateLimit.ts` | General ceiling is per instance; add a Firestore TTL policy on `expireAt`. |

## Design
- Large files: behind `BlobStore` (`server/storage/blobStore.ts`). Implementations: `LocalBlobStore` (disk or a mounted persistent volume, tested) and `GcsBlobStore` (Firebase Storage / Cloud Storage, protocol-tested against a local fake only). Keys are `tenants/{uid}/{key}`; keys cannot leave the owner prefix; every write is verified by reading it back; replace keeps the old object until the new one is verified; delete removes one object and is idempotent.
- Operational data: Firestore (small documents). The quota counters must move to Firestore transactions to be safe with several instances. This is NOT done (see "Not done").
- No big files in Firestore.
- Migration: `migrateBlobs` (`server/storage/migrate.ts`) copies source to target with a resumable manifest, re-verifies hashes on rerun, repairs corrupted target copies, and never deletes the source.

## Tests (real results in docs/PRODUCTION_READINESS_REPORT.md)
`server/__tests__/storage.test.ts`: persistence across restart, owner isolation and path traversal, failed upload leaves no orphan, failed replace keeps the old file, delete safety, two instances on one backend, GCS adapter round trip, failed and corrupted upload cleanup (fake), resumable migration with a simulated crash, a torn manifest line and a corrupted target copy, dry run.

## Not done, and why
1. The services (`app.ts` TTS/upload/Commons, `videoExporter.ts`, `libraryStore.ts`) still write through direct `fs` calls. Moving them onto `BlobStore` touches the export pipeline (ffmpeg needs local files) and the library indexes; it was not done in this round to avoid breaking working paths. The interface, local and cloud adapters and the migration tool are ready for that step.
2. Multi-instance quotas still depend on in-process state (`tenantLocks`, pending counters) and on `data/registry/*.json` on one disk. Running more than one instance is NOT supported until quotas move to Firestore transactions (set `MEDIA_TICKET_SECRET` too). Run a single instance, or accept the limit.
3. Cloud Storage for a Firebase project requires the Blaze plan (billing). Not enabled. Needs a decision: (a) keep local disk on a host with a persistent volume (single instance), (b) enable Blaze later and run `GcsBlobStore` against a real bucket, then test, or (c) a free S3-compatible bucket with a new adapter. Until a real bucket is configured and tested, do not claim cloud storage is ready.
4. Host disk: on a free host with ephemeral disk, books, audio, images and videos are lost on every restart or redeploy.
