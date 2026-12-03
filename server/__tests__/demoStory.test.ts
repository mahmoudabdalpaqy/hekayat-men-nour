import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildDemoStory, cleanPassage } from '../demoStory.ts';
import type { BookChunk } from '../libraryStore.ts';

const chunk = (over: Partial<BookChunk>): BookChunk => ({
  chunkId: 'c', bookId: 'b1', ownerId: 'starter', bookTitle: 'كتاب', author: 'مؤلف', category: 'سيرة', edition: 'ط',
  volumeNumber: 1, pdfPageNumber: 10, printedPageNumber: '5', fileUrl: '', text: 'ص 5 قال @QB@ نص % حقيقي $ هنا', normalizedText: '', embedding: [], ...over,
});

describe('demo story (no AI): only real passages with real citations', () => {
  it('cleans markup and keeps the words', () => {
    assert.equal(cleanPassage('ص 5 قال @QB@ نص % حقيقي $ هنا'), 'قال نص حقيقي هنا');
  });
  it('returns null when there are no sources (never invents)', () => {
    assert.equal(buildDemoStory('موضوع', []), null);
  });
  it('every passage carries the citation of its chunk, is flagged demo, and uses no tokens', () => {
    const r = buildDemoStory('موضوع', [chunk({ pdfPageNumber: 20, printedPageNumber: '9' }), chunk({ pdfPageNumber: 10 })])!;
    assert.equal(r.demo, true);
    assert.equal(r.usage.tokensUsed, 0);
    assert.equal(r.eventsWithCitations.length, 2);
    assert.match(r.storyText, /ص 5\)/);
    assert.match(r.storyText, /ص 9\)/);
    assert.ok(r.storyText.indexOf('ص 5)') < r.storyText.indexOf('ص 9)'), 'book order');
    assert.match(r.summary, /لم يُستخدم أي نموذج ذكاء اصطناعي/);
  });
});
