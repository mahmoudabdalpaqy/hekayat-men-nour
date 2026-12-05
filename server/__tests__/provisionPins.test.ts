import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

// The launchers and the desktop shell each download ffmpeg/ffprobe from a pinned URL. If their SHA-256 tables
// drift apart, one platform silently installs a different binary. This fails the suite when they do.
test('the pinned download hashes agree across start.sh, desktop/start.ps1 and the desktop shell', () => {
  const r = spawnSync(process.execPath, ['scripts/check-provision-pins.mjs'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.match(r.stdout, /pins agree/);
});
