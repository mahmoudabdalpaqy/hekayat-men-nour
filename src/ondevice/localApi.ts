/**
 * Client-side answers for the /api endpoints the standalone build needs, so the app works with no
 * server at all (docs/ON_DEVICE_ARCHITECTURE.md). Only used when the build is standalone.
 *
 * Everything here is local truth: one profile on this device, data kept in IndexedDB. Nothing here
 * pretends to be the server's authority - role stays a local owner role, and a real multi-user
 * deployment keeps using the server session.
 */
const STANDALONE = import.meta.env.VITE_STANDALONE === '1';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function pathOf(input: RequestInfo | URL): string {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  return raw.split('?')[0];
}

/**
 * The local answer for this request, or null when this endpoint is not handled locally yet.
 * Returning null keeps the failure visible instead of inventing data.
 */
export function localApiResponse(input: RequestInfo | URL, method = 'GET'): Response | null {
  if (!STANDALONE) return null;
  const path = pathOf(input);
  if (method !== 'GET') return null;

  // One profile on this device. The server's role/tenant checks do not apply here; there is no other user.
  if (path === '/api/auth/session') {
    return json({ accountStatus: 'active', planTier: 'free', role: 'owner', localDevice: true });
  }

  // Starter books are not bundled into the app yet, so the honest local answer is "none on this device".
  if (path === '/api/library/starter') {
    return json({ books: [], localDevice: true });
  }

  return null;
}
