/**
 * Starter library on the device: the books ship inside the app as text only (decision 2026-12-05,
 * docs/ON_DEVICE_ARCHITECTURE.md) and are indexed into IndexedDB on first use. Indexing is per book and
 * resumable: a book already in IndexedDB is never redone, so closing the app mid-way only loses the
 * book being written.
 */
import { headingBoost, lexicalArabicScore, normalizeArabic } from '../../server/libraryCore.ts';
import type { BookIndexFile } from '../../server/libraryStore.ts';
import { IndexedDbBookIndexStorage } from './indexedDbStorage';

export const STARTER_OWNER = 'starter';
const BASE = '/starter/';

interface ManifestEntry {
  file: string;
  bookId: string;
  bookTitle: string;
  author: string;
  category: string;
  chunks: number;
}

let storage: IndexedDbBookIndexStorage | null = null;
let indexing: Promise<void> | null = null;
let manifestCache: ManifestEntry[] | null = null;

function store(): IndexedDbBookIndexStorage {
  storage ??= new IndexedDbBookIndexStorage();
  return storage;
}

async function manifest(): Promise<ManifestEntry[]> {
  if (manifestCache) return manifestCache;
  try {
    const res = await fetch(`${BASE}index.json`);
    if (!res.ok) return [];
    manifestCache = (await res.json()) as ManifestEntry[];
    return manifestCache;
  } catch {
    return []; // no bundle in this build: the app simply has no starter books
  }
}

/** Index every bundled book that is not on this device yet. Safe to call repeatedly. */
export function ensureStarterIndexed(): Promise<void> {
  indexing ??= (async () => {
    const entries = await manifest();
    if (entries.length === 0) return;
    const already = new Set((await store().listTenantIndexes(STARTER_OWNER)).map((b) => b.bookId));
    for (const entry of entries) {
      if (already.has(entry.bookId)) continue;
      const res = await fetch(`${BASE}${entry.file}`);
      if (!res.ok) continue;
      const book = (await res.json()) as BookIndexFile;
      // The bundle carries no normalizedText; rebuild it here, exactly what search reads.
      for (const chunk of book.chunks) chunk.normalizedText = normalizeArabic(chunk.text);
      book.ownerId = STARTER_OWNER;
      book.embeddingModel = 'none';
      await store().writeIndex(book);
    }
  })();
  return indexing;
}

export async function starterBooks(): Promise<Array<{ id: string; title: string; author: string; category: string; ready: boolean }>> {
  await ensureStarterIndexed();
  const books = await store().listTenantIndexes(STARTER_OWNER);
  return books.map((b) => ({ id: b.bookId, title: b.bookTitle, author: b.author, category: b.category, ready: true }));
}

export interface LocalHit {
  bookId: string;
  bookTitle: string;
  chunkId: string;
  text: string;
  author: string;
  category: string;
  edition: string;
  volumeNumber: number;
  fileUrl: string;
  pdfPageNumber: number;
  printedPageNumber: string | null;
  section: string | null;
  score: number;
  matchedHeading: string | null;
}

/** Lexical search over what is on the device (starter books plus the user's own). No network, no model. */
export async function localSearch(query: string, ownerId: string, category?: string, topK = 8): Promise<LocalHit[]> {
  await ensureStarterIndexed();
  const own = await store().listTenantIndexes(ownerId);
  const books = [...own, ...(ownerId === STARTER_OWNER ? [] : await store().listTenantIndexes(STARTER_OWNER))].filter(
    (b) => !category || category === 'الكل' || b.category === category
  );
  const q = normalizeArabic(query);
  if (!q) return [];
  return books
    .flatMap((book) =>
      book.chunks.map((chunk) => {
        const lex = lexicalArabicScore(q, chunk.normalizedText);
        const titleBonus = normalizeArabic(book.bookTitle).includes(q) ? 0.2 : 0;
        const hb = headingBoost(q, chunk.headings, chunk.headingTexts);
        return {
          bookId: book.bookId,
          bookTitle: book.bookTitle,
          chunkId: chunk.chunkId,
          text: chunk.text,
          author: book.author,
          category: book.category,
          edition: book.edition,
          volumeNumber: chunk.volumeNumber,
          fileUrl: chunk.fileUrl,
          pdfPageNumber: chunk.pdfPageNumber,
          printedPageNumber: chunk.printedPageNumber,
          section: chunk.section ?? null,
          score: lex + titleBonus + hb.boost,
          matchedHeading: hb.heading,
        };
      })
    )
    .filter((hit) => hit.score > 0.12)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}
