# Release checklist (pre-production)

Before deploy
- [ ] Node 24 LTS (>= 24.12.0, the Dockerfile uses node:24) on the host. `npm ci`, then `npm run lint`, `npm test`, `npm run build` all pass.
- [ ] Java 21 available for `npm run test:rules`; it passes.
- [ ] Deploy `firestore.rules` to the real project. Add a TTL policy on `rateLimits.expireAt`.
- [ ] Create `admins/<uid>` for the first admin in the Firebase console.
- [ ] Host secrets set (never in the repo): `GEMINI_API_KEY`, `IMAGE_APPROVAL_SECRET`, `MEDIA_TICKET_SECRET`, and either `FIREBASE_SERVICE_ACCOUNT_JSON` or Cloud Run's service account.
- [ ] `TRUST_PROXY=1` only if exactly one proxy sits in front (Render, Cloud Run). Unset otherwise.
- [ ] `DATA_DIR` points to a persistent disk. Exactly ONE instance.
- [ ] `NODE_ENV=production`. `PORT` is provided by the host.
- [ ] Health check path `/healthz`; readiness `/readyz`.

Smoke test after deploy (real, by a human)
- [ ] Sign in as a normal user: cannot see admin pages.
- [ ] Create a story, run verification: ratio and references appear; the story is "verified", not "approved".
- [ ] Try to approve as that same normal user: refused.
- [ ] Sign in as reviewer or admin: approve; the approver name and time are shown.
- [ ] Make a video: each scene is approved by the server, export produces a playable MP4.
- [ ] Restart the service: books, stories and videos are still there.
- [ ] Check the browser console for Report-Only CSP violations, then consider enforcing.

Do not release if
- [ ] Any secret appears in the repo or build output.
- [ ] `/readyz` is not 200.
- [ ] Running more than one instance (not supported yet).
