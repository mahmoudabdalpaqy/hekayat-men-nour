import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { headingBoost, lexicalArabicScore, normalizeArabic } from '../libraryCore.ts';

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

/** The same scoring the engine does for lexical-only search, so the comparison is the real thing. */
const rank = (book: SlimBook, query: string, normalizedTextOf: (c: SlimChunk) => string) => {
  const q = normalizeArabic(query);
  return book.chunks
    .map((c) => {
      const lex = lexicalArabicScore(q, normalizedTextOf(c));
      const titleBonus = normalizeArabic(book.bookTitle).includes(q) ? 0.2 : 0;
      const hb = headingBoost(q, c.headings, c.headingTexts);
      return { id: c.chunkId, score: lex + titleBonus + hb.boost, heading: hb.heading };
    })
    .filter((r) => r.score > 0.12)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);
};

test('the shipped starter bundle drops normalizedText and rebuilding it on the device gives identical text and identical search results', () => {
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
      const before = rank(full, query, (c) => c.normalizedText ?? normalizeArabic(c.text));
      const after = rank(slim, query, (c) => normalizeArabic(c.text));
      assert.deepEqual(after, before, `${file}: search for "${query}" changed after dropping normalizedText`);
      assert.ok(before.length > 0, `${file}: query "${query}" finds something at all`);
    }
  }

  fs.rmSync(out, { recursive: true, force: true });
});
