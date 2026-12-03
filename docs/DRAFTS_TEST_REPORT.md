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

## Two different versions (real browser, two separate Chrome profiles = two devices, same account)
Script: scripts/draft-conflict-browser.mjs (committed). Screenshots: /downloads/draft-conflict-screens.png. Findings first: the earlier warning text promised "restore the other copy from the history" but no such screen existed, and the 5-version ring would have pushed the other copy out after a few autosaves. Fixed: the other copy is pinned outside the ring, shown in full in the page, with "use this version" (swap: my current text is pinned in its place) and "delete the other copy" (asks for confirmation; the only way a copy is removed).
Results read from the page:
- Case 1 (B opened before A saved; A saves; B types different text): B's save returns 409. B is told: "وُجدت نسخة أخرى مختلفة ... ولم تُفقد", A's text is shown in full under it and sits in IndexedDB. B kept typing 12 more times (more than the ring of 5): A's text still pinned. B's text becomes the server head; A's text stays on the server as the previous version.
- B clicks "use this version": B's box now shows A's text and B's old text is pinned in the panel (swap, nothing lost). A reloads: sees A's text, no conflict (the server head is A's again after the swap).
- Case 2 (A edits offline, B saves to the server later, A reloads online): banner says the server copy won because it is newer; A's textarea shows B's text; A's offline text is shown in the panel.
- Case 3 (A saves to the server, B edits offline later, B reloads online): banner says this device's copy won; the server's different copy is pinned and shown.
- The banner now says which copy won and why (device only / server only / identical / server newer / device newer).
Not covered: a server-side history screen (the server keeps the last 5 versions but nothing in the UI shows them); the loser is told only when that device next loads or syncs, not live; two tabs open at once in one browser (not run); the panel also lists non-text fields such as the category.

## Checkbox/radio tap target
scripts/mobile-checkbox-tap.mjs: a real touch at the far edge of the label row (away from the box) toggles the box: 5/5 on video studio, 5/5 on infographic, 2/2 on quotas at 360 wide. The boxes themselves are 24px; the 44px tap target is the label row.

## Two tabs of one profile (real Chrome, scripts/draft-two-tabs-browser.mjs)
Before the fix: both tabs said "saved on device and server" while their texts differed. The last save overwrote the head; the other tab's text lived only in the 5-version ring, unpinned, with no notice. Defect found by this test.
After the fix (expectRev check inside the saveLocal transaction): the tab that saves second pins the other tab's different user edit and says so ("عُدّلت هذه المسودة في تبويب آخر..."). After 8 interleaved rounds the last text of both tabs is visible (textarea or pinned panel); a reload shows both.
Limit: the tab that is NOT saving is not told live (no BroadcastChannel); it learns on its next save or reload. Only user edits (origin local) are pinned, not sync writes.

## Clear-all-data restore through the UI (real Chrome, scripts/draft-clear-data-browser.mjs)
Typed a draft, waited for "saved on device and server", cleared the site's IndexedDB, local storage, cache and service workers (Storage.clearDataForOrigin; indexedDB.databases() was empty afterwards), reloaded, signed in (demo account). Result: the text came back exactly from the server (string equal: true).
Defect found in the same run: the banner said "النسختان ... متطابقتان" (both copies identical) although the device copy had just been wiped. Cause: the local variable was reassigned after the restore, so the wording looked at the restored copy. Fixed (uses what existed before); banner now says "من الخادم (لا توجد نسخة على هذا الجهاز)".
Not tested: a real browser's own "clear data" menu on a phone, and signing in with a real account after a clear (the demo account is used).

## Library upload form (real Chrome, scripts/library-draft-browser.mjs)
Title, author, category, publisher, edition, year, volumes and language are now saved as a draft ("library-upload"). Typed title and author, waited for "saved on device and server", reloaded: the form reopened by itself with both values and the restore banner. The FILE is never saved; the user picks it again. Known quirk: after a successful upload the old metadata draft stays on the server (nothing deletes drafts, see DRAFTS_POLICY.md) and reappears next visit; the user overwrites it.
