# Mandate gap audit (2026-12-03, by me, from the code in dev/v6.3)

Method: I read the mandate sections 7 to 24 and searched the repo for each feature (file names, route list, grep). "Not found" means I found no code for it. "Exists" means code is present; it does NOT mean I tested it unless a doc says so. This is a first audit, not a proof.

## Not built (no code found)
- 7.1 AIOrchestrator: no central AI layer. App code calls gemini.ts, groq.ts, localEmbeddings.ts directly. costPolicy.ts gates external calls, but there is no device-capability detection, model manager, scheduler or failure-reason log.
- 7.2/7.3 model tiers, model download UI (name, size, delete), Ollama connector: none.
- 8.1 personal library: no folders, notes, bookmarks, reading history, or book/metadata export. Upload, search and delete exist.
- 8.2 public library (shared, separate from private, with licence/publisher/year fields): none. Only the 3 read-only starter books.
- 8.2 public shelf: built (metadata and link only, see STOPPING_POINT.md). 8.3 BookDiscoveryAdapter: NOT built; design and rules only in docs/BOOK_DISCOVERY_DESIGN.md (no source terms verified). /api/commons/search is for images, not books.
- 9 reader (corrected 20:55; the older line saying none existed was stale, found with `grep -rn ReaderTools src` and reading server/app.ts): built and browser-proven in real Chrome: last position, bookmarks, notes with quote, chapter index panel (scripts/reader-tools-browser.mjs, reader-library-browser.mjs, reader-index-browser.mjs), in-book search with page + snippet (scripts/reader-find-browser.mjs, 7 checks PASS), manual chapter-index correction per user with reset (same script). Tests: reader.test.ts 9, bookFind.test.ts 5. Page-range for summaries: from/to page inputs added 21:37 (`scripts/summary-range-browser.mjs` ALL PASS: unranged summary cites pages 152..1352, range 2-2 returns one line citing page 2). Printed vs PDF page: each summary line shows both ("PDF page" and "printed page" when the book has one), seen in LibraryView.tsx; not separately browser-checked with a book that has differing printed numbers. STILL MISSING: nothing else known for 9.
- 10 summaries: generated summaries are deliberately off (measured no-ship). Not built: per-chapter/pages/book/topic modes, six summary levels, the summary record (book id, pages used, method, model, completeness, verification status). Search with cited passages is the only grounded feature.
- 11 encyclopedia: server core, gates, admin and reader panels, browser-proven (no relations/dates/claims editor form yet).
- 12 story studio: drafts and approval exist. No event splitting, per-event sources, version history UI beyond the drafts panel, or the five-state content separation.
- 13 video: exists as a story-based exporter. Not built: sources from book/chapter/pages/summary, 12-stage pipeline, auto vs interactive mode, resume-after-close of an export project, low-quality preview, WebCodecs. Audio: upload and TTS routes exist; recording the user's voice, sound effects and speed/volume controls not found.
- 14 sharing/publishing: story approval exists (server-side, tested). Not built: the 7 states (Private, Draft, Pending Review, Approved, Published, Rejected, Withdrawn) as a workflow, publication request, rejection reasons, correction request, withdrawal, content reporting, copyright review.
- 15 academy: courses, sourced lessons, MCQ quizzes graded on the server, review gate, flashcards from verified encyclopedia entries, saved progress; browser-proven. No AI question generation, no essay form, no spaced repetition.
- 16 admin: VERIFIED 2026-12-04 against the mandate lists, and the missing services/zero-cost display was built (commit with AdminServicesPanel + GET /api/admin/services):
  - Users: account count, status, active/suspended, role management: dashboard + customers view. Reports (البلاغات): on shared items via AdminSharingPanel in the content view. Open-report count is now on the dashboard (content-summary panel).
  - Services: NOW SHOWN on the dashboard (AdminServicesPanel, scripts/admin-services-browser.mjs, real Chrome at 360 and 412): server up/uptime/memory, data dir writable + free space, registry mode (local JSON, Firestore mirror on/off), AI lock state, export state (locked + ffmpeg present), indexing (starter books ready 3/3). Proven against the live API in the same run.
  - Cost and quotas: ZERO_COST_LOCKED state, allowed external providers (none), per-provider table with execution (local/external), allowedNow, refusal reason code (blockedBy, e.g. ZERO_COST_LOCKED), calls today and refused today: NOW SHOWN (8 providers). Per-tenant consumed/remaining quotas: quotas view + near-limit table on the dashboard. No monetary numbers anywhere (counts only), as the mandate requires.
  - Content: books, stories, published posts, reviews (moderation), reports on shares: content view. "المساهمات" (contributions): no separate concept exists in the app; nearest is user-submitted stories, which the moderation list shows with originType. Not built as a separate list.
  - The panel is display-only; it cannot change the lock or any setting.
