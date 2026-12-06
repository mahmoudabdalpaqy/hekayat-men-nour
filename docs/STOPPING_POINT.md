# Stopping point

Where the work stands right now, what has been proven by running it, and what has not.

Branch: `dev/v6.3`. V6.1 is untouched.

## Architecture in force

Standalone, no server (owner decision, Telegram 60669155): the app runs fully on the device, free.
The React app is built with `VITE_STANDALONE=1` into `dist-standalone` and bundled into both shells.

| Target | Shell | Status |
| --- | --- | --- |
| Windows | Electron (`desktop/electron-main.cjs`, `npm run desktop`, `npm run pack:win`) | packaged Linux build proven; Windows portable exe not built yet |
| Android | Capacitor (`android/`), signed release APK built in GitHub Actions | green: run 6 built and signed the APK |
| Web | `npm run build` (unchanged V6.1 behaviour) | builds, tests green |

The `deploy/` files prepared earlier are kept for the later server decision. Nothing is deployed.

## Proven by running it

- `npm test`: 283/283 pass. `npx tsc --noEmit` clean. `npm run lint` clean.
- `npm run build:standalone` produces `dist-standalone` with `src/assets` copied in.
- `npx electron-builder --linux dir` produces `release/linux-unpacked`, and the packaged binary starts its own
  server on a free loopback port, indexes the three starter books, and opens on app home with no login
  (verified under `xvfb` with a screenshot).
- `npx cap sync android` copies `dist-standalone` into the Android project with no server URL.
- GitHub Actions run 6 (`android-apk`, commit `b9874ef`): `npm ci`, standalone web build, `cap sync`, Gradle
  `assembleRelease`, then `apksigner verify --print-certs`. Green in 2m12s, artifact `hekayat-apk`.
  The downloaded `app-release.apk` (8.6 MB) carries the certificate whose SHA-256 matches this project's
  release keystore, and it contains `assets/public/index.html` plus the four image assets.

## Fixed in this pass

- The Vite plugin that copies `src/assets` into the build hardcoded `dist`/`dist-demo`, so `dist-standalone` had
  no images: the home hero and every story cover were broken images in the packaged app. It now uses the
  resolved `build.outDir`. Verified in the repackaged app.

## Not proven yet

- Windows portable exe: not built. Cross-building it from Linux needs Wine; not attempted.
- Nothing has been run on the owner's phone or Windows PC. The APK has not been installed anywhere.

## Signing

Release keystore: RSA 4096, PKCS12, alias `hekayat`, valid 10000 days,
SHA-256 certificate fingerprint `BF:F5:5C:C8:31:AA:C2:D4:FF:5F:FA:5D:B8:07:D2:8B:37:EC:70:53:87:FA:74:7D:A9:3D:22:8E:5E:11:83:94`.
It lives in this repo's Actions secrets (`ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`) and in the
project's private keystore store, never in the repository. `android/app/build.gradle` reads it from the
environment only, so a build without the secrets stays unsigned.

Open: a GitHub secret cannot be read back, so the owner needs a durable copy of the keystore he controls.
Losing it means never being able to update the installed app.

## On-device port progress

- Step 1 (done, commit `e43a2df`): `BookIndexStorage`/`BookFileStorage` are async (`Promise` returns,
  `Uint8Array` bytes) and the fs adapters use `fs/promises`; every caller in `libraryStore.ts`, `app.ts`
  and `starterLibrary.ts` awaits. A test caught a real bug here: the reindex wrote the final index
  without awaiting.
- Step 2 (done): the pure part of the library engine moved to `server/libraryCore.ts` - Arabic
  normalisation, heading detection and boost, paragraph grouping, pdf.js line rebuilding, chunking,
  cosine similarity and the lexical score. It imports nothing (no `node:fs`, no `node:path`, no
  `Buffer`), so the same code can run in the browser/phone bundle. `libraryStore.ts` re-exports it, so
  every existing import keeps working. A guard test (`libraryCore.pure.test.ts`) fails if a Node import
  ever creeps back in.

- Step 3 (done): PDF/DOCX text extraction moved behind `server/documentExtract.ts`
  (`DocumentExtractor` with `pdfPages(bytes)` / `docxText(bytes)`, a `NodeDocumentExtractor` that keeps
  pdf.js and mammoth, and a test override like the storage seam). `indexUploadedBook` now takes
  `Uint8Array` instead of Node `Buffer`, and the txt path uses `TextDecoder`. The engine no longer
  imports a PDF or Word library itself, so a browser/phone adapter can supply the text.

- Step 4 (done): the resumable-embeddings checkpoint (`.partial`) moved behind the storage seam
  (`writePartial`/`readPartial`/`deletePartial` on `BookIndexStorage`, both adapters implement them,
  the fs adapter keeps the same `<bookId>.json.partial` file). `reindexTenantEmbeddings` no longer
  touches `node:fs`. The contract test caught a real gap: deleting a book left its progress behind.

- Step 5 (done): on-device adapters exist - `src/ondevice/indexedDbStorage.ts` implements both seams over
  IndexedDB (`IndexedDbBookIndexStorage`, `IndexedDbBookFileStorage`, same database, tenant-safe keys,
  progress included). Proven in a Node test with a real IndexedDB implementation (fake-indexeddb):
  the engine indexes, searches and embeds a book with `dataDir` pointed at a path that does not exist.
  Removing `ensureTenantDirectories` from `indexUploadedBook` is what made that possible: each adapter
  now creates what it needs. The same adapters also ran in real headless Chrome against Chrome's own
  IndexedDB (`node scripts/ondevice-storage-browser.mjs`, prints read/list/find/partial/bytes results);
  the bundled adapter is 5.3 KB and contains no `node:` reference at all.

- Step 6 (done): ranking moved to `server/librarySearch.ts` (`rankChunks`) - no Node, no I/O, books and an
  optional query embedder passed in. `hybridSearchLibrary` is now a thin wrapper that loads the books and
  passes `embedWithProvider`; the on-device search calls the same function with no embedder, so there is
  one ranking implementation, not two. `LOCAL_MODEL_ID` lives there and `localEmbeddings` re-exports it.

## Next steps, in order

1. Install the signed APK on the owner's phone and report what actually works there. (Done: it installs
   and the home screen renders; the library is empty until books are added.)
2. Capacitor: bundle the web build instead of pointing at a server URL, wire the IndexedDB adapters into
   the client, and check the engine end to end in a real Chrome/WebView (fake-indexeddb proves the logic,
   not the browser).
