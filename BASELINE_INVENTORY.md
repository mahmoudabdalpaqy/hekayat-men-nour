# BASELINE_INVENTORY: Hekayat Men Nour V6.1 (3 Dec 2026)

Source: `hekayat-men-nour-v6.1-try-on-pc.zip` from Drive, sha256 `3ae059e78dde6f7ee6c45fe28bced3573d84928bb4a4ede2f4caf85b8a5bc065`.
Pristine read-only copy: `~/work/v61-pristine`. Working copy: `~/work/dev`, branch `dev/v6.3`, baseline commit tagged `v6.1-baseline`.
Note: the public GitHub repo only holds V5.8 (HEAD ebbceba). V6.1 lives only as this zip. V6.2 (demo with starter-book stories) was a separate zip sent on Telegram and is NOT in this baseline.

## How to read the status column
- **Tested**: an automated test in the repo exercises it and passed in my run (see Baseline results).
- **Code only**: the code exists, I read it, no test I ran covers it end to end.
- **Not run**: needs a key, a Windows PC, a browser login or an emulator I do not have.
- Nothing here is marked "works" from reading code. This is the first pass (static read + test run). Each later phase deepens the row it touches.

## Baseline results (real runs, Linux sandbox, Node v24.23.0, npm 11.21.3, JDK 21 for the emulator)
| Command | Result | Log |
|---|---|---|
| `npm ci` | exit 0, 714 packages, **3 vulnerabilities (1 moderate, 1 high, 1 critical)** reported, install scripts not auto-run | docs/baseline/npm_ci.log |
| `npm run typecheck` | exit 0 | docs/baseline/npm_run_typecheck.log |
| `npm run lint` (max-warnings 0) | exit 0 | docs/baseline/npm_run_lint.log |
| `npm test` (pretest builds) | **FAIL: 167 tests, 165 pass, 2 fail** | docs/baseline/test.log |
| `npm run test:rules` | exit 0, **86/86 pass** (needs JDK 21; JDK 11 fails) | docs/baseline/rules.log |
| `npm run build` | exit 0, PWA 52 precache entries (2174 KiB), dist/sw.js generated | docs/baseline/build.log |

Failing tests, left failing on purpose (not edited to pass yet):
1. `hosting.test.ts:123` "server.ts reads PORT, listens on 0.0.0.0 ...": stale expectation. V6.1 server.ts now binds `process.env.HOST || '0.0.0.0'` and a loopback host in demo. Test must be rewritten to assert the real, safe behaviour, not deleted.
2. `hosting.test.ts:171` ".env.example has TRUST_PROXY commented out": `.env.example` is missing from the V6.1 zip (packaging gap; `.gitignore` has `!.env.example`). The file must be recreated and the test kept.

Unverified baseline: Windows (`Start-*.bat`, `desktop/start.ps1`), real Gemini path with a key, real Google sign-in in a browser, TTS, MP4 export end to end, Docker.

## Architecture map (current)
Frontend: React + Vite, `src/App.tsx`, views in `src/components`, contexts `AuthContext`, `StudioDataContext`, i18n ar/en, PWA service worker `src/sw.ts`, demo shims `src/demo/*`.
Server: Express, `server/app.ts` (1909 lines, all routes), `authMiddleware.ts`, `tenantRegistry.ts` (1617 lines), `libraryStore.ts`, `gemini.ts` (975), `videoExporter.ts`.
Data: Firebase Auth + Firestore (rules in `firestore.rules`, 86 rule tests); per-tenant files and registry as local JSON/files under `DATA_DIR`; optional GCS blob store `server/storage/gcsBlobStore.ts`; registry mirror to Firestore `registryMirror.ts`.
External services in code: Gemini (text, TTS, embeddings), Groq (text, second provider), Quran.com text + mp3quran audio, Wikimedia Commons (CC0/CC BY only), Firebase, Google Fonts, local multilingual-e5 embeddings via transformers.js, whisper.cpp optional via env.

