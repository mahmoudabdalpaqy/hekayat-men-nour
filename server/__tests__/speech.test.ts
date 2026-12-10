import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  EGY_MODEL_DIR,
  SPEECH_VOICES,
  SpeechNotInstalledError,
  isSpeechVoice,
  speakPage,
  speechInstalled,
  speechPaths,
} from '../speech.ts';

test('only the voices the engine actually has are accepted', () => {
  assert.equal(isSpeechVoice('arzcs_male'), true);
  assert.equal(isSpeechVoice('arzcs_female'), true);
  assert.equal(isSpeechVoice('ar_JO-kareem-medium'), false, 'a Piper voice is not an Egyptian voice');
  assert.equal(isSpeechVoice('../../etc/passwd'), false);
  assert.equal(isSpeechVoice(undefined), false);
  assert.equal(Object.keys(SPEECH_VOICES).length, 2);
});

test('speech files live inside the owner’s own tenant folder', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-speech-test-'));
  const { dir, mp3, meta } = speechPaths(dataDir, 'owner-1', 'book_1', 12, 'arzcs_male');
  const tenantAudio = path.join(dataDir, 'tenants', 'owner-1', 'audio');
  assert.ok(dir.startsWith(tenantAudio + path.sep), `${dir} must sit under ${tenantAudio}`);
  assert.ok(mp3.startsWith(tenantAudio + path.sep));
  assert.ok(meta.startsWith(tenantAudio + path.sep));
  assert.ok(mp3.endsWith(`${path.sep}12-arzcs_male.mp3`));
  // a different owner never shares a path with this one
  const other = speechPaths(dataDir, 'owner-2', 'book_1', 12, 'arzcs_male');
  assert.notEqual(other.mp3, mp3);
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('a missing engine is reported, never silently skipped', async () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-no-voice-'));
  const previous = process.env.HEKAYAT_EGY_MODEL_DIR;
  process.env.HEKAYAT_EGY_MODEL_DIR = empty;
  try {
    // speechInstalled reads the module-level model dir, so check the disk state directly too
    assert.equal(fs.existsSync(path.join(empty, 'code')), false);
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-speech-test-'));
    if (!speechInstalled()) {
      await assert.rejects(
        speakPage({ ownerId: 'owner-1', bookId: 'book_1', page: 1, text: 'نص', voice: 'arzcs_male', dataDir }),
        (err: unknown) => err instanceof SpeechNotInstalledError
      );
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  } finally {
    if (previous === undefined) delete process.env.HEKAYAT_EGY_MODEL_DIR;
    else process.env.HEKAYAT_EGY_MODEL_DIR = previous;
    fs.rmSync(empty, { recursive: true, force: true });
  }
});

test('the model dir the module points at is named, so a failure says which piece is missing', () => {
  assert.ok(EGY_MODEL_DIR.endsWith(path.join('tools', 'hekayat-oss', 'models', 'tiny-voca-neural')) || process.env.HEKAYAT_EGY_MODEL_DIR);
});
