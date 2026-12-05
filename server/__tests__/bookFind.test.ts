import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { findInBook } from '../bookFind.ts';

const chunks = [
  { pdfPageNumber: 2, text: 'وُلِدَ النبيُّ صلى الله عليه وسلم في عام الفيل.' },
  { pdfPageNumber: 1, text: 'مقدمة الكتاب وسبب تأليفه.' },
  { pdfPageNumber: 2, text: 'ثم نشأ يتيماً في مكة.' },
  { pdfPageNumber: 5, text: 'الفيل والفيلة مذكوران؛ وعام الفيل مرة أخرى: عام الفيل.' },
];

describe('search inside a book', () => {
  it('finds a word across diacritics and alef/yaa/taa-marbuta variants, pages in order', () => {
    const r = findInBook(chunks, 'النبي');
    assert.deepEqual(r.pages.map((p) => p.page), [2]);
    assert.equal(findInBook(chunks, 'مقدمه').pages[0].page, 1, 'taa marbuta and haa match');
    assert.equal(findInBook(chunks, 'اليتيم').totalHits, 0, 'a different word does not match');
    assert.equal(findInBook(chunks, 'يتيما').pages[0].page, 2, 'tanween-alef matches');
  });
  it('counts every occurrence and reports pages in page order', () => {
    const r = findInBook(chunks, 'عام الفيل');
    assert.deepEqual(r.pages.map((p) => [p.page, p.count]), [[2, 1], [5, 2]]);
    assert.equal(r.totalHits, 3);
  });
  it('the snippet is the book\'s own text, with its diacritics, around the match', () => {
    const r = findInBook(chunks, 'النبي');
    assert.ok(r.pages[0].snippet.includes('النبيُّ'), r.pages[0].snippet);
  });
  it('ignores queries that are too short or empty, and never throws on odd input', () => {
    assert.equal(findInBook(chunks, '').totalHits, 0);
    assert.equal(findInBook(chunks, 'ا').totalHits, 0);
    assert.equal(findInBook(chunks, '   ').totalHits, 0);
    assert.equal(findInBook(chunks, '(*[').totalHits, 0);
    assert.doesNotThrow(() => findInBook(chunks, undefined as unknown as string));
  });
  it('limits the number of pages returned and says so', () => {
    const many = Array.from({ length: 150 }, (_, i) => ({ pdfPageNumber: i + 1, text: 'كلمة مكررة' }));
    const r = findInBook(many, 'مكررة');
    assert.equal(r.pages.length, 100); assert.equal(r.truncated, true); assert.equal(r.totalHits, 150);
  });
});
