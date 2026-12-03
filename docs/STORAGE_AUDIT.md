# Storage audit and quotas decision (2026-12-03, commit after c7cb14f)

Method: grep of every write site in server/ and server.ts (writeFileSync, writeFile, appendFileSync, createWriteStream, renameSync), then reading each. Not audited: Firestore documents, browser localStorage use outside drafts, the desktop launcher, multer's own temp handling beyond what is stated below.

## Write sites
| Site | Data | Before | Now |
|---|---|---|---|
| tenantRegistry writeJsonAtomic (tenants.json, events.json, others) | accounts, quotas, usage | temp+fsync+rename | unchanged; killed-writer test added (quotaConcurrency.test.ts) |
| draftStore | drafts | temp+fsync+verify+rename | unchanged |
| storage/blobStore, migration, runtimeConfig, libraryStore book JSON (line ~571) | blobs, migration copies, config, book records | atomic | unchanged |
| libraryStore index file `<bookId>.json` | the searchable index of a book | plain writeFileSync (a kill mid-write = torn index, book unsearchable) | atomic (server/atomicFile.ts) |
| starterLibrary index | starter book index | plain | atomic |
| commons.ts downloaded image + `.credit.json` | image and its licence/credit record | plain, image first | atomic, credit record first so an image never exists without its credit |
| app.ts TTS wav | generated audio | plain | atomic |
| storage/migrate manifest | append-only log | appendFileSync | unchanged (append-only line log; a torn last line is possible and not handled) |
| videoExporter / captions / imageApproval | temp files inside a render or a temp dir | plain | unchanged on purpose: temp, rebuilt each run |
| tenantRegistry secret file | HMAC secret, created once, mode 600 | plain write | unchanged. Risk: a kill at first creation leaves a partial secret; not fixed |
| multer uploads (books) | the uploaded file lands in the tenant folder as multer streams it | n/a | a kill mid-upload leaves a partial file in the folder. Not fixed here; the quota reservation is never committed, but the partial file is not cleaned on restart |

## Quotas (mandate 6.2)
Mandate: move records, quotas and reservations to a shared store with atomic updates if that is available at no mandatory cost; if not, run ONE instance strictly and never claim multi-server support.
Decision: single instance, strictly.
- Why: a shared atomic store means Firestore transactions (needs billing set up for real use and a service account) or a database server. Neither is free of a mandatory step he has not approved, and Gemini/billing are locked. registryMirror.ts already mirrors counters to Firestore when configured; it is optional and not the authority.
- How it is enforced: the 6.1 instance lock refuses a second live instance (tests in instanceLock.test.ts; not run on Windows). Within the one process, per-tenant locks serialise reservations.
- Proof added (server/__tests__/quotaConcurrency.test.ts): 40 simultaneous reservations against a 10-book limit: exactly 10 succeed, 30 get QuotaExceededError, counter ends at 10. A released reservation frees its slot. Counters survive reopening the registry. A writer SIGKILLed 6 times mid-write always leaves valid JSON.
- Not claimed: multi-server safety; safety if two processes use the same data folder while the lock is bypassed by deleting lock files by hand.
