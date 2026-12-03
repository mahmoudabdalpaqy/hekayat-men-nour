import fs from 'fs';
import { writeFileAtomic } from './atomicFile.ts';
import path from 'path';
import mammoth from 'mammoth';
import { embedLocal, LOCAL_EMBEDDING_MODEL_ID } from './localEmbeddings.ts';
import { embedTexts, ocrPdfWithGemini, type UsageMetrics } from './ai/AIOrchestrator.ts';
import {
  ensureTenantDirectories,
  getTenantPaths,
  isValidSafeTenantId,
} from './tenantRegistry.ts';

export const STARTER_OWNER_ID = 'starter';
export const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.resolve(process.cwd(), 'data');
export const UPLOADS_BOOKS_DIR = path.join(DATA_DIR, 'uploads', 'books');
export const AUDIO_DIR = path.join(DATA_DIR, 'audio');
export const VIDEOS_DIR = path.join(DATA_DIR, 'videos');
export const INDEX_DIR = path.join(DATA_DIR, 'index');

export interface BookChunk {
  chunkId: string;
  bookId: string;
  ownerId: string;
  bookTitle: string;
  author: string;
  category: string;
  edition: string;
  volumeNumber: number;
  pdfPageNumber: number;
  printedPageNumber: string | null;
  fileUrl: string;
  text: string;
  normalizedText: string;
  embedding: number[];
  /** Short title-like lines that sit inside this chunk (txt/docx only), normalised. Used to rank chapter titles. */
  headings?: string[];
  /** The same lines as written in the book (display form, parallel to `headings`). */
  headingTexts?: string[];
  /** The chapter this chunk sits in: the last real heading at or before it (starter books carry real headings). */
  section?: string;
}

export interface BookIndexFile {
  bookId: string;
  ownerId: string;
  bookTitle: string;
  author: string;
  category: string;
  edition: string;
  fileUrl: string;
  fileType: 'pdf' | 'docx' | 'txt';
  totalPages: number;
  ocrUsed: boolean;
  chunks: BookChunk[];
  /** 2 = chunks carry headings. Older starter indexes are rebuilt. */
  indexVersion?: number;
  embeddingModel?: string;
  licence?: string;
  sourceUrl?: string;
  sourceName?: string;
}

export const GEMINI_EMBEDDING_MODEL_ID = 'gemini';

function embeddingProvider(): 'local' | 'gemini' | 'none' {
  if (process.env.EMBEDDING_PROVIDER?.trim().toLowerCase() === 'none') return 'none';
  return process.env.EMBEDDING_PROVIDER?.trim().toLowerCase() === 'gemini' ? 'gemini' : 'local';
}

/** Embeds with the configured provider; returns the model id so indexes remember how they were embedded. */
async function embedWithProvider(
  texts: string[],
  kind: 'query' | 'passage',
  model: string = embeddingProvider() === 'gemini' ? GEMINI_EMBEDDING_MODEL_ID : LOCAL_EMBEDDING_MODEL_ID
): Promise<number[][]> {
  return model === LOCAL_EMBEDDING_MODEL_ID ? embedLocal(texts, kind) : embedTexts(texts);
}

