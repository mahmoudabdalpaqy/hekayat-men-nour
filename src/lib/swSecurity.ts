const SENSITIVE_HOSTS = new Set([
  'firestore.googleapis.com',
  'identitytoolkit.googleapis.com',
  'securetoken.googleapis.com',
  'firebaseinstallations.googleapis.com',
  'firebase.googleapis.com',
  'accounts.google.com',
  'apis.google.com',
]);

/**
 * Pure request classifier enforcing strict multi-tenant & token isolation:
 * NEVER cache API payloads, tenant media files, Authorization-bearing requests,
 * signed media tickets, or Firebase Auth / Firestore traffic in Service Worker caches.
 */
export function isSensitiveNonCacheableRequest(
  url: URL,
  request: Pick<Request, 'headers'>,
  selfOrigin: string
): boolean {
  if (request.headers.has('authorization')) return true;
  if (SENSITIVE_HOSTS.has(url.hostname)) return true;

  if (url.origin === selfOrigin) {
    if (
      url.pathname.startsWith('/api/') ||
      url.pathname === '/api' ||
      url.pathname.startsWith('/media/') ||
      url.pathname === '/media' ||
      url.pathname.startsWith('/__/')
    ) {
      return true;
    }
    if (url.searchParams.has('mt') || url.searchParams.has('token')) {
      return true;
    }
  }
  return false;
}
