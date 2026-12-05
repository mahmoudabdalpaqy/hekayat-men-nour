import test from 'node:test';
import assert from 'node:assert/strict';
import { getDimensions } from '../../src/lib/canvasRenderer.ts';
import { validateExportParams } from '../videoExporter.ts';

const scenes = [{ pngDataUrl: 'data:image/png;base64,AAAA', durationSec: 2 }];

test('480p dimensions are even for every aspect ratio and pass server validation', () => {
  for (const ar of ['16:9', '9:16', '1:1'] as const) {
    const d = getDimensions(ar, '480p');
    assert.equal(d.width % 2, 0);
    assert.equal(d.height % 2, 0);
    assert.equal(Math.min(d.width, d.height), 480);
    const v = validateExportParams({ width: d.width, height: d.height, scenes });
    assert.deepEqual(v, d);
  }
});

test('720p and 1080p dimensions are unchanged', () => {
  assert.deepEqual(getDimensions('16:9', '720p'), { width: 1280, height: 720 });
  assert.deepEqual(getDimensions('16:9', '1080p'), { width: 1920, height: 1080 });
  assert.deepEqual(getDimensions('9:16', '720p'), { width: 720, height: 1280 });
});
