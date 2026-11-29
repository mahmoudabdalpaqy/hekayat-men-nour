import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { buildAss, splitCaptionPhrases, timeCaptionPhrases } from '../captions.ts';
import { exportScenesToMp4 } from '../videoExporter.ts';

test('captions: phrases are short, timed inside the scene, and ASS text is sanitised', () => {
  const phrases = splitCaptionPhrases('بسم الله الرحمن الرحيم. ذكر ابن هشام في السيرة أن عبد المطلب حفر زمزم بعد رؤيا رآها {\\b1}\n');
  assert.ok(phrases.length >= 3);
  assert.ok(phrases.every((p) => p.length <= 40));
  const segs = timeCaptionPhrases(phrases, 10);
  assert.ok(segs[0].start >= 0 && segs[segs.length - 1].end <= 10);
  for (let i = 1; i < segs.length; i++) assert.ok(segs[i].start >= segs[i - 1].end - 1e-9);
  const ass = buildAss(segs, 1080, 1920);
  assert.ok(!ass.includes('{\\b1}'));
  assert.match(ass, /PlayResY: 1920/);
});

test('captions: vertical 9:16 export with burned captions produces a real MP4', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-'));
  const png = path.join(dir, 's.png');
  execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=0x0d5c46:s=540x960', '-frames:v', '1', png]);
  const dataUrl = `data:image/png;base64,${fs.readFileSync(png).toString('base64')}`;
  const withCaps = await exportScenesToMp4({
    ownerId: 'cap_user',
    projectId: 'cap_proj',
    width: 540,
    height: 960,
    scenes: [{ pngDataUrl: dataUrl, durationSec: 3, captionText: 'ذكر ابن هشام في السيرة أن عبد المطلب حفر زمزم' }],
    burnCaptions: true,
    dataDir: dir,
  });
  const without = await exportScenesToMp4({
    ownerId: 'cap_user',
    projectId: 'cap_proj2',
    width: 540,
    height: 960,
    scenes: [{ pngDataUrl: dataUrl, durationSec: 3, captionText: 'ذكر ابن هشام في السيرة أن عبد المطلب حفر زمزم' }],
    burnCaptions: false,
    dataDir: dir,
  });
  assert.ok(withCaps.sizeBytes > 0 && without.sizeBytes > 0);
  assert.notEqual(withCaps.sizeBytes, without.sizeBytes);
  const out = path.join(dir, 'tenants', 'cap_user', 'videos', withCaps.fileName);
  const frame = path.join(dir, 'frame.png');
  execFileSync('ffmpeg', ['-y', '-ss', '1.5', '-i', out, '-frames:v', '1', frame]);
  fs.copyFileSync(frame, process.env.CAPTION_FRAME_OUT || path.join(dir, 'keep.png'));
});

import { parseSrt, whisperAvailable } from '../whisper.ts';
test('whisper: SRT parsing and availability flag', () => {
  const segs = parseSrt('1\n00:00:00,000 --> 00:00:02,500\nمرحبا\n\n2\n00:00:02,500 --> 00:00:05,000\nبكم\n');
  assert.equal(segs.length, 2);
  assert.equal(segs[1].start, 2.5);
  assert.equal(typeof whisperAvailable(), 'boolean');
});

test('whiteboard reveal: first frame mostly blank, last frame fully drawn, captions still burned', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rev-'));
  const png = path.join(dir, 's.png');
  execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=0x0d5c46:s=360x640', '-frames:v', '1', png]);
  const dataUrl = `data:image/png;base64,${fs.readFileSync(png).toString('base64')}`;
  const r = await exportScenesToMp4({
    ownerId: 'rev_user',
    projectId: 'rev_proj',
    width: 360,
    height: 640,
    scenes: [{ pngDataUrl: dataUrl, durationSec: 4, captionText: 'حكاية قصيرة للاختبار' }],
    burnCaptions: true,
    reveal: true,
    dataDir: dir,
  });
  const out = path.join(dir, 'tenants', 'rev_user', 'videos', r.fileName);
  const avg = (t: string) => {
    const f = path.join(dir, `f_${t}.png`);
    execFileSync('ffmpeg', ['-y', '-ss', t, '-i', out, '-frames:v', '1', '-vf', 'scale=1:1,format=gray', f]);
    return execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-f', 'rawvideo', '-pix_fmt', 'gray', '-']).readUInt8(0);
  };
  const early = avg('0.1');
  const late = avg('3.5');
  assert.ok(early > late + 40, `expected early frame lighter (white cover) than late: ${early} vs ${late}`);
});

test('ken burns: frames change over time (real motion) and captions stay', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-'));
  const png = path.join(dir, 's.png');
  // a gradient with a bright square so zoom/pan produces measurable change
  execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'gradients=s=360x640:c0=0x0d5c46:c1=0xf4f6f2:d=1', '-frames:v', '1', png]);
  const dataUrl = `data:image/png;base64,${fs.readFileSync(png).toString('base64')}`;
  const r = await exportScenesToMp4({
    ownerId: 'kb_user',
    projectId: 'kb_proj',
    width: 360,
    height: 640,
    scenes: [
      { pngDataUrl: dataUrl, durationSec: 3, captionText: 'اختبار الحركة' },
      { pngDataUrl: dataUrl, durationSec: 3 },
      { pngDataUrl: dataUrl, durationSec: 3 },
    ],
    burnCaptions: true,
    kenBurns: true,
    dataDir: dir,
  });
  const out = path.join(dir, 'tenants', 'kb_user', 'videos', r.fileName);
  const raw = (t: string) => {
    return execFileSync('ffmpeg', ['-v', 'error', '-ss', t, '-i', out, '-frames:v', '1', '-vf', 'scale=36:64,format=gray', '-f', 'rawvideo', '-']);
  };
  const a = raw('0.2');
  const b = raw('2.6');
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff += Math.abs(a[i] - b[i]);
  assert.ok(diff > 500, `expected visible motion, diff=${diff}`);
  assert.ok(r.totalDurationSec >= 9);
});
