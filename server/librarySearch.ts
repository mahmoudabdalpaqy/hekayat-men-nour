/**
 * Library ranking: pure scoring over already-loaded book indexes.
 *
 * No Node built-ins and no I/O, so the same ranking runs on the server, in Electron and on the phone.
 * The caller supplies the books (from any BookIndexStorage adapter) and, only if semantic search is
 * wanted, a query embedder. With no embedder the ranking is lexical + heading/title boost, which is
 * exactly what the on-device build does until a model is downloaded.
 */
import { headingBoost, lexicalArabicScore, normalizeArabic } from './libraryCore.ts';

/** The local e5 model id. Lives here so the browser-safe module owns it; localEmbeddings re-exports it. */
export const LOCAL_MODEL_ID = 'local-e5-small';

export type EmbedKind = 'query' | 'passage';
export type QueryEmbedder = (texts: string[], kind: EmbedKind, model: string) => Promise<number[][]>;

export interface RankableChunk {
  chunkId: string;
  text: string;
  normalizedText: string;
  bookTitle: string;
  embedding: number[];
  headings?: string[];
  headingTexts?: string[];
}

export interface RankableBook<C extends RankableChunk = RankableChunk> {
  bookId: string;
  bookTitle: string;
  category: string;
  embeddingModel?: string;
  chunks: C[];
}

/** Below this a chunk is noise: it matched nothing, or only a weak fragment. */
export const MIN_SCORE = 0.12;

export async function rankChunks<C extends RankableChunk>(params: {
  query: string;
  books: RankableBook<C>[];
  topK?: number;
  embedQuery?: QueryEmbedder;
}): Promise<Array<C & { score: number; matchedHeading?: string | null }>> {
  // A stored index may be slim on purpose: the shipped starter bundle keeps bookTitle and normalizedText once per
  // book and drops them from every chunk to save megabytes. Fill them here so ranking never reads an undefined
  // string, whichever adapter loaded the book.
  const allChunks = params.books.flatMap((b) =>
    b.chunks.map((chunk) => ({
      chunk: {
        ...chunk,
        bookTitle: chunk.bookTitle ?? b.bookTitle,
        normalizedText: chunk.normalizedText ?? normalizeArabic(chunk.text ?? ''),
        embedding: chunk.embedding ?? [],
      } as C,
      model: b.embeddingModel ?? '',
    })),
  );
  if (allChunks.length === 0) return [];

  const normalizedQuery = normalizeArabic(params.query);
  // One query vector per embedding model the searched books actually use (never mix dimensions).
  const queryVecs = new Map<string, number[]>();
  if (params.embedQuery) {
    for (const model of new Set(allChunks.filter((c) => c.chunk.embedding.length > 0).map((c) => c.model))) {
      try {
        const res = await params.embedQuery([params.query], 'query', model);
        queryVecs.set(model, res[0] ?? []);
      } catch {
        queryVecs.set(model, []);
      }
    }
  }

  const scored = allChunks.map(({ chunk, model }) => {
    const queryVec = queryVecs.get(model) ?? [];
    let sem = queryVec.length > 0 && chunk.embedding.length > 0 ? cosine(queryVec, chunk.embedding) : 0;
    // e5 cosine scores sit in a narrow high band (~0.7-1.0); stretch to 0-1 so weights and threshold stay meaningful.
    if (model === LOCAL_MODEL_ID) sem = Math.max(0, (sem - 0.7) / 0.3);
    const lex = lexicalArabicScore(normalizedQuery, chunk.normalizedText);
    const titleBonus = normalizeArabic(chunk.bookTitle).includes(normalizedQuery) ? 0.2 : 0;
    const hb = headingBoost(normalizedQuery, chunk.headings, chunk.headingTexts);
    const score = (queryVec.length > 0 ? sem * 0.65 + lex * 0.35 + titleBonus : lex + titleBonus) + hb.boost;
    return { ...chunk, score, matchedHeading: hb.heading };
  });

  return scored
    .filter((item) => item.score > MIN_SCORE)
    .sort((a, b) => b.score - a.score)
    .slice(0, params.topK ?? 8);
}

function cosine(a: number[], b: number[]): number {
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
