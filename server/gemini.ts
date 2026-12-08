import { GoogleGenAI, Type } from '@google/genai';
import { assertExternalAllowed, authorizeExternal, externalAllowed, geminiModelAllowed, recordQuotaExhausted, isZeroCostLocked } from './costPolicy.ts';
import { MODELS, MODEL_FALLBACKS } from './models.ts';
import { enforceVisualPromptPolicy } from './depictionPolicy.ts';
import { callGroq, groqEnabled, isGroqCompatible } from './groq.ts';
import { PublicError } from './publicError.ts';
import { assertEgyptianNarration } from './dialect.ts';
import type { BookChunk } from './libraryStore.ts';
import type { StudioScene } from './studioSceneTypes.ts';
import { normalizeArabic } from './libraryStore.ts';

const QUOTA_RE = /"code":\s*429|RESOURCE_EXHAUSTED|\b429\b/;
const isQuotaError = (err: unknown) => (err as { status?: number })?.status === 429 || QUOTA_RE.test(String((err as { message?: string })?.message ?? err));

/** Every real request to Gemini goes through here: gate + count + model allow-list, and a 429 stops everything until the next UTC day. */
async function guardedRequest<T>(model: string, run: () => Promise<T>): Promise<T> {
  if (!geminiModelAllowed(model)) {
    throw new PublicError(`الموديل "${model}" غير مدرج في ZERO_COST_GEMINI_MODELS، فلم يُرسل أي طلب. أضف إليه فقط الموديلات التي تأكدت أنها ضمن الطبقة المجانية.`);
  }
  authorizeExternal('gemini'); // locked / daily cap / quota breaker: refuses BEFORE the request, and counts it
  try {
    return await run();
  } catch (err) {
    if (isQuotaError(err)) {
      recordQuotaExhausted('gemini', String((err as { message?: string })?.message ?? err));
      assertExternalAllowed('gemini'); // throws the Arabic "free quota is over, stopped until tomorrow" message
    }
    throw err;
  }
}

let cachedClient: GoogleGenAI | null = null;
export function resetGeminiClientForTests(): void { cachedClient = null; }

/** Test-only escape hatch: a LOCAL fake server. Any non-loopback host is ignored, so a key can never be sent to another host this way. */
function testBaseUrl(): string | undefined {
  const u = process.env.GEMINI_TEST_BASE_URL;
  if (!u) return undefined;
  try { const h = new URL(u).hostname; return h === '127.0.0.1' || h === 'localhost' ? u : undefined; } catch { return undefined; }
}

export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    // Under the zero-cost lock the right message is "switched off", never "add a key": nobody should unlock it.
    if (isZeroCostLocked()) throw new PublicError('هذه الميزة متوقفة لأن قفل الصفر تكلفة مفعّل في هذا التطبيق، فلا تعمل أي خدمة ذكاء اصطناعي خارجية.');
    throw new PublicError('مفتاح Gemini غير مضبوط، فلا يمكن استخدام الذكاء الاصطناعي. أضف GEMINI_API_KEY في ملف .env ثم أعد تشغيل التطبيق.');
  }
  assertExternalAllowed('gemini'); // ZERO_COST_LOCKED gate, quota breaker and cap: refuses instead of silently calling a billable service
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        apiVersion: 'v1beta',
        ...(testBaseUrl() ? { baseUrl: testBaseUrl() } : {}),
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    const models = cachedClient.models;
    const original = models.generateContent.bind(models);
    const originalEmbed = models.embedContent.bind(models);
    (models as any).embedContent = (params: any) => guardedRequest(params.model, () => originalEmbed(params));
    // 503 (busy): retry, each attempt counted. 404 (model missing): next LISTED model. 429 (quota): STOP, no fallback model, no other provider.
    (models as any).generateContent = async (params: any) => {
      const chain: string[] = [params.model, ...MODEL_FALLBACKS.filter((m) => m !== params.model)];
      let lastErr: unknown;
      for (const model of chain) {
        if (!geminiModelAllowed(model)) continue; // a fallback that is not on the owner's free-tier list is never tried
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            return await guardedRequest(model, () => original({ ...params, model }));
          } catch (err) {
            lastErr = err;
            if (err instanceof PublicError) throw err; // gate refusal or quota stop: do not go on
            const msg = String((err as any)?.message ?? err);
            if (/"code":\s*503|UNAVAILABLE/.test(msg)) {
              await new Promise((r) => setTimeout(r, Number(process.env.GEMINI_RETRY_BASE_MS ?? 2000) * 2 ** attempt));
              continue;
            }
            break; // 404 or other: next listed model
          }
        }
        // لا نبدّل الموديل في طلبات الصوت لأن البدائل ليست موديلات صوت
        if (params.config?.responseModalities) break;
      }
      if (lastErr === undefined) {
        throw new PublicError(`الموديل "${params.model}" غير مدرج في ZERO_COST_GEMINI_MODELS، فلم يُرسل أي طلب.`);
      }
      // Groq as a second text provider only when the owner allowed it AND it is not a quota stop (quota stops throw above).
      if (groqEnabled() && isGroqCompatible(params)) {
        try {
          const r = await callGroq(params);
          console.warn(`Gemini unavailable, answered by Groq (${r.model}).`);
          return r as any;
        } catch (groqErr) {
          console.warn('Groq fallback failed:', groqErr instanceof Error ? groqErr.message : groqErr);
        }
      }
      throw lastErr;
    };
  }
  return cachedClient;
}

