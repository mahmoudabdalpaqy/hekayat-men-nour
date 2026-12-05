import test from 'node:test';
import assert from 'node:assert/strict';
import { looksLikeVerseOrNoise, summariseExtractive, splitSentences, summaryLevel, type SummarySource } from '../extractiveSummary.ts';

const page = (n: number, text: string): SummarySource => ({
  chunkId: `b_p${n}_0`,
  text,
  pdfPageNumber: n,
  printedPageNumber: String(n),
  section: n === 1 ? 'مقدمة' : undefined,
});

const BOOK: SummarySource[] = [
  page(1, 'ذكر الراوي أن القوم خرجوا في رمضان وساروا أياما طويلة حتى بلغوا الماء ونزلوا عنده وأقاموا. ثم إن النبي ﷺ أمرهم بالصبر والثبات على الطريق.'),
  page(2, 'غزوة بدر الكبرى كانت أول معركة فاصلة في الإسلام، وقد خرج المسلمون فيها بقلة العدد والعدة. وذكر ابن إسحاق أن عدد المسلمين كان ثلاثمائة وبضعة عشر رجلا.'),
  page(3, 'عير أبي سفيان نجا بها قبل أن يصل المسلمون إلى الماء، فلم يقع القتال على ما أراده المشركون. ثم التقى الجمعان عند آبار بدر في اليوم السابع عشر من رمضان.'),
  page(4, 'غزوة بدر الكبرى كانت أول معركة فاصلة في الإسلام، وقد خرج المسلمون فيها بقلة العدد والعدة.'),
];

test('every summary line is copied verbatim from the book, with a page and a position', () => {
  const result = summariseExtractive(BOOK, { maxSentences: 5 });
  assert.ok(result.lines.length > 0, 'a summary is produced');
  for (const line of result.lines) {
    const source = BOOK.find((s) => s.chunkId === line.chunkId);
    assert.ok(source, `line points at a real chunk: ${line.chunkId}`);
    assert.equal(source!.text.slice(line.charStart, line.charEnd), line.text, 'the line is exactly the source text at that position');
    assert.equal(line.pdfPageNumber, source!.pdfPageNumber, 'the page travels with the line');
    assert.equal(typeof line.printedPageNumber === 'string', true);
  }
  assert.equal(result.method, 'extractive-tfidf');
  assert.deepEqual(result.pagesUsed, [...new Set(result.lines.map((l) => l.pdfPageNumber))].sort((a, b) => a - b));
});

test('the same book gives the same summary every time', () => {
  const a = summariseExtractive(BOOK, { maxSentences: 5 });
  const b = summariseExtractive(BOOK, { maxSentences: 5 });
  assert.deepEqual(a.lines.map((l) => [l.chunkId, l.charStart, l.text]), b.lines.map((l) => [l.chunkId, l.charStart, l.text]));
});

test('a page range limits the summary to those pages', () => {
  const result = summariseExtractive(BOOK, { fromPage: 2, toPage: 3, maxSentences: 6 });
  assert.ok(result.lines.length > 0);
  for (const line of result.lines) assert.ok(line.pdfPageNumber === 2 || line.pdfPageNumber === 3, `page ${line.pdfPageNumber} inside 2-3`);
});

test('a topic pulls the sentences that carry it', () => {
  const result = summariseExtractive(BOOK, { topic: 'عدد المسلمين في بدر', maxSentences: 3 });
  assert.ok(result.lines.length > 0);
  const joined = result.lines.map((l) => l.text).join(' ');
  assert.match(joined, /بدر|المسلمين/, 'the summary is about the asked topic');
});

test('a sentence repeated on several pages appears once', () => {
  const result = summariseExtractive(BOOK, { maxSentences: 10, maxChars: 5000 });
  const texts = result.lines.map((l) => l.text);
  assert.equal(new Set(texts).size, texts.length, 'no duplicate sentence');
});

test('the caps hold and say so', () => {
  const result = summariseExtractive(BOOK, { maxSentences: 2 });
  assert.ok(result.lines.length <= 2);
  assert.equal(result.truncated, true, 'a capped summary says it was cut');
  const byChars = summariseExtractive(BOOK, { maxSentences: 10, maxChars: 120 });
  assert.ok(byChars.lines.reduce((n, l) => n + l.text.length, 0) <= 120);
});