3. Re-measure local AI on the real device; keep it "detection and recommendation" until measured.

## 2026-12-05 12:24 — search over a slim index, and self-installing launchers

- **Bug found in the real Electron window:** uploading a PDF worked (book listed with 10 pages, per-book
  export buttons), but searching it showed a red "Cannot read properties of undefined (reading 'replace')".
  Root cause: `rankChunks` read `chunk.bookTitle` / `chunk.normalizedText`, and the shipped starter bundle
  drops both from every chunk on purpose (they live once per book). Any caller that passed the stored index
  straight in crashed. Fixed in `server/librarySearch.ts` by filling them from the book before scoring;
  new test in `starterBundle.test.ts` ranks a slim index and requires the same result as a full one.
  Gates: tsc clean, eslint clean, 300/300 tests, build:standalone ok.
- **Not yet re-proven in the window:** the same search after the fix. The harness
  (`scripts/electron-upload-check.mjs`) kept attaching to a stale Electron instance and then hung on the
  devtools socket; next run must start from a clean machine state (no leftover `electron` processes, fresh
  `--remote-debugging-port`) before the search, export-JSON and export-text buttons are called verified.
- **Self-install rule (from the user, via main):** nothing may require the user to install anything.
  Applied another agent's patch (commit on 05ca78b, 6 files): `start.sh` now provisions Node 24
  (checksum-checked against nodejs.org SHASUMS256), ffmpeg+ffprobe and the Noto Sans Arabic caption font
  into `runtime/`, and `desktop/start.ps1` keeps the app running when ffmpeg cannot be downloaded.
  README.md did not apply (my rewrite of the same section); merged by hand.
- **Open, by the same rule:** the packaged Windows portable exe still assumes ffmpeg is on PATH. It must
  provision ffmpeg into the user's app data on first run, or bundle a static build.
- **Also open:** the launchers download ffmpeg and the font without a checksum. Pin SHA-256 for both the way
  Node is pinned.

## 2026-12-05 12:57 — pinned downloads, and the desktop shell installs ffmpeg itself

- **Pinned downloads (user's rule, via main):** every launcher download now has a versioned URL and a pinned
  SHA-256, and a file that does not match is deleted instead of used. `start.sh` verifies and refuses (proven:
  a corrupted payload is refused and removed, a real payload passes, a platform with no pin is refused).
  `desktop/start.ps1` uses the same table; `scripts/check-provision-pins.mjs` fails when the tables drift and
  is wired into the suite (`server/__tests__/provisionPins.test.ts`). The font zip is pinned too and only
  Regular+Bold are extracted (not all 113 files).
- **Desktop shell provisions ffmpeg:** `desktop/electron-main.cjs` checks PATH first, then
  `<userData>/runtime/ffmpeg/bin`; if neither works it downloads the pinned ffmpeg+ffprobe, verifies the
  SHA-256, gunzips, checks the binary runs, and puts the folder on the server's PATH. Proven in a real
  Electron run with a broken ffmpeg stub on PATH: `[ffmpeg] installed into ...` then
  `[ffmpeg] on the server PATH: ...` and the window opened. With a dead download host it logs
  `install failed ... video export and audio-file checks stay off` and the app still opens.
- **Verified in the real window this run:** upload of the PDF fixture through the UI (book listed with 10
  pages), **export JSON and export TXT both downloaded** (`book-*.json` 2693 bytes with
  `"format":"hekayat-book-export-v1"`, `book-*.txt` 2283 bytes with `--- صفحة 1 ---`), no failed requests, no
  page errors. The red search box from the earlier run did not appear after the `rankChunks` fix.
- **Still not proven:** search results rendering in the UI. The engine returns 5 matches for «غزوة بدر» on the
  book uploaded through the UI (same `hybridSearchLibrary` the route calls), but the scripted click on
  «بحث دلالي» produced no result cards. Needs one more look before search is called verified end to end.
- Gates: tsc clean, eslint clean, **301/301 tests**, build:standalone ok.

## 2026-12-05 13:12 — scope: Windows only, Android dropped

Owner decision, relayed by main: «تطبيق حياة من نور يبقى على الكمبيوتر بس وسيبك من APK الوقت خالص».
So: no APK builds, no mobile build, no testing on his phone. The app ships as a Windows desktop app, and the
delivery point is a complete Windows build that installs and provisions itself on a clean machine.

- `.github/workflows/android-apk.yml` no longer runs on a push (manual dispatch only, kept for the record).
- `android/` stays in the tree but is out of scope; nothing in the Windows path depends on it.
- The signed APK work from earlier is history, not a deliverable. The keystore note stays only so the
  owner's copy is not lost.

Remaining work, in this order (19 items, was 20):
1. 7.1 unified AI layer (device capability, model manager, scheduler, failure log).
2. 7.2 model tiers + download/delete UI.
3. 7.3 optional Ollama connector.
4. 8.2 shared public library (licence, publisher, year).
5. 8.3 book discovery engine.
6. 9.2 chapter index + manual correction + in-book search + notes, bookmarks, last position.
7. 10 summaries engine (modes, six levels, summary record).
8. 11 knowledge encyclopedia.
9. 12 full story studio (event splitting, per-event sources, version history, five-state separation).
10. 13 video factory pipeline (12 stages, auto/interactive, resume, preview, WebCodecs) + voice recording, SFX.
11. 14 sharing and publishing workflow (7 states, requests, rejection, withdrawal, reports, copyright).
12. 15 academy (paths, lessons, quizzes, flashcards, progress).
13. 16 remaining admin gaps (reports count, contributions list).
14. 17.9 account deletion and export-all-my-data.
15. 18 UX and interface pass.
16. 20.4-20.7 tests for the features that do not exist yet.
17. 21 general migration runner (version, verification, log, resume, rollback).
18. 24 final acceptance criteria + 25 final report.
19. The Windows delivery: a complete build that installs itself on a clean machine (the delivery point).

## 2026-12-05 13:35 — extractive summary shipped to the UI (item 7 first stage)

Main relayed the user's decision (13:12): summaries are two-stage. Stage 1 is an extractive engine now (offline,
zero cost); stage 2 is an optional local Ollama improvement later with automatic fallback. Every sentence in a
summary must exist in the book with its page, so «ده منين؟» reaches the exact place.

