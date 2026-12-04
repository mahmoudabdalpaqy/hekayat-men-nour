# Stopping point

Where the work stands right now, what has been proven by running it, and what has not.

Branch: `dev/v6.3`. V6.1 is untouched.

## Architecture in force

Standalone, no server (owner decision, Telegram 60669155): the app runs fully on the device, free.
The React app is built with `VITE_STANDALONE=1` into `dist-standalone` and bundled into both shells.

| Target | Shell | Status |
| --- | --- | --- |
| Windows | Electron (`desktop/electron-main.cjs`, `npm run desktop`, `npm run pack:win`) | packaged Linux build proven; Windows portable exe not built yet |
| Android | Capacitor (`android/`), APK built in GitHub Actions | workflow in place, build not green yet |
| Web | `npm run build` (unchanged V6.1 behaviour) | builds, tests green |

The `deploy/` files prepared earlier are kept for the later server decision. Nothing is deployed.

## Proven by running it

- `npm test`: 283/283 pass. `npx tsc --noEmit` clean. `npm run lint` clean.
- `npm run build:standalone` produces `dist-standalone` with `src/assets` copied in.
- `npx electron-builder --linux dir` produces `release/linux-unpacked`, and the packaged binary starts its own
  server on a free loopback port, indexes the three starter books, and opens on app home with no login
  (verified under `xvfb` with a screenshot).
- `npx cap sync android` copies `dist-standalone` into the Android project with no server URL.

## Fixed in this pass

- The Vite plugin that copies `src/assets` into the build hardcoded `dist`/`dist-demo`, so `dist-standalone` had
  no images: the home hero and every story cover were broken images in the packaged app. It now uses the
  resolved `build.outDir`. Verified in the repackaged app.

## Not proven yet

- APK: not built yet. The CI workflow (`android-apk`) builds it on every push to `dev/v6.3`; it is being made
  green step by step (Java 21 for Capacitor 9, runner SDK instead of `setup-android`).
- Windows portable exe: not built. Cross-building it from Linux needs Wine; not attempted.
- Nothing has been run on the owner's phone or Windows PC.

## Signing

A release keystore exists locally (RSA 4096, PKCS12, alias `hekayat`, valid 10000 days). It is not in the repo
and never will be. Planned: keystore + password as Actions secrets, `assembleRelease` in CI.
A GitHub secret cannot be read back, so the keystore also needs a durable copy the owner controls.

## Next steps, in order

1. Get the APK build green in Actions and confirm the artifact downloads and installs.
2. Wire the release keystore into CI as Actions secrets and build a signed release APK.
3. Async storage seam: `BookIndexStorage`/`BookFileStorage` are synchronous and use Node `Buffer`; an
   IndexedDB adapter cannot implement them as they are. Port in small steps, full test suite after each.
4. Re-measure local AI on the real device; keep it "detection and recommendation" until measured.