export function normalizeArabic(input: string): string {
  return input
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function detectPrintedPageFromText(pageText: string): string | null {
  const lines = pageText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;

  const candidates = [lines[0], lines[lines.length - 1]];
  for (const line of candidates) {
    const match = line.match(/^(?:ص\s*[:.]?\s*|صفحة\s*[:.]?\s*|\(?)\s*([0-9\u0660-\u0669]{1,5})\s*\)?$/);
    if (match) {
      return match[1];
    }
  }
  return null;
}

export const INDEX_VERSION = 4;

/** A line that could be a chapter title: 2 to 7 words, at most 45 chars, no digits or poetry/markup marks. Wrapped line fragments also match, so the ranking only trusts a heading the query covers (see headingBoost). */
export function headingCandidates(pageText: string): Array<{ norm: string; text: string }> {
  const out: Array<{ norm: string; text: string }> = [];
  for (const raw of pageText.split('\n')) {
    const line = raw.trim();
    if (line.length < 4 || line.length > 45 || /[\d%@$#:]/.test(line)) continue;
    const words = line.split(/\s+/).length;
    if (words < 2 || words > 7) continue;
    out.push({ norm: normalizeArabic(line), text: line });
  }
  return out;
}

/** +0.5 when the query phrase makes up at least half of a short title-like line in the chunk. Returns the matched heading. */
export function headingBoost(normalizedQuery: string, headings: string[] | undefined, headingTexts?: string[]): { boost: number; heading: string | null } {
  const q = normalizedQuery.trim();
  if (!headings || q.length < 4) return { boost: 0, heading: null };
  for (let i = 0; i < headings.length; i++) {
    const h = headings[i];
    if (h.includes(q) && q.length / h.length >= 0.5) return { boost: 0.5, heading: headingTexts?.[i] ?? h };
  }
  return { boost: 0, heading: null };
}

/** Groups paragraphs into blocks of about maxChars, KEEPING the line breaks (so headings stay on their own line). An over-long paragraph is cut by splitIntoChunks. */
export function groupParagraphs(raw: string, maxChars: number): string[] {
  const blocks: string[] = [];
  let cur = '';
  for (const para of raw.split(/\n+/).map((x) => x.trim()).filter(Boolean)) {
    const pieces = para.length > maxChars ? splitIntoChunks(para, maxChars) : [para];
    for (const piece of pieces) {
      if (cur && cur.length + piece.length + 1 > maxChars) { blocks.push(cur); cur = ''; }
      cur = cur ? `${cur}\n${piece}` : piece;
    }
  }
  if (cur) blocks.push(cur);
  return blocks;
}

/** Rebuilds text lines from pdf.js items: a new line when the y position moves or the item ends a line. */
export function pdfItemsToLines(items: Array<{ str?: string; hasEOL?: boolean; transform?: number[] }>): string {
  const lines: string[] = [];
  let cur: string[] = [];
  let lastY: number | null = null;
  for (const it of items) {
    const y = it.transform?.[5] ?? null;
    if (cur.length > 0 && lastY !== null && y !== null && Math.abs(y - lastY) > 2) { lines.push(cur.join(' ')); cur = []; }
    if (it.str) cur.push(it.str);
    if (y !== null) lastY = y;
    if (it.hasEOL && cur.length > 0) { lines.push(cur.join(' ')); cur = []; }
  }
  if (cur.length > 0) lines.push(cur.join(' '));
  return lines.join('\n');
}

function splitIntoChunks(text: string, maxChars = 1400): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const chunks: string[] = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(clean.length, start + maxChars);
    if (end < clean.length) {
      const lastSpace = clean.lastIndexOf(' ', end);
      if (lastSpace > start + 400) end = lastSpace;
    }
    chunks.push(clean.slice(start, end).trim());
    start = end;
  }
  return chunks.filter(Boolean);
}

async function extractPdfPages(
  buffer: Buffer
): Promise<Array<{ pdfPageNumber: number; printedPageNumber: string | null; text: string; lineText?: string }>> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    disableFontFace: true,
  });
  const doc = await loadingTask.promise;
  const pages: Array<{ pdfPageNumber: number; printedPageNumber: string | null; text: string; lineText?: string }> = [];

  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    const strings = (content.items as Array<{ str?: string }>)
      .map((item) => item.str || '')
      .filter(Boolean);
    const pageText = strings.join(' ').replace(/\s+/g, ' ').trim();
    const rawLines = (content.items as Array<{ str?: string }>).map((item) => item.str || '').join('\n');
    pages.push({
      pdfPageNumber: i,
      printedPageNumber: detectPrintedPageFromText(rawLines),
      text: pageText,
      lineText: pdfItemsToLines(content.items as Array<{ str?: string; hasEOL?: boolean; transform?: number[] }>),
    });
  }

  return pages;
}

