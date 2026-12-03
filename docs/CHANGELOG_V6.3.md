# V6.3 changelog (dev branch dev/v6.3, work in progress)
## 6.1 Instance lock: refuse, never bypass silently
- Before: a held lock only printed a warning and the server kept writing the same files; the check-then-write was racy.
- Now: atomic exclusive creation; live holder = refuse to start (exit 1, clear message, no bypass switch); stale or dead-pid same-host lock is taken over atomically; heartbeat detects takeover and the server exits instead of writing on. Pre-V6.3 lock files still honoured.
- Tests: server/__tests__/instanceLock.test.ts (5, includes two real server processes on one DATA_DIR) + the original hardening lock test, all passing.
- Not claimed: multi-server support. This build is single-instance by design (STORAGE_DESIGN.md). Windows file-lock behaviour not run.

## 6.3 Rate-limit fallback policy
- Before: when Firestore failed, heavy routes silently used a per-process limiter at the SAME ceiling, with no log and no visible status; limiter keyed by IP only.
- Now: fallback ceiling is stricter (10/min vs 30/min), every degraded response carries `X-RateLimit-Mode: local-fallback`, the outage is logged once a minute, `/readyz` shows a RATE_LIMIT_SHARED_STORE_DEGRADED warning and `/api/health` reports `degraded`; recovery clears it. Plus a per-account ceiling (30/min on the same heavy routes) so changing IP does not reset it. requireAuth is idempotent within a request.
- Tests: rateLimitPolicy.test.ts (4, incl. real app with Firestore down).
- Not claimed: the per-account counter is in-process (single instance); the general /api 600/min ceiling is still IP-only.

## ZERO_COST_LOCKED (first version)
- server/costPolicy.ts: central registry + gate. Locked by default; only the exact value `false` unlocks. Billable-capable providers (Gemini, Groq, GCS) are refused unless the owner lists them in ZERO_COST_ALLOW_EXTERNAL; local and no-cost public data sources are allowed; unknown providers refused; per-provider daily cap stops the operation.
- Wired into the real choke points: getGeminiClient (covers every Gemini call incl. embeddings, timeline, commons), callGroq/groqEnabled, GcsBlobStore against the real Google endpoint. Admin status at GET /api/admin/zero-cost; /api/health shows zeroCostLocked.
- BEHAVIOUR CHANGE FOR THE OWNER: with a GEMINI_API_KEY in .env, Gemini is now refused until `ZERO_COST_ALLOW_EXTERNAL=gemini` is set. That is the lock doing its job; it needs his explicit opt-in (decision to surface to him).
- NOT done yet: per-user consent to external use (#8), terms/quota verification dates (all `termsVerifiedAt` are null on purpose), local fallback for each AI feature, UI banner.
- Tests: costPolicy.test.ts (8). Full suite 187/187 (docs/baseline/test_after_costpolicy.log).

## Drafts (autosave and restore)
Server: versioned atomic store, ring of 5, revision conflicts (e1105e6). Client: IndexedDB atomic versions, sync, conflict keeps both, restore from server (94e819a). UI: useDraft + DraftStatus on story generator, verification, video studio. Fix: server sync URL bug. Evidence and limits: docs/DRAFTS_TEST_REPORT.md.
## Mobile
Touch targets 44px on phones/tablets (CSS), header no longer overlaps at 360, body scroll locked while the drawer is open. Measured by scripts/mobile-measure.mjs (M15/M16 in docs/MOBILE_ACCEPTANCE.md).
