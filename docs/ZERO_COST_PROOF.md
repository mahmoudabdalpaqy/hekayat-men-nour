# Gemini zero-cost proof (V6.3)

Test: server/__tests__/zeroCostProof.test.ts, against a fake local Gemini HTTP server (6/6 pass). Full suite 219/219, lint clean.

## Proven in code
1. ZERO_COST_LOCKED: 0 requests reach the fake server.
2. A model not in ZERO_COST_GEMINI_MODELS: 0 requests.
3. Daily cap counts real requests (retries included) and persists across restart (cost-state.json, atomic).
4. A 429 is the last request: breaker trips, no fallback model, no Groq, until next UTC midnight.
5. UTC day change lifts the stop.
6. GEMINI_TEST_BASE_URL is honoured only for loopback hosts.

## Not done
- Per-user daily cap (platform-wide only; no uid is passed to Gemini calls).
- Real termsVerifiedAt dates (null on purpose).
- Per-user consent.
- Local fallbacks.

## Cannot be proven by code
That his Google project has no billing account linked. Only his Google console shows it. I did not touch his accounts. Unlocking needs his own attestation, which is his statement, not my proof. ZERO_COST_ALLOW_EXTERNAL is not set anywhere in the repo.