export async function indexUploadedBook(params: {
  bookId: string;
  ownerId: string;
  title: string;
  author: string;
  category: string;
  edition: string;
  volumesCount: number;
  fileBuffer: Buffer;
  fileName: string;
  fileType: 'pdf' | 'docx' | 'txt';
  fileUrl: string;
  forceOcr?: boolean;
  skipEmbeddings?: boolean;
  /** Real chapter headings of the source (page = 1-based page number). When given they replace the line-shape guess. */
  sectionHeadings?: Array<{ page: number; text: string }>;
  dataDir?: string;
}): Promise<{
  totalPages: number;
  chunksCount: number;
  ocrUsed: boolean;
  usage: UsageMetrics;
}> {
  if (!isValidSafeTenantId(params.ownerId) || !isValidSafeTenantId(params.bookId)) {
    throw new Error('معرّف المالك أو الكتاب غير صالح.');
  }

  const baseDir = params.dataDir || DATA_DIR;
  const tenantDirs = ensureTenantDirectories(baseDir, params.ownerId);

  let extractedPages: Array<{ pdfPageNumber: number; printedPageNumber: string | null; text: string; lineText?: string }> = [];
  let ocrUsed = false;
  let usage: UsageMetrics = { tokensUsed: 0, estimatedCostUsd: 0 };

  if (params.fileType === 'txt') {
    const rawText = params.fileBuffer.toString('utf8');
    const sections = rawText.split(/\f|\n{3,}/).filter((s) => s.trim().length > 0);
    const fallbackSections = sections.length > 0 ? sections : splitIntoChunks(rawText, 2400);
    extractedPages = fallbackSections.map((text, idx) => ({
      pdfPageNumber: idx + 1,
      printedPageNumber: detectPrintedPageFromText(text),
      text: text.trim(),
    }));
  } else if (params.fileType === 'docx') {
    const res = await mammoth.extractRawText({ buffer: params.fileBuffer });
    const rawText = res.value || '';
    const sections = groupParagraphs(rawText, 2200);
    extractedPages = sections.map((text, idx) => ({
      pdfPageNumber: idx + 1,
      printedPageNumber: detectPrintedPageFromText(text),
      text,
    }));
  } else if (params.fileType === 'pdf') {
    extractedPages = await extractPdfPages(params.fileBuffer);
    const totalChars = extractedPages.reduce((acc, p) => acc + p.text.length, 0);
    const avgChars = extractedPages.length > 0 ? totalChars / extractedPages.length : 0;

    if (params.forceOcr || avgChars < 45) {
      if (params.forceOcr || totalChars === 0 || process.env.GEMINI_API_KEY) {
        try {
          const ocrResult = await ocrPdfWithGemini(params.fileBuffer, 'application/pdf', params.title);
          if (ocrResult.pages.length > 0) {
            extractedPages = ocrResult.pages;
            ocrUsed = true;
            usage = ocrResult.usage;
          }
        } catch (err) {
          if (params.forceOcr || totalChars === 0) {
            throw err;
          }
          console.warn('Optional PDF OCR skipped, keeping pdfjs extracted text:', err);
        }
      }
    }
  }

  if (extractedPages.length === 0) {
    extractedPages = [
      {
        pdfPageNumber: 1,
        printedPageNumber: null,
        text: params.title,
      },
    ];
  }

  const rawChunks: Array<Omit<BookChunk, 'embedding'>> = [];
  const totalPages = extractedPages.length;
  const pagesPerVolume = Math.max(1, Math.ceil(totalPages / Math.max(1, params.volumesCount)));

  const realHeads = new Map<number, Array<{ norm: string; text: string }>>();
  for (const h of params.sectionHeadings ?? []) {
    const list = realHeads.get(h.page) ?? [];
    list.push({ norm: normalizeArabic(h.text), text: h.text });
    realHeads.set(h.page, list);
  }
  let currentSection: string | undefined;

  for (const page of extractedPages) {
    const subChunks = splitIntoChunks(page.text, 1400);
    const vol = Math.min(params.volumesCount, Math.max(1, Math.ceil(page.pdfPageNumber / pagesPerVolume)));
    const pageHeads = params.sectionHeadings ? (realHeads.get(page.pdfPageNumber) ?? []) : headingCandidates(page.lineText ?? page.text);
    subChunks.forEach((chunkText, subIdx) => {
      const flat = normalizeArabic(chunkText);
      const inChunk = pageHeads.filter((h) => flat.includes(h.norm));
      if (params.sectionHeadings && inChunk.length > 0) currentSection = inChunk[inChunk.length - 1].text;
      rawChunks.push({
        ...(inChunk.length > 0 ? { headings: inChunk.map((h) => h.norm), headingTexts: inChunk.map((h) => h.text) } : {}),
        ...(currentSection ? { section: currentSection } : {}),
        chunkId: `${params.bookId}_p${page.pdfPageNumber}_${subIdx}`,
        bookId: params.bookId,
        ownerId: params.ownerId,
        bookTitle: params.title,
        author: params.author,
        category: params.category,
        edition: params.edition || 'غير محددة',
        volumeNumber: vol,
        pdfPageNumber: page.pdfPageNumber,
        printedPageNumber: page.printedPageNumber,
        fileUrl: params.fileUrl,
        text: chunkText,
        normalizedText: normalizeArabic(chunkText),
      });
    });
  }

  let embeddings: number[][] = [];
  try {
    // Local embeddings are slow on CPU: uploads index lexically at once and embed in the background.
    if (params.skipEmbeddings || embeddingProvider() !== 'gemini') throw new Error('embeddings skipped');
    embeddings = await embedWithProvider(rawChunks.map((c) => c.text), 'passage');
  } catch (err) {
    if (!params.skipEmbeddings && embeddingProvider() === 'gemini')
      console.warn('Embedding fallback (lexical RAG only):', err);
    embeddings = rawChunks.map(() => []);
  }

  const finalChunks: BookChunk[] = rawChunks.map((chunk, i) => ({
    ...chunk,
    embedding: embeddings[i] ?? [],
  }));

  const indexData: BookIndexFile = {
    bookId: params.bookId,
    ownerId: params.ownerId,
    bookTitle: params.title,
    author: params.author,
    category: params.category,
    edition: params.edition || 'غير محددة',
    fileUrl: params.fileUrl,
    fileType: params.fileType,
    totalPages,
    ocrUsed,
    chunks: finalChunks,
    indexVersion: INDEX_VERSION,
    embeddingModel: embeddings.some((e) => e.length > 0) ? GEMINI_EMBEDDING_MODEL_ID : undefined,
  };

  const indexFilePath = path.join(tenantDirs.indexes, `${params.bookId}.json`);
  writeFileAtomic(indexFilePath, JSON.stringify(indexData));

  return {
    totalPages,
    chunksCount: finalChunks.length,
    ocrUsed,
    usage,
  };
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

const ARABIC_STOPWORDS = new Set(
  ['في', 'من', 'ما', 'مع', 'على', 'عن', 'الى', 'الي', 'هذا', 'هذه', 'ذلك', 'تلك', 'التي', 'الذي', 'كان', 'كانت', 'ان', 'او', 'ثم', 'قد', 'لا', 'هو', 'هي', 'كيف', 'ماذا', 'لماذا', 'هل', 'عند', 'بعد', 'قبل', 'بين', 'كل', 'لم', 'لن', 'و']
);

export function lexicalArabicScore(normalizedQuery: string, normalizedDoc: string): number {
  const docTokens = new Set(normalizedDoc.split(' '));
  const queryTerms = normalizedQuery.split(' ').filter((w) => w.length >= 2 && !ARABIC_STOPWORDS.has(w));
  if (queryTerms.length === 0) return 0;
  let hits = 0;
  for (const term of queryTerms) {
    // whole-word match, or a match after one attached Arabic prefix (ال / و / ب / ل / ف / ك); never a bare substring
    if (docTokens.has(term) || docTokens.has(`ال${term}`) || [...'وبلفك'].some((p) => docTokens.has(p + term))) hits += 1;
  }
  const phraseBonus = queryTerms.length > 1 && (normalizedDoc.includes(normalizedQuery) || normalizedDoc.includes(queryTerms.join(" "))) ? 0.35 : 0;
  return hits / queryTerms.length + phraseBonus;
}

/**
 * Strictly loads ONLY books indexed inside `data/tenants/{ownerId}/indexes`.
 * Physically isolates one tenant's RAG search corpus from every other tenant.
 */
export function loadTenantIndexedBooks(ownerId: string, dataDir = DATA_DIR): BookIndexFile[] {
  if (!isValidSafeTenantId(ownerId)) return [];
  const tenantPaths = getTenantPaths(dataDir, ownerId);
  if (!fs.existsSync(tenantPaths.indexes)) return [];

  const files = fs.readdirSync(tenantPaths.indexes).filter((f) => f.endsWith('.json'));
  const books: BookIndexFile[] = [];
  for (const file of files) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(tenantPaths.indexes, file), 'utf8')) as BookIndexFile;
      if (parsed.ownerId === ownerId) {
        books.push(parsed);
      }
    } catch {
      // skip corrupted file
    }
  }
  return books;
}