## Function inventory
### Auth, tenants, admin (`authMiddleware.ts`, `tenantRegistry.ts`, `registryMirror.ts`)
| Function | Where | Status |
|---|---|---|
| Firebase token verify, session, revocation check | authMiddleware, `GET /api/auth/session` | Tested (phase1Security, hardening) |
| Admin by Firestore `admins/{uid}`, not by client | tenantRegistry, rules | Tested (rules 86/86, adminSource) |
| Tenant quota, profile, storage stats | `/api/tenant/quota`, `/api/tenant/profile`, `/api/storage/stats` | Tested (phase2MultiTenancy) |
| Admin: dashboard, plan templates, alerts, tenants list/overview/status/role/quotas, content audit, audit log (append-only, mutation rejected) | `/api/admin/*` | Tested (phase3AdminDashboard) |
| Registry JSON + Firestore dual-write mirror, migration script | registryMirror, `scripts/migrateRegistry.ts` | Tested (registryMirror); real Firestore not run |
| Cross-tenant isolation | e2eIsolation, phase5 | Tested |
### Storage and media
| Function | Where | Status |
|---|---|---|
| Local per-tenant file store | libraryStore, `DATA_DIR` | Tested (storage) |
| GCS blob store | server/storage/gcsBlobStore.ts | Code only (`gcs.real.test.ts` needs real GCS) |
| Signed media tickets, `/media/:type/:file` | app.ts 392-475 | Tested (hardening) |
| Upload inspection, malware/type scan guard | uploadInspect, scanGuard | Tested (scanGuard) |
### Library, search, books
| Function | Where | Status |
|---|---|---|
| Upload book, page read, delete | `/api/library/upload`, `/book/:id/page/:n`, DELETE | Tested in part; PDF/DOCX extraction quality (Arabic, OCR) Not run |
| Starter library (3 OpenITI texts, non-commercial licence) | starterLibrary, `data/starter` | Tested (starterLibrary) |
| Hybrid search (lexical + local e5 embeddings) | `/api/library/search`, localEmbeddings | Tested lexical; embeddings need model download, Not run offline |
| Commons image search/import (CC0, CC BY only) | `/api/commons/*` | Code only; network |
| Timeline from cited chunks (quote must appear literally) | `/api/library/timeline`, timeline.ts | Tested |
| Book summarise | `/api/library/book/:id/summarize` | Code only (needs Gemini/Groq key); no chapter/page-range modes yet |
### Quran
| Function | Where | Status |
|---|---|---|
| Surah list, surah text, reciters | server/quran.ts | Tested (quran, mocked network); live Quran.com terms/app registration still open |
### Story studio
| Function | Where | Status |
|---|---|---|
| Verify story against sources | `/api/stories/verify` | Tested with no key (error path); real call Not run in this baseline |
| Generate grounded story | `/api/stories/generate` | Same |
| Review decision, story approval | `/api/stories/review-decision`, storyApproval | Tested |
| No-depiction policy (prophets, Companions, human faces) | depictionPolicy, imageApproval | Tested |
| Scenes, TTS, audio upload, frame approval, scan usage | `/api/studio/*` | Tested in part; TTS Not run |
### Video
| Function | Where | Status |
|---|---|---|
| MP4 export (ffmpeg), captions | `/api/studio/export-mp4`, videoExporter, captions | Tested (exportHardening, captions); full real export Not run |
| Whisper local transcription | whisper.ts | Code only, env-gated, Not run |
### Platform
| Function | Where | Status |
|---|---|---|
| Rate limit (memory) and Firestore-shared limiter with fallback | rateLimit.ts, app.ts 179-185 | Tested (rateLimit); fallback policy is the weak point (mandate 6.3) |
| Single-instance lock | runtimeConfig.acquireInstanceLock | BASELINE: Tested; only warned when held. V6.3: now refuses (see docs/CHANGELOG_V6.3.md) |
| Health/ready | `/healthz`, `/readyz`, `/api/health` | Tested (hosting) |
| Security headers, CSP | app.ts | Tested (phase1Security) |
| PWA, offline, SW security | `src/sw.ts`, `swSecurity.ts` | Tested (phase4Pwa) static; install/offline in browser Not run |
| Demo mode (fake login, loopback only) | demoMode.ts, src/demo | Tested (demoMode) |
| i18n Arabic/English, RTL | src/i18n | Tested (i18n) |
| Windows launcher | Start-*.bat, desktop/start.ps1 | Not run |
| Docker / Render | Dockerfile, render.yaml | Not run |

## Gaps against the mandate found already (not yet fixed)
- No `ZERO_COST_LOCKED` switch exists in the code (grep found none). Gemini/Groq/GCS are reachable by env keys alone.
- No Ollama / local-LLM provider layer, no WebGPU in-browser model.
- Quotas and registry are local JSON files with an instance lock that warns only.
- No summarisation by chapter or page range, no chapter index, no OCR path, no printed-page vs PDF-page distinction.
- No encyclopedia, academy, publishing state machine (Draft, Pending Review, Approved...), reporting of content.
- Rate-limit fallback when Firestore is down is a plain local limiter with no explicit policy.
- 3 npm audit findings (1 critical) not yet triaged.

## Mobile status (as of 3 Dec 2026, from code reading only; nothing here was run on a phone)
Mobile responsive UI, PWA install on Android and Windows, phone file upload, camera, draft recovery, offline recovery, storage guard, phone export limits: **Not run**. See docs/MOBILE_ACCEPTANCE.md.
