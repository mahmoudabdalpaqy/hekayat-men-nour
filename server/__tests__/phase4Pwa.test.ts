import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { createApiApp } from '../app.ts';
import { TenantRegistryStore } from '../tenantRegistry.ts';
import { clearSensitiveClientSessionData } from '../../src/lib/sessionCleanup.ts';
import { isSensitiveNonCacheableRequest } from '../../src/lib/swSecurity.ts';

let tempDir = '';
let server: http.Server;
let baseUrl = '';

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hekayat-phase4-pwa-'));
  const registry = new TenantRegistryStore(tempDir);
  const app = createApiApp({
    registry,
    skipAutoMigration: true,
    verifyToken: async () => ({
      aud: 'test-project',
      iss: 'https://securetoken.google.com/test-project',
      sub: 'pwa_test_user',
      uid: 'pwa_test_user',
      email: 'pwa@example.com',
      email_verified: true,
      name: 'PWA User',
      iat: Math.floor(Date.now() / 1000) - 10,
      exp: Math.floor(Date.now() / 1000) + 3600,
    }),
  });
  server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (addr && typeof addr === 'object') {
    baseUrl = `http://127.0.0.1:${addr.port}`;
  }
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (tempDir && fs.existsSync(tempDir)) {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

function readPngDimensions(filePath: string): { width: number; height: number } {
  const buf = fs.readFileSync(filePath);
  const magic = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  assert.ok(buf.subarray(0, 8).equals(magic), `${filePath} must have valid PNG magic signature`);
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

test('Phase 4: Built manifest.webmanifest & icons meet Arabic RTL & standalone PWA requirements', () => {
  const distDir = path.resolve(process.cwd(), 'dist');
  const manifestPath = path.join(distDir, 'manifest.webmanifest');
  assert.ok(fs.existsSync(manifestPath), 'dist/manifest.webmanifest must exist after build');

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    id?: string;
    name?: string;
    short_name?: string;
    dir?: string;
    lang?: string;
    display?: string;
    start_url?: string;
    scope?: string;
    theme_color?: string;
    background_color?: string;
    icons?: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
  };

  assert.equal(manifest.name, 'حكايات من نور');
  assert.equal(manifest.short_name, 'حكايات نور');
  assert.ok((manifest.short_name || '').length <= 12, 'short_name must stay concise for home screens');
  assert.equal(manifest.dir, 'rtl');
  assert.equal(manifest.lang, 'ar');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.scope, '/');
  assert.equal(manifest.id, '/');
  assert.equal(manifest.theme_color, '#0D5C46');

  const icons = manifest.icons || [];
  const icon192 = icons.find((i) => i.sizes === '192x192' && i.purpose === 'any');
  const icon512 = icons.find((i) => i.sizes === '512x512' && i.purpose === 'any');
  const maskable512 = icons.find((i) => i.sizes === '512x512' && i.purpose === 'maskable');

  assert.ok(icon192, 'Must provide 192x192 any PNG icon');
  assert.ok(icon512, 'Must provide 512x512 any PNG icon');
  assert.ok(maskable512, 'Must provide dedicated 512x512 maskable icon');
  assert.notEqual(
    icon512?.src,
    maskable512?.src,
    'Maskables must use dedicated padded asset rather than conflating any & maskable'
  );

  assert.deepEqual(readPngDimensions(path.join(distDir, 'pwa-192x192.png')), { width: 192, height: 192 });
  assert.deepEqual(readPngDimensions(path.join(distDir, 'pwa-512x512.png')), { width: 512, height: 512 });
  assert.deepEqual(readPngDimensions(path.join(distDir, 'pwa-maskable-512x512.png')), { width: 512, height: 512 });
  assert.deepEqual(readPngDimensions(path.join(distDir, 'apple-touch-icon.png')), { width: 180, height: 180 });
  assert.ok(fs.existsSync(path.join(distDir, 'icon.svg')), 'icon.svg must be copied to dist/');
});

test('Phase 4: Built index.html & offline.html include RTL PWA metadata and zero external dependencies offline', () => {
  const distDir = path.resolve(process.cwd(), 'dist');
  const indexHtml = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
  assert.match(indexHtml, /<html lang="ar" dir="rtl">/);
  assert.match(indexHtml, /rel="manifest" href="\/manifest\.webmanifest"/);
  assert.match(indexHtml, /name="theme-color" content="#0D5C46"/);
  assert.match(indexHtml, /rel="apple-touch-icon"[^>]+href="\/apple-touch-icon\.png"/);
  assert.ok(!indexHtml.includes('apple-touch-icon" href="/icon.svg'), 'Apple touch icon must be PNG, not SVG');

  const offlineHtml = fs.readFileSync(path.join(distDir, 'offline.html'), 'utf8');
  assert.match(offlineHtml, /lang="ar" dir="rtl"/);
  assert.match(offlineHtml, /لا يوجد اتصال بالإنترنت/);
  assert.ok(!offlineHtml.includes('https://fonts.googleapis.com'), 'offline.html must have no external CDN deps');
});