/**
 * Looks up a book index strictly inside a given tenant's folder when ownerId is known,
 * or scans tenant index folders ONLY to resolve true ownership for 403 vs 404 checks.
 */
export function getBookIndex(bookId: string, ownerId?: string, dataDir = DATA_DIR): BookIndexFile | null {
  if (!isValidSafeTenantId(bookId)) return null;

  if (ownerId) {
    if (!isValidSafeTenantId(ownerId)) return null;
    const tenantPaths = getTenantPaths(dataDir, ownerId);
    const indexPath = path.join(tenantPaths.indexes, `${bookId}.json`);
    if (!fs.existsSync(indexPath)) return null;
    try {
      return JSON.parse(fs.readFileSync(indexPath, 'utf8')) as BookIndexFile;
    } catch {
      return null;
    }
  }

  const tenantsRoot = path.join(path.resolve(dataDir), 'tenants');
  if (fs.existsSync(tenantsRoot)) {
    for (const entry of fs.readdirSync(tenantsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !isValidSafeTenantId(entry.name)) continue;
      const idxPath = path.join(tenantsRoot, entry.name, 'indexes', `${bookId}.json`);
      if (fs.existsSync(idxPath)) {
        try {
          return JSON.parse(fs.readFileSync(idxPath, 'utf8')) as BookIndexFile;
        } catch {
          return null;
        }
      }
    }
  }

  return null;
}

