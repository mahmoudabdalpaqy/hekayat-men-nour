# Production readiness report (critical-fixes round)

Project: Hekayat Men Nour. Branch `phase-critical`. Original and v3 copies kept untouched (separate folders). Every change is logged in `docs/REVIEW_FIX_LOG.md`. Storage details: `docs/STORAGE_DESIGN.md`. Checklist: `docs/RELEASE_CHECKLIST.md`.

## Decision
**Ready for pre-production testing as ONE instance with a persistent disk, after the human steps below. NOT ready for production, and NOT ready for more than one instance.**

Why not production: (1) cloud storage is not configured or tested on a real bucket; (2) user quotas and the file-writing services still use local disk and in-process locks; (3) the figure scan runs on Gemini and was never run against live Gemini here; (4) no browser end-to-end run against real Firebase login; (5) the Docker image was not built here.

## Environment of the tests
- Node v24.22.3 (engines >=24.12.0 <25, matching Firebase JS SDK 13.4).
- Firebase CLI 15.37.0, Firestore Emulator 1.22.0 (JDK 21).
- 1 CPU, 2 GB RAM sandbox.

## Fixes (root cause, method, tests)
| Phase | Root cause | Fix | Tests |
|---|---|---|---|
| 1 Admin | A hardcoded admin email in code, rules and UI; a stored local role could be trusted as admin | Admin comes only from Firestore `admins/{uid}`, same source for rules and server, 60 s positive and 30 s negative cache, fail closed; UI role from `/api/auth/session`; clients cannot write `admins` | adminSource (4), adminLookup emulator (4), rules tests |
| 2 Story approval | The browser wrote review, ratio, publish and approver fields; the "server approval" only changed a local JSON file | Rules deny every client write to protected fields; server-only verified/approved/rejected with role check, no self-review by reviewers, token-based approver and time, SHA-256 of approved text, append-only audit `storyApprovals`; approved stories locked | 12 rules + 12 server emulator tests |
| 3 Images | Export accepted any image the browser sent | Server inspects real bytes (signature, end marker, size, dimensions, ffmpeg decode), scans (fail closed), signs an approval bound to owner and bytes; export refuses unapproved frames | imageApproval (21), HTTP export tests |
| 4 Storage | Disk-only, in-process locks | `BlobStore` interface, local and GCS adapters, resumable non-destructive migration, audit and design doc | storage (11) |
| 5 Hosting | Fixed port 3000, TRUST_PROXY enabled by example file, memory-only rate limit, no health endpoints, no Dockerfile | PORT env, 0.0.0.0, TRUST_PROXY off by default and strict, `/healthz` `/readyz`, shared heavy-route limiter, DATA_DIR, Dockerfile, env cleanup | hosting (11), 2 emulator tests |

## Tests actually run (final commit)
Commands run from the project root:
- `npm run lint` (tsc --noEmit): clean.
- `npm test`: **111 tests, 111 pass, 0 fail** (includes a production build via `pretest`, real ffmpeg MP4 exports, real server process start).
- `npm run test:rules` (Firestore Emulator with the real `firestore.rules`): **65 tests, 65 pass, 0 fail**.
- `npm run build`: succeeds, `dist/index.html` present.
- Secret scan of tracked files: only the public Firebase web apiKey in `firebase-applet-config.json`.

Phase 6 checklist coverage:
| Item | Covered by |
|---|---|
| Lint, clean build | commands above |
| Sensitive API endpoints | adminSource endpoint audit (every /api route except /api/health needs auth; admin routes need admin) |
| Roles user/reviewer/admin | phase1, phase3, storyApproval emulator tests |
| Story create / review / approve / publish | rules tests (draft create, protected fields), server tests (verify save, approve, reject), post rules (publish needs approved story). There is no server scheduler: publishing is gated by the posts rules |
| Image generation | scenes are text only; no image generator exists. Approval and export covered |
| Real video export | imageApproval HTTP test, phase2/phase5 tests (real ffmpeg) |
| Client disconnect during export | exportHardening (abort signal) |
| Server restart, persistence | storage tests (new instance on the same folder); real server process start |
| User file isolation | phase2 multi-tenancy, e2eIsolation, storage isolation |
| Gemini failure | emulator integration test (error returned, story stays draft, quota released); groq fallback tests |
| Old functions still work | phase1 to phase5 suites unchanged in intent (see changed tests) |

