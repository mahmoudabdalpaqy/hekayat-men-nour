import assert from 'node:assert/strict';
import test from 'node:test';
import { ar } from '../../src/i18n/ar.ts';
import { en } from '../../src/i18n/en.ts';

const vars = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join(',');

test('i18n: Arabic and English have the same keys, none empty', () => {
  const a = Object.keys(ar).sort();
  const e = Object.keys(en).sort();
  assert.deepEqual(a, e);
  for (const k of a) {
    assert.ok((ar as Record<string, string>)[k].trim().length > 0, `empty ar: ${k}`);
    assert.ok((en as Record<string, string>)[k].trim().length > 0, `empty en: ${k}`);
  }
});

test('i18n: placeholders match between languages', () => {
  for (const k of Object.keys(ar)) {
    assert.equal(vars((ar as Record<string, string>)[k]), vars((en as Record<string, string>)[k]), `placeholder mismatch: ${k}`);
  }
});

test('i18n: English strings contain no Arabic letters except where a quote is intentional', () => {
  const allowed = new Set(['appName', 'switch_language', 'nav_quran']);
  for (const [k, v] of Object.entries(en)) {
    if (allowed.has(k)) continue;
    assert.ok(!/[\u0621-\u064A]/.test(v), `Arabic letters in en.${k}`);
  }
});