export function deleteIndexedBook(bookId: string, ownerId?: string, dataDir = DATA_DIR): BookIndexFile | null {
  const existing = getBookIndex(bookId, ownerId, dataDir);
  if (!existing) return null;

  const tenantPaths = getTenantPaths(dataDir, existing.ownerId);
  const indexPath = path.join(tenantPaths.indexes, `${existing.bookId}.json`);
  if (fs.existsSync(indexPath)) {
    fs.unlinkSync(indexPath);
  }
  if (existing.fileUrl) {
    const rawName = path.basename(existing.fileUrl.split('?')[0]);
    const rawPath = path.join(tenantPaths.books, rawName);
    if (fs.existsSync(rawPath)) {
      fs.unlinkSync(rawPath);
    }
  }
  return existing;
}

export async function hybridSearchLibrary(params: {
  query: string;
  ownerId: string;
  category?: string;
  topK?: number;
  dataDir?: string;
}): Promise<Array<BookChunk & { score: number; matchedHeading?: string | null }>> {
  const books = [
    ...loadTenantIndexedBooks(params.ownerId, params.dataDir),
    ...(params.ownerId === STARTER_OWNER_ID ? [] : loadTenantIndexedBooks(STARTER_OWNER_ID, params.dataDir)),
  ].filter(
    (b) => !params.category || params.category === 'الكل' || b.category === params.category
  );

  const allChunks = books.flatMap((b) => b.chunks.map((c) => ({ chunk: c, model: b.embeddingModel ?? GEMINI_EMBEDDING_MODEL_ID })));
  if (allChunks.length === 0) return [];

  const normalizedQuery = normalizeArabic(params.query);
  // One query vector per embedding model that the searched books actually use (never mix dimensions).
  const queryVecs = new Map<string, number[]>();
  for (const model of new Set(allChunks.filter((c) => c.chunk.embedding.length > 0).map((c) => c.model))) {
    try {
      const res = await embedWithProvider([params.query], 'query', model);
      queryVecs.set(model, res[0] ?? []);
    } catch {
      queryVecs.set(model, []);
    }
  }

  const scored = allChunks.map(({ chunk, model }) => {
    const queryVec = queryVecs.get(model) ?? [];
    let sem = queryVec.length > 0 && chunk.embedding.length > 0 ? cosineSimilarity(queryVec, chunk.embedding) : 0;
    // e5 cosine scores sit in a narrow high band (~0.7-1.0); stretch to 0-1 so weights and threshold stay meaningful.
    if (model === LOCAL_EMBEDDING_MODEL_ID) sem = Math.max(0, (sem - 0.7) / 0.3);
    const lex = lexicalArabicScore(normalizedQuery, chunk.normalizedText);
    const titleBonus = normalizeArabic(chunk.bookTitle).includes(normalizedQuery) ? 0.2 : 0;
    const hb = headingBoost(normalizedQuery, chunk.headings, chunk.headingTexts);
    const score = (queryVec.length > 0 ? sem * 0.65 + lex * 0.35 + titleBonus : lex + titleBonus) + hb.boost;
    return { ...chunk, score, matchedHeading: hb.heading };
  });

  return scored
    .filter((item) => item.score > 0.12)
    .sort((a, b) => b.score - a.score)
    .slice(0, params.topK ?? 8);
}