export interface UsageMetrics {
  tokensUsed: number;
  estimatedCostUsd: number;
}

function estimateUsage(response: { usageMetadata?: { totalTokenCount?: number } }): UsageMetrics {
  const tokensUsed = response.usageMetadata?.totalTokenCount ?? 0;
  const estimatedCostUsd = Number(((tokensUsed / 1_000_000) * 0.15).toFixed(6));
  return { tokensUsed, estimatedCostUsd };
}

export async function ocrPdfWithGemini(
  fileBuffer: Buffer,
  mimeType: string,
  bookTitle: string
): Promise<{ pages: Array<{ pdfPageNumber: number; printedPageNumber: string | null; text: string }>; usage: UsageMetrics }> {
  const ai = getGeminiClient();
  const base64Data = fileBuffer.toString('base64');

  const response = await ai.models.generateContent({
    model: MODELS.text,
    contents: {
      parts: [
        {
          inlineData: {
            mimeType,
            data: base64Data,
          },
        },
        {
          text: `أنت متخصص في القراءة الضوئية (OCR) للكتب والمخطوطات الإسلامية العربية.
استخرج النص العربي بدقة من كل صفحة في هذا الملف (${bookTitle}).
لكل صفحة:
1. حدد رقم صفحة الملف (pdfPageNumber) بدءاً من 1.
2. إذا ظهر رقم صفحة مطبوع بوضوح في ترويسة أو تذييل الصفحة فاكتبه في printedPageNumber، وإذا لم يظهر أو لم تكن متأكداً فاجعله null (لا تخمن أبداً).
3. انقل النص العربي كاملاً كما هو دون تلخيص أو إضافة.`,
        },
      ],
    },
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          pages: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                pdfPageNumber: { type: Type.INTEGER },
                printedPageNumber: { type: Type.STRING, nullable: true },
                text: { type: Type.STRING },
              },
              required: ['pdfPageNumber', 'text'],
            },
          },
        },
        required: ['pages'],
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '{"pages":[]}').trim()) as {
    pages: Array<{ pdfPageNumber: number; printedPageNumber?: string | null; text: string }>;
  };

  return {
    pages: (parsed.pages || []).map((p, idx) => ({
      pdfPageNumber: p.pdfPageNumber || idx + 1,
      printedPageNumber: p.printedPageNumber && p.printedPageNumber.trim() ? p.printedPageNumber.trim() : null,
      text: p.text || '',
    })),
    usage: estimateUsage(response),
  };
}

export async function embedTexts(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const ai = getGeminiClient();
  const vectors: number[][] = [];
  const batchSize = 20;

  for (let i = 0; i < texts.length; i += batchSize) {
    const batch = texts.slice(i, i + batchSize).map((t) => t.slice(0, 6000));
    const res = await ai.models.embedContent({
      model: MODELS.embedding,
      contents: batch,
    });
    const embeddings = res.embeddings ?? [];
    for (const emb of embeddings) {
      vectors.push(emb.values ?? []);
    }
  }
  return vectors;
}

export async function synthesizeRagAnswer(
  query: string,
  chunks: BookChunk[]
): Promise<{ summary: string; hasInsufficientEvidence: boolean; usage: UsageMetrics }> {
  if (chunks.length === 0) {
    return {
      summary: 'لم يُعثر في الكتب المرفوعة حالياً على نصوص تطابق سؤالك بدقة. يرجى رفع المراجع المتخصصة أو تعديل صيغة البحث.',
      hasInsufficientEvidence: true,
      usage: { tokensUsed: 0, estimatedCostUsd: 0 },
    };
  }

  if (!process.env.GEMINI_API_KEY || !externalAllowed('gemini')) {
    const topCitations = chunks
      .slice(0, 3)
      .map((c) => `${c.bookTitle} (${c.author} - صفحة ${c.pdfPageNumber})`)
      .join('، ');
    return {
      summary: `تم العثور على ${chunks.length} موضع مطابق في مكتبتك: ${topCitations}.`,
      hasInsufficientEvidence: false,
      usage: { tokensUsed: 0, estimatedCostUsd: 0 },
    };
  }

  const ai = getGeminiClient();

  const contextStr = chunks
    .map(
      (c, i) =>
        `[مصدر ${i + 1}]
الكتاب: ${c.bookTitle}
المؤلف: ${c.author}
الطبعة: ${c.edition || 'غير محددة'}
الجزء: ${c.volumeNumber}
صفحة PDF: ${c.pdfPageNumber}
الصفحة المطبوعة: ${c.printedPageNumber ?? 'غير متحقق منه'}
النص الأصلي:
${c.text}`
    )
    .join('\n\n---\n\n');

  const response = await ai.models.generateContent({
    model: MODELS.text,
    contents: `السؤال: ${query}\n\nالمصادر المستخرجة من المكتبة:\n${contextStr}`,
    config: {
      systemInstruction: `أنت باحث متخصص في التحقق من المصادر الإسلامية.
القواعد الصارمة:
1. اعتمد حصراً على النصوص الأصلية المرفقة أدناه ولا تخترع أي كتاب أو مؤلف أو رقم صفحة.
2. ميّز بوضوح في إجابتك بين النص الأصلي وبين ملخصك التوضيحي.
3. إذا كانت الصفحة المطبوعة مذكورة بأنها "غير متحقق منه"، فاذكر ذلك بوضوح ولا تخمن رقم صفحة مطبوع.
4. إذا اختلفت الروايات بين المصادر فأظهر الاختلاف بأمانة علمية.
5. لا تجزم بصحة حديث أو ضعفه إلا إذا ورد حكم حديثي موثق داخل النص المرفق نفسه.
أجب بملخص علمي موجز ودقيق باللغة العربية الفصحى.`,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          summary: { type: Type.STRING },
          hasInsufficientEvidence: { type: Type.BOOLEAN },
        },
        required: ['summary', 'hasInsufficientEvidence'],
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '{}').trim()) as {
    summary?: string;
    hasInsufficientEvidence?: boolean;
  };

  return {
    summary: parsed.summary || 'تعذر صياغة ملخص من المقاطع المستخرجة.',
    hasInsufficientEvidence: Boolean(parsed.hasInsufficientEvidence),
    usage: estimateUsage(response),
  };
}

