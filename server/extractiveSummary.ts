/**
 * Extractive summaries: the only summariser the app ships while the zero-cost lock is on.
 *
 * Rules this file must keep (owner's rule, 2026-12-05):
 *  - No model, no network, no cost. Pure functions over text that is already indexed.
 *  - Every line of a summary is a sentence copied verbatim from the book, never a paraphrase, so nothing can be
 *    invented or attributed to someone who did not say it.
 *  - Every line carries its page and the chunk it came from, so "where is this from?" always has an answer.
 * No Node built-ins here: the same code has to run inside the desktop shell and (later) a device bundle.
 */
import { normalizeArabic } from './libraryCore.ts';

/** Arabic function words that say nothing about a topic; ignored when a reader asks about something specific. */
const FOCUS_STOPWORDS = new Set([
  'الي', 'علي', 'في', 'عن', 'من', 'مع', 'هذا', 'هذه', 'ذلك', 'تلك', 'التي', 'الذي', 'الذين',
  'كان', 'كانت', 'قال', 'قالت', 'ثم', 'بعد', 'قبل', 'بين', 'كل', 'بعض', 'ما', 'لا', 'ان', 'انه',
  'انها', 'او', 'اي', 'حتي', 'عند', 'عندما', 'حيث', 'كما', 'لكن', 'هو', 'هي', 'هم', 'نحن',
]);

export interface SummarySource {
  chunkId: string;
  text: string;
  pdfPageNumber: number;
  printedPageNumber: string | null;
  section?: string;
  headings?: string[];
}

export interface SummaryLine {
  /** The sentence exactly as it appears in the book. */
  text: string;
  chunkId: string;
  pdfPageNumber: number;
  printedPageNumber: string | null;
  section: string | null;
  /** Position of the sentence inside its chunk, so the reader can highlight it. */
  charStart: number;
  charEnd: number;
  score: number;
}

export interface SummaryResult {
  method: 'extractive-tfidf';
  lines: SummaryLine[];
  pagesUsed: number[];
  /** True when the selection stopped because of the length cap, not because the text ran out. */
  truncated: boolean;
  /** Sentences that were considered, for an honest "read 1 of 40 sentences" note. */
  considered: number;
}

export interface SummaryOptions {
  maxSentences?: number;
  maxChars?: number;
  /** Only summarise these pdf pages (inclusive), e.g. a chapter or a page range. */
  fromPage?: number;
  toPage?: number;
  /** Focus the summary on a topic: sentences are scored against this text instead of the whole document. */
  topic?: string;
  /** Sentences shorter than this are noise (page numbers, running heads). */
  minSentenceChars?: number;
  /** A sentence longer than this is a paragraph, not a summary line: it is skipped. */
  maxSentenceChars?: number;
}

/** Arabic-aware sentence splitting. Keeps the sentence text exactly as written. */
export function splitSentences(text: string): Array<{ text: string; start: number; end: number }> {
  const out: Array<{ text: string; start: number; end: number }> = [];
  const boundary = /[.؟!?؛:\n]+/g;
  let last = 0;
  let m: RegExpExecArray | null;
  const push = (from: number, to: number) => {
    const raw = text.slice(from, to);
    const lead = raw.length - raw.trimStart().length;
    const trimmed = raw.trim();
    if (trimmed) out.push({ text: trimmed, start: from + lead, end: from + lead + trimmed.length });
  };
  while ((m = boundary.exec(text))) {
    push(last, m.index + m[0].length);
    last = m.index + m[0].length;
  }
  push(last, text.length);
  return out;
}

/** Term frequencies of a normalised sentence, used for the TF-IDF weights. */
function termCounts(normalized: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const word of normalized.split(' ')) {
    if (word.length < 3) continue;
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return counts;
}

/**
 * Score and select sentences. The document frequency is computed over the sentences being summarised, so the
 * same book gives the same summary every time: no randomness, no sampling.
 */
/**
 * Six summary levels (mandate 10): level 1 is a handful of sentences, level 6 covers the most ground.
 * The caps are the only difference between levels, so a longer level always contains the shorter one's
 * kind of material, never invented text.
 */
export const SUMMARY_LEVELS: ReadonlyArray<{ level: number; maxSentences: number; maxChars: number }> = [
  { level: 1, maxSentences: 3, maxChars: 450 },
  { level: 2, maxSentences: 5, maxChars: 750 },
  { level: 3, maxSentences: 7, maxChars: 1100 },
  { level: 4, maxSentences: 10, maxChars: 1600 },
  { level: 5, maxSentences: 14, maxChars: 2200 },
  { level: 6, maxSentences: 20, maxChars: 3000 },
];

/** Caps for a requested level; anything outside 1-6 falls back to level 3. */
export function summaryLevel(level: number | undefined): { level: number; maxSentences: number; maxChars: number } {
  const found = SUMMARY_LEVELS.find((l) => l.level === level);
  return found ?? SUMMARY_LEVELS[2];
}