- 17 account deletion and personal data export: routes exist (GET /api/account/export, DELETE /api/account with typed confirmation, admin not deletable) and are unit-tested; academy results are now part of both. Not re-proven in a browser in this stretch.
- 20.4-20.7: tests for missing model, failed model download, out-of-memory, summaries, video interruption/resume do not exist because those features do not.
- 21 migration framework: STALE LINE, corrected 2026-12-05 20:30 (checked with `grep -rn runMigrations`, `server/schemaMigrations.ts`, wired in server.ts). Numbered migrations, once-only, ordered, downgrade refused, failed step retried next start were already there (commit f4208a8). Added 20:30: verifyBefore (whole run refused before anything is touched), destructive steps refused without backupPaths, hash-verified backup under data/backups/, verifyAfter, automatic rollback to the exact old bytes (also removes files the step created), `migration-log.json` result log. 13 unit tests incl. kill-midway rollback and retry. Only migration shipped today (v1) changes no bytes, so none of this has touched real user data.

## Exists, and I have proven working this program
Storage atomicity and upload kill-safety, drafts (server, client, UI, conflicts, two tabs, idle tab, history), clear-all-data restore, quotas and rate limits, single-instance lock, Gemini zero-cost lock, cited-passage search with headings, embeddings with resume, starter library with licence, media secret.

## Exists but not re-verified by me
Firestore rules (86/86 at c7cb14f; I re-ran test:rules earlier but not after the latest commits), admin views, story verification flow, Quran view, PWA shell and offline page, video exporter, TTS, whisper, commons image import, image depiction policy.

## Cannot be verified by me at all
Windows run, real Android phone, real Gemini, HTTPS hosting, Firebase console state (rules deployed or not).

## Rough
Ranks 2-3 of search are noisy; Waqidi/Khayyat rank-1 weaker than Ibn Hisham; section label is the nearest preceding heading only; conflict panel shows English field names; server-side older draft versions have no read API; PDF headings only tested on synthetic fixtures; Arabic OCR only on clean synthetic text.

## Size, honestly
Built and proven: sections 3, 4, 5, 6, parts of 7.4, 8.1 (basic), 12 (drafts), 17 (rules, isolation), 19 (shell), parts of 20. Not built: 7.1-7.3, 8.2, 8.3, 9 (most), 10 (summaries), 11, 13 (pipeline), 14 (workflow), 15, 17.9, 21 (general). That is most of the product vision, not a finishing touch.

## Corrections to this audit (so a stale line is not repeated)
- 2026-12-05: the line "17 account deletion and personal data export policy: no delete-account or export-all-my-data route found" was wrong. `GET /api/account/export` and `DELETE /api/account` exist (typed confirmation, admin not deletable) and are covered by `server/__tests__/accountData.test.ts`. The audit had not looked at routes added after it was written. Rule from now on: every "none / not found" line gets the date it was checked and the command used (grep of routes, test list), and is re-checked before it is copied into a report.
- 2026-12-05: Firestore rules: 86/86 on the emulator at 66872ff. That is the rules file only; nothing has been deployed to Firebase from this program and nothing may be without Mahmoud's approval.

## 2026-12-05 19:56 - Gaps, decided: open items are DEFERRED explicitly (not claimed done)
Checked against code at be47077. Each is deferred, with the reason; none is hidden.
- Story studio: event splitting, per-event sources, versioning UI. DEFERRED. Large UI work; needs Mahmoud's design choice.
- Mandate 7.1-7.3, 8.2, 9, 10 summaries, 13, 14. DEFERRED. Depend on the local summarisation model, which is not
  shipped (no model download is pinned/hashed yet).
- 21 general migration framework. DEFERRED. Only the specific migrations that exist are tested; no destructive migration.
- 20.4-20.7 tests for missing/failed model, out-of-memory, summaries, video resume. DEFERRED with their features.
- Encyclopedia/academy editor forms: CLOSED 2026-12-05 20:05 (entry editor, course/lesson/question editor with essay, spaced repetition; browser PASS 18 checks). Relations editor added too.
- AI question generation. DEFERRED; Gemini stays locked, no paid/external service.
- Contributions list in admin. DEFERRED; no such concept in the app.
- Real Firebase rules deployment: NOT done, needs Mahmoud's approval. Emulator only.