export async function splitStoryIntoEvents(
  storyTitle: string,
  storyText: string
): Promise<{ events: string[]; usage: UsageMetrics }> {
  const ai = getGeminiClient();
  const response = await ai.models.generateContent({
    model: MODELS.text,
    contents: `عنوان القصة: ${storyTitle}\n\nنص القصة:\n${storyText}`,
    config: {
      systemInstruction: `قسّم القصة الإسلامية التالية إلى قائمة من الأحداث والوقائع والمعلومات المستقلة القابلة للتحقق التاريخي والحديثي. اجعل كل حدث جملة واضحة ومحددة. الحد الأقصى 12 حدثاً رئيسياً.`,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          events: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
        },
        required: ['events'],
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '{"events":[]}').trim()) as { events?: string[] };
  return {
    events: (parsed.events || []).slice(0, 12),
    usage: estimateUsage(response),
  };
}

export interface VerifiedEventReport {
  event: string;
  classification:
    | 'ثابتة بدليل موثوق'
    | 'صحيحة أو مقبولة وفق المصدر المعتمد'
    | 'ضعيفة الرواية'
    | 'مختلف فيها بين العلماء'
    | 'غير مثبتة في المصادر المتاحة'
    | 'مخالفة لمصدر موثوق';
  sourceBook: string;
  author: string;
  edition: string;
  volume: string;
  printedPage: string;
  pdfPage: number | null;
  bookId: string | null;
  originalExcerpt: string;
  notes: string;
}

export interface VerificationResult {
  verificationEvents: VerifiedEventReport[];
  verifiedRatio: number;
  needsCorrectionEvents: string[];
  unverifiedEvents: string[];
  suggestions: string[];
  narrationsDifferNote: string;
  references: Array<{
    bookId: string | null;
    bookTitle: string;
    author: string;
    edition: string;
    volume: string;
    printedPage: string;
    pdfPage: number | null;
  }>;
  revisedText: string;
  usage: UsageMetrics;
}

