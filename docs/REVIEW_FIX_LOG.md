# سجل جولة الإصلاح والمراجعة

كل التعديلات على نسخة تطوير (فرع fix-review). الأصل محفوظ في تاريخ git (آخر commit قبل الجولة: 38b58dc).

## التعديلات
| # | الملف | التعديل |
|---|-------|---------|
| 1 | firestore.rules | `isAdmin()` صار يعتمد فقط على وجود `admins/{uid}`. حُذف البريد الثابت. |
| 1 | server/tenantRegistry.ts | `BOOTSTRAP_ADMIN_EMAIL` من البيئة فقط بدون قيمة افتراضية، ودالة `isBootstrapAdminEmail` ترفض النص الفارغ. |
| 1 | server/authMiddleware.ts | `createFirestoreAdminLookup`: يقرأ `admins/{uid}` بتوكن المستخدم نفسه (قواعد Firestore تسمح للمالك). دور admin في السجل لا يُعتمد إلا لو تأكد المستند أو كان بريد البيئة. أي خطأ يعني ليس مديراً. |
| 1 | server/app.ts | تفعيل الفحص في الإنتاج (يُعطّل فقط حين تُحقن دالة تحقق في الاختبارات). |
| 2 | rules-tests/firestore.rules.emulator.test.ts، firebase.json، package.json | اختبارات قواعد تنفيذية على Firebase Emulator (`npm run test:rules`). |
| 3 | README_AR.md، CHANGES.md | تصحيح أعداد الاختبارات وإضافة خطوة أول مدير. |
| 4 | package.json | `pretest: vite build` فيُبنى `dist/` قبل الاختبارات. وسكربت `test` يضبط `BOOTSTRAP_ADMIN_EMAIL` لقيمة اختبار. |
| 5 | .npmrc | `legacy-peer-deps=true` (تعارض نسخة firebase مع rules-unit-testing). |
| 6 | server/videoExporter.ts | مهلة كلية 20 دقيقة، إلغاء عند قطع العميل (AbortSignal، SIGKILL)، حد مدة 30 دقيقة، فحص أبعاد الصورة (PNG/JPEG) قبل ffmpeg، `-threads 2`، تصدير واحد لكل مستخدم، مسح مجلدات التصدير القديمة، مهلة ffprobe. |
| 6 | server/app.ts | تمرير الإلغاء ومعرف المستخدم، والرد 429 عند تصدير ثانٍ للمستخدم نفسه، ومسح عند البدء. |
| - | server/__tests__/adminSource.test.ts، exportHardening.test.ts | 11 اختباراً جديداً. |
| - | .env.example | شرح أول مدير. |

## أوامر الاختبار والنتائج الفعلية (نسخة نظيفة من git archive، Node 22.23.5)
- `npm ci` (مع `--ignore-scripts` ثم `npm rebuild` في بيئة الاختبار لقلة الذاكرة): نجح.
- `npm run lint`: خرج 0، بلا أخطاء.
- `npm test`: 68 اختباراً، 68 نجح، 0 فشل (يشمل بناء dist).
- `npm run test:rules`: 31 اختباراً، 31 نجح، 0 فشل (Emulator، Java 21).
- تحقق عكسي: بإرجاع قاعدة المدير القديمة فشل اختباران كما هو متوقع.

## Critical-fixes round, Phase 2: story approval protection

- Root cause: the browser wrote `reviewStatus`, `verifiedRatio`, `publishStatus`, references and approver fields straight to Firestore, and the rules allowed the owner (and admin) to do it. `/api/stories/review-decision` and `/api/admin/content-audit` only touched the local `stories.json` registry, so the "server approval" never reached the real story.
- Fix:
  - `firestore.rules`: stories are created only as `draft`/`draft`/ratio 0 with no verification, reference or approval fields. Owner updates are limited to title, category, texts, summary, cover, duration, and are denied once a story is approved, scheduled or published. No client (owner, reviewer or admin) can write the protected fields. New `storyApprovals/{id}` audit collection: clients cannot create, edit or delete.
  - `server/firestoreServer.ts` (new): minimal trusted Firestore REST client. Credentials: emulator, `FIREBASE_SERVICE_ACCOUNT_JSON` / `GOOGLE_APPLICATION_CREDENTIALS`, or the Cloud Run metadata server. With none, it fails closed (HTTP 503).
  - `server/storyApproval.ts` (new): `saveVerificationResult` (owner only, never approves, refuses approved stories) and `applyReviewDecision` (reviewer/admin only, reviewer cannot approve own story, needs status `verified` and references, approver and time from the verified token, SHA-256 of the approved text, audit record written first).
  - `server/app.ts`: `/api/stories/verify` saves results server-side after checking backend and ownership before any AI spend; `/api/stories/review-decision` and `/api/admin/content-audit` write the real story.
  - Client: `saveStoryRecord` no longer sends protected fields; `approveStory` and admin moderation call the server; the verification and generator views save a draft, then the server verifies and records.
