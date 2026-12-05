/**
 * Client-side answers for the /api endpoints the standalone build needs, so the app works with no
 * server at all (docs/ON_DEVICE_ARCHITECTURE.md). Only used when the build is standalone.
 *
 * Everything here is local truth: one profile on this device, data kept in IndexedDB. Nothing here
 * pretends to be the server's authority - role stays a local owner role, and a real multi-user
 * deployment keeps using the server session.
 */
import { bookPage, bookSections, deleteBook, localSearch, starterBooks } from './starterLibrary';

const STANDALONE = import.meta.env.VITE_STANDALONE === '1';
/** The one local profile on this device (src/demo/auth.ts, standalone build). */
const LOCAL_OWNER = 'demo-user';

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
export async function localApiResponse(input: RequestInfo | URL, method = 'GET', body?: BodyInit | null): Promise<Response | null> {
  if (!STANDALONE) return null;
  const path = pathOf(input);

  if (method === 'POST' && path === '/api/library/search') {
    const parsed = typeof body === 'string' ? (JSON.parse(body) as { query?: string; category?: string }) : {};
    const hits = await localSearch(parsed.query ?? '', LOCAL_OWNER, parsed.category);
    return json({
      // the UI's RagMatch shape: originalText is the passage, the rest is what the reader shows
      results: hits.map((h) => ({ ...h, originalText: h.text })),
      summary: '',
      hasInsufficientEvidence: hits.length === 0,
      aiGenerated: false,
      localDevice: true,
    });
  }

  const deleteMatch = /^\/api\/library\/book\/([^/]+)$/.exec(path);
  if (method === 'DELETE' && deleteMatch) {
    const result = await deleteBook(decodeURIComponent(deleteMatch[1]), LOCAL_OWNER);
    if (result.deleted) return json({ deleted: true });
    if (result.reason === 'starter') return json({ error: 'الكتب التمهيدية جزء من التطبيق ولا يمكن حذفها.' }, 403);
    return json({ error: 'الكتاب غير موجود في الفهرس.' }, 404);
  }

  if (method !== 'GET') return null;

  const pageMatch = /^\/api\/library\/book\/([^/]+)\/page\/(\d+)$/.exec(path);
  if (pageMatch) {
    const page = await bookPage(decodeURIComponent(pageMatch[1]), Math.max(1, parseInt(pageMatch[2], 10) || 1), LOCAL_OWNER);
    return page ? json(page) : json({ error: 'لم يتم العثور على الصفحة المطلوبة في الفهرس.' }, 404);
  }

  const sectionsMatch = /^\/api\/library\/book\/([^/]+)\/sections$/.exec(path);
  if (sectionsMatch) {
    const sections = await bookSections(decodeURIComponent(sectionsMatch[1]), LOCAL_OWNER);
    return sections ? json(sections) : json({ error: 'الكتاب غير موجود في الفهرس.' }, 404);
  }

  // One profile on this device. The server's role/tenant checks do not apply here; there is no other user.
  if (path === '/api/auth/session') {
    return json({ accountStatus: 'active', planTier: 'free', role: 'owner', localDevice: true });
  }

  // The starter library ships inside the app as text and is indexed into IndexedDB on first use.
  if (path === '/api/library/starter') {
    try {
      return json({ books: await starterBooks(), localDevice: true });
    } catch {
      return json({ books: [], localDevice: true });
    }
  }

  return null;
}