Done and proven in real headless Chrome against the built app (demo server, starter library book):
- `server/extractiveSummary.ts`: sentence split, TF-IDF ranking, optional topic focus, fromPage/toPage,
  maxSentences/maxChars/maxSentenceChars, dedupe, reading order. Each line keeps verbatim text, chunkId,
  PDF page, printed page, section, char offsets. `looksLikeVerseOrNoise()` drops verse lines (two or more
  `% $ * |` markers), symbol-heavy OCR debris and fragments under four words; lines over 400 chars are skipped.
- `POST /api/library/book/:bookId/summarize` under `ZERO_COST_LOCKED` returns the extractive summary with
  `aiGenerated:false` and `usage 0` instead of 403. The model path stays for a future local model.
- `LibraryView`: the summary button is always visible; each line shows the PDF page and printed page and a
  «فتح الصفحة الأصلية» button that opens the reader on that page; the note says no model wrote the text.
- Browser evidence: 7 lines each with an open-page button; opening the first line's page landed the reader on
  «رقم صفحة الملف (PDF): 185 / 1597 · الصفحة المطبوعة: 278».
- Tests: 13 extractive tests, the route test, and the shelf guard updated (lock stays on, no external provider
  allowed, unknown book 404, bad id 400) instead of being deleted.

Commit `c20bfc7` on `dev/v6.3`, 23 commits above `97099e5`. Secret scan of the whole diff: clean.

Next: push `dev/v6.3` with the one-token routine (scheduled wake), then the search-in-the-UI check, then the
remaining program items and the self-installing Windows delivery build.

## 2026-12-05 13:37 — search in the UI: still no request, three input methods tried

Three separate runs against the built app in headless Chrome, each with the search box holding «غزوة بدر»:

1. React-compatible JS fill (`_valueTracker.setValue('')`, native value setter, `input` event) + JS click on
   «بحث دلالي» → no `POST /api/library/search`.
2. Real typing through CDP `Input.insertText` (React onChange fires) + real mouse click on the button box
   (x 116, y 924) → no request. The upload panel was open on that page, so the click may have landed on it.
3. Real typing + JS click on the button element itself (`clicked بحث دلالي`) → no request, and no error box.

So the harness can now put text in the box, and the click definitely reaches the button, yet `handleSearch`
still sends nothing. `handleSearch` (src/components/LibraryView.tsx:288) returns early on
`!searchQuery.trim() || !user`. Two candidates remain and are not yet distinguished: the input is not the
controlled one bound to `searchQuery`, or `useAuth().user` is null in this session (the header shows a local
account while `useAuth` may hold nothing).

Next step (one run, decisive): log `searchQuery` and `user` at the top of `handleSearch`, rebuild, read the
browser console through CDP, then fix the real cause (bind the box to `searchQuery` or use the same account
source the rest of the screen uses) and re-run the same three checks with results rendered as evidence.

## 2026-12-05 13:50 — the search "bug" was a wrong expectation, and a real gap behind it

Instrumented `handleSearch` (temporary `console.log` of the query and the user, read back through CDP) and ran
the built app in headless Chrome:

```
[search-debug] {"q":"غزوة بدر","hasUser":true,"uid":"demo-user"}
```

So the guard passes and the handler runs. There is no `POST /api/library/search` because in the standalone build
`authFetch` answers that endpoint on the device first (`src/lib/apiClient.ts` -> `localApiResponse`,
`src/ondevice/localApi.ts`, active only when `VITE_STANDALONE=1`). The missing request was expected behaviour,
not a defect: in a server build the same call goes to the server.

The real finding: with the starter library shipped (`dist-standalone/starter`, 6.1 MB, three OpenITI books), a
search for «غزوة بدر» returns zero results, even after waiting 30 s for the on-device index, and the screen says
nothing at all: no results, no "nothing found" note, no error. `localSearch`
(`src/ondevice/starterLibrary.ts:159`) is supposed to search the device's own books plus the starter books
(`STARTER_OWNER`), so either the starter index is not being built in this build or the ranking returns nothing
for that query.

Next run: (1) read the on-device index state in the browser (IndexedDB `listTenantIndexes` for `STARTER_OWNER`)
and find why the starter books are not searchable; (2) show an explicit "nothing found" line when a search ran
and returned no hits, so the user is never left with silence; (3) re-run the browser check and capture the
passage/book/volume/page for a hit as evidence.

## 2026-12-05 14:05 — search fixed and proven in the built app

Root cause found with two probes:
- `[local-search] {"q":"غزوة بدر","category":"الكل","hits":8}` — the on-device search returns 8 hits, so the
  engine and the starter index (1616 + 466 + 1144 chunks in IndexedDB) were fine all along.
- The whole results block in `LibraryView` was gated on `{searchSummary && ...}`, and the on-device answer
  returns `summary: ''`, so eight hits were thrown away and the screen stayed silent.

Fix: the block renders when there are hits, a summary, or an explicit "nothing found" state; the note says the
passages are the books' own text (no model); a search that finds nothing now says so
(`lib_no_results`); the results list and the panel carry `data-testid`s for the browser check.

Proven in the built app in headless Chrome (real typing, mouse-free submit, 40 s for the starter index):
8 result cards, «النصوص الأصلية المستخرجة (8)», first hit السيرة النبوية · الجزء · صفحة الملف (PDF): 704 ·
الصفحة المطبوعة: 151 · عنوان مطابق: «غزوة بدر الكبرى» · passage text · «فتح الصفحة الأصلية».

Gates: tsc clean, eslint clean, 314/314 tests, build:standalone ok.

## 2026-12-05 14:19 — the Windows build now succeeds on the free runner

Every previous `windows-exe` run failed at step 5 (`build:starter`) because the starter bundle was generated from
`data/`, which is not in the repo. Fix: the built bundle is committed under `desktop/starter-bundle` (6.1 MB,
three OpenITI books), `buildStarterBundle.mjs` copies it when `data/` is absent, and electron-builder packages it
(`build.files`). Proven by hiding `data/` locally and by the real run:

- run 47518351793 on `8307d9e`: all steps green (install, build:standalone, package portable Windows app, upload).
- artifact `hekayat-windows`, 231,214,633 bytes, not expired.

Commit `8307d9e` is on `dev/v6.3` on GitHub. Next: get the exe to a Windows machine and test a clean install
(the app must provision ffmpeg itself on first run, with log lines), then the delivery report to the owner.

## 2026-12-05 14:35 — summary levels 1-6 (item 10, stage 1 complete)

`SUMMARY_LEVELS` in `server/extractiveSummary.ts`: six levels, level 1 = 3 sentences / 450 chars, level 6 = 20
sentences / 3000 chars, level 3 the default, anything out of range falls back to 3. The route takes `level` and
returns it; the library header has a level selector that applies to the next summary; the panel says which level
produced it. The caps are the only difference between levels, so nothing is ever invented at any level.

