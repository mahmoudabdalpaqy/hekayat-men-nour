import test from 'node:test';
import assert from 'node:assert/strict';
import { splitIntoChunks } from '../libraryCore.ts';
import { endsAtTerminator, scenesFromSummaryLines } from '../videoScenesFromSource.ts';

const HADITH = 'من سلك طريقاً يلتمس فيه علماً سهل الله له به طريقاً إلى الجنة.';
const FRAGMENT = 'من سلك طريقاً يلتمس فيه علماً سهل';

test('splitIntoChunks never cuts a sentence in half, even when one straddles the limit', () => {
  // Enough repetition that the 1400-character boundary lands inside a sentence, which is exactly
  // the case that handed the video a beheaded hadith.
  const text = Array.from({ length: 40 }, () => HADITH).join(' ');
  const chunks = splitIntoChunks(text, 1400);
  assert.ok(chunks.length > 1, 'fixture must produce more than one chunk');
  for (const chunk of chunks) {
    assert.ok(
      endsAtTerminator(chunk),
      `a chunk ends mid-sentence: ...${chunk.slice(-60)}`,
    );
  }
  // Nothing is lost or duplicated by moving the cut.
  assert.equal(chunks.join(' '), text.replace(/\s+/g, ' ').trim());
});

test('a fragment that stops mid-sentence never becomes a scene', () => {
  assert.equal(endsAtTerminator(HADITH), true);
  assert.equal(endsAtTerminator(FRAGMENT), false);

  const built = scenesFromSummaryLines({
    bookId: 'book_test',
    bookTitle: 'السيرة النبوية',
    lines: [
      { chunkId: 'c1', text: FRAGMENT, pdfPageNumber: 1, printedPageNumber: null, section: 'باب العلم', charStart: 0, charEnd: 10, score: 1 },
      { chunkId: 'c1', text: HADITH, pdfPageNumber: 1, printedPageNumber: null, section: 'باب العلم', charStart: 11, charEnd: 80, score: 1 },
      { chunkId: 'c2', text: 'وقال صلى الله عليه وسلم إنما الأعمال بالنيات.', pdfPageNumber: 2, printedPageNumber: null, section: 'باب العلم', charStart: 0, charEnd: 44, score: 1 },
    ],
    mode: 'whiteboard',
    durationSec: 30,
    maxScenes: 5,
  });

  assert.ok(built.scenes.length >= 1);
  for (const scene of built.scenes) {
    assert.ok(
      endsAtTerminator(scene.subtitleText),
      `a scene shows a cut sentence: ...${scene.subtitleText.slice(-60)}`,
    );
  }
  assert.ok(
    !built.scenes.some((s) => s.subtitleText.trim() === FRAGMENT),
    'the mid-sentence fragment was rendered as a scene',
  );
  // The headline drawn on the page must end at a terminator too, not just the caption.
  for (const scene of built.scenes) {
    assert.ok(
      endsAtTerminator(scene.title),
      `a scene headline stops mid-sentence: ...${scene.title.slice(-60)}`,
    );
  }
});