export function getBookPageContent(
  bookId: string,
  pageNum: number,
  ownerId?: string,
  dataDir = DATA_DIR
): {
  ownerId: string;
  bookTitle: string;
  author: string;
  edition: string;
  fileUrl: string;
  fileType: string;
  totalPages: number;
  pdfPageNumber: number;
  printedPageNumber: string | null;
  text: string;
} | null {
  const book = getBookIndex(bookId, ownerId, dataDir);
  if (!book) return null;
  const pageChunks = book.chunks.filter((c) => c.pdfPageNumber === pageNum);
  const text = pageChunks.map((c) => c.text).join('\n\n') || 'لا يوجد نص مستخرج لهذه الصفحة.';
  return {
    ownerId: book.ownerId,
    bookTitle: book.bookTitle,
    author: book.author,
    edition: book.edition,
    fileUrl: book.fileUrl,
    fileType: book.fileType,
    totalPages: book.totalPages,
    pdfPageNumber: pageNum,
    printedPageNumber: pageChunks[0]?.printedPageNumber ?? null,
    text,
  };
}

export function getStorageStats(
  ownerId: string,
  dataDir = DATA_DIR
): {
  booksBytes: number;
  audioBytes: number;
  videosBytes: number;
  imagesBytes: number;
  exportsBytes: number;
  indexBytes: number;
  totalBytes: number;
  indexedBooksCount: number;
  indexedChunksCount: number;
} {
  const dirSize = (dir: string): number => {
    if (!fs.existsSync(dir)) return 0;
    return fs.readdirSync(dir).reduce((acc, f) => {
      const p = path.join(dir, f);
      const stat = fs.statSync(p);
      return acc + (stat.isFile() ? stat.size : 0);
    }, 0);
  };

  const tenantPaths = ensureTenantDirectories(dataDir, ownerId);
  const books = loadTenantIndexedBooks(ownerId, dataDir);
  const booksBytes = dirSize(tenantPaths.books);
  const audioBytes = dirSize(tenantPaths.audio);
  const videosBytes = dirSize(tenantPaths.videos);
  const imagesBytes = dirSize(tenantPaths.images);
  const exportsBytes = dirSize(tenantPaths.exports);
  const indexBytes = dirSize(tenantPaths.indexes);

  return {
    booksBytes,
    audioBytes,
    videosBytes,
    imagesBytes,
    exportsBytes,
    indexBytes,
    totalBytes: booksBytes + audioBytes + videosBytes + imagesBytes + exportsBytes + indexBytes,
    indexedBooksCount: books.length,
    indexedChunksCount: books.reduce((sum, b) => sum + b.chunks.length, 0),
  };
}