Proven in the built app in headless Chrome (`scripts/library-summary-levels-browser.mjs`):
level 1 → 3 lines, level 6 → 18 lines, 18 open-page buttons, panel reads «المستوى 6 من 6 — كل سطر منقول من
الكتاب ومعه صفحته.» and the level 1 run read «المستوى 1 من 6».

Gates: tsc clean, eslint clean, 315/315 tests, build:standalone ok.

## 2026-12-05 14:42 — the optional local model pass (item 10, stage 2)

The extractive summary stays the floor. On top of it, `server/localSummary.ts` lets a model running on this
computer reorder the sentences. It is never asked to write: the prompt hands it numbered sentences copied from
the book and demands numbers back, `parseOrder` keeps only in-range, unique integers, and `applyOrder` can only
reorder or drop lines that already exist with their page. A model that answers with prose, numbers out of range,
or nothing at all yields `null` and the plain extractive order stands.

Off by default. It runs only with `LOCAL_AI_SUMMARY=1`, only against this machine (`ai/localAi.resolveOllamaUrl`
refuses a remote address), needs a model already installed in Ollama, and sends no key anywhere. Response gains
`method: 'extractive+local-order'` and `localModel: '<name>'` so the UI can say who reordered it. Cost stays 0.

Proven: `server/__tests__/localSummary.test.ts` (7 tests, real local HTTP server standing in for Ollama, records
that only `GET /api/tags` and `POST /api/generate` are called and that the prompt carries the numbered
sentences) and a route test in `summaryRoute.test.ts` (stand-in Ollama answering `3, 1`; the route returns
`extractive+local-order`, `small:1b`, `aiGenerated:false`, `tokensUsed:0`, and every line is still copied from
the book with its own page). Not yet seen in the built UI: the panel does not show the local-model name yet.

Gates: tsc clean, 322/322 tests.

## 2026-12-05 15:07 — reading place, notes, bookmarks and chapter index (item 9.2)

The pieces existed; this pass proved them in the built app and fixed the one that was missing. Proven in real
headless Chrome (`scripts/reader-tools-browser.mjs`, demo build on :3120):

- chapter index of السيرة النبوية: 179 chapters, first three «السيرة النبوية لابن هشام · ص 1»، «الحمد لله رب
  العالمين… · ص 2»، «ذكر نسب الأنصار · ص 23».
- picking «ذكر نسب الأنصار» moved the reader from file page 152 to file page 23 — the page the chapter says.
- a note typed in the reader and a bookmark on that page were still there after a full reload.
- «متابعة القراءة (ص 23)» appeared in the library and reopened the reader on page 23.

Defect found and fixed: the continue-reading button only existed for books in the uploaded-books table. The
starter books list (where the three OpenITI books live) had browse and summarize but no continue button, so a
saved reading place in السيرة النبوية was never offered. It now has one (`lib-continue-starter`). Also
`loadRdr` now re-runs when the signed-in user becomes available, not only when the book count changes.
Reader rows and the page indicator carry test ids (`lib-book-row`, `sp-page-indicator`) so this stays checkable.

Gates: tsc clean, eslint clean, 323/323 tests.

## 2026-12-05 15:30 — summary test cases from the mandate (item 20.5), and one real fix

`server/__tests__/summaryCases.test.ts` walks the owner's 20.5 list: whole book, one chapter, several chapters, a
page range, a range with nothing in it, incomplete text, an illustrated book with no extractable text, pages
without printed numbers, conflicting references on the same page, and absence of evidence. Nine cases, all pure
functions, no network and no cost.

The absence-of-evidence case found a real defect: a reader asking about something the book never mentions got a
summary anyway, ranked on function words like «إلى» that sit in almost every sentence. The engine now returns an
empty summary when no sentence in the book carries a topic word (`FOCUS_STOPWORDS` keeps those function words out
of the topic). Nothing is invented either way; this only stops unrelated lines from standing in for an answer.

Gates: tsc clean, eslint clean, 332/332 tests. Pushed with the rest: dev/v6.3.

## 2026-12-05 15:45 — the AI failure modes from the mandate (item 20.4)

`server/__tests__/aiFailureModes.test.ts` walks the owner's ten lines: no Gemini, no Groq, no internet, no local
model, a model download that fails, out of memory, quota exhausted, a provider that is not allowed, stopping a
job, and resuming after a failure. All ten pass against the real code paths, not mocks of them.

What the tests pin down: with no key the app says the zero-cost lock is on rather than telling anyone to add a
key; a 40 GB model is refused for an 8 GB machine before a single pull request is sent; an exhausted free quota
stops the provider until the next UTC day and says so; an unknown or locked provider is refused by name with no
silent switch to another one; a failed job frees its queue slot and the job that was waiting still runs.

Test hygiene fixed on the way: the cost policy persists daily counters and quota breakers to a file, and the new
tests were writing into the real data folder, which made two other test files fail when the suite ran together.
Each test now gets its own `ZERO_COST_STATE_DIR` and resets the policy before and after.

Gates: tsc clean, eslint clean, 342/342 tests.

## 2026-12-05 15:49 — video project flow (20.6) and schema versions (21)

**20.6 video tests** (`server/__tests__/videoProjectFlow.test.ts`): creating a project, editing its scenes,
changing the voice, an interrupted export, resuming it, a closed browser, restoring state, and checking the final
file. The export in the resume test is a real ffmpeg run whose output is then read back with ffprobe: 320×180,
duration about as long as the scene, video stream present. An aborted export leaves the project draft at the same
revision, so nothing has to be rebuilt. Losing `manifest.json` (a crash between writes) does not lose the project,
and a tampered newest version falls back to the last intact one and reports which revision it skipped.

**21 schema versions** (`server/schemaMigrations.ts`): numbered migrations, each with a description and the data
it touches; applied once, in order; recorded with a timestamp in `data/schema-state.json`. A gap in the numbering
is refused, a failing migration stops the run and is retried next start, and a data folder written by a newer build
is refused rather than downgraded. Wired into `server.ts` before the app starts serving. Proven by starting the
server for real: it logged `schema: applied 1 (now 1)` and wrote the state file.

Gates: tsc clean, eslint clean, 362/362 tests.

## 2026-12-05 16:20 — a book (or a chapter, or a summary) becomes a video, with no model (item 24, video)

The video path could export scenes but nothing built scenes from a book. Now it can, for free and without
inventing a word.