- 2026-12-05 20:30: `scripts/account-data-browser.mjs` was re-run against the current build. Export click and message worked, but the probes for the delete-phrase field printed `undefined`. Cause read from `src/components/AccountDataPanel.tsx`: the demo user is an admin, and for admins the panel shows "حساب المدير لا يُحذف من هنا" instead of the delete form (the intended rule), so the script cannot reach delete with the demo account. The browser proof of delete is therefore NOT established; a non-admin demo account would be needed. Unit tests (`accountData.test.ts`) still cover both routes. Open: fix that script, then re-run.
- 2026-12-05 21:24: delete re-run in real Chrome with the demo server started with `DEMO_NOT_ADMIN=1` (flag already existed in `server/demoMode.ts`; no second account needed). `node scripts/account-data-browser.mjs`: panel present, delete disabled before the phrase, disabled with a wrong-case phrase, enabled with exact "DELETE MY ACCOUNT", click gave the server's "your data was deleted" message. NOT checked by the script: that the draft is really gone afterwards (that is covered by `accountData.test.ts` only). This supersedes the 20:30 "not established" line for the form flow only.

## Stale "not built" lines found on re-check, 2026-12-05 22:05
Method: `grep` of routes in server/app.ts and components in src/, `ls server scripts`. This is a code-existence check plus the browser scripts named; it is NOT a fresh test of each feature, and each line below says only what the grep showed.
- 8.1 personal library: the line "no folders, notes, bookmarks, reading history, export" is stale. Folders, reading place, per-book export (LibraryView.tsx, /api/reader/*, /api/library/book/:id/export) and notes/bookmarks (ReaderTools) exist; browser scripts reader-library-browser.mjs, reader-tools-browser.mjs. Metadata export of the whole library: not checked.
- 10 summaries: the line is stale in part. Extractive summaries (server/extractiveSummary.ts), six levels, topic and page-range filters (fromPage/toPage, topic) exist behind /api/library/book/:id/summarize; browser scripts library-summary-levels-browser.mjs and summary-range-browser.mjs. Generated (model-written) summaries stay off. The summary record with model/completeness/verification status: not found in extractiveSummary.ts by grep (it returns method, pagesUsed, truncated, considered only). Per-chapter mode: not checked.
- 11 encyclopedia editor form: built 19:56-20:20 (ContentEditors.tsx), see STOPPING_POINT.
- 13 video from a book/chapter/pages: `POST /api/library/book/:bookId/video-scenes` and server/videoScenesFromSource.ts exist, script library-video-from-book-browser.mjs. The 12-stage pipeline, resume-after-close, low-quality preview and WebCodecs: not checked, assume still missing.
- 14 sharing: server/sharingStore.ts, /api/shared/stories/*, /api/admin/sharing/* (decision, takedown, report) exist; script sharing-browser.mjs. The full 7-state workflow was not compared state by state here.
- 15 academy: spaced repetition is built (Leitner boxes, 20:20); essay form and AI question generation are still not built (AI questions need Mahmoud's go-ahead).
- 14 sharing (re-checked 22:15 by reading server/sharingStore.ts): the "7 states not built" part is stale. Records move draft, pending_review, approved, published, rejected, withdrawn (private = no share record yet). Owner consent and rights confirmation required, reviewer decision with approve / reject / request_correction, reasons required for reject and correction, copyright-check required to approve, owner publish after approval, owner withdraw, reviewer takedown, reports, full history per record. `npx tsx --test server/__tests__/sharing.test.ts`: 6/6 pass; browser script sharing-browser.mjs exists (not re-run in this check). Not found: a separate private-library-isolation test written for the public library (not checked).
- 13 video, resume after closing the browser (re-checked 22:15): VideoStudioView keeps settings and scene TEXT in a server-backed draft (useDraft id `video-studio-<mode>`) and saved projects exist (projectId). Generated audio and backdrop images are deliberately NOT in the draft (re-creatable). I have not browser-proven the video-studio draft restore specifically; the general draft system is proven (drafts section above). Low-quality preview: not checked. 12-stage pipeline as named stages: not built as such.
