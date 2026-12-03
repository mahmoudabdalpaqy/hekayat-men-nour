# STOPPING POINT
Last finished: Phase 1 (baseline, 2 failing tests fixed, V6.2 patch applied, websocket-driver bumped). Head: see `git log`. 170/170 tests, typecheck+lint clean, rules 86/86 at baseline (not re-run after V6.2).
First remaining: Phase 2 storage audit: read server/libraryStore.ts, server/storage/*, server/tenantRegistry.ts, docs/STORAGE_DESIGN.md; write docs/STORAGE_AUDIT.md BEFORE changing code. Then 6.1 lock (must refuse, not warn), 6.2 quotas atomic, 6.3 rate-limit fallback policy, ZERO_COST_LOCKED.
Env in a fresh shell: PATH=$HOME/node24/bin:$HOME/jdk21/bin:$PATH JAVA_HOME=$HOME/jdk21 (JDK 21 only for test:rules).
Backup zips go to /downloads and to main at each phase gate. Never push/deploy.