- `server/videoScenesFromSource.ts`: takes the extractive summary lines and turns each one into a scene. The
  narration and the subtitle ARE the book's sentence; the title is its first words with a leading page marker
  (`ص 245`) stripped; the citation is `ص <page> — <book title>`. Motifs come from a fixed list, and every visual
  prompt goes through `enforceVisualPromptPolicy`. Scenes are picked spread across the whole summary, the
  durations add up to the requested length, and `droppedLines` says how many lines were not filmed.
- `POST /api/library/book/:bookId/video-scenes` (owner or starter book only, same tenant rule as the summary):
  `fromPage`/`toPage` is the chapter, `topic` narrows it, `level` is the summary level. Returns
  `method: 'extractive-book'`, `aiGenerated: false`, `usage.tokensUsed: 0`, and 422 with a plain message when the
  range has nothing to film instead of an empty scene.
- Library UI: «حوّل الملخص إلى فيديو» under any summary saves a video project and opens it in the studio. The
  studio now opens a project by id (`initialProjectId`) without going through a story, and each scene card shows
  its source line (`vs-scene-citation`).
- `StudioScene` moved to `server/studioSceneTypes.ts` so the free path never imports a provider file; the
  orchestrator guard test (no `gemini.ts` import outside `server/ai/`) is unchanged and still passes.

Proven: 15 new tests (`videoScenesFromSource` 10, `videoScenesRoute` 5) and, in real headless Chrome on the demo
build (`scripts/library-video-from-book-browser.mjs`): summary of «السيرة النبوية» (7 lines) → button →
studio opened with 7 scenes, citations «ص 245 / 276 / 278 / 283 — السيرة النبوية», project saved and listed in
the video library after a full reload (`/tmp/video-from-book-2.png`, `-3.png`).

Seen but not fixed: the demo starter book's OCR text is poor in places, and since nothing is invented the
scenes inherit that wording verbatim. A cleaner text source is a data question, not a code one.

Gates: tsc clean, eslint clean, 377/377 tests, build:standalone ok.

## 2026-12-05 16:28 — the Windows build publishes its own public download link

The workflow built `hekayat-windows` as a private artifact only, so there was nothing to hand out. It now
attaches the exe to a release tag named after the version (`win-6.3.0`), with the SHA-256 in the notes and
`--prerelease` set, using the runner's own token (`contents: write`). Re-running the workflow replaces the asset
instead of piling up copies (`gh release upload --clobber`). Not yet exercised on the runner: the next push
triggers it, and the run log must show the release URL before this counts as done.

## 2026-12-05 16:30 — the whole video chain from a book, and a subtitle file (item 24, video)

Two gaps closed since 16:20.

- Book to MP4: `videoExportFromBook.test.ts` walks the chain end to end — book sentences → cited scenes
  (`scenesFromSummaryLines`) → `exportScenesToMp4` with burned captions → the file is read back with ffprobe
  (3 scenes, ~9s, 320x180, video stream present). Nothing in that path uses a model.
- Subtitles: `srtFromScenes` in `server/captions.ts` builds a standard `.srt` from the scenes' own words, split
  into readable cues and timed across each scene, one continuous timeline, no speech recognition and no cost.
  `POST /api/studio/srt` returns the file body and name (400 on empty input, 200 scenes max). The studio has a
  «تنزيل الترجمة (srt)» button (`vs-download-srt`).

Proven: 7 new tests (`videoExportFromBook` 1 with real ffmpeg/ffprobe, `srt` 6 = 4 pure + 2 route).
NOT yet seen: the srt button itself in a real browser (server side is proven by the route test).

Gates: tsc clean, eslint clean, 384/384 tests, build:standalone ok.

Proven in the browser (16:32): `scripts/studio-srt-browser.mjs` on the demo build — book summary (7 lines) →
video project → «تنزيل الترجمة (srt)» → the studio downloaded `subtitles.srt` with 27 cues, first cue
`00:00:00,250 --> 00:00:07,906` carrying the book's sentence (`/tmp/srt-button.png`). The file is named after the
project when there is no story.

## 2026-12-05 16:54 — the public Windows release exists, and one real defect in it

Pushed `dev/v6.3` to `59913c4` (5 commits: video from a book, srt, acceptance report, release step). The
windows-exe run #7 finished green in 7m34s and published release `win-6.3.0` with
`Hekayat-Men-Nour-6.3.0-portable.exe` and SHA-256 `c815c36c1d298888bf2cd83a1a6fb72fcccff3bb22c4d33837718caef1c5752e`.

Defect found on the live release: the tag `win-6.3.0` pointed at `ebbceba` (the V5.8 commit, the default branch
head) because `gh release create` without `--target` tags the default branch. The exe itself was built from
`59913c4`, but anyone opening the release's source would get the wrong tree. Fixed in the workflow: the step now
deletes and recreates the release with `--target "$GITHUB_SHA"` on every run, so the tag always matches the
built commit. The misleading release was deleted; the next run recreates it correctly. Not yet proven on the
runner - the next push's run log must show the new tag pointing at that commit.

## 2026-12-05 17:50 — the release tag defect is fixed and proven, and the public shelf works end to end

The tag defect from 16:54 was real and `--target` alone does not fix it. Run #8 (`ccfc6ea`) said `ccfc6ea` in the
release notes but the tag `win-6.3.0` still resolved to `ebbceba`: `gh release create --target` does not move an
existing tag, and `--cleanup-tag` on the previous release had not removed it. The step now creates (or force
updates) the tag ref through the API, reads it back, and fails the job when it is not `GITHUB_SHA`; the release is
then created with `--verify-tag`. Pushed as `3c75034`; run #9 (47536647767) is green and the tag now points at
`3c75034`, the commit that was actually built.

The public download was checked from outside the account, signed out: the asset URL answers 200, the bytes start
with `MZ`, the size is 231,198,711, and the SHA-256 of the downloaded file
(`35cd15ad5cad879e595914875b269c82c4082b08e0f9e333102cab519d692497`) is exactly the one printed in the release
notes. This is still a preview build of `dev/v6.3`, not the final delivery.

Public shelf, proven in real Chrome (`scripts/shelf-publish-browser.mjs`, PASS): a book is uploaded through the
library form, a share is created for it with author, source, licence `public-domain` and a read link, consent and
rights are ticked, a review is requested, the admin approves it with the copyright box ticked, the owner
publishes it, and the book then appears in the public shelf list with author, language, licence, source and the
read link only. The shelf search filters it, a nonsense query empties the list, and `/api/shelf` returns
metadata keys only - no book text, no file. Screenshots: `/downloads/shelf-1-review.png`,
`/downloads/shelf-2-admin.png`, `/downloads/shelf-3-published.png`.