/**
 * Poetry lines and OCR debris score high on rare words but read as noise in a summary.
 * A line with several verse separators (% $ * |), mostly non-Arabic characters, or fewer than four
 * words is not a sentence worth quoting: skip it. Prose is what a reader can act on.
 */
export function looksLikeVerseOrNoise(text: string): boolean {
  const markers = (text.match(/[%$*|]/g) ?? []).length;
  if (markers >= 2) return true;
  const letters = (text.match(/[\u0600-\u06FF]/g) ?? []).length;
  if (letters < text.length * 0.5) return true;
  const words = text.trim().split(/\s+/).filter((w) => w.length >= 2);
  return words.length < 4;
}

export function summariseExtractive(sources: SummarySource[], options: SummaryOptions = {}): SummaryResult {
  const maxSentences = options.maxSentences ?? 7;
  const maxChars = options.maxChars ?? 1200;
  const minSentenceChars = options.minSentenceChars ?? 40;
  const maxSentenceChars = options.maxSentenceChars ?? 400;
  const focus = options.topic ? normalizeArabic(options.topic) : '';

  const inRange = sources.filter((s) => {
    if (options.fromPage !== undefined && s.pdfPageNumber < options.fromPage) return false;
    if (options.toPage !== undefined && s.pdfPageNumber > options.toPage) return false;
    return true;
  });

  type Candidate = SummaryLine & { tokens: Map<string, number>; length: number };
  const candidates: Candidate[] = [];
  for (const source of inRange) {
    for (const sentence of splitSentences(source.text)) {
      if (sentence.text.length < minSentenceChars) continue;
      if (looksLikeVerseOrNoise(sentence.text)) continue;
      // A summary line has to be readable at a glance: a whole paragraph is not one.
      if (sentence.text.length > maxSentenceChars) continue;
      const tokens = termCounts(normalizeArabic(sentence.text));
      if (tokens.size === 0) continue;
      candidates.push({
        text: sentence.text,
        chunkId: source.chunkId,
        pdfPageNumber: source.pdfPageNumber,
        printedPageNumber: source.printedPageNumber,
        section: source.section ?? null,
        charStart: sentence.start,
        charEnd: sentence.end,
        score: 0,
        tokens,
        length: sentence.text.length,
      });
    }
  }
  if (candidates.length === 0) {
    return { method: 'extractive-tfidf', lines: [], pagesUsed: [], truncated: false, considered: 0 };
  }

  const df = new Map<string, number>();
  for (const c of candidates) for (const term of c.tokens.keys()) df.set(term, (df.get(term) ?? 0) + 1);
  const total = candidates.length;
  const idf = (term: string) => Math.log(1 + total / (1 + (df.get(term) ?? 0)));

  // Function words carry no topic. Without this, a question about something the book never mentions still
  // "matches" on a word like إلى that sits in almost every sentence, and the empty answer below never triggers.
  const focusTerms = new Set(focus.split(' ').filter((w) => w.length >= 3 && !FOCUS_STOPWORDS.has(w)));
  // Mandate 20.5, "absence of evidence": when the reader asks about a topic, and not one sentence in the book
  // carries a word from it, the honest answer is an empty summary. Ranking unrelated sentences would look like
  // the book answered the question when it did not.
  if (focusTerms.size > 0 && !candidates.some((c) => [...c.tokens.keys()].some((t) => focusTerms.has(t)))) {
    return { method: 'extractive-tfidf', lines: [], pagesUsed: [], truncated: false, considered: candidates.length };
  }
  for (const c of candidates) {
    let score = 0;
    for (const [term, count] of c.tokens) {
      const weight = (count / c.length) * idf(term);
      score += focusTerms.size === 0 ? weight : focusTerms.has(term) ? weight * 3 : weight * 0.2;
    }
    if (c.section) score *= 1.05;
    c.score = score;
  }

  const ranked = [...candidates].sort((a, b) => b.score - a.score || a.charStart - b.charStart);
  const chosen: Candidate[] = [];
  const seen = new Set<string>();
  let chars = 0;
  let truncated = false;
  for (const c of ranked) {
    if (chosen.length >= maxSentences) { truncated = true; break; }
    const key = normalizeArabic(c.text);
    if (seen.has(key)) continue;
    if (chars + c.text.length > maxChars) { truncated = true; continue; }
    chosen.push(c);
    seen.add(key);
    chars += c.text.length;
  }

  chosen.sort((a, b) => (a.pdfPageNumber - b.pdfPageNumber) || (a.chunkId.localeCompare(b.chunkId)) || (a.charStart - b.charStart));

  const pagesUsed = [...new Set(chosen.map((c) => c.pdfPageNumber))].sort((a, b) => a - b);
  return {
    method: 'extractive-tfidf',
    lines: chosen.map(({ tokens: _tokens, length: _length, ...line }) => line),
    pagesUsed,
    truncated,
    considered: candidates.length,
  };
}