test('lines come back in reading order, not score order', () => {
  const result = summariseExtractive(BOOK, { maxSentences: 4, maxChars: 5000 });
  const pages = result.lines.map((l) => l.pdfPageNumber);
  assert.deepEqual(pages, [...pages].sort((a, b) => a - b));
});

test('text with no usable sentence gives an empty summary, not an invented one', () => {
  const empty = summariseExtractive([], {});
  assert.deepEqual(empty.lines, []);
  assert.equal(empty.considered, 0);
  const tiny = summariseExtractive([page(1, 'ص ٤')], {});
  assert.deepEqual(tiny.lines, [], 'a page number is not a sentence');
});

test('sentence splitting keeps the text exactly and covers the whole input', () => {
  const text = 'الجملة الأولى هنا. والثانية؟ ثم الثالثة!';
  const parts = splitSentences(text);
  assert.equal(parts.map((p) => p.text).join(' '), 'الجملة الأولى هنا. والثانية؟ ثم الثالثة!');
  for (const p of parts) assert.equal(text.slice(p.start, p.end), p.text);
});

test('skips poetry lines full of verse separators and picks prose sentences', () => {
    const sources = [
      {
        chunkId: 'c1',
        pdfPageNumber: 12,
        printedPageNumber: '9',
        text: 'قال ابن هشام تزاور تميل وهو من الزور % وإني زعيم إن رجعت مملكا % بسير ترى منه الفرانق أزورا % لكنها خلة قد سيط من دمها',
      },
      {
        chunkId: 'c2',
        pdfPageNumber: 13,
        printedPageNumber: '10',
        text: 'خرج النبي صلى الله عليه وسلم من مكة مهاجرا إلى المدينة ومعه أبو بكر الصديق رضي الله عنه.',
      },
    ];
    const r = summariseExtractive(sources, { maxSentences: 3 });
    assert.equal(r.lines.length, 1);
    assert.equal(r.lines[0].pdfPageNumber, 13);
    assert.match(r.lines[0].text, /مهاجرا/);
});
test('flags a line as noise when it is mostly symbols or too short to be a sentence', () => {
    assert.equal(looksLikeVerseOrNoise('% % % تجلو عوارض ذي ظلم %'), true);
    assert.equal(looksLikeVerseOrNoise('ص 184 185 186'), true);
    assert.equal(looksLikeVerseOrNoise('كلمتان فقط'), true);
    assert.equal(looksLikeVerseOrNoise('ثم كتب الرسول كتابا إلى هرقل يدعوه إلى الإسلام في سنة ست من الهجرة'), false);
  });
test('a whole paragraph is not a summary line', () => {
  const long = 'وكان من أمر القبائل أن ' + 'اجتمعت على أمر واحد '.repeat(30) + 'ثم تفرقت.';
  const r = summariseExtractive([
    { chunkId: 'c1', pdfPageNumber: 5, printedPageNumber: '3', text: long },
    { chunkId: 'c2', pdfPageNumber: 6, printedPageNumber: '4', text: 'ثم كتب الرسول كتابا إلى هرقل يدعوه إلى الإسلام في سنة ست من الهجرة.' },
  ], { maxSentences: 3 });
  assert.equal(r.lines.length, 1);
  assert.equal(r.lines[0].pdfPageNumber, 6);
});

test('the six levels grow in size and never invent text', () => {
  const page = (n: number, text: string): SummarySource => ({ chunkId: `b_p${n}_0`, text, pdfPageNumber: n, printedPageNumber: String(n) });
  const sources = Array.from({ length: 12 }, (_, i) =>
    page(i + 1, `وفي سنة ${i + 1} من الهجرة وقع حدث مهم في تاريخ المسلمين ذكره أهل السير والعلماء في كتبهم المعتمدة.`),
  );
  const short = summariseExtractive(sources, summaryLevel(1));
  const long = summariseExtractive(sources, summaryLevel(6));
  assert.ok(short.lines.length <= 3, `level 1 must stay short, got ${short.lines.length}`);
  assert.ok(long.lines.length > short.lines.length, 'level 6 must cover more than level 1');
  const all = new Set(sources.map((s) => s.text));
  for (const line of long.lines) assert.ok(all.has(line.text), 'every line must exist in the source');
  assert.equal(summaryLevel(99).level, 3, 'an out-of-range level falls back to 3');
});
