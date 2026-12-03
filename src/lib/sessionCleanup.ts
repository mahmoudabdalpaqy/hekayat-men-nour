export const NON_SENSITIVE_LOCAL_STORAGE_KEYS = new Set([
  'hekayat-theme-dark',
  'hekayat-pwa-install-dismissed-at',
]);

/**
 * Purges dynamic runtime caches, sessionStorage, and any non-preference localStorage keys
 * upon logout or authenticated account switching so multi-tenant data never leaks across
 * accounts on the same device. Note: Firebase Auth ID tokens are never stored in Cache API.
 */
export async function clearSensitiveClientSessionData(): Promise<{
  clearedCaches: string[];
  clearedLocalKeys: string[];
}> {
  const clearedCaches: string[] = [];
  const clearedLocalKeys: string[] = [];

  try {
    if (typeof window !== 'undefined' && 'sessionStorage' in window) {
      window.sessionStorage.clear();
    }
  } catch {
    // ignore storage access restrictions
  }

  try {
    if (typeof window !== 'undefined' && 'localStorage' in window) {
      const keysToRemove: string[] = [];
      for (let i = 0; i < window.localStorage.length; i++) {
        const key = window.localStorage.key(i);
        if (key && !NON_SENSITIVE_LOCAL_STORAGE_KEYS.has(key) && !key.startsWith('firebase:host:')) {
          keysToRemove.push(key);
        }
      }
      for (const key of keysToRemove) {
        window.localStorage.removeItem(key);
        clearedLocalKeys.push(key);
      }
    }
  } catch {
    // ignore
  }

  try {
    if (typeof caches !== 'undefined') {
      const names = await caches.keys();
      for (const name of names) {
        if (!name.startsWith('workbox-precache') && !name.startsWith('google-fonts')) {
          const deleted = await caches.delete(name);
          if (deleted) clearedCaches.push(name);
        }
      }
    }
  } catch {
    // ignore
  }

  try {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration('/');
      reg?.active?.postMessage({ type: 'CLEAR_SENSITIVE_CACHES' });
    }
  } catch {
    // ignore
  }

  return { clearedCaches, clearedLocalKeys };
}
