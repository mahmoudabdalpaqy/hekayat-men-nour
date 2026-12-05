/**
 * Book discovery (mandate 8.3): one adapter shape, three real sources, and an honest answer about rights.
 *
 * Every result says which of the four states it is in - downloadable, readable only, metadata only, or needs a
 * purchase/permission - and why, from the source's own licence and copyright fields. Nothing here downloads a
 * book: the adapters only ever build links. Downloading is a separate, licence-gated step.
 *
 * Sources (all free, no key, no model, no paid service):
 *  - the bundled OpenITI starter catalogue (already in the app, so it works offline);
 *  - Gutendex (Project Gutenberg) for public-domain books with a real full-text link;
 *  - Open Library for catalogue metadata, where most records are metadata only or borrow-only.
 */
import { readStarterManifest, type StarterManifestEntry } from './starterLibrary.ts';
import { safeFetchText, type SafeFetchOptions } from './urlGuard.ts';

export type Availability = 'downloadable' | 'read_only' | 'metadata_only' | 'needs_purchase';

export interface DiscoveryRights {
  status: Availability;
  /** The licence as the source states it, verbatim where possible. */
  license: string;
  licenseUrl: string | null;
  /** One sentence the UI can show next to the badge, in the user's language. */
  note: string;
  downloadAllowed: boolean;
}

export interface DiscoveryBook {
  id: string;
  title: string;
  author: string;
  year: number | null;
  language: string;
  subject: string | null;
  sourceName: string;
  sourcePageUrl: string;
  previewUrl: string | null;
  fullTextUrl: string | null;
  rights: DiscoveryRights;
}

export interface DiscoveryQuery {
  title?: string;
  author?: string;
  subject?: string;
  language?: string;
  limit?: number;
}

export interface AdapterOutcome {
  id: string;
  name: string;
  ok: boolean;
  count: number;
  error?: string;
}

export interface DiscoverySearchResult {
  results: DiscoveryBook[];
  adapters: AdapterOutcome[];
}

/** The text getter an adapter uses. Injectable so tests run offline and against fixtures. */
export type FetchText = (url: string) => Promise<string>;

export interface BookDiscoveryAdapter {
  id: string;
  name: string;
  search(query: DiscoveryQuery, fetchText?: FetchText): Promise<DiscoveryBook[]>;
}

const NOTE_PUBLIC_DOMAIN = 'ملك عام: يمكن تنزيل النص الكامل وقرار الترخيص واضح.';
const NOTE_ATTRIBUTION = 'مرخّص بإعادة الاستخدام مع ذكر المصدر.';
const NOTE_NO_DERIVATIVES = 'مسموح بالقراءة وذكر المصدر، وغير مسموح بإعادة النشر أو التعديل.';
const NOTE_NON_COMMERCIAL = 'مسموح للاستخدام غير التجاري مع ذكر المصدر؛ الاستخدام التجاري يحتاج إذناً.';
const NOTE_METADATA_ONLY = 'بيانات وصفية فقط: لا يوجد نص كامل متاح قانوناً من هذا المصدر.';
const NOTE_BORROW = 'الكتاب متاح للاستعارة أو الشراء من المصدر، وليس تنزيلاً حراً.';
const NOTE_OPENITI = 'نسخة OpenITI من نص تراثي؛ شروط المشروع تسمح بالقراءة والبحث وتشترط ذكر المصدر وعدم الاستخدام التجاري.';
const NOTE_PUBLIC_SCAN = 'نسخة مصوّرة متاحة للقراءة على أرشيف الإنترنت؛ التنزيل يتبع شروط المصدر نفسه.';

/**
 * Maps a licence string and the source's own copyright flags to one of the four states. This is the only place
 * that decides whether a download link may be offered, so it stays a pure function with no network in it.
 */
