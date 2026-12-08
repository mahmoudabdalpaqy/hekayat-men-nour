#!/usr/bin/env node
/**
 * Assemble the cards + narration into one MP4 with FFmpeg.
 *
 * Captions are burned with libass using the app's own captions.ts (buildAss), so the
 * burned text looks exactly like the app's exports. Ken Burns motion uses the same
 * zoompan recipe as server/videoExporter.ts.
 *
 * Usage:
 *   node --experimental-strip-types build_video.mjs \
 *     --scenes scenes.json --cards build/cards --timings build/audio/timings.json \
 *     --out build/out/salman.mp4 [--width 1280 --height 720 --fps 24 --crf 20]
 *
 * A scene may instead point at a video clip (the Muse slot): add "clip": "path.mp4" to
 * that scene in scenes.json, or drop a file named <sceneId>.mp4 into --clip-dir.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
// One copy of the caption builder: the app's own, so burned captions cannot drift from the app's exports.
import { buildAss } from '../../server/captions.ts';

const execFileAsync = promisify(execFile);

function arg(name, fallback = '') {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const num = (v, d) => (v === '' || v === undefined ? d : Number(v));

const SCENES = path.resolve(arg('scenes', 'scenes.json'));
const CARDS = path.resolve(arg('cards', 'build/cards'));
const TIMINGS = path.resolve(arg('timings', 'build/audio/timings.json'));
const CLIP_DIR = arg('clip-dir', '') ? path.resolve(arg('clip-dir')) : '';
const OUT = path.resolve(arg('out', 'build/out/video.mp4'));
const WIDTH = num(arg('width'), 1280);
const HEIGHT = num(arg('height'), 720);
const FPS = num(arg('fps'), 24);
const CRF = String(num(arg('crf'), 20));
const FONTS_DIR = arg('fonts-dir', '/usr/share/fonts/truetype/noto');
const THREADS = String(num(arg('threads'), 2));
const ZOOM_UP = num(arg('zoom-upscale'), 1.3);

const data = JSON.parse(fs.readFileSync(SCENES, 'utf8'));
const timings = JSON.parse(fs.readFileSync(TIMINGS, 'utf8'));
const byId = new Map(timings.scenes.map((s) => [s.sceneId, s]));
const work = path.join(path.dirname(OUT), '_segments');
fs.mkdirSync(work, { recursive: true });
fs.mkdirSync(path.dirname(OUT), { recursive: true });

function clipFor(scene) {
  if (scene.clip) return path.resolve(scene.clip);
  if (CLIP_DIR) {
    const guess = path.join(CLIP_DIR, `${scene.sceneId}.mp4`);
    if (fs.existsSync(guess)) return guess;
  }
  return null;
}

const segments = [];
let total = 0;

for (const [i, scene] of data.scenes.entries()) {
  const timing = byId.get(scene.sceneId);
  if (!timing) throw new Error(`no narration timing for ${scene.sceneId}: run tts.py first`);
  const duration = Number(timing.duration);
  const audioPath = path.resolve(timing.audio);

  const assPath = path.join(work, `cap_${i}.ass`);
  fs.writeFileSync(assPath, buildAss(timing.segments, WIDTH, HEIGHT), 'utf8');

  const segPath = path.join(work, `seg_${i}.mp4`);
  const clip = clipFor(scene);
  const card = path.join(CARDS, `${scene.sceneId}.png`);
  if (!clip && !fs.existsSync(card)) throw new Error(`missing card ${card}`);

  const frames = Math.max(1, Math.round(duration * FPS));
  const zoomEnd = 0.09;
  const variant = i % 3;
  const z = variant === 1 ? `${(1 + zoomEnd).toFixed(3)}-${zoomEnd}*on/${frames}` : `1+${zoomEnd}*on/${frames}`;
  const x = variant === 2 ? `(iw-iw/zoom)*on/${frames}` : 'iw/2-(iw/zoom/2)';
  const y = 'ih/2-(ih/zoom/2)';
  const big = (n) => Math.round((n * ZOOM_UP) / 2) * 2;
  const fit = `scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2`;
  const kenburns =
    `scale=${big(WIDTH)}:${big(HEIGHT)}:force_original_aspect_ratio=increase,` +
    `crop=${big(WIDTH)}:${big(HEIGHT)},` +
    `zoompan=z='${z}':x='${x}':y='${y}':d=1:s=${WIDTH}x${HEIGHT}:fps=${FPS},format=yuv420p`;
  const subs = `subtitles=cap_${i}.ass:fontsdir=${FONTS_DIR}`;

  const args = clip
    ? ['-y', '-stream_loop', '-1', '-i', clip, '-i', audioPath]
    : ['-y', '-loop', '1', '-i', card, '-i', audioPath];
  const vf = clip ? `${fit},${subs}` : `${fit},${kenburns},${subs}`;

  args.push(
    '-vf', vf,
    '-t', duration.toFixed(2),
    '-threads', THREADS,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', CRF, '-pix_fmt', 'yuv420p', '-r', String(FPS),
    '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2',
    '-shortest', segPath,
  );
  await execFileAsync('ffmpeg', args, { cwd: work, maxBuffer: 20 * 1024 * 1024, timeout: 15 * 60 * 1000 });
  segments.push(segPath);
  total += duration;
  console.log(`segment ${i + 1}/${data.scenes.length} ${scene.sceneId} ${duration.toFixed(1)}s ${clip ? '[clip]' : '[card]'}`);
}

const listPath = path.join(work, 'concat.txt');
fs.writeFileSync(listPath, segments.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'), 'utf8');
const joined = path.join(work, 'joined.mp4');
await execFileAsync('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', joined], {
  maxBuffer: 20 * 1024 * 1024,
});

// one loudness pass on the finished file (audio only; video is copied)
await execFileAsync(
  'ffmpeg',
  ['-y', '-i', joined, '-c:v', 'copy', '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11', '-c:a', 'aac', '-b:a', '128k', '-ar', '44100',
    '-movflags', '+faststart', OUT],
  { maxBuffer: 20 * 1024 * 1024 },
);

const stat = fs.statSync(OUT);
const manifest = {
  video: OUT,
  bytes: stat.size,
  width: WIDTH,
  height: HEIGHT,
  fps: FPS,
  durationSec: Math.round(total * 10) / 10,
  scenes: data.scenes.map((s) => ({
    sceneId: s.sceneId,
    title: s.title,
    source: s.sourceCitation,
    seconds: byId.get(s.sceneId)?.duration,
    captions: byId.get(s.sceneId)?.segments?.length ?? 0,
    visual: clipFor(s) ? 'clip' : 'card',
  })),
};
fs.writeFileSync(path.join(path.dirname(OUT), 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
console.log(JSON.stringify({ out: OUT, bytes: stat.size, seconds: manifest.durationSec }, null, 2));
