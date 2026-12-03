/**
 * DEMO ONLY. Used by /api/stories/generate when DEMO_MODE=1 and no GEMINI_API_KEY is set.
 * No AI model is called. The "story" is a set of real passages cut from the books in the library, in book order,
 * each with its real citation (book, author, page). Nothing is paraphrased, invented or graded.
 * The real generation path (generateGroundedStory in gemini.ts) is untouched and still runs whenever a key exists.
 */
import type { BookChunk } from './libraryStore.ts';

export const DEMO_STORY_NOTE =
  'نسخة تجريبية: لم يُستخدم أي نموذج ذكاء اصطناعي. النص أدناه مقاطع حقيقية مقتطعة من الكتب المرفقة كما وردت، مرتبة بترتيب الكتاب، ومعها مرجع كل مقطع. اختيار المقاطع يتم بالبحث بالكلمات فقط، فقد يكون بعضها قريباً من الموضوع وليس عنه تماماً. لم يُقيَّم ثبوت أي رواية.';

/** Removes OpenITI markup (page markers, verse and quote tags) so the passage reads as plain text. */
export function cleanPassage(raw: string): string {
  return raw
    .replace(/^\s*ص\s*\d+\s*/u, '')
    .replace(/@(?:QB|QE|[A-Z]{1,4})@/g, ' ')
    .replace(/[%$#~|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const slice = text.slice(0, max);
  const lastSpace = slice.lastIndexOf(' ');
  return `${slice.slice(0, lastSpace > max * 0.6 ? lastSpace : max).trim()} …`;
}

export function buildDemoStory(prompt: string, chunks: Array<BookChunk & { score?: number }>) {
  // Only the best-scoring passages (the search already ranked them); weaker keyword matches are left out.
  const best = chunks.reduce((m, c) => Math.max(m, c.score ?? 0), 0);
  const top = chunks.filter((c) => (c.score ?? 0) >= best * 0.95).slice(0, 4);
  if (top.length === 0) return null;
  const ordered = [...top].sort((a, b) => a.bookId.localeCompare(b.bookId) || a.pdfPageNumber - b.pdfPageNumber);
  const cite = (c: BookChunk) =>
    `${c.bookTitle} - ${c.author} - ${c.printedPageNumber ? `ص ${c.printedPageNumber}` : `صفحة ${c.pdfPageNumber}`}`;

  const passages = ordered.map((c) => ({ chunk: c, text: cut(cleanPassage(c.text), 520) }));
  const storyText = passages.map((p, i) => `${i + 1}. «${p.text}»\n(${cite(p.chunk)})`).join('\n\n');

  const refs = new Map<string, {
    bookId: string | null; bookTitle: string; author: string; edition: string; volume: string; printedPage: string; pdfPage: number | null;
  }>();
  for (const c of ordered) {
    const key = `${c.bookId}-${c.pdfPageNumber}`;
    if (!refs.has(key)) {
      refs.set(key, {
        bookId: c.bookId,
        bookTitle: c.bookTitle,
        author: c.author,
        edition: c.edition || 'غير محددة',
        volume: String(c.volumeNumber),
        printedPage: c.printedPageNumber ?? 'غير متحقق منه',
        pdfPage: c.pdfPageNumber,
      });
    }
  }

  return {
    title: `نموذج تجريبي: مقاطع من المصادر عن «${prompt.slice(0, 60)}»`,
    summary: DEMO_STORY_NOTE,
    storyText,
    eventsWithCitations: passages.map((p) => ({
      event: cut(p.text, 140),
      citation: cite(p.chunk),
      authenticityGrade: 'لم يُقيَّم (نسخة تجريبية)',
    })),
    references: Array.from(refs.values()),
    insufficientSources: false,
    warningMessage: '',
    demo: true,
    usage: { tokensUsed: 0, estimatedCostUsd: 0 },
  };
}
