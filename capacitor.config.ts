import type { CapacitorConfig } from '@capacitor/cli';

// Standalone app (decision 2026-12-04): the APK bundles the built web app and needs no server.
// webDir is the DEMO-mode build (`npm run build:demo`): it swaps Firebase for local stand-ins, so there is no login.
// NOTE: until the client-side local API layer exists (docs/ON_DEVICE_ARCHITECTURE.md step 3) the bundled UI has
// nothing to answer its /api calls, so a bundled APK is a shell, not a working app.
// Dev only: CAPACITOR_SERVER_URL=http://<PC-LAN-IP>:<port> npx cap sync android loads the PC's server instead
// (needs the demo's DEMO_HOST=0.0.0.0 opt-in). Never set it for a shipped build.
const devServerUrl = process.env.CAPACITOR_SERVER_URL?.trim();

const config: CapacitorConfig = {
  appId: 'com.hekayat.mennour',
  appName: 'حكايات من نور',
  webDir: 'dist-demo',
  ...(devServerUrl ? { server: { url: devServerUrl, cleartext: devServerUrl.startsWith('http://') } } : {}),
};

export default config;
