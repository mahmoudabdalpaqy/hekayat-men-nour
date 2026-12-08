import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SCENE_FROM_SOURCE_LIMITS,
  distributeDuration,
  pageLabel,
  pickSpread,
  scenesFromSummaryLines,
  stripLeadingPageMarker,
  titleFromLine,
} from '../videoScenesFromSource.ts';
import type { SummaryLine } from '../extractiveSummary.ts';
import { enforceVisualPromptPolicy, mentionsHumanFigure, textViolatesDepictionPolicy } from '../depictionPolicy.ts';

// Item 24 (video): "production from a book, a chapter or a summary". The rule that matters here is the same
// one the summary has: nothing is written by a machine, and every scene can say which page it came from.

const line = (n: number, text: string, printed: string | null = String(n)): SummaryLine => ({
  text,
  chunkId: `book_x_p${n}_0`,
  pdfPageNumber: n,
  printedPageNumber: printed,
  section: null,
  charStart: 0,
  charEnd: text.length,
  score: 1,
});

const lines = (count: number): SummaryLine[] =>
  Array.from({ length: count }, (_, i) =>
    line(i + 1, `هذه جملة رقم ${i + 1} مأخوذة من الكتاب تحكي عن حدث وقع في السنة ${i + 1} من الهجرة النبوية الشريفة.`),
  );