export async function verifyEventsAgainstEvidence(
  storyTitle: string,
  storyText: string,
  eventsWithChunks: Array<{ event: string; chunks: BookChunk[] }>
): Promise<VerificationResult> {
  const ai = getGeminiClient();

  const evidenceBlock = eventsWithChunks
    .map((item, idx) => {
      const chunksText =
        item.chunks.length === 0
          ? 'لا توجد مقاطع مطابقة في الكتب المرفوعة حالياً.'
          : item.chunks
              .map(
                (c, j) =>
                  `  - [مقطع ${j + 1}] bookId="${c.bookId}" | الكتاب="${c.bookTitle}" | المؤلف="${c.author}" | الطبعة="${c.edition || 'غير محددة'}" | الجزء="${c.volumeNumber}" | pdfPage=${c.pdfPageNumber} | printedPage="${c.printedPageNumber ?? 'غير متحقق منه'}"\n    النص: ${c.text.slice(0, 800)}`
              )
              .join('\n');
      return `الحدث (${idx + 1}): ${item.event}\nالأدلة المستخرجة:\n${chunksText}`;
    })
    .join('\n\n====================\n\n');

  const response = await ai.models.generateContent({
    model: MODELS.text,
    contents: `عنوان القصة: ${storyTitle}\n\nالنص الأصلي للقصة:\n${storyText}\n\nنتائج البحث لكل حدث:\n${evidenceBlock}`,
    config: {
      systemInstruction: `أنت متخصص في التحقق من المصادر الإسلامية والتاريخية والحديثية.
المطلوب: مراجعة كل حدث في القصة استناداً حصراً على الأدلة المستخرجة من المكتبة.
قواعد أمان علمي غير قابلة للتنازل:
1. يُمنع منعاً باتاً اختلاق اسم كتاب أو مؤلف أو رقم صفحة أو bookId. استخدم فقط القيم الواردة في الأدلة المستخرجة. إذا لم يوجد دليل فاكتب "غير متوفر في المكتبة المرفوعة" في sourceBook واجعل bookId فارغاً وpdfPage صفراً أو null وprintedPage "غير متحقق منه".
2. التصنيفات المسموح بها فقط لكل حدث:
   - "ثابتة بدليل موثوق"
   - "صحيحة أو مقبولة وفق المصدر المعتمد"
   - "ضعيفة الرواية"
   - "مختلف فيها بين العلماء"
   - "غير مثبتة في المصادر المتاحة"
   - "مخالفة لمصدر موثوق"
3. لا تستخدم وصف "صحيحة" أو "ضعيفة الرواية" في الحكم على حديث نبوي إلا إذا ورد حكم حديثي موثق من أهل العلم داخل النص المستخرج نفسه؛ وإلا فاستخدم "ثابتة بدليل موثوق" أو "غير مثبتة في المصادر المتاحة" أو "مختلف فيها بين العلماء".
4. عند اختلاف الروايات في المصادر، بيّن ذلك في narrationsDifferNote ولا تخفِ الاختلاف.
5. في revisedText، اقترح صياغة منقحة تحافظ على جمال الأسلوب وجاذبيته، مع حذف أو تصحيح أي تفصيل غير موثق أو مخالف، ودون إضافة أي أحداث غير موثقة من عندك.`,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          verificationEvents: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                event: { type: Type.STRING },
                classification: { type: Type.STRING },
                sourceBook: { type: Type.STRING },
                author: { type: Type.STRING },
                edition: { type: Type.STRING },
                volume: { type: Type.STRING },
                printedPage: { type: Type.STRING },
                pdfPage: { type: Type.INTEGER, nullable: true },
                bookId: { type: Type.STRING, nullable: true },
                originalExcerpt: { type: Type.STRING },
                notes: { type: Type.STRING },
              },
              required: ['event', 'classification', 'sourceBook', 'volume', 'printedPage', 'notes'],
            },
          },
          verifiedRatio: { type: Type.NUMBER },
          needsCorrectionEvents: { type: Type.ARRAY, items: { type: Type.STRING } },
          unverifiedEvents: { type: Type.ARRAY, items: { type: Type.STRING } },
          suggestions: { type: Type.ARRAY, items: { type: Type.STRING } },
          narrationsDifferNote: { type: Type.STRING },
          revisedText: { type: Type.STRING },
        },
        required: [
          'verificationEvents',
          'verifiedRatio',
          'needsCorrectionEvents',
          'unverifiedEvents',
          'suggestions',
          'narrationsDifferNote',
          'revisedText',
        ],
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '{}').trim()) as Omit<
    VerificationResult,
    'references' | 'usage'
  >;

  const { verificationEvents: cleanedEvents, references } = groundVerificationEventsWithChunks(
    parsed.verificationEvents || [],
    eventsWithChunks
  );

  return {
    verificationEvents: cleanedEvents,
    // recomputed from the grounded events, never taken from the model
    verifiedRatio: cleanedEvents.length
      ? Math.round(
          (100 * cleanedEvents.filter((e) => e.bookId && (e.classification === 'ثابتة بدليل موثوق' || e.classification === 'صحيحة أو مقبولة وفق المصدر المعتمد')).length) /
            cleanedEvents.length
        )
      : 0,
    needsCorrectionEvents: parsed.needsCorrectionEvents || [],
    unverifiedEvents: parsed.unverifiedEvents || [],
    suggestions: parsed.suggestions || [],
    narrationsDifferNote: parsed.narrationsDifferNote || '',
    references,
    revisedText: parsed.revisedText || storyText,
    usage: estimateUsage(response),
  };
}