Two things the demo run taught that a unit test would not: the shelf can only offer the owner's own books, so a
fresh account has an empty picker until a book is uploaded (the script now uploads one first), and the admin
review list keeps approved and published rows, so "the row left the list" is not a valid success signal - the
row's own state is.

## 2026-12-05 18:10 — the book discovery engine (mandate 8.3), server side

`server/bookDiscovery.ts` gives the mandate's `BookDiscoveryAdapter` shape with three free sources, no key and no
model: the bundled OpenITI catalogue (works with no network at all), Gutendex/Project Gutenberg (public domain,
real full-text links) and Open Library (catalogue metadata and borrow-only records). Search is by title, author,
subject and language.

The part that matters is rights. `classifyRights` maps the source's own licence and copyright flags to exactly
one of the four states the mandate names - downloadable, readable only, metadata only, needs purchase or
permission - and a download is only ever allowed when the licence permits it AND a full-text link exists. The
narrower right wins: the OpenITI licence says both "public domain" and "no commercial use", and the engine reads
that as readable only, not as a free download. An adapter that fails is reported in `adapters[]` with its error
instead of disappearing, so a partial answer never looks like a complete one.

`server/urlGuard.ts` is the SSRF boundary: https only, no credentials, no odd ports, a per-adapter host allowlist,
every DNS answer checked for loopback/link-local/private/CGNAT addresses (including IPv4-mapped IPv6), redirects
followed by hand so each hop is re-checked, and an oversized body refused rather than truncated.

Proven: 23 new tests (`bookDiscovery.test.ts`) - rights mapping, all three adapters against fixtures, adapter
failure reporting, de-duplication, and the guard against http, credentials, foreign hosts, private DNS answers,
private IP literals, a redirect to 127.0.0.1, an oversized body and a redirect loop. Gates: tsc clean, eslint
clean, 407/407 tests.

NOT done yet: the search UI inside the app and a browser proof of it.

## 2026-12-05 18:15 — discovery in the app, and what the live sources really answered

The search UI is in: `src/components/DiscoveryPanel.tsx` at the end of the library screen (`discovery-panel`,
`dsc-title`, `dsc-author`, `dsc-lang`, `dsc-search`, `dsc-adapters`, `dsc-item`, `dsc-rights[data-state]`,
`dsc-note`, `dsc-source-link`, `dsc-fulltext`, `dsc-msg`, `dsc-empty`). The full-text link only renders when the
server says the licence allows a download, so the UI cannot offer a link the rights model refused.

Proven in real Chrome (`scripts/discovery-browser.mjs`, PASS): an empty query says what is missing instead of
calling the server; "السيرة" returns 12 results from the bundled OpenITI catalogue and Open Library, every one
carrying a licence state, none of them offering a download; a second search (Quran, English) re-runs and returns
9 Open Library records. Screenshots: `/downloads/discovery-1.png`, `/downloads/discovery-2.png`.

Three defects only the live run found, all fixed:
- Gutendex answers 403 to this host, so the Gutenberg adapter reports "failed" rather than pretending. It is kept
  but not relied on.
- `language:(en)` makes the archive.org search return HTTP 502; the bare `language:en` form works.
- Open Library's language filter takes MARC codes, not ISO 639-1: `language=en` silently returns zero, `language=eng`
  returns thousands. A silent zero is the worst kind of wrong answer, so the adapter now maps the code.

Internet Archive was added as the source that really holds full texts (including Arabic scans); its rights come
from each item's own `licenseurl`, and an item with no mark stays metadata only. It answered on one search and
returned 502 on another in this run, which the adapters line reports as it happens.

Gates: tsc clean, eslint clean, 410/410 tests.

## 18:50 - Knowledge encyclopedia (mandate 11)

Built: `server/encyclopedia.ts` (entry kinds, fact/opinion/disputed claims, verification levels, `validateEntry`,
`applyReview`, file store, extractive draft from a book page), routes `GET /api/encyclopedia[/:id]` (verified only),
admin routes under `/api/admin/encyclopedia` (list, draft, create, edit, review, delete), and
`src/components/EncyclopediaPanel.tsx` (reader panel in the library, admin panel in content review).

Hard gates (all tested): every claim, date needs an openable source (URL, or book plus page); verified needs a named
human reviewer who is not the author; AI-origin content cannot be verified by its author or by "ai"; any edit drops an
entry back to draft; readers never see a non-verified entry.

Proven in real headless Chrome (`scripts/encyclopedia-browser.mjs`, PASS): a draft cut verbatim from page 153 of the
bundled Sira (asked for page 60, the nearest indexed chunk at or after it is 153, and the entry says so by
its source label), the author's own verify attempt refused with "لا يراجع الكاتب عنصره بنفسه" and state unchanged, reader
panel empty before verification. The second reviewer was written into the store file by the script (only one demo
account exists) and the reader then saw the entry with its source link. Review route with a real second account is
covered by unit tests only, not by a two-user browser run. Screenshots: `/downloads/enc-1-admin.png`, `enc-2-reader.png`.

Not done in this item: relations UI, date editor, manual claim editing in the UI (API accepts them; no form yet).
Gates: tsc clean, eslint clean, 422/422 tests.

## 19:10 - Academy (mandate 15)

Built: `server/academy.ts` (courses, lessons, MCQ and essay questions, `validateCourse`, `approveQuestion`,
`learnerView`, `gradeAttempt`, file store with per-user progress), routes `/api/academy/*` (courses, attempt, progress,
flashcards) and `/api/admin/academy/*` (list, create, approve question, delete), `src/components/AcademyPanel.tsx`
(learner panel in the library, admin panel in content review).

Rules (unit-tested, 7 tests): every lesson and question needs an openable source; a question reaches learners only
after a named human who is not its author approves it; "ai" cannot approve; learners never receive the answer key
(tested on the JSON, not only the page); MCQ graded on the server; essays are never auto-graded, the learner gets the
model answer and its source; flashcards are built only from verified encyclopedia entries, so they carry a source.

Proven in real headless Chrome (`scripts/academy-browser.mjs`, PASS): a course without a source is refused, a sourced
one is created, the author's own approval is refused ("لا يعتمد الكاتب سؤاله بنفسه") and the state stays draft, then
(second reviewer written into the store file, as with the encyclopedia, since there is one demo account) the learner sees
the lesson with its source and the question, answers, gets 1/1 from the server and the result appears under "نتائجك".
Screenshots: `/downloads/acd-1-admin.png`, `acd-2-learner.png`.

