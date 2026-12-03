# V5.1 release checklist (not a "production ready" statement)

Before deploy
- [ ] Node 24.12 or newer (`.nvmrc`, `engines`).
- [ ] `npm ci`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run test:rules` (Java 21), `npm run build`, `npm audit --omit=dev`: all green on the release commit.
- [ ] Docker: `docker build .` and run the container (NOT done in V5.1, Docker unavailable). Check `/healthz`, `/readyz`.
- [ ] Secrets only as host environment variables: GEMINI_API_KEY, any GCS settings. None in files.

Environment
- [ ] `NODE_ENV=production`, `PORT` from the host.
- [ ] `DATA_DIR` on a persistent disk. One instance only (Render: 1 instance with a disk; Cloud Run: max-instances 1, and note Cloud Run disk is ephemeral, so use GCS blobs or accept data loss; the registry is not safe there until the Firestore design is built).
- [ ] `TRUST_PROXY=1` on Render (one proxy hop) and on Cloud Run (one hop). UNVERIFIED: confirm the real client IP after deploy, `/readyz` must show no `TRUST_PROXY_NOT_SET` warning.
- [ ] Optional: `CHECK_TOKEN_REVOCATION=true` (extra call, test it with a real disabled account).
- [ ] CSP: default enforce. Rollback: `CSP_MODE=report-only`, restart.

Restart / redeploy behaviour
- With a persistent disk the registry and uploads survive. Without it they are gone. Sessions are Firebase tokens, so users stay signed in.

Post-deploy browser test (must be done by a person, NOT done)
- [ ] Google sign-in works, no CSP violation in the console, fonts and images load.
- [ ] Create, verify, approve a story with sources; reviewer cannot self-approve.
- [ ] Upload PDF, DOCX, audio; a renamed .exe is refused.
- [ ] Play audio/video through media tickets; PWA installs.
- [ ] No image or video shows a prophet or companion.

Open risks: real Firebase/Gemini/GCS tests not run; single-instance limit; `style-src 'unsafe-inline'`; revocation check untested against Google; ticket in URL.
