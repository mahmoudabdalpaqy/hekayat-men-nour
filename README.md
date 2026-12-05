See README_AR.md (Arabic run instructions) and NOTICE.md (licenses).


# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/a801f5ff-554b-45b0-add7-6926a30738c4

## Run Locally

**Prerequisites:**  Node.js


1. Install dependencies:
   `npm install`
2. Set the `GEMINI_API_KEY` in [.env.local](.env.local) to your Gemini API key
3. Run the app:
   `npm run dev`

## Demo mode (V5.2, local only)
Try the whole UI without Google or Firebase: `npm ci && npm run demo`, then open http://127.0.0.1:3100 and press the sign-in button. A fake admin user is used, data lives in your browser (localStorage), the server listens on 127.0.0.1 only, and `DEMO_MODE=1` is refused when `NODE_ENV=production`. The normal build never contains the demo code paths (they are swapped in only by `vite build --mode demo`). Not available in demo: Gemini features without `GEMINI_API_KEY`, server-side story verification/approval (needs trusted Firestore), Firestore rules.

## Desktop app (the primary environment)

The Windows app is the main way to run this: it starts the full local server on 127.0.0.1 and gives every
feature (PDF/DOCX/OCR indexing, search, reader, export, video). No account and no network are needed.

- Dev window on this machine: `npm run build:standalone && npx electron .` (on a headless Linux box:
  `xvfb-run -a npx electron . --no-sandbox`).
- Windows portable exe: built by the `windows-exe` GitHub Actions workflow on a `windows-latest` runner
  and uploaded as the `hekayat-windows` artifact. It is not built locally (cross-building needs Wine).
- A real-window check of the app (login, library, search, reader, screenshot) is scripted:
  `node scripts/electron-reader-check.mjs`.

## Android app (standalone, no server)

The APK bundles the web build and keeps the library on the device (IndexedDB), so it works offline:
`npm run build:standalone && npx cap sync android`, then build with Gradle (CI does this in the
`android-apk` workflow and signs it with the release key). The three starter books ship inside the app as
text and are indexed on first launch; search on the phone is lexical (no model), while the desktop app
also does semantic search. Details and what is still unmeasured: `docs/ON_DEVICE_ARCHITECTURE.md`.

## Tests

- `npm test` - full suite (currently 299 tests) on the server/engine code.
- `npm run check` - TypeScript + ESLint, both must be clean.
- `npm run build:standalone` - the no-server web build the APK and the desktop shell both use.

## One-click start (no install, no admin)

Nothing has to be installed first: not Node, not ffmpeg, no admin rights, no system-wide changes. The launchers download portable copies into `runtime/` inside the app folder (Node 24 checksum-checked, ffmpeg + ffprobe, and the Noto Sans Arabic caption font) and install the app libraries. If ffmpeg cannot be downloaded the app still runs and only video export stays off.

- Windows: `Start-Demo.bat` and `Start-Hekayat.bat`.
- Linux and macOS: `bash start.sh` (uses a Node 24 already on PATH if there is one, otherwise downloads one).

- `Start-Demo.bat`: quick try with a fake login, no keys. Opens in an app window on 127.0.0.1 only.
- `Start-Hekayat.bat`: full app. Asks once for your Gemini API key (and optionally a Firebase service-account .json) and saves them in `.env` on your PC only.

First run needs internet and takes a few minutes: it downloads portable Node 24 (checksum-checked), ffmpeg and the Arabic caption font, installs the libraries, and builds the UI if `dist/` is missing (a fresh git clone). Steps in Arabic: `docs/RUN_ON_PC_AR.md`.
Status: the provisioning and start flow is tested on Linux (`start.sh`). The `.bat`/`.ps1` launchers have not been run on Windows yet.
