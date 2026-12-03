# V5.1 test report

Environment: Node v24.22.3, clean checkout of the commit (`git archive` + `git init`), `ONNXRUNTIME_NODE_INSTALL=skip npm ci`. Results are kept apart by kind. Only commands that were really run are listed.

## 1. Local tests (no external service)
| Command | Result |
|---|---|
| `npm ci` | ok (esbuild install-scripts notice only) |
| `npm run typecheck` (tsc --noEmit) | clean |
| `npm run lint` (eslint, `--max-warnings 0`) | clean |
| `npm test` | 155 tests, 155 pass, 0 fail, 0 skipped |
| `npm run build` | ok, `dist/sw.js` generated |
| `npm audit --omit=dev` | 0 vulnerabilities (before: 8, 4 high and 4 moderate). Full `npm audit`: 0 |
| server start (NODE_ENV=production), `/healthz`, `/readyz` | 200 `{"status":"ok"}` and ready (dataDirWritable, uiBuilt true) |
| prod-only install simulation: `npm ci --omit=dev` then `tsx server.ts` | `/healthz`, `/readyz`, `/` answered; vite and eslint absent from node_modules |
| storage and hosting tests in a tree without `.git` | hosting 11/11 pass |
| real CPU embedding (transformers.js e5-small, 384 dims) | run in the earlier V5.1 pass on Node 24, not repeated in this pass |
| headless Google Chrome on the built app, CSP enforced | negative control (script and fetch to a foreign host) blocked with CSP messages; no violations on the load of `/`. The app root stayed empty in the sandbox (no internet for Firebase auth), so the login screen itself was not seen |

## 2. Firestore emulator
`npm run test:rules` (firebase-tools 15, Java 21): 84 tests, 84 pass, 0 fail, with grpc-js 1.14.7.

## 3. Docker
NOT RUN. Docker is not installed here. The Dockerfile was changed (`npm prune --omit=dev`); only the equivalent steps were simulated by hand (see section 1).

## 4. Real Firebase / Gemini / GCS
NOT RUN: real Firestore with the new grpc-js, real GCS bucket (`gcs.real.test.ts` is written, needs `GCS_TEST_BUCKET`/`GCS_TEST_TOKEN`), live Gemini text/image scan/TTS, the real Identity Toolkit revocation call, a real Render/Cloud Run proxy hop count.

## 5. Post-deploy browser test
NOT RUN. Needed after deploy: sign-in with Google, create a story, verify and approve, upload PDF/DOCX/audio, play media (`?mt=` ticket), check the console for CSP violations, install the PWA.

## Notes
- chmod-based storage tests were replaced by a failure that also works as root (rename onto a non-empty directory). They were run as a normal user here, not as root.
- No test was skipped to hide a failure. `gcs.real.test.ts` skips only when no bucket is configured and says so.
- One failure found during this pass: the endpoint audit test flagged the new `/api/csp-report` as unauthenticated. It is public on purpose (browsers send reports without credentials); it is rate limited, 8 kb capped and logs query-stripped URLs. The test allowlist now names it with a comment.