export function classifyRights(input: {
  license?: string | null;
  licenseUrl?: string | null;
  copyright?: boolean | null;
  publicScan?: boolean | null;
  borrowable?: boolean | null;
  hasFullText: boolean;
}): DiscoveryRights {
  const raw = (input.license ?? '').trim();
  const l = raw.toLowerCase();
  const base = { license: raw || 'غير محدد', licenseUrl: input.licenseUrl ?? null };

  if (input.borrowable) {
    return { ...base, status: 'needs_purchase', note: NOTE_BORROW, downloadAllowed: false };
  }
  const isNonCommercial = /by[- ]nc|non[- ]?commercial|\bnc\b|عدم الاستخدام التجاري|غير تجاري|غير ربحية/.test(l);
  const isNoDerivatives = /by[- ]nd|no[- ]?derivatives/.test(l);
  const isPublicDomain =
    input.copyright === false ||
    /public[- ]domain|ملك عام|cc0|cc[- ]?zero/.test(l);
  const isAttribution = /cc[- ]by|creative commons|openiti|ذكر المصدر/.test(l);
  const openiti = /openiti/i.test(raw);

  // A no-derivatives or non-commercial wrapper wins over "public domain" in the same sentence: the OpenITI
  // licence says both, and the narrower right is the one that decides what the app may offer.
  if (isNoDerivatives || isNonCommercial) {
    return { ...base, status: 'read_only', note: openiti ? NOTE_OPENITI : isNoDerivatives ? NOTE_NO_DERIVATIVES : NOTE_NON_COMMERCIAL, downloadAllowed: false };
  }
  if (isPublicDomain) {
    return { ...base, status: input.hasFullText ? 'downloadable' : 'read_only', note: NOTE_PUBLIC_DOMAIN, downloadAllowed: input.hasFullText };
  }
  if (isAttribution) {
    return { ...base, status: input.hasFullText ? 'downloadable' : 'read_only', note: NOTE_ATTRIBUTION, downloadAllowed: input.hasFullText };
  }
  if (input.publicScan) {
    return { ...base, status: 'read_only', note: NOTE_PUBLIC_SCAN, downloadAllowed: false };
  }
  return { ...base, status: 'metadata_only', note: NOTE_METADATA_ONLY, downloadAllowed: false };
}

const ARABIC_LANGS: Record<string, string> = { ar: 'العربية', en: 'الإنجليزية', fr: 'الفرنسية', ur: 'الأردية', fa: 'الفارسية', tr: 'التركية' };
export function languageLabel(code: string): string {
  const c = code.trim().toLowerCase().slice(0, 2);
  return ARABIC_LANGS[c] ?? (code || 'غير محدد');
}

function matches(text: string, needle?: string): boolean {
  if (!needle || !needle.trim()) return true;
  return text.toLowerCase().includes(needle.trim().toLowerCase());
}

/** The books already shipped with the app: they work with no network at all. */
export const starterCatalogueAdapter: BookDiscoveryAdapter = {
  id: 'starter',
  name: 'فهرس الكتب المرفقة (OpenITI)',
  async search(query, _fetchText) {
    const entries: StarterManifestEntry[] = readStarterManifest();
    return entries
      .filter((e) => matches(`${e.title} ${e.author} ${e.category} ${e.sourceName}`, query.title) && matches(`${e.author} ${e.title}`, query.author) && matches(e.category, query.subject) && matches('ar العربية', query.language))
      .map((e) => {
        const hasFullText = true; // the text is bundled with the app
        return {
          id: `starter:${e.id}`,
          title: e.title,
          author: e.author,
          year: null,
          language: 'ar',
          subject: e.category,
          sourceName: e.sourceName,
          sourcePageUrl: e.source,
          previewUrl: null,
          fullTextUrl: e.source,
          rights: classifyRights({ license: e.licence, hasFullText }),
        } satisfies DiscoveryBook;
      });
  },
};

const GUTENDEX_HOSTS = ['gutendex.com'];

interface GutendexBook {
  id: number;
  title: string;
  authors?: Array<{ name: string }>;
  languages?: string[];
  subjects?: string[];
  copyright?: boolean | null;
  formats?: Record<string, string>;
}