export function groundVerificationEventsWithChunks(
  rawEvents: Array<Partial<VerifiedEventReport>>,
  eventsWithChunks: Array<{ event: string; chunks: BookChunk[] }>
): {
  verificationEvents: VerifiedEventReport[];
  references: VerificationResult['references'];
} {
  const validClassifications = new Set([
    'ثابتة بدليل موثوق',
    'صحيحة أو مقبولة وفق المصدر المعتمد',
    'ضعيفة الرواية',
    'مختلف فيها بين العلماء',
    'غير مثبتة في المصادر المتاحة',
    'مخالفة لمصدر موثوق',
  ]);

  const allChunks = eventsWithChunks.flatMap((item) => item.chunks || []);
  const chunkByExactKey = new Map<string, BookChunk>();
  const chunksByBookId = new Map<string, BookChunk[]>();
  for (const chunk of allChunks) {
    chunkByExactKey.set(`${chunk.bookId}::${chunk.pdfPageNumber}`, chunk);
    const list = chunksByBookId.get(chunk.bookId) ?? [];
    list.push(chunk);
    chunksByBookId.set(chunk.bookId, list);
  }

  const cleanedEvents: VerifiedEventReport[] = rawEvents.map((ev) => {
    const rawBookId = typeof ev.bookId === 'string' ? ev.bookId.trim() : '';
    const rawPdfPage = typeof ev.pdfPage === 'number' && ev.pdfPage > 0 ? ev.pdfPage : null;

    let authoritativeChunk: BookChunk | undefined;
    if (rawBookId && rawPdfPage) {
      authoritativeChunk = chunkByExactKey.get(`${rawBookId}::${rawPdfPage}`);
    }
    if (!authoritativeChunk && rawBookId) {
      // Page did not match: only accept another chunk of the same book if it really contains the quoted excerpt.
      const quote = normalizeArabic(typeof ev.originalExcerpt === 'string' ? ev.originalExcerpt : '');
      if (quote.length >= 12) {
        authoritativeChunk = (chunksByBookId.get(rawBookId) ?? []).find((c) => normalizeArabic(c.text).includes(quote));
      }
    }
    if (authoritativeChunk && ev.originalExcerpt) {
      const q = normalizeArabic(ev.originalExcerpt);
      if (q.length >= 12 && !normalizeArabic(authoritativeChunk.text).includes(q)) authoritativeChunk = undefined;
    }

    if (!authoritativeChunk) {
      const requestedClass = ev.classification && validClassifications.has(ev.classification)
        ? ev.classification
        : 'غير مثبتة في المصادر المتاحة';
      const safeClass: VerifiedEventReport['classification'] =
        requestedClass === 'ثابتة بدليل موثوق' || requestedClass === 'صحيحة أو مقبولة وفق المصدر المعتمد'
          ? 'غير مثبتة في المصادر المتاحة'
          : (requestedClass as VerifiedEventReport['classification']);

      return {
        event: ev.event || '',
        classification: safeClass,
        sourceBook: 'غير متوفر في المكتبة المرفوعة',
        author: 'غير محدد',
        edition: 'غير محددة',
        volume: '—',
        printedPage: 'غير متحقق منه',
        pdfPage: null,
        bookId: null,
        originalExcerpt: '',
        notes: ev.notes || 'لم يتم العثور على شاهد مطابق في الكتب المرفوعة.',
      };
    }

    const safeClass = (
      ev.classification && validClassifications.has(ev.classification)
        ? ev.classification
        : 'غير مثبتة في المصادر المتاحة'
    ) as VerifiedEventReport['classification'];

    return {
      event: ev.event || '',
      classification: safeClass,
      sourceBook: authoritativeChunk.bookTitle,
      author: authoritativeChunk.author,
      edition: authoritativeChunk.edition || 'غير محددة',
      volume: String(authoritativeChunk.volumeNumber),
      printedPage: authoritativeChunk.printedPageNumber ?? 'غير متحقق منه',
      pdfPage: authoritativeChunk.pdfPageNumber,
      bookId: authoritativeChunk.bookId,
      originalExcerpt: ev.originalExcerpt || authoritativeChunk.text.slice(0, 320),
      notes: ev.notes || '',
    };
  });

  const refMap = new Map<string, VerificationResult['references'][number]>();
  for (const ev of cleanedEvents) {
    if (ev.bookId) {
      const key = `${ev.bookId}-${ev.pdfPage ?? 0}`;
      if (!refMap.has(key)) {
        refMap.set(key, {
          bookId: ev.bookId,
          bookTitle: ev.sourceBook,
          author: ev.author,
          edition: ev.edition,
          volume: ev.volume,
          printedPage: ev.printedPage,
          pdfPage: ev.pdfPage,
        });
      }
    }
  }

  return {
    verificationEvents: cleanedEvents,
    references: Array.from(refMap.values()),
  };
}

