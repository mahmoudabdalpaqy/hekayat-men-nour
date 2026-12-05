import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { normalizeArabic } from '../libraryCore.ts';
import { rankChunks } from '../librarySearch.ts';

const SRC = path.join(process.cwd(), 'data', 'tenants', 'starter', 'indexes');
const files = fs.readdirSync(SRC).filter((f) => f.endsWith('.json'));

interface SlimChunk {
  chunkId: string;
  text: string;
  headings?: string[];
  headingTexts?: string[];
  bookTitle?: string;
  normalizedText?: string;
}
interface SlimBook {
  bookId: string;
  bookTitle: string;
  chunks: SlimChunk[];
}

const readBook = (dir: string, file: string) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as SlimBook;

/** The real ranking the engine and the device both use, with no embedder (lexical only). */
const rank = async (book: SlimBook, query: string, normalizedTextOf: (c: SlimChunk) => string) => {
  const chunks = book.chunks.map((c) => ({
    chunkId: c.chunkId,
    text: c.text,
    normalizedText: normalizedTextOf(c),
    bookTitle: book.bookTitle,
    embedding: [] as number[],
    headings: c.headings,
    headingTexts: c.headingTexts,
    bookId: book.bookId,
    volumeNumber: 1,
    fileUrl: '',
    pdfPageNumber: 0,
    printedPageNumber: null,
  }));
  const ranked = await rankChunks({ query, books: [{ bookId: book.bookId, bookTitle: book.bookTitle, category: 'عام', chunks }], topK: 5 });
  return ranked.map((r) => ({ id: r.chunkId, score: r.score, heading: r.matchedHeading ?? null }));
};

test('the shipped starter bundle drops normalizedText and rebuilding it on the device gives identical text and identical search results', async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-'));
  const built = spawnSync('node', ['scripts/buildStarterBundle.mjs', out], { encoding: 'utf8' });
  assert.equal(built.status, 0, `bundle build failed: ${built.stderr}`);
  assert.match(built.stdout, /books=3 chunks=\d+/);

  for (const file of files) {
    const full = readBook(SRC, file);
    const slim = readBook(out, file);
    assert.equal(slim.chunks.length, full.chunks.length, `${file}: no chunk lost`);

    for (let i = 0; i < slim.chunks.length; i++) {
      assert.equal('normalizedText' in slim.chunks[i], false, 'the bundle must not carry normalizedText');
      assert.equal(slim.chunks[i].text, full.chunks[i].text, 'the text itself is untouched');
      // the rebuild path the device uses, checked against what the server had written
      assert.equal(normalizeArabic(slim.chunks[i].text), full.chunks[i].normalizedText ?? normalizeArabic(full.chunks[i].text));
    }

    for (const query of ['غزوة بدر', 'الهجرة إلى المدينة', 'الصدق والأمانة', 'أبو سفيان']) {
      const before = await rank(full, query, (c) => c.normalizedText ?? normalizeArabic(c.text));
      const after = await rank(slim, query, (c) => normalizeArabic(c.text));
      assert.deepEqual(after, before, `${file}: search for "${query}" changed after dropping normalizedText`);
      assert.ok(before.length > 0, `${file}: query "${query}" finds something at all`);
    }
  }

  fs.rmSync(out, { recursive: true, force: true });
});

test('ranking reads a slim stored index without bookTitle, normalizedText or embedding on the chunks', async () => {
  const book = readBook(SRC, files[0]);
  const slim = book.chunks.map((c) => ({ chunkId: c.chunkId, text: c.text, headings: c.headings, headingTexts: c.headingTexts }));
  const ranked = await rankChunks({
    query: 'غزوة بدر',
    books: [{ bookId: book.bookId, bookTitle: book.bookTitle, category: 'عام', chunks: slim as never }],
    topK: 5,
  });
  assert.ok(ranked.length > 0, 'the slim index still ranks');
  assert.equal(ranked[0].bookTitle, book.bookTitle, 'the book title is filled from the book');
  const withFields = await rank(book, 'غزوة بدر', (c) => c.normalizedText ?? normalizeArabic(c.text));
  assert.deepEqual(ranked.map((r) => r.chunkId), withFields.map((r) => r.id), 'same ranking as a fully materialised index');
});