describe('video scenes from a book summary', () => {
  it('every scene narration is a sentence copied from the book, never written', () => {
    const source = lines(9);
    const result = scenesFromSummaryLines({ bookId: 'book_x', bookTitle: 'حكايات من نور', lines: source, durationSec: 180 });
    assert.ok(result.scenes.length > 0);
    for (const scene of result.scenes) {
      const origin = source.find((l) => l.chunkId === scene.sourceChunkId);
      assert.ok(origin, 'كل مشهد يشير إلى مقطع حقيقي في الكتاب');
      assert.equal(scene.narrationText, origin!.text.trim(), 'التعليق الصوتي هو نص الجملة نفسه، لا صياغة جديدة');
      assert.equal(scene.subtitleText, scene.narrationText, 'الترجمة المرئية هي الجملة نفسها');
      assert.equal(result.aiGenerated, false, 'لا نموذج كتب هذا');
    }
  });

  it('every scene answers "where is this from?" with the page and the book title', () => {
    const result = scenesFromSummaryLines({
      bookId: 'book_x',
      bookTitle: 'حكايات من نور',
      lines: [line(152, 'جملة من صفحة مئة واثنين وخمسين تتحدث عن الهجرة إلى المدينة المنورة وبناء المسجد.', '152'), line(23, 'جملة أخرى من صفحة ثلاثة وعشرين عن غزوة بدر وأسبابها ونتائجها في التاريخ.', null)],
      durationSec: 60,
    });
    const pages = result.scenes.map((s) => s.sourcePage);
    assert.deepEqual(pages, [152, 23], 'أرقام الصفحات كما هي في الملف');
    assert.equal(result.scenes[0].sourceCitation, 'ص 152 — حكايات من نور', 'الاستشهاد يذكر الصفحة المطبوعة');
    assert.equal(result.scenes[1].sourceCitation, 'ص 23 — حكايات من نور', 'وإذا لم توجد صفحة مطبوعة يذكر صفحة الملف');
    assert.deepEqual(result.pagesUsed, [23, 152], 'الصفحات المستخدمة مرتبة');
  });

  it('spreads the scenes across the whole summary, not the opening pages only', () => {
    const source = lines(24);
    const result = scenesFromSummaryLines({ bookId: 'book_x', bookTitle: 'كتاب', lines: source, maxScenes: 6, durationSec: 180 });
    assert.equal(result.scenes.length, 6);
    assert.equal(result.scenes[0].sourcePage, 1, 'المشهد الأول من أول الكتاب');
    assert.equal(result.scenes[result.scenes.length - 1].sourcePage, 24, 'والمشهد الأخير من آخره');
    assert.equal(result.droppedLines, 18, 'العدد المسقَط معلن، لا مخفي');
  });

  it('caps the scene count and never exceeds the export limits', () => {
    const result = scenesFromSummaryLines({
      bookId: 'book_x',
      bookTitle: 'كتاب',
      lines: lines(60),
      maxScenes: 999,
      durationSec: 60,
    });
    assert.equal(result.scenes.length, SCENE_FROM_SOURCE_LIMITS.maxScenes);
    for (const scene of result.scenes) {
      assert.ok(scene.durationSec >= SCENE_FROM_SOURCE_LIMITS.minSecPerScene, 'لا مشهد أقصر من الحد');
    }
  });

  it('the durations add up to the requested length', () => {
    const result = scenesFromSummaryLines({ bookId: 'book_x', bookTitle: 'كتاب', lines: lines(10), maxScenes: 7, durationSec: 200 });
    assert.equal(result.totalDurationSec, 200, 'المجموع مطابق للمطلوب');
    assert.equal(
      result.scenes.reduce((sum, s) => sum + s.durationSec, 0),
      200,
    );
  });

  it('distributeDuration keeps the minimum per scene and an exact total', () => {
    const parts = distributeDuration(180, 12);
    assert.equal(parts.length, 12);
    assert.equal(parts.reduce((a, b) => a + b, 0), 180);
    const tiny = distributeDuration(10, 4);
    assert.equal(tiny.reduce((a, b) => a + b, 0), 20, 'المدة القصيرة تُرفع إلى الحد الأدنى بدل مشاهد غير مرئية');
    for (const p of tiny) assert.ok(p >= SCENE_FROM_SOURCE_LIMITS.minSecPerScene);
  });

  it('visual prompts stay inside the depiction policy (objects and places, never a person)', () => {
    const result = scenesFromSummaryLines({ bookId: 'book_x', bookTitle: 'كتاب', lines: lines(8), durationSec: 120 });
    for (const scene of result.scenes) {
      assert.ok(scene.visualPrompt.length > 0);
      assert.equal(mentionsHumanFigure(scene.visualPrompt), false, 'وصف المشهد لا يطلب أي شخص');
      assert.equal(textViolatesDepictionPolicy(scene.visualPrompt), false, 'ولا يطلب تجسيد نبي أو صحابي');
      assert.equal(enforceVisualPromptPolicy(scene.visualPrompt), scene.visualPrompt, 'الوصف ممرَّر على السياسة مرة واحدة فقط');
    }
    const motifs = new Set(result.scenes.map((s) => s.visualMotif));
    assert.ok(motifs.size > 1, 'المشاهد تتنوع بصرياً ولا تتكرر بنفس القالب');
  });

  it('an empty source produces no scenes instead of an empty scene', () => {
    const result = scenesFromSummaryLines({ bookId: 'book_x', bookTitle: 'كتاب', lines: [], durationSec: 120 });
    assert.equal(result.scenes.length, 0);
    assert.equal(result.droppedLines, 0);
  });

  it('titleFromLine and pageLabel read the source, they do not invent', () => {
    // The headline is the whole sentence: the page draws it large, so a headline that stops
    // mid-sentence would show the reader half a hadith.
    assert.equal(titleFromLine('غزوة بدر الكبرى كانت أول معركة فاصلة في الإسلام'), 'غزوة بدر الكبرى كانت أول معركة فاصلة في الإسلام');
    assert.equal(titleFromLine('   '), 'مشهد');
    assert.equal(
      titleFromLine('ص 245 بالشهر أن هذه الآيات أول شهر نزلت في الغار وبأربع آيات مكتوبة في حجر'),
      'بالشهر أن هذه الآيات أول شهر نزلت في الغار وبأربع آيات مكتوبة في حجر',
      'علامة الصفحة في أول السطر لا تدخل في عنوان المشهد',
    );
    assert.equal(titleFromLine('245 - ذكر نسب الأنصار وأخبارهم في المدينة'), 'ذكر نسب الأنصار وأخبارهم في المدينة');
    assert.equal(stripLeadingPageMarker('ص ٢٤٥ : بداية الفصل'), 'بداية الفصل', 'الأرقام العربية الهندية أيضاً');
    assert.equal(pageLabel({ pdfPageNumber: 7, printedPageNumber: '١٤' }), '١٤');
    assert.equal(pageLabel({ pdfPageNumber: 7, printedPageNumber: null }), '7');
    assert.equal(pickSpread([1, 2, 3], 5).length, 3, 'لا يكرر عنصراً ليكمل العدد');
  });

  it('two calls in the same millisecond do not share scene ids', () => {
    const a = scenesFromSummaryLines({ bookId: 'b', bookTitle: 'ك', lines: lines(3), durationSec: 60, now: 1 });
    const b = scenesFromSummaryLines({ bookId: 'b', bookTitle: 'ك', lines: lines(3), durationSec: 60, now: 2 });
    const ids = new Set([...a.scenes, ...b.scenes].map((s) => s.sceneId));
    assert.equal(ids.size, a.scenes.length + b.scenes.length);
  });
});
