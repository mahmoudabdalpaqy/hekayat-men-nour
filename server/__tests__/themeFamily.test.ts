import assert from 'node:assert/strict';
import { test } from 'node:test';
import { THEME_PALETTES } from '../../src/lib/canvasRenderer.ts';

/**
 * The four themes are one family, and this is the guard.
 *
 * He asked for the four drawn backgrounds to stop looking like four designs. The rule that makes
 * them a family is not "they are all nice colours": it is that the gold, the ink relationship and
 * the paper ramp are shared, and that only the paper's temperature and the one dark member differ.
 * A test here is what stops the next palette tweak from quietly splitting them again.
 */

const LIGHT = ['whiteboard', 'emerald', 'parchment'];

test('there are exactly four themes', () => {
  assert.deepEqual(Object.keys(THEME_PALETTES).sort(), ['emerald', 'night', 'parchment', 'whiteboard']);
});

test('every theme has the same five-step paper ramp', () => {
  for (const [name, palette] of Object.entries(THEME_PALETTES)) {
    assert.equal(palette.paper.length, 5, `${name} needs five tones`);
    for (const tone of palette.paper) {
      assert.equal(tone.length, 3, `${name} tone must be rgb`);
      for (const channel of tone) {
        assert.ok(channel >= 0 && channel <= 255, `${name} channel out of range`);
      }
    }
  }
});

test('the three light themes share one gold and one ink', () => {
  const golds = new Set(LIGHT.map((n) => THEME_PALETTES[n].gold));
  const primaries = new Set(LIGHT.map((n) => THEME_PALETTES[n].primary));
  assert.equal(golds.size, 1, `light themes must share one gold, got ${[...golds].join(', ')}`);
  assert.equal(primaries.size, 1, `light themes must share one primary, got ${[...primaries].join(', ')}`);
});

test('parchment keeps the approved paper tones, so the default look does not drift', () => {
  assert.deepEqual(
    THEME_PALETTES.parchment.paper.map((t) => t.join(',')),
    ['247,244,234', '245,242,231', '243,240,228', '241,237,224', '238,234,220']
  );
});

test('night is the one dark member and keeps the bright pair', () => {
  assert.equal(THEME_PALETTES.night.dark, true);
  for (const name of LIGHT) assert.equal(THEME_PALETTES[name].dark, false, `${name} must stay light`);
  assert.notEqual(THEME_PALETTES.night.gold, THEME_PALETTES.parchment.gold);
  assert.equal(THEME_PALETTES.night.text, '#F1F5F3');
});