export async function generateGroundedStory(
  prompt: string,
  category: string,
  targetDurationSec: number,
  chunks: BookChunk[]
): Promise<{
  title: string;
  summary: string;
  storyText: string;
  eventsWithCitations: Array<{ event: string; citation: string; authenticityGrade: string }>;
  references: Array<{
    bookId: string | null;
    bookTitle: string;
    author: string;
    edition: string;
    volume: string;
    printedPage: string;
    pdfPage: number | null;
  }>;
  insufficientSources: boolean;
  warningMessage: string;
  usage: UsageMetrics;
}> {
  if (chunks.length === 0) {
    return {
      title: 'تعذر التأليف لعدم توفر مراجع في المكتبة',
      summary: 'لا توجد نصوص مطابقة في المكتبة الإسلامية المرفوعة لإسناد هذه القصة.',
      storyText: '',
      eventsWithCitations: [],
      references: [],
      insufficientSources: true,
      warningMessage:
        'ضوابط الموثوقية العلمية تمنع تأليف قصص تاريخية أو نسبتها إلى الأنبياء أو الصحابة دون وجود مستند موثق في مكتبتك. يرجى رفع الكتب ذات الصلة أولاً في قسم المكتبة الإسلامية.',
      usage: { tokensUsed: 0, estimatedCostUsd: 0 },
    };
  }

  const ai = getGeminiClient();
  const targetWordCount = Math.max(120, Math.round((targetDurationSec / 60) * 130));
  const sourcesBlock = chunks
    .map(
      (c, i) =>
        `[مصدر ${i + 1}] bookId="${c.bookId}" | الكتاب="${c.bookTitle}" | المؤلف="${c.author}" | الطبعة="${c.edition || 'غير محددة'}" | الجزء="${c.volumeNumber}" | pdfPage=${c.pdfPageNumber} | printedPage="${c.printedPageNumber ?? 'غير متحقق منه'}"\nالنص:\n${c.text}`
    )
    .join('\n\n---\n\n');

  const response = await ai.models.generateContent({
    model: MODELS.text,
    contents: `طلب المستخدم: ${prompt}\nالتصنيف: ${category}\nالمدة المستهدفة للفيديو: ${targetDurationSec} ثانية (قرابة ${targetWordCount} كلمة بالعامية المصرية).\n\nالمصادر المستخرجة من المكتبة:\n${sourcesBlock}`,
    config: {
      systemInstruction: `أنت كاتب وموثق قصص إسلامية.
الضوابط الصارمة:
1. لا تؤلف أي حدث تاريخي ولا تنسب قولاً أو فعلاً للرسول ﷺ أو الصحابة أو الأنبياء إلا بما ورد صراحة في المصادر المرفقة أدناه.
2. إذا لم تكفِ المصادر المرفقة لتغطية الطلب بأمانة، اجعل insufficientSources=true واكتب السبب في warningMessage ولا تختلق حشواً غير موثق.
3. التزم بعدد كلمات يناسب مدة الفيديو (${targetDurationSec} ثانية ≈ ${targetWordCount} كلمة).
4. أرفق مع كل حدث رئيسي مرجعه الدقيق ودرجة ثبوت الرواية كما وردت في المصدر (دون اختلاق أحكام حديثية).`,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          summary: { type: Type.STRING },
          storyText: { type: Type.STRING },
          insufficientSources: { type: Type.BOOLEAN },
          warningMessage: { type: Type.STRING },
          eventsWithCitations: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                event: { type: Type.STRING },
                citation: { type: Type.STRING },
                authenticityGrade: { type: Type.STRING },
              },
              required: ['event', 'citation', 'authenticityGrade'],
            },
          },
        },
        required: ['title', 'summary', 'storyText', 'insufficientSources', 'warningMessage', 'eventsWithCitations'],
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '{}').trim()) as {
    title?: string;
    summary?: string;
    storyText?: string;
    insufficientSources?: boolean;
    warningMessage?: string;
    eventsWithCitations?: Array<{ event: string; citation: string; authenticityGrade: string }>;
  };

  const uniqueRefs = new Map<
    string,
    {
      bookId: string | null;
      bookTitle: string;
      author: string;
      edition: string;
      volume: string;
      printedPage: string;
      pdfPage: number | null;
    }
  >();

  for (const c of chunks) {
    const key = `${c.bookId}-${c.pdfPageNumber}`;
    if (!uniqueRefs.has(key)) {
      uniqueRefs.set(key, {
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
    title: parsed.title || 'قصة مستخلصة من المكتبة الإسلامية',
    summary: parsed.summary || '',
    storyText: parsed.storyText || '',
    eventsWithCitations: parsed.eventsWithCitations || [],
    references: Array.from(uniqueRefs.values()),
    insufficientSources: Boolean(parsed.insufficientSources),
    warningMessage: parsed.warningMessage || '',
    usage: estimateUsage(response),
  };
}

export type { StudioScene } from './studioSceneTypes.ts';

export async function generateStoryboardScenes(params: {
  title: string;
  storyText: string;
  mode: 'whiteboard' | 'infographic' | 'storytelling';
  durationSec: number;
  detailLevel: 'concise' | 'balanced' | 'detailed';
  referencesText: string;
}): Promise<{ scenes: StudioScene[]; usage: UsageMetrics }> {
  const ai = getGeminiClient();
  const sceneCount = Math.min(12, Math.max(4, Math.round(params.durationSec / 20)));
  const perSceneSec = Math.max(6, Math.round(params.durationSec / sceneCount));

  const response = await ai.models.generateContent({
    model: MODELS.text,
    contents: `العنوان: ${params.title}
النمط: ${params.mode}
المدة الإجمالية: ${params.durationSec} ثانية (وزّعها على قرابة ${sceneCount} مشاهد، كل مشهد قرابة ${perSceneSec} ثوانٍ).
مستوى التفاصيل: ${params.detailLevel}
المراجع المتاحة: ${params.referencesText || 'المراجع المعتمدة في القصة'}

نص القصة المعتمد:
${params.storyText}`,
    config: {
      systemInstruction: `أنت مخرج ومصمم قصص بصرية إسلامية ومونتاج تعليمي.
ضوابط شرعية وبصرية صارمة غير قابلة للتجاوز:
1. يُمنع منعاً باتاً وصف أو رسم الأنبياء أو الرسول ﷺ أو تجسيد هيئاتهم.
2. يُمنع منعاً باتاً وصف أو إنشاء صور تزعم أنها صور حقيقية للصحابة أو تصوير وجوههم.
3. استبدل ذلك بالمشاهد المعمارية الإسلامية (أقواس، مآذن، مساجد تاريخية)، الطبيعة الصحراوية، المخطوطات والأقلام، الخرائط والخطوط الزمنية، موازين العدل الرمزية، القناديل والرموز الهندسية الإسلامية.
4. صوت الراوي بالعامية المصرية كما يتكلم صاحب القناة، لا بالفصحى. وأي اقتباس حرفي من المصدر (حديث أو نص ابن هشام أو غيره)
   يبقى بالفصحى كما ورد حرفاً بحرف ولا يُحوَّل إلى عامية؛ العامية للكلام حول الاقتباس فقط.
5. لكل مشهد:
   - title: عنوان قصير يظهر على اللوحة أو المشهد.
   - narrationText: نص التعليق الصوتي بالعامية المصرية المتناسبة مع مدة المشهد، بنبرة راوٍ يحكي للناس. الاقتباس الحرفي
     من المصدر يبقى بالفصحى بين علامتي تنصيص، وما حوله فقط يكون بالعامية.
   - subtitleText: نص ترجمة مختصر متزامن (سطر أو سطرين).
   - visualPrompt: وصف بصري واضح للمشهد خالٍ تماماً من تجسيد الأنبياء والصحابة.
   - visualMotif: اختر واحداً من: "mosque_arch", "manuscript_scroll", "desert_horizon", "crescent_lantern", "caravan_map", "justice_scale", "palm_courtyard", "timeline_milestone".
   - statHighlight: معلومة أو رقم بارز للإنفوجرافيك (مثل "السنة 15 هـ" أو "عدل وإنصاف") عند الحاجة.
   - timelineYear: التاريخ الهجري أو المرحلة الزمنية.
   - sourceCitation: المرجع المختصر للمشهد.
   - durationSec: مدة المشهد بالثواني بحيث يساوي المجموع قرابة ${params.durationSec} ثانية.`,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          scenes: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                narrationText: { type: Type.STRING },
                subtitleText: { type: Type.STRING },
                visualPrompt: { type: Type.STRING },
                visualMotif: { type: Type.STRING },
                statHighlight: { type: Type.STRING },
                timelineYear: { type: Type.STRING },
                sourceCitation: { type: Type.STRING },
                durationSec: { type: Type.INTEGER },
              },
              required: [
                'title',
                'narrationText',
                'subtitleText',
                'visualPrompt',
                'visualMotif',
                'sourceCitation',
                'durationSec',
              ],
            },
          },
        },
        required: ['scenes'],
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '{"scenes":[]}').trim()) as {
    scenes?: Array<Omit<StudioScene, 'sceneId' | 'order'>>;
  };

  const validMotifs = new Set([
    'mosque_arch',
    'manuscript_scroll',
    'desert_horizon',
    'crescent_lantern',
    'caravan_map',
    'justice_scale',
    'palm_courtyard',
    'timeline_milestone',
  ]);

  const motifImageMap: Record<string, string> = {
    mosque_arch: '/src/assets/images/story_cover_architecture_1795085902379.jpg',
    palm_courtyard: '/src/assets/images/story_cover_architecture_1795085902379.jpg',
    manuscript_scroll: '/src/assets/images/story_cover_manuscript_1795085902844.jpg',
    justice_scale: '/src/assets/images/hero_islamic_library_1795085903514.jpg',
    crescent_lantern: '/src/assets/images/hero_islamic_library_1795085903514.jpg',
    caravan_map: '/src/assets/images/infographic_desert_route_1795085902741.jpg',
    desert_horizon: '/src/assets/images/infographic_desert_route_1795085902741.jpg',
    timeline_milestone: '/src/assets/images/story_cover_manuscript_1795085902844.jpg',
  };

  const scenes: StudioScene[] = (parsed.scenes || []).map((s, idx) => {
    const motif = (validMotifs.has(s.visualMotif) ? s.visualMotif : 'manuscript_scroll') as StudioScene['visualMotif'];
    return {
      sceneId: `scene_${Date.now()}_${idx + 1}`,
      order: idx + 1,
      title: s.title || `المشهد ${idx + 1}`,
      narrationText: s.narrationText || '',
      subtitleText: s.subtitleText || s.narrationText || '',
      visualPrompt: sanitizeSceneVisualPrompt(s.visualPrompt || ''),
      visualMotif: motif,
      statHighlight: s.statHighlight || '',
      timelineYear: s.timelineYear || '',
      sourceCitation: s.sourceCitation || 'مصدر موثق',
      durationSec: Math.max(5, Number(s.durationSec) || perSceneSec),
      backdropImage: motifImageMap[motif],
    };
  });

  // The scene prompt asks for Egyptian colloquial narration. A model that answers in fusha anyway
  // must fail here, before any audio exists, instead of becoming a video that sounds wrong.
  assertEgyptianNarration(scenes);

  return {
    scenes,
    usage: estimateUsage(response),
  };
}

