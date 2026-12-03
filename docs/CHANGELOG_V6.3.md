# V6.3 changelog (dev branch dev/v6.3, work in progress)
## 6.1 Instance lock: refuse, never bypass silently
- Before: a held lock only printed a warning and the server kept writing the same files; the check-then-write was racy.
- Now: atomic exclusive creation; live holder = refuse to start (exit 1, clear message, no bypass switch); stale or dead-pid same-host lock is taken over atomically; heartbeat detects takeover and the server exits instead of writing on. Pre-V6.3 lock files still honoured.
- Tests: server/__tests__/instanceLock.test.ts (5, includes two real server processes on one DATA_DIR) + the original hardening lock test, all passing.
- Not claimed: multi-server support. This build is single-instance by design (STORAGE_DESIGN.md). Windows file-lock behaviour not run.