Honest limits: no AI question generation (nothing generates distractors without a model, and none is allowed under
ZERO_COST_LOCKED); the admin form creates one lesson and one MCQ per course (the API takes many); no essay entry form,
no course editing; flashcards have no spaced-repetition schedule; the "answer key in page" check in the browser script
is weak, the real check is the server-side unit test.
Gates: tsc clean, eslint clean, 429/429 tests.

## 19:16 - Admin gap: what waits for review, plus academy data in export/delete

`GET /api/admin/content-summary` (`server/contentSummary.ts`, unit-tested) and `AdminContentSummaryPanel` on the admin
dashboard: open reports on shares, shares waiting and published, encyclopedia drafts/verified, academy courses and
questions waiting for approval. Counts only, display only. Real Chrome (`scripts/admin-content-summary-browser.mjs`,
PASS): seeded one encyclopedia draft through the real API, the panel showed "مسودات 1 · موثّقة 0 من 1" and the same
numbers as the API. Screenshot `/downloads/acs-1.png`. Still not built: a separate "contributions" list (no such
concept in the app).

Privacy catch while doing this: the academy stores per-user quiz results, and the account export and delete routes did
not know about them. Export now includes `academy.attempts`, delete now removes them (`AcademyStore.removeUser`,
unit-tested). The audit line that said "no delete-account or export route found" was stale: both routes exist
(`GET /api/account/export`, `DELETE /api/account`, tested in `accountData.test.ts`). Not re-run in a browser here.
Gates: tsc clean, eslint clean, 431/431 tests.

## 19:25 - Firestore rules tests re-run

`npm run test:rules` with JDK 21 (`JAVA_HOME=/home/sandbox/jdk21`): 86 tests, 86 pass, 0 fail, 0 skipped, 18 suites, at
66872ff. The PERMISSION_DENIED lines in the log are the denials the tests expect. A first run failed to start with
"port taken" because a leftover emulator from an earlier killed run held 8181; killing it and re-running gave the result
above. This proves the rules file against the emulator only, not that the rules are deployed to Firebase.

## 19:56 - Clean-machine install test (CI), result

New job `clean-install-test` in `.github/workflows/windows-exe.yml` (commit be47077). On a fresh windows-latest VM with no
checkout and no npm, PATH cut to the Windows folders: it downloads the PUBLIC release asset anonymously, checks the
SHA-256 against the one in the release notes, runs the exe twice in its own smoke mode (window opens, screenshot
written, more than 5 sampled colours, a profile folder and a data folder created). Run 47549541374 for be47077: build
success, clean-install-test success, all steps green (screenshots artifact `clean-install-screenshots`).
What this is NOT: not Mahmoud's PC, not a human double-clicking, no SmartScreen/antivirus prompt, and ffmpeg download
from GitHub was allowed (the job does not prove video export). It proves: the exe runs with nothing else installed.
Run for 425d719 FAILED at "Publish the exe as a public release asset" (the build itself passed). Cause not read from logs
(they need auth); likely the newer push started a second run that recreated the same tag while it was publishing. The
be47077 run replaced it and succeeded. If a failure repeats on a single run, treat it as a real bug.
Release win-6.3.0: tag = be47077b667a9e0781afe576d90c6f522c54c53d, asset 231,218,510 bytes, sha256
023ef4d8cca14cf668a76dc4358df9f5cab65c28d1be17382a17c4989ebb54b8 (downloaded again by me and matched).

## 20:05 - Editor forms + spaced repetition (encyclopedia and academy)
Server: `applyCourseEdit` (update course, add/update/move/remove lesson, add/update/remove question, MCQ or essay), every
edit re-validated with the same source rules; editing a question sends it back to draft, clears the approval and makes
the editor its author, so the editor can never approve their own edit. Encyclopedia: PUT now records `editedBy`;
`applyReview` refuses verified/disputed from the last editor. Spaced repetition: `reviewCard` (boxes 1,2,4,8,16 days,
forgetting resets), `POST /api/academy/flashcards/:id/review`, flashcards list returns only DUE cards plus a scheduled
count, state per user in `academy-cards.json`, removed on account delete, included in account export.
UI: `src/components/ContentEditors.tsx` (EntryEditor, CourseEditor, QuestionForm), learner review buttons and essay prompts.
Proof: unit tests (academy 16, encyclopedia +1; full suite 440/440, tsc and lint clean) and `scripts/editors-browser.mjs`
in real headless Chrome: PASS 18 checks (incl. relation) (refusal without a source, save, edit back to draft, own-edit verify refused,
lesson add/move/remove, essay add, approved question edited -> draft and hidden from learners, card due -> remembered ->
scheduled, saved per user, in export). Demo has one account: the second reviewer is written into the store files;
the real two-person path is unit-tested only. Screenshots /downloads/ed-1..3.
Not built: dates have no per-date reviewer rule beyond the
entry's, no course reordering of questions, essays are self-marked (not graded).
Plain-Arabic status page for Mahmoud: `docs/حالة_التطبيق_ببساطة.md`.

## 20:22 - Release for a800538
Run 47552134111: build success, clean-install-test success. Tag win-6.3.0 = a800538a2bcf32195ddbba941c768a027ef388fe, asset
231,212,165 bytes, sha256 27e7816de785694aa705e24d7367b14f50e1cd1f5ec4af2395a7ff349f69bd85 (re-downloaded, matched the release notes).

## 20:30 - Migration safety (mandate 21)
`server/schemaMigrations.ts` extended: verifyBefore, destructive-needs-backup, hash-verified backup, verifyAfter, rollback to
exact old bytes, `migration-log.json`. Tests: schemaMigrations 13/13 (new: precheck stops all, destructive refused without
backup, backup holds old bytes, mid-way throw rolled back and retried, verifyAfter catches bad data, backup path outside
data folder refused). tsc clean. Real data not touched: the only shipped migration (v1) writes nothing.
Account-data browser script: several probes returned undefined, so delete is not re-proven in a browser (see audit).

## 20:46 - Release for feaf98e
Run 47554388717: build success, clean-install-test success. Tag win-6.3.0 = feaf98ee2b72fdfad6491a05a6a7b49b24f1d3d0, asset 231,214,270 bytes,
sha256 8a569f16aa8ff758756fcad0fd079d347c71572f8bc020abb56ef8634fadeb27 (re-downloaded, matched the release notes).