/**
 * Re-embeds already indexed books of one tenant with the given model (default: local e5, free).
 * Chunk text is already stored in the index, so no source file is needed. Skips books that already match.
 */
export async function reindexTenantEmbeddings(
  ownerId: string,
  dataDir = DATA_DIR,
  model: string = LOCAL_EMBEDDING_MODEL_ID,
  embedFn: (texts: string[], kind: 'query' | 'passage', model: string) => Promise<number[][]> = embedWithProvider,
  opts: { batchSize?: number; saveEvery?: number } = {}
): Promise<{ reindexed: string[]; skipped: string[] }> {
  const reindexed: string[] = [];
  const skipped: string[] = [];
  if (!isValidSafeTenantId(ownerId)) return { reindexed, skipped };
  const tenantPaths = getTenantPaths(dataDir, ownerId);
  if (!fs.existsSync(tenantPaths.indexes)) return { reindexed, skipped };
  for (const file of fs.readdirSync(tenantPaths.indexes).filter((f) => f.endsWith('.json'))) {
    const full = path.join(tenantPaths.indexes, file);
    let book: BookIndexFile;
    try {
      book = JSON.parse(fs.readFileSync(full, 'utf8')) as BookIndexFile;
    } catch {
      continue;
    }
    if (book.embeddingModel === model && book.chunks.every((c) => c.embedding.length > 0)) {
      skipped.push(book.bookId);
      continue;
    }
    // Progress is kept in a side file (never read by search) so a kill, a sleep or a restart resumes instead of starting the book again.
    const partialPath = `${full}.partial`;
    const sig = String(book.chunks.reduce((n, c) => n + c.text.length, 0)); // text changed since the partial was written: do not reuse it
    let vectors: number[][] = [];
    try {
      const part = JSON.parse(fs.readFileSync(partialPath, 'utf8')) as { model: string; chunkCount: number; sig?: string; vectors: number[][] };
      if (part.model === model && part.chunkCount === book.chunks.length && part.sig === sig && part.vectors.length <= book.chunks.length) vectors = part.vectors;
    } catch { /* no usable partial file: start from zero */ }
    const batchSize = opts.batchSize ?? 32;
    const saveEvery = opts.saveEvery ?? 160;
    let sinceSave = 0;
    const savePartial = () => writeFileAtomic(partialPath, JSON.stringify({ model, chunkCount: book.chunks.length, sig, vectors }));
    while (vectors.length < book.chunks.length) {
      const batch = book.chunks.slice(vectors.length, vectors.length + batchSize).map((c) => c.text);
      const got = await embedFn(batch, 'passage', model);
      if (got.length !== batch.length) throw new Error('embedder returned the wrong number of vectors');
      vectors.push(...got);
      sinceSave += got.length;
      if (sinceSave >= saveEvery) { savePartial(); sinceSave = 0; }
    }
    book.chunks.forEach((c, i) => {
      c.embedding = vectors[i] ?? [];
    });
    book.embeddingModel = model;
    writeFileAtomic(full, JSON.stringify(book));
    try { fs.unlinkSync(partialPath); } catch { /* none */ }
    reindexed.push(book.bookId);
  }
  return { reindexed, skipped };
}

/** Fire-and-forget local embedding of one tenant's books (used after upload). Never throws. */
export function embedTenantBooksInBackground(ownerId: string, dataDir = DATA_DIR): void {
  if (embeddingProvider() !== 'local') return;
  reindexTenantEmbeddings(ownerId, dataDir).catch((err) => console.warn('Background embedding failed (lexical search still works):', err));
}
