// Pure library engine: normalisation, chunking, heading detection and lexical/cosine scoring.
// No Node built-ins and no I/O here, so the same code runs in the server, the Electron
// shell and (later) on the phone. File access goes through the storage seam instead.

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

export function detectPrintedPageFromText(pageText: string): string | null {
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

export function headingBoost(normalizedQuery: string, headings: string[] | undefined, headingTexts?: string[]): { boost: number; heading: string | null } {
  const q = normalizedQuery.trim();
  if (!headings || q.length < 4) return { boost: 0, heading: null };
  for (let i = 0; i < headings.length; i++) {
    const h = headings[i];
    if (h.includes(q) && q.length / h.length >= 0.5) return { boost: 0.5, heading: headingTexts?.[i] ?? h };
  }
  return { boost: 0, heading: null };
}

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

/** Punctuation that really ends a sentence. A colon does not: it introduces a quote. */
const SENTENCE_END = /[.\u061F!?\u061B\u2026]/g;

/**
 * Cuts text into chunks of at most maxChars, preferring to cut where a sentence ends.
 * A chunk boundary in the middle of a sentence used to hand the summariser a fragment, and the
 * video then showed half a hadith. Cutting at a terminator keeps every sentence whole inside one
 * chunk; when no terminator is near the limit it still falls back to a word boundary.
 */
export function splitIntoChunks(text: string, maxChars = 1400): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const chunks: string[] = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(clean.length, start + maxChars);
    if (end < clean.length) {
      const window = clean.slice(start, end);
      let lastTerm = -1;
      for (const m of window.matchAll(SENTENCE_END)) {
        if (m.index !== undefined) lastTerm = m.index;
      }
      if (lastTerm > 400) {
        end = start + lastTerm + 1;
      } else {
        const lastSpace = clean.lastIndexOf(' ', end);
        if (lastSpace > start + 400) end = lastSpace;
      }
    }
    chunks.push(clean.slice(start, end).trim());
    start = end;
  }
  return chunks.filter(Boolean);
}

export function cosineSimilarity(a: number[], b: number[]): number {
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
