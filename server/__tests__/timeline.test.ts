import test from 'node:test';
import assert from 'node:assert/strict';
import { validateTimelineEvents } from '../timeline.ts';

const chunk = {
  chunkId: 'b1_p7_0',
  bookId: 'b1',
  bookTitle: 'السيرة',
  author: 'ابن هشام',
  pdfPageNumber: 7,
  text: 'ثم كانت غزوة بدر الكبرى في سنة اثنتين من الهجرة في شهر رمضان وكان النصر للمسلمين',
};

test('timeline: keeps only events whose quote and date phrase are verbatim in the cited chunk', () => {
  const events = validateTimelineEvents(
    [
      { chunkId: 'b1_p7_0', yearText: 'سنة اثنتين من الهجرة', yearHijri: 2, event: 'غزوة بدر', quote: 'كانت غزوة بدر الكبرى في سنة اثنتين من الهجرة' },
      { chunkId: 'b1_p7_0', yearText: 'سنة ثلاث', yearHijri: 3, event: 'مختلق', quote: 'كانت غزوة أحد في سنة ثلاث من الهجرة' },
      { chunkId: 'nope', yearText: 'سنة اثنتين', yearHijri: 2, event: 'x', quote: 'كانت غزوة بدر الكبرى في سنة اثنتين' },
      { chunkId: 'b1_p7_0', yearText: 'سنة عشر', yearHijri: 10, event: 'تاريخ ليس في الاقتباس', quote: 'ثم كانت غزوة بدر الكبرى في سنة' },
    ],
    [chunk]
  );
  assert.equal(events.length, 1);
  assert.equal(events[0].page, 7);
  assert.equal(events[0].yearHijri, 2);
  assert.equal(events[0].bookTitle, 'السيرة');
});
