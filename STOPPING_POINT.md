# STOPPING POINT
Last finished (all committed, 187/187 tests, typecheck+lint clean): Phase 1; 6.1 lock refuses; 6.3 rate-limit policy + per-account limiter; ZERO_COST_LOCKED v1; MOBILE_ACCEPTANCE.md.
He REORDERED (14:08): drafts first. Order now: docs/DRAFTS_POLICY.md -> server draft store (per-draft versioned, temp+fsync+verify+rename, manifest rename, ring of 5, If-Match revision, per-draft lock) + /api/drafts -> client IndexedDB layer (atomic txn, head pointer, checksum, offline queue, sync) -> Arabic save-state UI -> tests (forced close, kill, restart, offline->online, concurrent saves, save during restore, failed write keeps old copy, Arabic status render). ONLY AFTER those pass: rest of storage, 6.2 quotas, local AI etc.
No automatic deletion of drafts; only pruning older versions beyond 5 after a newer is verified.
Pending decision to surface to him: ZERO_COST_ALLOW_EXTERNAL=gemini needed for his key.
Env: PATH=$HOME/node24/bin:$HOME/jdk21/bin:$PATH JAVA_HOME=$HOME/jdk21. Backup zips to /downloads and to main at gates. Never push/deploy.
