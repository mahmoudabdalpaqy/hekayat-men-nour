# V4 Final Audit: fixes (built on v5; v4 and v5 are untouched)

## Results (Node 24.22.3, clean checkout, plain `npm ci`)
- `npm run lint`: clean
- `npm test`: 139 pass, 0 fail
- `npm run test:rules` (real Firestore Emulator): 78 pass, 0 fail
- `npm run build`: ok
- Server started on Node 24: `/healthz` and `/readyz` returned 200.

## P1-1 Verification bound to the stored text
`verifiedSourceHash` and `verifiedTextHash` (SHA-256) are saved with the verification result. Approval recomputes the hash from the stored story and refuses (TEXT_CHANGED_AFTER_VERIFICATION) if it differs. Verify uses the stored text, never trusts client text (409 TEXT_MISMATCH). Rules block clients from writing the hashes.

## P1-2 Atomic approval and audit
`applyReviewDecision` runs in a Firestore transaction (read story, recheck hash and roles, create audit doc, patch story). Emulator tests: 12 concurrent approvals give one winner and one audit record; a forced failure leaves no audit record and no change. Uses `documents:batchGet` with a transaction because a GET with `?transaction=` hangs on the emulator.

## P1-3 Node version
Findings: 13 `@firebase/*` packages require Node >=24.12.0, others >=22.15 or ^20.19||>=22.12. Chosen Node 24. Unified: `package.json` engines, `@types/node`, lock, `Dockerfile`, `.nvmrc`, `README_AR.md`, `docs/RELEASE_CHECKLIST.md`. The engines check is not bypassed.
Leftover warnings (documented, not hidden):
1. `npm ci` in this 2 GB sandbox is OOM-killed in onnxruntime-node's postinstall (it downloads the CUDA GPU package). Plain `npm ci` passes with `ONNXRUNTIME_NODE_INSTALL_CUDA=skip` (the package's own opt-out). This is a sandbox memory limit; on a normal machine plain `npm ci` was not tested.
2. Peer conflict: `@firebase/rules-unit-testing@5.0.2` wants firebase ^12, the app uses 13.4. `.npmrc` has `legacy-peer-deps=true`. Test-only package.
3. npm 11 prints "install scripts not covered by allowScripts" for @firebase/util, esbuild (x2), onnxruntime-node, protobufjs. Scripts ran; the warning is informational.

## P2-4 GCS replace
Every write: stage under a unique `.tmp-` name, verify size, md5 and SHA-256, copy current object to `.bak-`, copy over the real name with `ifGenerationMatch`, verify again, restore the backup on any failure, clean up quietly. Old object is kept on any failure. 10 failure tests on a fake GCS (that models generations and preconditions). `server/__tests__/gcs.real.test.ts` needs `GCS_TEST_BUCKET` and `GCS_TEST_TOKEN`: NOT run (no bucket, billing off). GCS must not be called production-ready until it passes.

## P2-5 Gemini protection in image approval
Per UID: 20 requests/min, 150 scans/day, 2 concurrent. Global: 1500 scans/day, 4 concurrent. Same SHA-256 is not re-scanned (1 h pass, 10 min reject); identical in-flight scans are shared. Errors and timeouts (45 s) are never cached and never approved. Counters and verdicts are shared across instances in Firestore (`scanGuard`, `scanCache`, client access denied by rules), with a per-process fallback if Firestore is down. `GET /api/studio/scan-usage` and `image_scan`, `image_scan_cached`, `image_scan_blocked` events in the operational log. Tests: 14 unit/HTTP, 3 on the real emulator (12 parallel scans over two instances with limit 5: exactly 5 reach the scanner).

## NOT run
- Real GCS bucket test.
- Live Gemini image scan and TTS (the scanner in tests stands in only for the external call).
- Real browser end-to-end.
- Docker build (no Docker here).
- Plain `npm ci` without the CUDA opt-out (OOM in this sandbox).
