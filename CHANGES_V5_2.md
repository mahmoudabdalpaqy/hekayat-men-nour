# V5.2
- Added local demo mode (server/demoMode.ts, src/demo/*, `npm run demo`). Production build and Docker image unchanged.
- 4 new tests (demoMode.test.ts). Verified in headless Chrome: login, library, Quran, review, studio, publish, admin, customers, settings all render, no console or network errors, session survives reload.
- Fixed hero images missing in the demo build (asset copy now follows the demo output folder). Normal build was already correct.
- Registry migration phase 1: tenant dual-write + idempotent migrate/compare script (see docs/REGISTRY_FIRESTORE_MIGRATION_DESIGN.md). 4 more tests, 163 total.
- V5.4: shared quota counters (see design doc). 165 tests.
- V5.5 audit fixes: Quran audio blocked by CSP (media-src) in production; service-worker font caching blocked (connect-src); 8 selects without accessible names; low-contrast ids in admin; keyboard access to the admin chart; new i18n key vs_f_motif. axe (WCAG A/AA) now clean on all 17 screens at 390px except one 15px horizontal overflow on the admin dashboard (not fixed).
- V5.6: generator and dashboard now show own books plus ready starter books (was 0 while the starter library is used); Arabic is the default UI language (English via the toggle, remembered); admin dashboard header wraps on phones (no horizontal scroll). 166 tests.
- V5.7: firebase-applet-config.json now points to the new free Spark project hekayat-men-nour ((default) database). registryMirror compare is order-independent for nested maps (likely cause of the false field_differs on quotaLimits/usageCounters against real Firestore; verified only with a fake client that returns sorted keys). 167 tests.
- V5.8: rules + emulator tests run here with JDK 21: 86/86 (84 old + 2 new registry-mirror tests on the real emulator and real REST client). No app code changed.
