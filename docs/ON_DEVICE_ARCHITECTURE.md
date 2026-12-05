# Standalone (no server) architecture plan, 2026-12-04

Decision (Mahmoud, Telegram 60669155): APK and Windows app run fully on the device, free. No Render/HF/tunnel. Server topic later (deploy/ files kept).
Status: PLAN ONLY. Nothing below is built or measured yet unless marked.

## Shape
One TypeScript core, two shells, same UI.
- Windows: Electron shell starting the existing Node server on 127.0.0.1 (random port, loopback only). Full Node, bundled ffmpeg, onnxruntime. Closest to what is already tested. (desktop/start.ps1 exists for the current script route.)
- Android: Capacitor WebView, NO Node. The server logic that matters moves behind the storage seams already built (BookIndexStorage, BookFileStorage): IndexedDB + Capacitor Filesystem, pdf.js in a Worker, keyword search always, embeddings via transformers.js (WASM) when the model is downloaded.
  Rejected for now: embedding Node on Android (nodejs-mobile). Older Node, no native onnxruntime/sharp/ffmpeg, large APK. Revisit only if a measurement says the client core cannot do a function.
- The capacitor.config.ts "thin client to a URL" scaffold is wrong for this decision. It will be changed to bundle the built web app (webDir), no server.url.
- Auth: single local profile on device. No login needed. Roles (admin) become a local owner role.

## Function by function
Works the same on device (local data): drafts and versions, reader state, notes, bookmarks, folders, personal library upload/delete/search (keyword), export/import of everything (file), account/data deletion (local wipe), starter books, admin-style dashboard (local only).

Weaker on device:
- Semantic search: needs a downloaded embedding model (tens of MB, one-time download, then offline). Phone: slower indexing of big books, smaller model. Until downloaded: keyword + rank only (as today).
- Large PDFs: parsed on the phone, slower, memory-bound on low-RAM phones. Page limits will be measured, not guessed.
- Text-to-speech: Android system TTS / Windows system voices. Free and offline if an Arabic voice is installed, but robotic. Better voices need the Gemini key.
- Speech-to-text (whisper): tiny model only, Arabic accuracy weak. Windows can run a bigger one slowly (i5-7500, no GPU).
- Video export: Windows keeps ffmpeg (full). Android: canvas + WebCodecs/MediaRecorder slideshow with audio, lower resolution, slower, must be measured on a real phone. No 12-stage pipeline claim until built.
- Story generation without a key: only template/extractive stories built from the user's own sources and verified passages. A small local LLM (<=1-3B) is possible on Windows (a few tokens/s on this CPU) and very slow on phones; Arabic quality and religious accuracy are NOT acceptable unverified. I will label it "draft helper", never as sourced content, and keep the approval gate.
- Summaries: stay extractive/cited only (generated summaries remain off, same reason as before).

