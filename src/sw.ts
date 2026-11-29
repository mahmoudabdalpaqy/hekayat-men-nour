/// <reference lib="webworker" />
import { ExpirationPlugin } from 'workbox-expiration';
import { cleanupOutdatedCaches, matchPrecache, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { CacheFirst, NetworkFirst, NetworkOnly, StaleWhileRevalidate } from 'workbox-strategies';
import { isSensitiveNonCacheableRequest } from './lib/swSecurity';

declare let self: ServiceWorkerGlobalScope;

cleanupOutdatedCaches();

// Precache static app shell bundle & /offline.html
precacheAndRoute(self.__WB_MANIFEST);

// 1. STRICT SECURITY EXCLUSION: Never cache /api/*, /media/*, auth headers, or Firebase/Identity endpoints
registerRoute(
  ({ url, request }) => isSensitiveNonCacheableRequest(url, request, self.location.origin),
  new NetworkOnly()
);

// 2. Non-GET mutations must always go straight to network
registerRoute(
  ({ request }) => request.method !== 'GET',
  new NetworkOnly()
);

// 3. Google Fonts stylesheets & static font files (public CDN assets only)
registerRoute(
  ({ url }) => url.origin === 'https://fonts.googleapis.com',
  new StaleWhileRevalidate({
    cacheName: 'google-fonts-stylesheets',
    plugins: [
      new ExpirationPlugin({
        maxEntries: 10,
        maxAgeSeconds: 60 * 60 * 24 * 30,
      }),
    ],
  })
);

registerRoute(
  ({ url }) => url.origin === 'https://fonts.gstatic.com',
  new CacheFirst({
    cacheName: 'google-fonts-webfonts',
    plugins: [
      new ExpirationPlugin({
        maxEntries: 20,
        maxAgeSeconds: 60 * 60 * 24 * 365,
      }),
    ],
  })
);

// 4. Same-origin public static assets (scripts, styles, static UI images/icons)
registerRoute(
  ({ url, request }) => {
    if (url.origin !== self.location.origin) return false;
    if (isSensitiveNonCacheableRequest(url, request, self.location.origin)) return false;
    return (
      request.destination === 'style' ||
      request.destination === 'script' ||
      request.destination === 'worker' ||
      request.destination === 'font' ||
      (request.destination === 'image' &&
        (url.pathname.startsWith('/pwa-') ||
          url.pathname.startsWith('/apple-touch-icon') ||
          url.pathname.startsWith('/icon.') ||
          url.pathname.startsWith('/src/assets/') ||
          url.pathname.startsWith('/assets/')))
    );
  },
  new StaleWhileRevalidate({
    cacheName: 'static-shell-assets-v1',
    plugins: [
      new ExpirationPlugin({
        maxEntries: 80,
        maxAgeSeconds: 60 * 60 * 24 * 30,
      }),
    ],
  })
);

// 5. App Shell Navigation with clean Arabic RTL offline fallback
const navStrategy = new NetworkFirst({
  cacheName: 'app-shell-nav-v1',
  networkTimeoutSeconds: 4,
});

const navigationRoute = new NavigationRoute(
  async (params) => {
    try {
      const response = await navStrategy.handle(params);
      if (response) return response;
    } catch {
      // Offline fallback below
    }
    const cachedIndex = await matchPrecache('/index.html');
    if (cachedIndex) return cachedIndex;
    const offlinePage = await matchPrecache('/offline.html');
    if (offlinePage) return offlinePage;
    return Response.error();
  },
  {
    denylist: [/^\/api(?:\/|$)/, /^\/media(?:\/|$)/, /^\/__\/auth\//, /^\/(?:privacy|terms)\.html$/],
  }
);

registerRoute(navigationRoute);

// Explicit message handling for controlled updates & logout cache clearing
self.addEventListener('message', (event) => {
  const data = event.data as { type?: string } | null | undefined;
  if (!data) return;

  if (data.type === 'SKIP_WAITING') {
    void self.skipWaiting();
    return;
  }

  if (data.type === 'CLEAR_SENSITIVE_CACHES') {
    event.waitUntil(
      (async () => {
        const keys = await caches.keys();
        await Promise.all(
          keys
            .filter((k) => !k.startsWith('workbox-precache') && !k.startsWith('google-fonts'))
            .map((k) => caches.delete(k))
        );
      })()
    );
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      await self.clients.claim();
    })()
  );
});

// Unified Push & Notification Click handlers (replaces conflicting root /firebase-messaging-sw.js)
self.addEventListener('push', (event) => {
  let payload = {
    title: 'حكايات من نور – تذكير النشر',
    body: 'حان موعد مراجعة أو نشر محتوى جديد في الاستوديو.',
    url: '/',
  };

  try {
    if (event.data) {
      const raw = event.data.json() as {
        notification?: { title?: string; body?: string };
        data?: { url?: string };
        title?: string;
        body?: string;
      };
      payload = {
        title: raw.notification?.title || raw.title || payload.title,
        body: raw.notification?.body || raw.body || payload.body,
        url: raw.data?.url || '/',
      };
    }
  } catch {
    if (event.data) {
      payload.body = event.data.text();
    }
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      dir: 'rtl',
      lang: 'ar',
      icon: '/pwa-192x192.png',
      badge: '/pwa-192x192.png',
      data: { url: payload.url },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data as { url?: string } | undefined)?.url || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
