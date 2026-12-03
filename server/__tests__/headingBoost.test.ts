import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { headingBoost, headingCandidates, hybridSearchLibrary, indexUploadedBook, normalizeArabic } from '../libraryStore.ts';

test('headingCandidates keeps short title-like lines, drops poetry, digits and long lines', () => {
  const h = headingCandidates('ص 12\nغزوة بدر الكبرى\n% بيت شعر % بيت\nقال ابن اسحاق ثم إن رسول الله صلى الله عليه وسلم سار\nكلمة\nسنة 2 هجرية');
  assert.deepEqual(h, [{ norm: normalizeArabic('غزوة بدر الكبرى'), text: 'غزوة بدر الكبرى' }]);
});

test('headingBoost needs the query to cover at least half of the heading line', () => {
  const heads = [normalizeArabic('غزوة بدر الكبرى')];
  assert.equal(headingBoost(normalizeArabic('غزوة بدر'), heads).boost, 0.5);
  assert.equal(headingBoost(normalizeArabic('بدر'), heads).boost, 0); // too short a phrase
  assert.equal(headingBoost(normalizeArabic('غزوة بدر الكبرى'), [normalizeArabic('ثم كانت غزوة بدر الكبرى بعد ذلك')]).boost, 0); // phrase is under half of the line: no boost
});

test('a chapter titled like the query outranks chunks that only mention it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-'));
  const mention = 'ذكر الراوي أن غزوة بدر وقعت في رمضان وأن غزوة بدر كانت أول لقاء. '.repeat(6);
  const page2 = 'قبل ذلك كان القوم في المدينة وأقاموا شهرا طويلا يتجهزون للسفر\nغزوة بدر الكبرى\nعير أبي سفيان قال ابن اسحاق ثم إن رسول الله صلى الله عليه وسلم سمع بأبي سفيان';
  const txt = [mention, mention + ' زيادة', page2, mention + ' أخرى'].join('\f');
  await indexUploadedBook({ bookId: 'bk', ownerId: 'u1', title: 'كتاب', author: 'م', category: 'السيرة النبوية', edition: '', volumesCount: 1, fileBuffer: Buffer.from(txt), fileName: 'bk.txt', fileType: 'txt', fileUrl: 'x', skipEmbeddings: true, dataDir: dir });
  const r = await hybridSearchLibrary({ query: 'غزوة بدر', ownerId: 'u1', topK: 3, dataDir: dir });
  assert.equal(r[0].pdfPageNumber, 3);
  assert.equal(r[0].matchedHeading, 'غزوة بدر الكبرى'); // display form, ة kept
});

for (const type of ['docx', 'pdf'] as const) {
  test(`${type} upload: chapter heading is detected on its own line and ranks first (fixture made in LibreOffice)`, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `hb-${type}-`));
    await indexUploadedBook({ bookId: 'fx', ownerId: 'u1', title: 'ك', author: 'م', category: 'السيرة النبوية', edition: '', volumesCount: 1, fileBuffer: fs.readFileSync(path.join(import.meta.dirname, 'fixtures', `fx.${type}`)), fileName: `fx.${type}`, fileType: type, fileUrl: 'x', skipEmbeddings: true, dataDir: dir });
    const r = await hybridSearchLibrary({ query: 'غزوة بدر', ownerId: 'u1', topK: 1, dataDir: dir });
    assert.equal(r[0].matchedHeading, 'غزوة بدر الكبرى');
  });
}

test('pdfItemsToLines splits on y movement and end-of-line marks', async () => {
  const { pdfItemsToLines } = await import('../libraryStore.ts');
  const t = pdfItemsToLines([{ str: 'عنوان', transform: [1, 0, 0, 1, 0, 700] }, { str: 'فصل', transform: [1, 0, 0, 1, 0, 700] }, { str: 'نص', transform: [1, 0, 0, 1, 0, 680] }, { str: 'آخر', hasEOL: true, transform: [1, 0, 0, 1, 0, 680] }, { str: 'سطر', transform: [1, 0, 0, 1, 0, 660] }]);
  assert.equal(t, 'عنوان فصل\nنص آخر\nسطر');
});