Needs the free Gemini key (user's own key, typed on their device, stored on device only, never in APK/repo):
- Good-quality story writing, abstractive summaries, better TTS, better Arabic STT.
- Open conflict with the standing rule "Gemini stays locked until a server-side quota guard is proven". With no server the only guard is on-device (daily cap, 429 breaker, model allowlist, all already in costPolicy.ts but they would run in the app). Needs Mahmoud's explicit decision to allow a bring-your-own-key mode. Until then Gemini stays locked.

Cannot be free or cannot work without internet:
- Shared shelf, shared stories, reports, moderation between different users: no shared place exists without a server. On device these become local-only; sharing = export a file / share sheet. Option later: Firebase Spark (free, no card, rules already written, 86/86 at c7cb14f, deployment state unverified) as a serverless shared store. Not planned unless asked.
- Quran text/audio and reciters: currently fetched from api.quran.com and mp3quran.net at runtime. Text could be bundled if the licence is verified (not checked yet). Audio stays streaming (needs internet).
- Image search/import from Wikimedia Commons and any BookDiscovery source: need internet from the device (Android HTTP plugin avoids CORS). Free.
- Phone-to-PC sync: none without a server. Manual file export/import only.
- Distribution: APK from GitHub Actions artifact/Releases (free), sideload. No Play Store (fee).

## Starter library on the device (decision 2026-12-05, do not reopen without new measurements)

Decision: the starter books ship **inside the app as text only, without embeddings**.
Why: embeddings are model-bound (any model change invalidates them, so they would be recomputed on the
device anyway), they multiply the bundle size, and first-run indexing is a one-off with a progress bar.
Measured: the slim bundle is 6.29 MB raw / **1.45 MB gzipped** for 3 books and 3226 chunks, and indexing
it into Chrome's IndexedDB (rebuild `normalizedText` + write) takes **434 ms** on this machine - far under
the 2-minute line that would have reopened the embeddings question. A phone will be slower; that is
unmeasured and must be measured on the device.
`normalizedText` is deliberately not shipped: the device rebuilds it with `normalizeArabic` on first use,
and `server/__tests__/starterBundle.test.ts` proves the rebuilt text and the top-5 search results are
identical to the pre-strip index for every chunk in all three books.
Generated at build time (`npm run build:starter`, part of `build:standalone`), never committed.

## Measured so far (2026-12-05)

- The bundled standalone build (`dist-standalone`) renders the whole app shell with **no server at all**:
  served statically, the landing page and then the dashboard render in real headless Chrome, and the only
  requests that fail are `GET /api/auth/session` and `GET /api/library/starter` (both 404). Nothing else
  in the first screen needs a server. Reproduce: `node scripts/standalone-gap-browser.mjs`.
- After `src/ondevice/localApi.ts` answers those two endpoints on the device (local owner profile,
  no starter books bundled yet), the same run shows **zero failed requests and zero console errors**:
  the standalone build is a working shell with no server. Endpoints it does not handle still fail
  visibly instead of being faked.
- With the starter bundle in place the standalone build indexes all three books into IndexedDB on first
  login (verified: `indexes=3` in the device database) and lexical search answers from them with no
  server - the library screen returned passages from ابن هشام and الواقدي with page numbers
  (`node scripts/standalone-starter-browser.mjs`). Semantic ranking still needs a model; on device the
  search is lexical + heading/title boost.
- Local endpoints answered on the device so far: `GET /api/auth/session`, `GET /api/library/starter`,
  `POST /api/library/search`, `GET /api/library/book/:id/page/:n`, `GET /api/library/book/:id/sections`,
  `DELETE /api/library/book/:id` (starter books refused). The reader endpoints are covered by
  `server/__tests__/ondeviceReader.test.ts` against the real device modules; opening the reader from the
  UI in headless Chrome was not yet confirmed (the click registered, no dialog appeared).
- Not local yet: upload (needs the browser PDF/DOCX extractor), export, timeline, summarise, media.
- The storage seams are portable: IndexedDB adapters implement both of them, the engine indexes, searches
  and re-embeds a book with `dataDir` pointed at a path that does not exist, and the adapters pass the same
  behaviour checks in real Chrome (`node scripts/ondevice-storage-browser.mjs`).
- Not measured yet: any of this on the owner's phone; large-PDF limits; embedding speed on the phone;
  WebView behaviour of the IndexedDB adapters (Chrome proves the adapter, not the WebView).

## Order of work (each step proven in real headless Chrome; phone/PC parts marked unproven)
1. Switch Capacitor to a bundled web build; remove the URL requirement. Prove with `cap sync` and a Chrome run of the bundle.
2. Client-side adapters: IndexedDB BookIndexStorage + BookFileStorage; run the existing seam tests against them.
3. Local-only API layer in the client (drafts, reader state, library) replacing fetch to /api, with the existing UI untouched. Prove in Chrome at 360px.
4. pdf.js worker ingestion + keyword search on the client; measure on a large PDF.
5. Electron shell for Windows (loopback server). Cannot run Windows here: build via GitHub Actions, unproven until his PC.
6. Optional model downloads (embeddings first), measured.
7. Gradle/APK build in Actions; first device test is his phone.