- Scheduled / auto publish: the app has no server scheduler; posts can only be `scheduled`/`published` when the linked story is `approved` (rules, unchanged and now tested).
- Tests added (real Firestore Emulator): 12 rules tests (creator self-approve, ratio, direct publish, references, other user's story, admin and reviewer client writes denied, approved story locked, audit trail immutable, post of unapproved story) and 11 server tests at the time (denial without role, reviewer success, admin success, unverified/no-reference approval refused, self-review refused, 404, repeat refused, verify results saved only for owner, approved story not overwritten, fail-closed 503).
- Older HTTP tests use an in-memory stand-in for the trusted client (`server/__tests__/helpers/memoryFirestore.ts`); approval logic itself is covered by the emulator tests.
- Needs a human decision: a Firebase service-account key (free) or Cloud Run's runtime service account, otherwise verification saves and approvals stay disabled (503).

## Critical-fixes round, Phase 3: image protection and depiction policy

Image entry paths mapped (all of them):
| Path | Before | Now |
|---|---|---|
| Wikimedia Commons import (`/api/commons/import`) | server re-validates licence and metadata, vision check, fail closed | unchanged; the image only reaches a video inside a frame, and frames are approved (below) |
| Direct image upload | none exists (only book `file` and `audio` uploads) | tested: no image upload route, only those two multer routes |
| Scene creation (`/api/studio/scenes`) | text prompts only, filtered by `enforceVisualPromptPolicy`; no image is generated | unchanged |
| Video generation / export (`/api/studio/export-mp4`) | accepted any PNG/JPEG data URL from the browser | every scene needs a server-signed approval for its exact bytes and the caller (403 `IMAGE_NOT_APPROVED`) |
| Reuse of stored images (`/media/images/...`) | owner-checked by media ticket | unchanged; reuse inside a frame is scanned like any image |

- Root cause: the export trusted whatever frame the browser rendered, so a hand-crafted API call could put any picture into a video.
- Fix: `server/imageApproval.ts`. `POST /api/studio/approve-frame` inspects the real bytes (declared type vs signature, end marker, size, dimensions, ffmpeg decode), runs the vision scan (fail closed, 45 s timeout, scanner error or unclear answer means no approval) and returns an HMAC-signed approval (sha256, owner, source, scan status, expiry 6 h). Stateless, so any instance can verify it. Production needs `IMAGE_APPROVAL_SECRET` (32+ chars); without it approval returns 503. The client approves each frame before export.
- Tests (`npm test`, `server/__tests__/imageApproval.test.ts`, 21 tests): real PNG/JPEG accepted; text, script, SVG and mislabeled files rejected; corrupt body, appended payload and absurd dimensions rejected; token valid only for the same owner and bytes; edit after approval voids it; other user, forged, tampered and expired tokens fail; scanner failure, throw, empty answer and missing Gemini key never approve; no key in production gives 503; HTTP: direct API image rejected, forged token rejected, approved image exports a real MP4 with ffmpeg, changed image blocked, cross-user blocked, scan failure blocks export, no image upload route.
- Limit to state clearly: the vision scan itself is Gemini. Tests of the HTTP flow use a stand-in scanner for the Gemini call only (inspection, signing and verification are real); the real scanner was tested only for its fail-closed behaviour without a key, not against live Gemini. Graphics with text and symbols (no figures) pass; anything the scanner flags as a figure is rejected.
- Test changed: the old "corrupt PNG gives 500 and rolls back quota" case is now "corrupt image is refused (approve 422, export 403) before any quota is reserved".

## Critical-fixes round, Phase 4: durable storage and hosting readiness (partial)
- Audit and design: `docs/STORAGE_DESIGN.md`.
- Added `server/storage/blobStore.ts` (interface, `LocalBlobStore`), `gcsBlobStore.ts` (adapter, untested against a real bucket), `migrate.ts` (restartable migration). 11 tests in `server/__tests__/storage.test.ts`.
- Not done (documented): services not yet moved onto the interface; multi-instance quotas and ticket secret still local; real cloud storage not configured (Blaze not enabled).

## Critical-fixes round, Phase 5: server and hosting fixes
- `server.ts`: `PORT` from the environment (validated, 3000 only as dev fallback), listens on `0.0.0.0`, `vite` imported only in development so a production image does not need it.
- `server/runtimeConfig.ts`: `resolvePort`, `parseTrustProxy` (OFF by default; only a hop count 1 to 5 enables it; "true", "*" and address lists are refused because they let clients spoof their IP).
- `/healthz` (liveness) and `/readyz` (data folder writable, UI built in production). `DATA_DIR` environment variable for a mounted persistent disk (registry and library follow it).
- Rate limiting: expensive routes (AI, ffmpeg) now count in Firestore (`createSharedRateLimiter`, atomic increments, falls back to per-process on error). The general 600/min ceiling is still per instance.
- `.env.example`: removed the stale `BOOTSTRAP_ADMIN_EMAIL` text, `TRUST_PROXY` commented out (it was enabled by default), listed the server secrets. `package.json` test script no longer sets a bootstrap admin email. `README_AR.md` fixed.
- New `Dockerfile` (multi-stage, Node 22, ffmpeg, non-root, health check, no secrets) and `.dockerignore`. NOT built here: no Docker in this sandbox.
- Headers: baseline headers kept; CSP stays Report-Only (switching to enforcing blocks things before the browser console has been reviewed; needs a human pass). No CORS middleware is installed, so cross-origin browser calls are refused by default. `firebase.json` configures Firestore rules and the emulator only (no Hosting section).
- Tests: `server/__tests__/hosting.test.ts` (11): PORT parsing, TRUST_PROXY parsing, health/readiness, spoofed X-Forwarded-For cannot change the limit bucket, one trusted hop, shared limiter across two instances, fallback, real server process on a given PORT answers /healthz and /readyz, no secrets in tracked files and Docker files, `.env.example`. Emulator: 2 tests for shared counters (12 concurrent increments from two clients lose nothing; clients cannot touch `rateLimits`).

## v5: outside review report (verified against v4 code)

Fixed in v5: empty `data/registry/events.json` was tracked (file removed from git, empty registry files are now "no data yet", `recordOperationalEvent` never throws); depiction policy (whole-word Arabic matching on normalized text, tashkeel/hamza/titles handled, safe prompt no longer self-blocks); upload quota counted twice (`bytesAlreadyOnDisk`); lexical search stopwords and whole-word match; TTS PCM wrapped as WAV and the invalid `speechMetadata` field removed; source verification no longer fails open (invalid class becomes "not established", fallback chunk only if the quote is really in it, `verifiedRatio` recomputed); Commons license check for ported CC BY; heavy rate limit on upload/upload-audio/verify/summarize/commons import; JSON 404 for unknown /api paths and a generic error handler; service worker `clients.claim()`; removed bun.lock, tracked `__pycache__`, package name.
Tests: `npm test` 118 pass, `npm run test:rules` 65 pass, lint and build clean.
Not fixed (documented): pre-auth 50 MB JSON parse on export-mp4, sync file I/O and vectors inside index files, embedding background race, scanned-PDF OCR in one request, export reserves 4096 bytes, audit log cap, notification/schedule features, privacy policy text, many low items.

## V4 final audit: targeted critical corrections (built on v5)

- P1-1 `server/storyApproval.ts`, `server/app.ts`, `firestore.rules`: verification stores `verifiedSourceHash` and `verifiedTextHash` (SHA-256 of the stored story text). Approval refuses with TEXT_CHANGED_AFTER_VERIFICATION if the text changed. `/api/stories/verify` uses the stored text (409 TEXT_MISMATCH if the client text differs). Rules protect both hash fields.
- P1-2 `server/firestoreServer.ts` (new `transact`), `server/storyApproval.ts`: approval and its audit record are one Firestore transaction (read, recheck hash, create audit, patch story). Tested with 12 concurrent approvals on the emulator.
- P1-3 `package.json`, `package-lock.json`, `Dockerfile`, `.nvmrc`, `README_AR.md`, `docs/RELEASE_CHECKLIST.md`, `docs/PRODUCTION_READINESS_REPORT.md`, `docs/TEST_REPORT.md`: Node 24 (`>=24.12.0 <25`). Engines check not bypassed.
- P2-4 `server/storage/gcsBlobStore.ts`: safe replace (unique temp, size/md5/SHA-256 checks, generation preconditions, backup and restore, quiet cleanup). Fake-GCS failure tests; real-bucket test written but NOT run.
- P2-5 `server/scanGuard.ts`, `server/imageApproval.ts`, `server/app.ts`, `server/tenantRegistry.ts`: Gemini scan guard (per-UID rate, daily limits, concurrency, SHA-256 verdict cache, Firestore sharing, fail closed, `/api/studio/scan-usage`, operational log events). A dedupe race found by the tests was fixed.
- Tests added: `rules-tests/storyApproval.emulator.test.ts`, `server/__tests__/storage.test.ts` (GCS), `server/__tests__/scanGuard.test.ts`, `rules-tests/scanGuard.emulator.test.ts`, `server/__tests__/gcs.real.test.ts` (skipped without a bucket).

## V5.1 final corrections (built on v4-final-audit-fixes)

- P1 `server/storyApproval.ts`: `storySourceHash` now covers title, originalText AND revisedText (same fields as `storyTextHash`). `saveVerificationResult` re-checks it inside the transaction and rejects with TEXT_CHANGED_DURING_VERIFICATION if any content field changed. The final text is always `revisedText` and always something the verifier examined: the verifier's revision, or else the verified original (a revisedText that existed before and was never examined is replaced). `verifiedTextHash` binds that final text; approval still re-checks it in its transaction. Roles and self-review rules unchanged. Tests added in `rules-tests/storyApproval.emulator.test.ts` (6 tests); one older assertion updated to the new meaning (`verifiedSourceHash` = what the verifier read, `verifiedTextHash` = final text).
- P2 `Dockerfile`: removed `npm ci --ignore-scripts && npm rebuild`; build stage sets `ONNXRUNTIME_NODE_INSTALL=skip` and runs a plain `npm ci`. Scripts are not globally disabled.

## V5.1 security and production hardening (on top of V5.1 final corrections)
- `server/publicError.ts`, `server/app.ts`, `server/commons.ts`, `server/tenantRegistry.ts`: generic 500s, details only in logs.
- `server/app.ts`: `/readyz` TRUST_PROXY warning; `/media` Referrer-Policy/no-store; upload preflight and error mapper; `POST /api/csp-report`.
- `server/uploadInspect.ts` (new): real-content upload checks. `server/__tests__/helpers/realAudio.ts` (new): real PDF/WAV for tests.
- `server/authMiddleware.ts`: opt-in token revocation check.
- `server/tenantRegistry.ts`, `server/runtimeConfig.ts`, `server.ts`: atomic write with fsync, instance lock.
- `server/rateLimit.ts`: CSP rewrite, enforced in production, `CSP_MODE`.
- `package.json`, lock: overrides (grpc-js, glob), build tools to devDependencies, tsx to dependencies, scripts `typecheck`, `lint` (eslint), `check`.
- `Dockerfile`: `npm prune --omit=dev` after build.
- Tests: `hardening.test.ts` (20), storage root-safe failures, hosting scan without `.git`, `adminSource` allowlist for `/api/csp-report`, rules rollback test no longer waits 60 s.
- Docs: `V5_1_FINAL_FIXES.md` (rewritten), `V5_1_TEST_REPORT.md`, `V5_1_SECURITY_AUDIT.md`, `V5_1_RELEASE_CHECKLIST.md`, `REGISTRY_FIRESTORE_MIGRATION_DESIGN.md`.
