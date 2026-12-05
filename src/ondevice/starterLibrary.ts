/**
 * Starter library on the device: the books ship inside the app as text only (decision 2026-12-05,
 * docs/ON_DEVICE_ARCHITECTURE.md) and are indexed into IndexedDB on first use. Indexing is per book and
 * resumable: a book already in IndexedDB is never redone, so closing the app mid-way only loses the
 * book being written.
 */
import { normalizeArabic } from '../../server/libraryCore.ts';
import { rankChunks } from '../../server/librarySearch.ts';
import type { BookChunk, BookIndexFile } from '../../server/libraryStore.ts';
import { IndexedDbBookIndexStorage } from './indexedDbStorage';

export const STARTER_OWNER = 'starter';
const BASE = '/starter/';

interface ManifestEntry {
  file: string;
  bookId: string;
  title: string;
  author: string;
  category: string;
  edition: string;
  totalPages: number;
  ready: boolean;
  sourceName: string;
  sourceUrl: string;
  licence: string;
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

/** The same shape the server's /api/library/starter returns, so the UI renders identically. */
export async function starterBooks() {
  await ensureStarterIndexed();
  const indexed = new Set((await store().listTenantIndexes(STARTER_OWNER)).map((b) => b.bookId));
  return (await manifest()).map((m) => ({
    bookId: m.bookId,
    title: m.title,
    author: m.author,
    category: m.category,
    edition: m.edition,
    totalPages: m.totalPages,
    ready: indexed.has(m.bookId),
    sourceName: m.sourceName,
    sourceUrl: m.sourceUrl,
    licence: m.licence,
  }));
}

/** One page of one book, straight from the on-device index. */
export async function bookPage(bookId: string, pageNum: number, ownerId: string) {
  await ensureStarterIndexed();
  const book = (await store().readIndex(ownerId, bookId)) ?? (await store().readIndex(STARTER_OWNER, bookId));
  if (!book) return null;
  const chunk = book.chunks.find((c) => c.pdfPageNumber === pageNum);
  if (!chunk) return null;
  return {
    bookTitle: book.bookTitle,
    author: book.author,
    edition: book.edition,
    fileUrl: book.fileUrl,
    fileType: book.fileType,
    totalPages: book.totalPages,
    pdfPageNumber: chunk.pdfPageNumber,
    printedPageNumber: chunk.printedPageNumber,
    text: chunk.text,
  };
}

/** Chapter index of one book: the detected sections in page order, first page of each. */
export async function bookSections(bookId: string, ownerId: string) {
  await ensureStarterIndexed();
  const book = (await store().readIndex(ownerId, bookId)) ?? (await store().readIndex(STARTER_OWNER, bookId));
  if (!book) return null;
  const seen = new Set<string>();
  const sections: Array<{ title: string; page: number }> = [];
  for (const c of [...book.chunks].sort((a, b) => a.pdfPageNumber - b.pdfPageNumber)) {
    const title = c.section?.trim();
    if (!title || seen.has(title)) continue;
    seen.add(title);
    sections.push({ title, page: c.pdfPageNumber });
  }
  return { bookId, totalPages: book.totalPages, sections };
}

/** Delete one of the user's own books. Starter books belong to the app and cannot be deleted. */
export async function deleteBook(bookId: string, ownerId: string): Promise<{ deleted: boolean; reason?: 'not-found' | 'starter' }> {
  await ensureStarterIndexed();
  const own = await store().readIndex(ownerId, bookId);
  if (own) {
    await store().deleteIndex(ownerId, bookId);
    return { deleted: true };
  }
  if (await store().readIndex(STARTER_OWNER, bookId)) return { deleted: false, reason: 'starter' };
  return { deleted: false, reason: 'not-found' };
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

/**
 * Lexical search over what is on the device (starter books plus the user's own). No network, no model.
 * Ranking is the same code the server uses (server/librarySearch.ts), just without a query embedder.
 */
export async function localSearch(query: string, ownerId: string, category?: string, topK = 8): Promise<LocalHit[]> {
  await ensureStarterIndexed();
  const own = await store().listTenantIndexes(ownerId);
  const books = [...own, ...(ownerId === STARTER_OWNER ? [] : await store().listTenantIndexes(STARTER_OWNER))].filter(
    (b) => !category || category === 'الكل' || b.category === category
  );
  if (books.length === 0) return [];
  const ranked = await rankChunks<BookChunk>({ query, books, topK });
  const byId = new Map(books.map((b) => [b.bookId, b]));
  return ranked.map((chunk) => {
    const book = byId.get(chunk.bookId);
    return {
      bookId: chunk.bookId,
      bookTitle: chunk.bookTitle,
      chunkId: chunk.chunkId,
      text: chunk.text,
      author: book?.author ?? '',
      category: book?.category ?? '',
      edition: book?.edition ?? '',
      volumeNumber: chunk.volumeNumber,
      fileUrl: chunk.fileUrl,
      pdfPageNumber: chunk.pdfPageNumber,
      printedPageNumber: chunk.printedPageNumber,
      section: chunk.section ?? null,
      score: chunk.score,
      matchedHeading: chunk.matchedHeading ?? null,
    };
  });
}
