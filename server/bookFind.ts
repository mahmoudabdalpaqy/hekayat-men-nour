/**
 * Search inside one open book (mandate 9). Arabic-aware: diacritics, alef/yaa/taa-marbuta variants and punctuation
 * are ignored when matching, but the snippet shown is the book's own text, untouched. Pure and local: no model.
 */
import { normalizeArabic } from './libraryCore.ts';

export interface FindChunk { pdfPageNumber: number; text: string }
export interface FindHit { page: number; count: number; snippet: string }
export interface FindResult { query: string; totalHits: number; pages: FindHit[]; truncated: boolean }

export const FIND_LIMITS = { minQuery: 2, maxQuery: 100, maxPages: 100, snippetRadius: 60 };

/** Normalised copy of `text` plus, for every normalised character, the index of the original character it came from. */
export function normalizeWithMap(text: string): { norm: string; map: number[] } {
  let norm = '';
  const map: number[] = [];
  let lastSpace = true;
  for (let i = 0; i < text.length; i++) {
    const piece = normalizeArabic(text[i]);
    if (piece === '') {
      // Diacritics vanish; whitespace and punctuation collapse into one space (normalizeArabic trims a lone space to '').
      if (/[\s\p{P}\p{S}]/u.test(text[i]) && !lastSpace) { norm += ' '; map.push(i); lastSpace = true; }
      continue;
    }
    for (const ch of piece) { norm += ch; map.push(i); }
    lastSpace = piece === ' ';
  }
  return { norm, map };
}

export function findInBook(chunks: FindChunk[], rawQuery: string): FindResult {
  const query = String(rawQuery ?? '').slice(0, FIND_LIMITS.maxQuery);
  const q = normalizeArabic(query);
  if (q.length < FIND_LIMITS.minQuery) return { query, totalHits: 0, pages: [], truncated: false };
  const byPage = new Map<number, string[]>();
  for (const c of chunks) { const a = byPage.get(c.pdfPageNumber) ?? []; a.push(c.text); byPage.set(c.pdfPageNumber, a); }
  const pages: FindHit[] = [];
  let total = 0;
  for (const page of [...byPage.keys()].sort((a, b) => a - b)) {
    const text = byPage.get(page)!.join('\n\n');
    const { norm, map } = normalizeWithMap(text);
    let count = 0; let first = -1;
    for (let at = norm.indexOf(q); at !== -1; at = norm.indexOf(q, at + q.length)) { count++; if (first < 0) first = at; }
    if (!count) continue;
    total += count;
    const start = Math.max(0, (map[first] ?? 0) - FIND_LIMITS.snippetRadius);
    const end = Math.min(text.length, (map[Math.min(first + q.length - 1, map.length - 1)] ?? 0) + FIND_LIMITS.snippetRadius);
    const snippet = `${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${end < text.length ? '…' : ''}`;
    pages.push({ page, count, snippet });
  }
  return { query, totalHits: total, pages: pages.slice(0, FIND_LIMITS.maxPages), truncated: pages.length > FIND_LIMITS.maxPages };
}
