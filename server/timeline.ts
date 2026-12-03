import { Type } from './ai/AIOrchestrator.ts';
import { getGeminiClient, type UsageMetrics } from './ai/AIOrchestrator.ts';
import { MODELS } from './models.ts';
import { hybridSearchLibrary, normalizeArabic } from './libraryStore.ts';

export interface TimelineEvent {
  yearText: string; // date phrase exactly as written in the source
  yearHijri: number | null; // machine estimate, for ordering only
  event: string;
  quote: string; // verbatim from the source
  bookId: string;
  bookTitle: string;
  author: string;
  page: number; // page number as shown in the book viewer
  chunkId: string;
}

interface RawEvent {
  chunkId?: unknown;
  yearText?: unknown;
  yearHijri?: unknown;
  event?: unknown;
  quote?: unknown;
}

interface SourceChunk {
  chunkId: string;
  bookId: string;
  bookTitle: string;
  author: string;
  pdfPageNumber: number;
  text: string;
}

/** Keeps only events whose quote and date phrase literally appear in the cited chunk. Everything else is dropped. */
export function validateTimelineEvents(raw: RawEvent[], chunks: SourceChunk[]): TimelineEvent[] {
  const byId = new Map(chunks.map((c) => [c.chunkId, c]));
  const out: TimelineEvent[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    if (typeof r.chunkId !== 'string' || typeof r.quote !== 'string' || typeof r.yearText !== 'string' || typeof r.event !== 'string') continue;
    const chunk = byId.get(r.chunkId);
    if (!chunk) continue;
    const text = normalizeArabic(chunk.text);
    const quote = normalizeArabic(r.quote);
    const yearText = normalizeArabic(r.yearText);
    if (quote.length < 12 || quote.length > 400 || !text.includes(quote)) continue;
    if (yearText.length < 2 || !quote.includes(yearText)) continue;
    if (!r.event.trim()) continue;
    const key = `${chunk.chunkId}|${yearText}|${r.event.trim().slice(0, 40)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const y = typeof r.yearHijri === 'number' && Number.isFinite(r.yearHijri) && r.yearHijri > 0 && r.yearHijri < 1500 ? Math.round(r.yearHijri) : null;
    out.push({
      yearText: r.yearText.trim(),
      yearHijri: y,
      event: r.event.trim(),
      quote: r.quote.trim(),
      bookId: chunk.bookId,
      bookTitle: chunk.bookTitle,
      author: chunk.author,
      page: chunk.pdfPageNumber,
      chunkId: chunk.chunkId,
    });
  }
  return out.sort((a, b) => (a.yearHijri ?? 9999) - (b.yearHijri ?? 9999));
}

const TIMELINE_SYSTEM = `أنت محرّر خط زمني تاريخي يعمل على نصوص كتب فقط.
- استخرج فقط الأحداث التي يذكر النص صراحةً تاريخها (سنة هجرية أو عام أو شهر مع سنة).
- لكل حدث: chunkId للمقطع الذي ورد فيه، وyearText عبارة التاريخ كما كُتبت حرفياً في النص، وquote اقتباس حرفي كامل من النص (حتى 200 حرف) يتضمن عبارة التاريخ، وevent وصف قصير للحدث بكلماتك مبني على الاقتباس فقط.
- yearHijri رقم السنة الهجرية إن كان واضحاً من النص، وإلا null. لا تخمّن.
- ممنوع إضافة حدث أو تاريخ غير مذكور في النص. ممنوع وصف هيئة الأنبياء أو الصحابة.
- إن لم تجد أحداثاً مؤرخة فأعد قائمة فارغة.`;

export async function extractGroundedTimeline(params: {
  topic: string;
  ownerId: string;
  category?: string;
  dataDir?: string;
}): Promise<{ events: TimelineEvent[]; usage: UsageMetrics; consideredChunks: number }> {
  const matches = await hybridSearchLibrary({
    query: params.topic,
    ownerId: params.ownerId,
    category: params.category,
    topK: 10,
    dataDir: params.dataDir,
  });
  const usage: UsageMetrics = { tokensUsed: 0, estimatedCostUsd: 0 };
  if (matches.length === 0) return { events: [], usage, consideredChunks: 0 };

  const chunks: SourceChunk[] = matches.map((m) => ({
    chunkId: m.chunkId,
    bookId: m.bookId,
    bookTitle: m.bookTitle,
    author: m.author,
    pdfPageNumber: m.pdfPageNumber,
    text: m.text,
  }));
  const body = chunks.map((c) => `[chunkId: ${c.chunkId}]\n${c.text}`).join('\n\n---\n\n');
  const ai = getGeminiClient();
  const res = await ai.models.generateContent({
    model: MODELS.text,
    contents: `الموضوع: ${params.topic}\n\nالنصوص:\n${body}`,
    config: {
      systemInstruction: TIMELINE_SYSTEM,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          events: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                chunkId: { type: Type.STRING },
                yearText: { type: Type.STRING },
                yearHijri: { type: Type.INTEGER, nullable: true },
                event: { type: Type.STRING },
                quote: { type: Type.STRING },
              },
              required: ['chunkId', 'yearText', 'event', 'quote'],
            },
          },
        },
        required: ['events'],
      },
    },
  });
  usage.tokensUsed = (res as any).usageMetadata?.totalTokenCount ?? 0;
  let raw: RawEvent[] = [];
  try {
    raw = (JSON.parse((res.text ?? '{}').trim()) as { events?: RawEvent[] }).events ?? [];
  } catch {
    raw = [];
  }
  return { events: validateTimelineEvents(raw, chunks), usage, consideredChunks: chunks.length };
}