/** Project Gutenberg through Gutendex: public-domain books whose full text really is downloadable. */
export function gutendexAdapter(fetchText: FetchText): BookDiscoveryAdapter {
  return {
    id: 'gutenberg',
    name: 'مشروع جوتنبرج (ملك عام)',
    async search(query) {
      const params = new URLSearchParams();
      const q = [query.title, query.author, query.subject].filter((x) => x && x.trim()).join(' ');
      if (q) params.set('search', q);
      if (query.language) params.set('languages', query.language.trim().slice(0, 2).toLowerCase());
      params.set('page', '1');
      const body = await fetchText(`https://gutendex.com/books?${params.toString()}`);
      const json = JSON.parse(body) as { results?: GutendexBook[] };
      const books = (json.results ?? []).slice(0, query.limit ?? 10);
      return books.map((b) => {
        const plain = Object.entries(b.formats ?? {}).find(([k, v]) => /^text\/plain/.test(k) && /^https:\/\//.test(v));
        const epub = Object.entries(b.formats ?? {}).find(([k, v]) => /^application\/epub/.test(k) && /^https:\/\//.test(v));
        const cover = Object.entries(b.formats ?? {}).find(([k, v]) => /^image\/jpeg/.test(k) && /^https:\/\//.test(v));
        const fullTextUrl = plain?.[1] ?? epub?.[1] ?? null;
        return {
          id: `gutenberg:${b.id}`,
          title: b.title,
          author: (b.authors ?? []).map((a) => a.name).join('، ') || 'غير معروف',
          year: null,
          language: (b.languages ?? ['en'])[0],
          subject: (b.subjects ?? [])[0] ?? null,
          sourceName: 'Project Gutenberg',
          sourcePageUrl: `https://www.gutenberg.org/ebooks/${b.id}`,
          previewUrl: cover?.[1] ?? null,
          fullTextUrl,
          rights: classifyRights({ license: 'public domain', copyright: b.copyright, hasFullText: !!fullTextUrl }),
        } satisfies DiscoveryBook;
      });
    },
  };
}

const OPENLIBRARY_HOSTS = ['openlibrary.org'];

/** Open Library's language filter takes MARC codes, not ISO 639-1. */
const MARC_LANG: Record<string, string> = { ar: 'ara', en: 'eng', fr: 'fre', fa: 'per', ur: 'urd', tr: 'tur', de: 'ger', es: 'spa', it: 'ita', ru: 'rus' };

interface OpenLibraryDoc {
  key: string;
  title: string;
  author_name?: string[];
  first_publish_year?: number;
  language?: string[];
  subject?: string[];
  public_scan_b?: boolean;
  ia?: string[];
  ebook_access?: string;
}

/** Open Library: catalogue metadata for everything, and a reading link only where the scan is public. */
export function openLibraryAdapter(fetchText: FetchText): BookDiscoveryAdapter {
  return {
    id: 'openlibrary',
    name: 'المكتبة المفتوحة (بيانات وصفية)',
    async search(query) {
      const params = new URLSearchParams();
      if (query.title?.trim()) params.set('title', query.title.trim());
      if (query.author?.trim()) params.set('author', query.author.trim());
      if (query.subject?.trim()) params.set('subject', query.subject.trim());
      // Open Library filters on MARC 3-letter codes: sending "en" silently matches nothing.
      if (query.language?.trim()) params.set('language', MARC_LANG[query.language.trim().slice(0, 2).toLowerCase()] ?? query.language.trim());
      if (![...params.keys()].length) return []; // Open Library needs at least one field; never send a blank query
      params.set('limit', String(Math.min(query.limit ?? 10, 20)));
      params.set('fields', 'key,title,author_name,first_publish_year,language,subject,public_scan_b,ia,ebook_access');
      const body = await fetchText(`https://openlibrary.org/search.json?${params.toString()}`);
      const json = JSON.parse(body) as { docs?: OpenLibraryDoc[] };
      return (json.docs ?? []).map((d) => {
        const iaId = (d.ia ?? [])[0];
        const publicScan = d.public_scan_b === true || d.ebook_access === 'public';
        const borrowable = d.ebook_access === 'borrowable' || d.ebook_access === 'printdisabled';
        const fullTextUrl = publicScan && iaId ? `https://archive.org/details/${iaId}` : null;
        return {
          id: `openlibrary:${d.key}`,
          title: d.title,
          author: (d.author_name ?? []).join('، ') || 'غير معروف',
          year: d.first_publish_year ?? null,
          language: (d.language ?? ['en'])[0],
          subject: (d.subject ?? [])[0] ?? null,
          sourceName: 'Open Library',
          sourcePageUrl: `https://openlibrary.org${d.key}`,
          previewUrl: null,
          fullTextUrl,
          rights: classifyRights({ license: publicScan ? 'public scan (Internet Archive)' : 'catalogue metadata', publicScan, borrowable, hasFullText: !!fullTextUrl }),
        } satisfies DiscoveryBook;
      });
    },
  };
}

const ARCHIVE_HOSTS = ['archive.org'];

interface ArchiveDoc {
  identifier: string;
  title?: string;
  creator?: string | string[];
  year?: string | number;
  language?: string | string[];
  subject?: string | string[];
  licenseurl?: string;
  collection?: string | string[];
}

/**
 * Internet Archive: the one free source here that really does hold full texts, including many Arabic scans.
 * Its rights come from the item's own `licenseurl` - a public-domain mark means a download may be offered, and
 * anything else (including no mark at all) is treated as metadata only. Nothing is ever downloaded by this call.
 */
export function internetArchiveAdapter(fetchText: FetchText): BookDiscoveryAdapter {
  return {
    id: 'archive',
    name: 'أرشيف الإنترنت',
    async search(query) {
      const terms: string[] = ['mediatype:texts'];
      const text = [query.title, query.author, query.subject].filter((x) => x && x.trim()).join(' ');
      if (text) terms.push(`(${text})`);
      // `language:(en)` makes the archive's search return HTTP 502; the bare field form works.
      if (query.language) terms.push(`language:${query.language.trim().slice(0, 2).toLowerCase()}`);
      const params = new URLSearchParams();
      params.set('q', terms.join(' AND '));
      params.set('rows', String(Math.min(query.limit ?? 10, 20)));
      params.append('fl[]', 'identifier');
      params.append('fl[]', 'title');
      params.append('fl[]', 'creator');
      params.append('fl[]', 'year');
      params.append('fl[]', 'language');
      params.append('fl[]', 'subject');
      params.append('fl[]', 'licenseurl');
      params.append('output', 'json');
      const body = await fetchText(`https://archive.org/advancedsearch.php?${params.toString()}`);
      const json = JSON.parse(body) as { response?: { docs?: ArchiveDoc[] } };
      const docs = json.response?.docs ?? [];
      const first = (v: string | number | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
      return docs.filter((d) => d.identifier).map((d) => {
        const licenseUrl = (d.licenseurl ?? '').trim() || null;
        const publicDomain = !!licenseUrl && /publicdomain|public-domain|creativecommons\.org\/publicdomain|zero\/1\.0/i.test(licenseUrl);
        const details = `https://archive.org/details/${encodeURIComponent(d.identifier)}`;
        return {
          id: `archive:${d.identifier}`,
          title: (first(d.title) ?? d.identifier).toString(),
          author: (first(d.creator) ?? 'غير معروف').toString(),
          year: d.year ? Number(String(first(d.year)).slice(0, 4)) || null : null,
          language: (first(d.language) ?? 'und').toString(),
          subject: first(d.subject) ? String(first(d.subject)) : null,
          sourceName: 'Internet Archive',
          sourcePageUrl: details,
          previewUrl: null,
          fullTextUrl: publicDomain ? details : null,
          rights: classifyRights({ license: publicDomain ? 'public domain' : licenseUrl ?? '', licenseUrl, hasFullText: publicDomain }),
        } satisfies DiscoveryBook;
      });
    },
  };
}

export function defaultFetchText(opts: Pick<SafeFetchOptions, 'lookup' | 'fetchImpl' | 'timeoutMs'> = {}): (hosts: string[]) => FetchText {
  return (hosts) => async (url) => (await safeFetchText(url, { allowedHosts: hosts, ...opts })).text;
}

/**
 * Runs every adapter, keeps the failures visible instead of hiding them, and removes duplicates that two sources
 * report for the same book (same title + author), preferring the one that offers a full-text link.
 */
export async function discoverBooks(
  query: DiscoveryQuery,
  deps: { adapters?: BookDiscoveryAdapter[]; fetchText?: FetchText; lookup?: SafeFetchOptions['lookup']; fetchImpl?: typeof fetch } = {},
): Promise<DiscoverySearchResult> {
  const fetchFor = deps.fetchText;
  const adapters = deps.adapters ?? [
    starterCatalogueAdapter,
    gutendexAdapter(fetchFor ?? defaultFetchText({ lookup: deps.lookup, fetchImpl: deps.fetchImpl })(GUTENDEX_HOSTS)),
    internetArchiveAdapter(fetchFor ?? defaultFetchText({ lookup: deps.lookup, fetchImpl: deps.fetchImpl })(ARCHIVE_HOSTS)),
    openLibraryAdapter(fetchFor ?? defaultFetchText({ lookup: deps.lookup, fetchImpl: deps.fetchImpl })(OPENLIBRARY_HOSTS)),
  ];
  const outcomes = await Promise.all(
    adapters.map(async (a): Promise<{ outcome: AdapterOutcome; books: DiscoveryBook[] }> => {
      try {
        const books = await a.search(query, fetchFor ?? (async () => { throw new Error('no network fetcher for this adapter'); }));
        return { outcome: { id: a.id, name: a.name, ok: true, count: books.length }, books };
      } catch (e) {
        return { outcome: { id: a.id, name: a.name, ok: false, count: 0, error: e instanceof Error ? e.message : String(e) }, books: [] };
      }
    }),
  );
  const seen = new Map<string, DiscoveryBook>();
  for (const { books } of outcomes) {
    for (const b of books) {
      const key = `${b.title.trim().toLowerCase()}|${b.author.trim().toLowerCase()}`;
      const prev = seen.get(key);
      if (!prev || (!prev.fullTextUrl && b.fullTextUrl)) seen.set(key, b);
    }
  }
  return { results: [...seen.values()], adapters: outcomes.map((o) => o.outcome) };
}

export { ARCHIVE_HOSTS, GUTENDEX_HOSTS, OPENLIBRARY_HOSTS };
