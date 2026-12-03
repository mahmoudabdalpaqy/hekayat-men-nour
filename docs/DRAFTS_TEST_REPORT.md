# Drafts: test report (2026-12-03)

Status: results below are what was run. This is not an approval; Mahmoud decides that.
Policy: docs/DRAFTS_POLICY.md. Commits: e1105e6 (server), 94e819a (client), c204a1e (UI), the fix commit after it (see git log: "Fix draft server sync").

## His five mandatory tests
| # | Test | Where | Result |
|---|------|-------|--------|
| 1 | Local save works while the server save fails; status must not claim the server | draftClient.test.ts #1 | pass |
| 2 | Connection drops during a save (before the server got it, and after it stored it), returns, draft syncs | #2 (offline then online), #3 (drop before/after store) | pass |
| 3 | Two conflicting versions, both recoverable, neither lost | #4 (two browsers) | pass |
| 4 | All browser data cleared, restored from the server | #5, and draftEndToEnd.test.ts through the real client path | pass |
| 5 | Abrupt stop at writing / verifying / moving the head / pruning | server: SIGKILL child process at 7 stages (draftStore.test.ts); client: stop at start, version written, head moved, prune (#6) | pass |

Also: concurrent saves (server: separate writer process; client: ten at once), corrupted newest copy skipped and reported, two syncs at once (found in a real browser), status wording (#9).

## What the unit tests missed (found by driving a real page)
1. Server sync never worked in the first UI build: the client put `uid:id` in the URL and the server answered 400. Fixed by sending the id alone (src/lib/draftHttpApi.ts). Regression test: server/__tests__/draftEndToEnd.test.ts uses the same draftKey/makeHttpDraftApi code as the hook, the real Express app and the real DraftStore, for every draft id the three screens use (read from their source). Verified to FAIL on the old URL scheme and pass on the fix.
2. The online event and the autosave timer synced at once; the second saw the first one's own write as a conflict. Fixed: one sync per draft at a time, and identical text on both sides is not a conflict. Test #10.
3. `navigator.onLine` undefined outside a browser was read as offline. Fixed.

## Real browser run (headless Chrome 157 over the DevTools protocol, demo mode, 500px wide)
Typed in the story generator. Status text read from the page:
1. after typing: "تم الحفظ على الجهاز وعلى الخادم" with the time
2. network switched off, more typing: "محفوظ على هذا الجهاز فقط ... لا يوجد اتصال، لم يُحفظ على الخادم بعد وسيُرسل عند عودة الاتصال" (amber box)
3. network back: server-saved again
4. page reloaded: restore banner "استعدنا مسودتك المحفوظة ... (من الخادم)" and the text is back
Screenshots inspected: /downloads/draft-status-states.png. The driving script was ad hoc and is not committed; scripts/mobile-measure.mjs (committed) covers M15/M16 only.

## Totals
Full suite 207/207 (ffmpeg 4.4.2), typecheck clean, lint clean, `npm run test:rules` 86/86 (JDK 21).
With the sandbox's ffmpeg 8.1 three video tests fail (png output pattern). That is an ffmpeg version dependency of the video tests, not a drafts issue.

## Not tested / limits
- Real phone, real Windows, real browser kill or machine restart: not run. Browser kill is only simulated (aborting the IndexedDB transaction in tests; SIGKILL on the server side).
- Library upload form is not wired to drafts.
- Video studio draft holds settings and scene TEXT only; generated audio and backdrop images are not in the draft.
- The three screens save a draft only when the content is not empty/pristine. A draft is never deleted automatically.
- IndexedDB can be evicted by the browser; `navigator.storage.persist()` is requested but the browser may refuse.
- Server copy is one disk, single instance. No multi-server safety is claimed.
