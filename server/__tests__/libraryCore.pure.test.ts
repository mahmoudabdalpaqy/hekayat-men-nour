import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  normalizeArabic,
  headingCandidates,
  headingBoost,
  groupParagraphs,
  pdfItemsToLines,
  lexicalArabicScore,
} from '../libraryCore.ts';

const CORE = path.join(process.cwd(), 'server', 'libraryCore.ts');

test('libraryCore imports nothing from Node, so it can run in a browser or on a phone', () => {
  const src = fs.readFileSync(CORE, 'utf8');
  const imports = src.match(/^\s*import\s.+$/gm) ?? [];
  assert.deepEqual(imports, [], `libraryCore must stay dependency-free, found: ${imports.join(' | ')}`);
  assert.equal(/require\(/.test(src), false, 'libraryCore must not use require()');
  assert.equal(/node:/.test(src), false, 'libraryCore must not reference node: built-ins');
});

test('normalizeArabic strips diacritics and unifies letter shapes', () => {
  assert.equal(normalizeArabic('  الإِسْلَامُ  '), 'الاسلام');
});

test('headingCandidates keeps short title-like lines only', () => {
  const heads = headingCandidates('باب الوضوء\nهذا سطر طويل جدا فيه كلام كثير من الشرح والتوضيح للقارئ الكريم\n12');
  assert.deepEqual(heads.map((h) => h.text), ['باب الوضوء']);
});

test('headingBoost rewards a query that covers a heading', () => {
  const heads = headingCandidates('باب الوضوء');
  const boosted = headingBoost(normalizeArabic('باب الوضوء'), heads.map((h) => h.norm), heads.map((h) => h.text));
  assert.equal(boosted.boost, 0.5);
  assert.equal(boosted.heading, 'باب الوضوء');
});

test('groupParagraphs keeps headings on their own line and respects maxChars', () => {
  const longParagraph = 'نص طويل من الشرح '.repeat(12);
  const blocks = groupParagraphs(`باب الوضوء\n\n${longParagraph}`, 60);
  assert.ok(blocks.length >= 3, `expected several blocks, got ${blocks.length}`);
  assert.ok(blocks.every((b) => b.length <= 60), `every block fits maxChars: ${blocks.map((b) => b.length)}`);
  assert.ok(blocks[0].startsWith('باب الوضوء'), 'the heading stays at the start of its block');
  assert.equal(blocks.join('\n').includes('باب الوضوء\n'), true, 'the heading keeps its own line');
});

test('pdfItemsToLines rebuilds lines from y movement and end-of-line flags', () => {
  const text = pdfItemsToLines([
    { str: 'السلام', transform: [1, 0, 0, 1, 0, 700] },
    { str: 'عليكم', transform: [1, 0, 0, 1, 40, 700] },
    { str: 'ورحمة', transform: [1, 0, 0, 1, 0, 680], hasEOL: true },
  ]);
  assert.equal(text, 'السلام عليكم\nورحمة');
});

test('lexicalArabicScore matches whole words and attached Arabic prefixes, never bare substrings', () => {
  const doc = normalizeArabic('قال النبي صلى الله عليه وسلم في الوضوء');
  assert.ok(lexicalArabicScore(normalizeArabic('الوضوء'), doc) > 0);
  assert.ok(lexicalArabicScore(normalizeArabic('وضوء'), doc) > 0, 'prefix و is allowed');
  assert.equal(lexicalArabicScore(normalizeArabic('ضو'), doc), 0, 'bare substring must not score');
});
