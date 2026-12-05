import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { scenesFromSummaryLines } from '../videoScenesFromSource.ts';
import { exportScenesToMp4 } from '../videoExporter.ts';
import type { SummaryLine } from '../extractiveSummary.ts';

// Item 24 (video): "production from a book, a chapter or a summary". The scenes come from the book's own
// sentences (no model), and those scenes must actually render into a playable file. This test walks the whole
// chain: book text -> cited scenes -> MP4 on disk, and then reads the file back with ffprobe.

const UID = 'demo-user';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vidbook-'));

const line = (n: number, text: string): SummaryLine => ({
  text,
  chunkId: `book_y_p${n}_0`,
  pdfPageNumber: n,
  printedPageNumber: String(n),
  section: null,
  charStart: 0,
  charEnd: text.length,
  score: 1,
});

const slide = (dir: string, name: string): string => {
  const p = path.join(dir, name);
  execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=0x0D5C46:s=320x180', '-frames:v', '1', p]);
  return `data:image/png;base64,${fs.readFileSync(p).toString('base64')}`;
};

test('24 video: a book becomes cited scenes, and those scenes render into a real MP4', async () => {
  const dir = tmp();
  const book = [
    line(1, 'بدأت القصة بمقدمة عن حال العرب قبل البعثة وتقاليدهم في الحج والتجارة بين الشام واليمن قديماً.'),
    line(2, 'ثم جاء ذكر الهجرة إلى المدينة وما لاقاه المسلمون فيها من أذى قريش حتى أذن الله لهم بالخروج.'),
    line(3, 'وانتهى الفصل بالحديث عن غزوة بدر الكبرى وعدد المسلمين فيها وقلة عتادهم ثم نصر الله لهم عليها.'),
  ];

  const built = scenesFromSummaryLines({
    bookId: 'book_y',
    bookTitle: 'السيرة النبوية',
    lines: book,
    durationSec: 6,
    maxScenes: 3,
  });
  assert.equal(built.scenes.length, 3);
  assert.equal(built.aiGenerated, false);

  const out = await exportScenesToMp4({
    ownerId: UID,
    projectId: 'vid_book_export',
    width: 320,
    height: 180,
    dataDir: dir,
    burnCaptions: true,
    scenes: built.scenes.map((s, i) => ({
      pngDataUrl: slide(dir, `slide-${i + 1}.png`),
      durationSec: 2,
      captionText: s.narrationText,
    })),
  });

  const file = path.join(dir, 'tenants', UID, 'videos', out.fileName);
  assert.ok(fs.existsSync(file), 'الملف الناتج موجود على القرص');
  assert.ok(out.sizeBytes > 0, 'الملف ليس فارغاً');

  const probe = execFileSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height', '-of', 'json', file],
    { encoding: 'utf8' },
  );
  const meta = JSON.parse(probe) as {
    format: { duration: string };
    streams: Array<{ codec_type: string; width?: number; height?: number }>;
  };
  const duration = Number(meta.format.duration);
  // The exporter never renders a scene shorter than 3 seconds (EXPORT_LIMITS), so 3 scenes are about 9 seconds.
  assert.ok(duration >= 8 && duration <= 10.5, `طول الفيديو يساوي مجموع المشاهد تقريباً: ${duration}`);
  const video = meta.streams.find((s) => s.codec_type === 'video');
  assert.ok(video, 'الفيديو فيه مسار صورة');
  assert.equal(video!.width, 320);
  assert.equal(video!.height, 180);

  // Every caption that was burned into the video came from a book sentence, and each carries its page.
  for (const scene of built.scenes) {
    assert.ok(book.some((b) => b.text.includes(scene.narrationText)), 'التعليق منقول من الكتاب');
    assert.match(scene.sourceCitation, /^ص \d+ — السيرة النبوية$/);
  }
});