## 20:55 - Reader: in-book search and manual index
`server/bookFind.ts` (Arabic-aware, snippet is the book's own text), `GET /api/library/book/:id/find?q=`, per-user custom index
(`PUT /api/reader/sections`, `DELETE /api/reader/sections/:bookId`, sections route returns `custom`), UI in ReaderTools.
Real Chrome: scripts/reader-find-browser.mjs ALL PASS (search, jump, no-result message, add heading, save, reset).
Still missing: page-range selection for summaries; printed-vs-PDF page check.

## 21:13 - Release for e625704
Run 47556796513: build success, clean-install-test success. Asset 231,221,151 bytes, sha256 086fc8d6918fc9b428219628b333fb22c49890693e32431e18d8cf8e8a3ddc54 (re-downloaded, matched).

## 21:38 - Summary page range
From/to page inputs in the library header (LibraryView) feed fromPage/toPage to the existing summarize route. scripts/summary-range-browser.mjs ALL PASS in real Chrome.

## 22:03 - Release for 2c1f0cb
Run 47561404190: build success, clean-install-test success. Asset 231,221,554 bytes, sha256 4ab755bf5be42b94cf7396b443ad7ddcd1b4be64c30674bd1f45530ec4f2bef8 (re-downloaded, matched the release notes).

## 22:35 - c0813bc: clean-install-test failed once
Run 47565324353: build success; clean-install-test FAILED at step 2 (download + hash check) after 5 s, later steps skipped. The release now holds the matching asset (231,221,133 bytes, sha256 85e49005a170fcb8e61788135db4a20c6a01a2a5f974117eedecd123df55cd0b, my own re-download matched the notes), so the artefact is fine. Job logs need a login, so the cause was NOT read. Hypothesis only: the check started 3 s after the release was recreated and saw the old notes or asset. Change made (local, not yet pushed): the step now retries up to 5 times, 20 s apart, and still fails if the hash never matches. Whether the hypothesis is right is shown only if it fails again.

## 23:50 - ef01b8c pushed (dev/v6.3 verified by API), run 47573410115 pending
Since 54c0853: 480p export option (UI/type/dimensions/test; the real 480p MP4 export NOT run, the MP4 button is disabled in the locked demo), export of projects with no story (code only), and the 12-stage video pipeline: server state machine + routes (unit 7/7, HTTP proof across a server restart 15/15), a panel in the video library (real Chrome PASS), "open in studio" (real Chrome PASS). Not done: scene-text editing screen, voice choice screen, the studio does not yet show the stage list, export report from the studio is code-only. Suite 462/462, tsc and lint clean at ef01b8c. Next: watch the Actions run; then those screens.

## 00:15 Dec 6 — re-check after the decision message
- Design decision recorded explicitly (Mahmoud, Dec 6 00:04): pressing export in the studio = the owner approving the preview stage, and the studio then reports the export to the pipeline. Written in docs/MANDATE_GAP_AUDIT.md as a design decision, not implicit behaviour. Committed fe65fde, pushed, branch dev/v6.3 verified at fe65fde7253f75b1fc0caa52ae654e3d19d8bd29.
- Re-ran every proof that was claimed in Chrome/HTTP at this build (fe65fde = 0a8f6f9 + docs only), fresh demo server each time, all PASS: export-480p-browser.mjs (480p option present and selectable; MP4 button disabled in the locked demo, so no real export), video-pipeline-browser.mjs (auto + interactive create, approve, reload persistence, open in studio with 7/7 cited scenes at 480p), video-pipeline-edit-browser.mjs (scene text edit with citation kept, skip voice), video-pipeline-http.mjs a + restart + b (ALL PASS both halves).
- CI run 47574663699 (0a8f6f9): build = success; clean-install-test still in progress at 00:14.
- CI run 47574663699 (0a8f6f9) finished: build = success, clean-install-test = success. No workflow run has been created for fe65fde or 83eabe0 yet (the newest run listed is still 47574663699).
- Why no CI run appeared for the docs-only commits (fe65fde, 83eabe0): .github/workflows/windows-exe.yml has `paths-ignore: docs/**, **.md`, so a docs-only push is skipped by design. Do not go looking for a missing run; the last code run is 47574663699 on 0a8f6f9 (build + clean-install-test, both success).

## 22:12 Dec 6 — export unblocking, and the real blocker behind it
- Fixed: the MP4 export button was disabled whenever the AI lock was on. Export is local ffmpeg work, so that gate is gone; a first-export hint says the helper tool may be downloaded once.
- Found behind it: `/api/studio/approve-frame` refuses every frame with 422 in locked mode, because the depiction scan is a Gemini vision call. So no MP4 can be produced on a locked build until the owner decides between an owner attestation for renderer-only frames and allowing a paid vision provider.
- Tests: server/__tests__/videoExportErrors.test.ts 4/4 (missing ffmpeg -> FFMPEG_MISSING, killed encode -> EXPORT_TIMEOUT, unrelated error passed through untouched, preflight both ways). tsc clean.
- scripts/export-mp4-browser.mjs is committed as the failing proof of the 422; it is not green and must not be reported as one.

## 22:42 Dec 6 — core loop (item 2), what is and is not proven
- PROVEN in real Chrome: uploading a real Arabic PDF through the UI (33-page Arabic Wikipedia article PDF, real text layer, from ar.wikipedia.org - not the repo fixture) works; the library row appears with 33 pages / 111 chunks, so extraction and indexing ran.
- NOT PROVEN: opening the reader from that row, in-book search hits, and resuming the page after a reload. The script `scripts/core-loop-browser.mjs` is committed with a NOT GREEN header.
- OPEN QUESTION: after a page reload the library table rendered as empty in my session even though the book file and its index are on disk under the same demo user (`demo-user` is a fixed uid). Could be the script's navigation, could be a real "your book disappears after restart" bug - the next run must settle it before anything is claimed about the core loop.

## 22:50 Dec 6 — core loop green in Chrome
- The disappearing-library question is settled: it was a REAL defect, not the script. The library list came only from the Firestore mirror; it now merges `GET /api/library/books`, which reads the tenant's indexed books from disk.
- `scripts/core-loop-browser.mjs` PASS in real Chrome: real Arabic PDF upload (33 pages/111 chunks), reader modal opens with Arabic text, in-book search 4 hits for "العربية", jump to page 24, reload, "متابعة القراءة (ص 24)" resumes page 24.
- Still to do before pushing the batch: full test suite, then push (local commits b2807d2, 79efff6, 4536e59 + this one).
