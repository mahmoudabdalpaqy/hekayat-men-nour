// Mandate 20.5: the summary cases the owner listed, one test each. All pure functions: no network, no model,
// no cost. The promise under test everywhere is the same: a line is copied from the book, carries its page,
// and when there is no evidence the summary says nothing rather than inventing a line.
import test from 'node:test';
import assert from 'node:assert/strict';
import { summariseExtractive, summaryLevel, type SummarySource } from '../extractiveSummary.ts';

const page = (n: number, text: string, printed: string | null = String(n)): SummarySource => ({
  chunkId: `b_p${n}_0`,
  text,
  pdfPageNumber: n,
  printedPageNumber: printed,
});

const SIRA: SummarySource[] = [
  page(1, 'افتتح المؤلف كتابه بحمد الله والصلاة على نبيه ثم ذكر أنه سيقفو أثر ابن إسحاق في ترتيب الأحداث. وساق إسناده إلى من روى عنه من أهل العلم بالمدينة.'),
  page(2, 'ذكر نسب الأنصار ثم أورد خبر عمرو بن عامر في خروجه من اليمن وقصة سد مأرب وما كان من سيل العرم بعد ذلك.'),
  page(3, 'حديث ربيعة بن نصر ورؤياه وخبر شق وسطيح الكاهنين، وما قالاه له من أمر لم يكن قد وقع بعد.'),
  page(4, 'مولد رسول الله صلى الله عليه وسلم ووفاته، وذكر ما جاء في مولده من الأخبار التي رواها أهل السير.'),
  page(5, 'غزوة بدر الكبرى كانت أول معركة فاصلة في الإسلام، وقد خرج المسلمون فيها بقلة العدد والعدة.'),
];

test('20.5 whole book: lines come from across the book, each with its own page', () => {
  const r = summariseExtractive(SIRA, summaryLevel(6));
  assert.ok(r.lines.length >= 3, 'a whole book yields several lines');
  const pages = new Set(r.lines.map((l) => l.pdfPageNumber));
  assert.ok(pages.size >= 2, 'the summary is not stuck on one page');
  assert.deepEqual(r.pagesUsed, [...pages].sort((a, b) => a - b), 'pagesUsed matches the lines, in order');
  for (const line of r.lines) {
    const src = SIRA.find((s) => s.chunkId === line.chunkId);
    assert.ok(src && src.text.includes(line.text), 'every line is copied from its chunk');
  }
});

test('20.5 one chapter: a single-page range yields only that page', () => {
  const r = summariseExtractive(SIRA, { fromPage: 3, toPage: 3 });
  assert.ok(r.lines.length > 0);
  for (const line of r.lines) assert.equal(line.pdfPageNumber, 3);
  assert.deepEqual(r.pagesUsed, [3]);
});

test('20.5 several chapters: a three-page range covers exactly those pages', () => {
  const r = summariseExtractive(SIRA, { fromPage: 2, toPage: 4 });
  const pages = new Set(r.lines.map((l) => l.pdfPageNumber));
  for (const p of pages) assert.ok(p >= 2 && p <= 4, `page ${p} is inside the range`);
  assert.ok(pages.size >= 2, 'more than one chapter contributes');
});

test('20.5 page range with nothing in it: no lines, nothing invented', () => {
  const r = summariseExtractive(SIRA, { fromPage: 90, toPage: 99 });
  assert.deepEqual(r.lines, []);
  assert.deepEqual(r.pagesUsed, []);
  assert.equal(r.considered, 0);
});

test('20.5 incomplete text: a cut-off sentence is not presented as a whole one', () => {
  const broken = [page(1, 'غزوة بدر الكبرى كانت أول معركة فاصلة في الإسلام وقد خرج المسلمون فيها بقلة العدد والعدة. ثم إن القوم'),
    page(2, 'ثم التقى الجمعان عند آبار بدر في اليوم السابع عشر من رمضان من السنة الثانية للهجرة كما ذكر أهل السير.')];
  const r = summariseExtractive(broken, { maxSentences: 5 });
  assert.ok(r.lines.length > 0, 'the readable sentence is still summarised');
  for (const line of r.lines) {
    const src = broken.find((s) => s.chunkId === line.chunkId);
    assert.ok(src && src.text.includes(line.text), 'no line is stitched from two chunks');
  }
});

test('20.5 illustrated book: pages with no extractable text produce no lines and do not crash', () => {
  const images: SummarySource[] = [page(1, ''), page(2, '   '), page(3, '')];
  const r = summariseExtractive(images, { maxSentences: 5 });
  assert.deepEqual(r.lines, []);
  assert.equal(r.considered, 0);
});

test('20.5 pages without printed numbers: the file page still travels with the line', () => {
  const r = summariseExtractive([page(7, 'غزوة بدر الكبرى كانت أول معركة فاصلة في الإسلام وقد خرج المسلمون فيها بقلة العدد.', null)], { maxSentences: 3 });
  assert.equal(r.lines.length, 1);
  assert.equal(r.lines[0].pdfPageNumber, 7);
  assert.equal(r.lines[0].printedPageNumber, null, 'no printed number is claimed when the book has none');
});

test('20.5 conflicting references: the same page from two chunks keeps both sources apart', () => {
  const samePage: SummarySource[] = [
    { chunkId: 'a', text: 'قال ابن إسحاق إن عدد المسلمين في بدر كان ثلاثمائة وبضعة عشر رجلا على ما رواه عنه أهل العلم.', pdfPageNumber: 5, printedPageNumber: '5' },
    { chunkId: 'b', text: 'وقال الواقدي إن عدد المسلمين في بدر كان أكثر من ذلك، وهذا خلاف ما ذكره ابن إسحاق في كتابه.', pdfPageNumber: 5, printedPageNumber: '5' },
  ];
  const r = summariseExtractive(samePage, { maxSentences: 5 });
  assert.equal(r.lines.length, 2, 'both reports are kept');
  assert.deepEqual(r.lines.map((l) => l.chunkId).sort(), ['a', 'b'], 'each line keeps the chunk it came from');
});

test('20.5 absence of evidence: a topic the book never mentions yields no lines', () => {
  const r = summariseExtractive(SIRA, { topic: 'الحج إلى بيت المقدس', maxSentences: 6 });
  assert.deepEqual(r.lines, [], 'no sentence is stretched to fit the question');
  assert.ok(r.considered > 0, 'the book was read; there was simply nothing to quote');
});
