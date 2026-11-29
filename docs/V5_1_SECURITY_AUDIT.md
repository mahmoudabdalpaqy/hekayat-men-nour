# V5.1 security audit

## Dependencies
Before: `npm audit --omit=dev` = 8 vulnerabilities (4 high, 4 moderate) (/tmp logs from the pass; reproducible by reverting the `overrides`). Cause: firebase > @firebase/firestore 4.20.0 (latest) pins `@grpc/grpc-js ~1.9` (advisory range below 1.13.6); `glob` below 14.0.2 through workbox-build. After: targeted overrides `@grpc/grpc-js ^1.14.7` and `workbox-build > glob ^14.0.6`. `npm audit --omit=dev` 0, full audit 0. No `npm audit fix --force`. The server uses REST and does not import firebase; firebase is browser code and tests. Residual: overrides must be reviewed when firebase updates.

## Auth and tokens
Default: signature/claims check only, so a revoked or disabled account stays valid until the token expires (up to 1 h). Option `CHECK_TOKEN_REVOCATION=true` adds an Identity Toolkit lookup (disabled, deleted, `validSince`), cached 60 s per uid, fail closed (`TOKEN_REVOCATION_FAIL_MODE=open` to change). firebase-admin was evaluated and not added (heavy, service account). Real Google call untested.

## Proxy and rate limiting
`TRUST_PROXY` accepts 1 to 5 hops only. Wrong value = every user shares the proxy IP (one bucket) or spoofable client IPs. `/readyz` shows a warning in that situation. Verify per host after deploy.

## Errors, uploads, media
Generic public errors, details in logs. Upload inspection by real content. Media tickets: 600 s, bound to uid and file, no-referrer, no-store. A ticket in a URL can still appear in access logs of a proxy: recommendation, move playback to fetch+blob with an Authorization header.

## CSP (enforced in production)
Policy (from `server/rateLimit.ts` `buildCsp`):
| Directive | Sources | Why |
|---|---|---|
| default-src | 'self' | |
| script-src | 'self' 'wasm-unsafe-eval' apis.google.com www.gstatic.com | app bundle, onnx wasm, Google sign-in |
| style-src | 'self' 'unsafe-inline' fonts.googleapis.com | Tailwind/motion inline styles |
| font-src | 'self' data: fonts.gstatic.com | |
| img-src | 'self' data: blob: upload.wikimedia.org lh3.googleusercontent.com | Wikimedia images, Google avatars (was `https:`) |
| media-src | 'self' blob: data: | |
| connect-src | 'self' firestore, identitytoolkit, securetoken, www.googleapis.com, apis.google.com, fonts.googleapis.com and fonts.gstatic.com (V5.5: the service worker caches fonts via fetch) | (was `https:` and `wss:`) |
| frame-src | accounts.google.com, the Firebase authDomain | sign-in popup |
| worker-src | 'self' blob: | PWA and workers |
| object-src, base-uri, form-action, frame-ancestors | 'none', 'self', 'self', 'self' | |
| report-uri | /api/csp-report | query strings stripped before logging |
Rollback: set `CSP_MODE=report-only` (or `off`) and redeploy/restart. Development defaults to report-only because Vite injects inline code. Known gap: `style-src 'unsafe-inline'`. If the real app needs another origin (for example another image host), the browser console will show a violation: add that origin, do not restore `https:`.

## Registry
Atomic writes with fsync; concurrent writers still lose updates (measured). Policy: single instance, persistent disk, `DATA_DIR`. A heartbeat lock logs a warning if a second instance uses the same folder. Redeploy: data survives only on a persistent disk; on an ephemeral disk it is lost.

## Not done on purpose
No rewrite of app.ts, no split of tenantRegistry, no Firestore migration, mp4-muxer and Gemini model names unchanged, no feature deleted.


V5.5 CSP fixes found by a headless-browser audit: media-src now allows https://*.mp3quran.net (Quran recitation audio was blocked by the CSP, so it could not play in production); connect-src allows the Google Fonts hosts (the service worker caches fonts via fetch).