test('Phase 4: Built Service Worker sw.js enforces NetworkOnly isolation and includes offline fallback & push handlers', () => {
  const distDir = path.resolve(process.cwd(), 'dist');
  const swPath = path.join(distDir, 'sw.js');
  assert.ok(fs.existsSync(swPath), 'dist/sw.js must exist after build');
  const swCode = fs.readFileSync(swPath, 'utf8');

  // Must precache offline.html & index.html
  assert.match(swCode, /offline\.html/);
  assert.match(swCode, /index\.html/);
  // Must keep push & notification handlers unified cleanly without duplicate SW file
  assert.ok(!fs.existsSync(path.join(distDir, 'firebase-messaging-sw.js')), 'No conflicting root SW file in dist');
  assert.match(swCode, /notificationclick/);
  assert.match(swCode, /CLEAR_SENSITIVE_CACHES/);
  assert.match(swCode, /SKIP_WAITING/);
  assert.match(swCode, /firestore\.googleapis\.com/);
});

test('Phase 4: Service Worker request classifier strictly blocks /api/*, /media/*, auth headers, and Firebase hosts from caching', () => {
  const origin = 'https://hekayat.example.com';

  assert.equal(
    isSensitiveNonCacheableRequest(new URL(`${origin}/api/library/search`), { headers: new Headers() }, origin),
    true
  );
  assert.equal(
    isSensitiveNonCacheableRequest(new URL(`${origin}/media/books/secret.pdf`), { headers: new Headers() }, origin),
    true
  );
  assert.equal(
    isSensitiveNonCacheableRequest(new URL(`${origin}/media/audio/clip.wav?mt=abc`), { headers: new Headers() }, origin),
    true
  );
  assert.equal(
    isSensitiveNonCacheableRequest(
      new URL(`${origin}/any-asset.js`),
      { headers: new Headers({ Authorization: 'Bearer secret-firebase-id-token' }) },
      origin
    ),
    true
  );
  assert.equal(
    isSensitiveNonCacheableRequest(
      new URL('https://firestore.googleapis.com/v1/projects/p/databases/d/documents/stories'),
      { headers: new Headers() },
      origin
    ),
    true
  );
  assert.equal(
    isSensitiveNonCacheableRequest(
      new URL('https://identitytoolkit.googleapis.com/v1/accounts:lookup'),
      { headers: new Headers() },
      origin
    ),
    true
  );

  // Public static shell assets remain cacheable
  assert.equal(
    isSensitiveNonCacheableRequest(new URL(`${origin}/pwa-192x192.png`), { headers: new Headers() }, origin),
    false
  );
  assert.equal(
    isSensitiveNonCacheableRequest(new URL(`${origin}/assets/index-abc123.js`), { headers: new Headers() }, origin),
    false
  );
});

test('Phase 4: Client logout/account-switch session cleanup purges runtime caches & sensitive storage cleanly', async () => {
  const deletedCaches: string[] = [];
  const store = new Map<string, string>([
    ['hekayat-theme-dark', '1'],
    ['hekayat-pwa-install-dismissed-at', '1700000000000'],
    ['temp_tenant_draft', 'sensitive_customer_story_data'],
    ['firebase_debug_leak', 'secret'],
  ]);
  let sessionCleared = false;

  (globalThis as Record<string, unknown>).window = {
    localStorage: {
      get length() {
        return store.size;
      },
      key(idx: number) {
        return Array.from(store.keys())[idx] ?? null;
      },
      removeItem(k: string) {
        store.delete(k);
      },
    },
    sessionStorage: {
      clear() {
        sessionCleared = true;
      },
    },
  };

  (globalThis as Record<string, unknown>).caches = {
    async keys() {
      return ['workbox-precache-v2-shell', 'google-fonts-webfonts', 'rogue-api-cache', 'static-shell-assets-v1'];
    },
    async delete(name: string) {
      deletedCaches.push(name);
      return true;
    },
  };

  const result = await clearSensitiveClientSessionData();
  assert.equal(sessionCleared, true);
  assert.deepEqual(result.clearedLocalKeys.sort(), ['firebase_debug_leak', 'temp_tenant_draft']);
  assert.equal(store.get('hekayat-theme-dark'), '1');
  assert.ok(deletedCaches.includes('rogue-api-cache'));
  assert.ok(deletedCaches.includes('static-shell-assets-v1'));
  assert.ok(!deletedCaches.includes('workbox-precache-v2-shell'));

  delete (globalThis as Record<string, unknown>).window;
  delete (globalThis as Record<string, unknown>).caches;
});

test('Phase 4: Server API & media routes return Cache-Control: no-store to protect sensitive data from browser/SW caching', async () => {
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  const ccHealth = healthRes.headers.get('cache-control') || '';
  assert.match(ccHealth, /no-store/);
  assert.match(ccHealth, /private/);

  const sessionRes = await fetch(`${baseUrl}/api/auth/session`, {
    headers: { Authorization: 'Bearer dummy' },
  });
  assert.equal(sessionRes.status, 200);
  const ccSession = sessionRes.headers.get('cache-control') || '';
  assert.match(ccSession, /no-store/);

  const mediaRes = await fetch(`${baseUrl}/media/books/nonexistent.pdf`, {
    headers: { Authorization: 'Bearer dummy' },
  });
  assert.match(mediaRes.headers.get('cache-control') || '', /no-store/);
});
