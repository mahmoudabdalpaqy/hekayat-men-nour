import type { CapacitorConfig } from '@capacitor/cli';

// The APK is a thin native shell over the hosted backend: online Quran, story generation and the shared
// library all live on the server, so the phone needs the server URL baked in at build time
// (CAPACITOR_SERVER_URL, set by .github/workflows/android-apk.yml). Without it the APK would open to a
// dead shell, so the config fails loudly instead.
// Local Android work: CAPACITOR_SERVER_URL=http://<PC-LAN-IP>:<port> npx cap sync android
// (the demo's DEMO_HOST=0.0.0.0 opt-in makes the PC reachable from the phone on the same Wi-Fi).
const serverUrl = process.env.CAPACITOR_SERVER_URL?.trim();

if (!serverUrl) {
  throw new Error(
    'CAPACITOR_SERVER_URL is not set. The APK is a thin client of the hosted backend and has nothing to show without it. ' +
      'Set it to the deployed backend URL (or a LAN demo URL for local testing) and run `npx cap sync android` again.',
  );
}

const config: CapacitorConfig = {
  appId: 'com.hekayat.mennour',
  appName: 'حكايات من نور',
  webDir: 'dist',
  server: {
    url: serverUrl,
    // Never plain HTTP in a shipped build; the LAN dev URL above is the only cleartext case and never ships.
    cleartext: serverUrl.startsWith('http://'),
  },
};

export default config;
