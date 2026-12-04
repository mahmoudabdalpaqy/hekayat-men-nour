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

## Next steps, in order

1. Install the signed APK on the owner's phone and report what actually works there.
2. Async storage seam: `BookIndexStorage`/`BookFileStorage` are synchronous and use Node `Buffer`; an
   IndexedDB adapter cannot implement them as they are. Port in small steps, full test suite after each.
3. Re-measure local AI on the real device; keep it "detection and recommendation" until measured.