## Tests changed (not deleted)
- Older HTTP suites now pass an in-memory stand-in for the trusted Firestore client and an image scanner stand-in, because they are about tenancy, RBAC and export, not about approval storage or the figure scan. The stand-ins are in `server/__tests__/helpers/`. The real behaviour is tested separately against the emulator.
- "Corrupt image gives 500 and rolls back quota" became "corrupt image is refused (approve 422, export 403) before any quota is reserved".

## Tests NOT run (explicit)
- Live Gemini (verification, vision scan, TTS, scene generation): not run. The vision scanner was tested only for failing closed without a key.
- Real Firebase project (Auth login, real Firestore, real service account, Cloud Storage): not run. All Firestore tests use the local emulator.
- Browser end-to-end with real Google sign-in and the new approve-frame flow in the UI: not run (UI compiles and builds; the older mock harness in `e2e/` was not rerun).
- Docker image build and run: not run (no Docker here).
- Two server instances at once: not run, and not supported.
- Node 24: run (see docs/V4_FINAL_AUDIT_FIXES.md).
- Load or performance test: not run.

## Remaining issues
1. Services still write to local disk; not moved onto `BlobStore` (ffmpeg needs local files).
2. Quotas, per-tenant locks and the JSON registry are single-instance.
3. General API rate ceiling is per instance (heavy routes are shared).
4. CSP is Report-Only.
5. A frame scan costs one Gemini vision call per new frame (cached by hash for an hour per process); on the free quota a 40-scene export can hit the limit, and then export is refused (fail closed).
6. Story text edited after verification (before approval) is not re-verified automatically; the approver sees the current text and the hash is recorded.
7. Reviewer role lives in the server registry, not in Firestore; only admin is in Firestore.

## Needs a human (external requirements not doable here)
1. Create the first `admins/<uid>` document in the Firebase console.
2. Provide server credentials for Firestore writes: a free Firebase service-account key as `FIREBASE_SERVICE_ACCOUNT_JSON` in the host's secret store, or run on Cloud Run with its runtime service account. Without it approvals and verification saves return 503.
3. Set `IMAGE_APPROVAL_SECRET` (32+ random characters) and `MEDIA_TICKET_SECRET` in the host.
4. Deploy the new `firestore.rules` (Firebase console or CLI) and add a Firestore TTL policy on `rateLimits.expireAt`.
5. Decide storage: persistent disk with one instance, or Blaze plus a real bucket (then test `GcsBlobStore`), or another free bucket service. No billing was enabled.
6. Run a real end-to-end session in a browser against a real Firebase project (login, verify a story, approve as reviewer, export a video).

## Risk assessment
- High if deployed on an ephemeral-disk host: user data lost on restart.
- Medium: Gemini-dependent flows (verification, scan) fail closed when the quota is out, so users see errors instead of unsafe output.
- Medium: single-instance limit. Low for the privacy and religious-content controls once the rules are deployed and the secrets set, because the checks are enforced on the server and in Firestore rules, not in the browser.

## Modified files (since the v3 baseline 8af8599)
- .dockerignore
- .env.example
- CHANGES.md
- Dockerfile
- README_AR.md
- docs/REVIEW_FIX_LOG.md
- docs/STORAGE_DESIGN.md
- firestore.rules
- package-lock.json
- package.json
- rules-tests/adminLookup.emulator.test.ts
- rules-tests/firestore.rules.emulator.test.ts
- rules-tests/storyApproval.emulator.test.ts
- server.ts
- server/__tests__/adminSource.test.ts
- server/__tests__/helpers/approval.ts
- server/__tests__/helpers/memoryFirestore.ts
- server/__tests__/hosting.test.ts
- server/__tests__/imageApproval.test.ts
- server/__tests__/phase1Security.test.ts
- server/__tests__/phase2MultiTenancy.test.ts
- server/__tests__/phase3AdminDashboard.test.ts
- server/__tests__/phase5E2EAcceptance.test.ts
- server/__tests__/storage.test.ts
- server/app.ts
- server/authMiddleware.ts
- server/firestoreServer.ts
- server/imageApproval.ts
- server/libraryStore.ts
- server/rateLimit.ts
- server/runtimeConfig.ts
- server/storage/blobStore.ts
- server/storage/gcsBlobStore.ts
- server/storage/migrate.ts
- server/storyApproval.ts
- server/tenantRegistry.ts
- src/components/StoryGeneratorView.tsx
- src/components/StoryVerificationView.tsx
- src/components/VideoStudioView.tsx
- src/contexts/AuthContext.tsx
- src/contexts/StudioDataContext.tsx