export function sanitizeSceneVisualPrompt(prompt: string): string {
  return enforceVisualPromptPolicy(prompt);
}

export async function generateArabicSpeechWav(
  text: string,
  voiceName: string,
  speedLabel: string
): Promise<Buffer> {
  const ai = getGeminiClient();
  const safeVoice = ['Kore', 'Charon', 'Fenrir', 'Puck', 'Zephyr'].includes(voiceName)
    ? voiceName
    : 'Charon';

  const response = await ai.models.generateContent({
    model: MODELS.tts,
    contents: [
      {
        role: 'user',
        parts: [
          {
            // The API has no style field on a part; style is given as a natural-language lead-in (documented TTS prompting).
            text: `Say in a calm, dignified Classical Arabic storytelling voice, ${speedLabel} pace: ${text}`,
          },
        ],
      },
    ],
    config: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName: safeVoice },
        },
      },
    },
  });

  const inline = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
  const base64Audio = inline?.data;
  if (!base64Audio) {
    throw new Error('لم يُرجع نموذج الصوت بيانات صوتية صالحة.');
  }
  return ensureWav(Buffer.from(base64Audio, 'base64'), inline?.mimeType);
}

/** Gemini TTS returns raw 16-bit little-endian PCM (24 kHz mono by default). Wrap it in a WAV container unless it already is one. */
export function ensureWav(audio: Buffer, mimeType?: string): Buffer {
  if (audio.length >= 12 && audio.toString('ascii', 0, 4) === 'RIFF' && audio.toString('ascii', 8, 12) === 'WAVE') return audio;
  const rateMatch = /rate=(\d{4,6})/i.exec(mimeType || '');
  const sampleRate = rateMatch ? Number(rateMatch[1]) : 24000;
  const channels = 1;
  const bitsPerSample = 16;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + audio.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE((sampleRate * channels * bitsPerSample) / 8, 28);
  header.writeUInt16LE((channels * bitsPerSample) / 8, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(audio.length, 40);
  return Buffer.concat([header, audio]);
}

export interface BookSummaryResult {
  summary: string;
  sections: Array<{ pages: string; text: string }>;
  hasInsufficientEvidence: boolean;
  truncated: boolean;
  usage: UsageMetrics;
}

const SUMMARY_SYSTEM = `أنت مُلخِّص أمين لكتب إسلامية.
القواعد الصارمة:
1. لخّص فقط ما هو مكتوب في النص المرفق. لا تضف معلومة من خارجه ولا تخترع اسماً أو تاريخاً أو رقم صفحة.
2. بعد كل فكرة اذكر مصدرها بصيغة [ص 12] باستخدام أرقام الصفحات المكتوبة في النص المرفق فقط.
3. لا تحكم بصحة حديث أو ضعفه إلا إن ورد الحكم في النص نفسه.
4. لا تصف الأنبياء أو الصحابة وصفاً جسدياً مُتخيَّلاً.
5. إن كان النص غير كافٍ أو غير مفهوم فقل ذلك صراحة.
اكتب بالعربية الفصحى الميسرة وبإيجاز.`;

function stripUnknownPageCitations(text: string, allowed: Set<number>): string {
  return text.replace(/\[ص\s*(\d+)\]/g, (m, n) => (allowed.has(Number(n)) ? m : ''));
}

export async function summarizeBookGrounded(params: {
  bookTitle: string;
  author: string;
  chunks: BookChunk[];
  maxWindows?: number;
}): Promise<BookSummaryResult> {
  const usage: UsageMetrics = { tokensUsed: 0, estimatedCostUsd: 0 };
  const sorted = [...params.chunks].sort((a, b) => a.pdfPageNumber - b.pdfPageNumber);
  const totalChars = sorted.reduce((n, c) => n + c.text.trim().length, 0);
  if (sorted.length === 0 || totalChars < 200) {
    return {
      summary: 'نص الكتاب المفهرس قصير جداً أو فارغ، فلا يمكن تلخيصه بأمانة. تأكد أن الملف نصّي أو فعّل القراءة الضوئية (OCR).',
      sections: [],
      hasInsufficientEvidence: true,
      truncated: false,
      usage,
    };
  }
  const allowedPages = new Set(sorted.map((c) => c.pdfPageNumber));
  const windowChars = 12000;
  const windows: BookChunk[][] = [];
  let cur: BookChunk[] = [];
  let curLen = 0;
  for (const c of sorted) {
    if (curLen + c.text.length > windowChars && cur.length > 0) {
      windows.push(cur);
      cur = [];
      curLen = 0;
    }
    cur.push(c);
    curLen += c.text.length;
  }
  if (cur.length > 0) windows.push(cur);
  const maxWindows = params.maxWindows ?? 8;
  const truncated = windows.length > maxWindows;
  const used = windows.slice(0, maxWindows);

  const ai = getGeminiClient();
  const sections: Array<{ pages: string; text: string }> = [];
  for (const w of used) {
    const pages = `${w[0].pdfPageNumber}-${w[w.length - 1].pdfPageNumber}`;
    const body = w.map((c) => `[ص ${c.pdfPageNumber}]\n${c.text}`).join('\n\n');
    const r = await ai.models.generateContent({
      model: MODELS.text,
      contents: `الكتاب: ${params.bookTitle}\nالمؤلف: ${params.author}\n\nالنص:\n${body}`,
      config: { systemInstruction: SUMMARY_SYSTEM },
    });
    const u = estimateUsage(r);
    usage.tokensUsed += u.tokensUsed;
    usage.estimatedCostUsd += u.estimatedCostUsd;
    sections.push({ pages, text: stripUnknownPageCitations((r.text ?? '').trim(), allowedPages) });
  }

  const merged = sections.map((s) => `(الصفحات ${s.pages})\n${s.text}`).join('\n\n');
  const final = await ai.models.generateContent({
    model: MODELS.text,
    contents: `ادمج هذه الملخصات الجزئية في ملخص واحد متماسك للكتاب "${params.bookTitle}". احتفظ بإشارات المصدر [ص N] كما هي ولا تضف غيرها.\n\n${merged}`,
    config: { systemInstruction: SUMMARY_SYSTEM },
  });
  const fu = estimateUsage(final);
  usage.tokensUsed += fu.tokensUsed;
  usage.estimatedCostUsd += fu.estimatedCostUsd;
  return {
    summary: stripUnknownPageCitations((final.text ?? '').trim(), allowedPages),
    sections,
    hasInsufficientEvidence: false,
    truncated,
    usage,
  };
}
