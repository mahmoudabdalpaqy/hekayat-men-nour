import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertExportToolsAvailable,
  classifyExportToolError,
  ExportToolError,
  EXPORT_TIMEOUT_MESSAGE,
  FFMPEG_MISSING_MESSAGE,
} from '../videoExporter.ts';
import { PublicError } from '../publicError.ts';

const realPath = process.env.PATH;

test('a missing ffmpeg binary becomes FFMPEG_MISSING with the download hint, not a generic failure', () => {
  const err = classifyExportToolError(Object.assign(new Error('spawn ffmpeg ENOENT'), { code: 'ENOENT' }));
  assert.ok(err instanceof ExportToolError);
  assert.ok(err instanceof PublicError);
  assert.equal((err as ExportToolError).code, 'FFMPEG_MISSING');
  assert.equal((err as ExportToolError).status, 503);
  assert.equal(err.message, FFMPEG_MISSING_MESSAGE);
  assert.match(err.message, /ffmpeg/);
});

test('a killed export becomes EXPORT_TIMEOUT with the advice to lower the quality', () => {
  const err = classifyExportToolError(Object.assign(new Error('Command failed'), { killed: true, signal: 'SIGKILL' }));
  assert.equal((err as ExportToolError).code, 'EXPORT_TIMEOUT');
  assert.equal(err.message, EXPORT_TIMEOUT_MESSAGE);
  assert.match(err.message, /480p/);
});

test('an unrelated failure is passed through untouched, so internal details are never shown to the owner', () => {
  const raw = new Error('/srv/tenants/x/render/seg_0.mp4: permission denied');
  const out = classifyExportToolError(raw);
  assert.equal(out, raw);
  assert.ok(!(out instanceof PublicError));
});

test('the preflight refuses with FFMPEG_MISSING when no ffmpeg is on PATH, and passes when one is', async () => {
  process.env.PATH = '/nonexistent-hekayat-test-dir';
  try {
    await assert.rejects(assertExportToolsAvailable(), (e: unknown) => {
      assert.equal((e as ExportToolError).code, 'FFMPEG_MISSING');
      return true;
    });
  } finally {
    if (realPath === undefined) delete process.env.PATH;
    else process.env.PATH = realPath;
  }
  await assert.doesNotReject(assertExportToolsAvailable());
});
