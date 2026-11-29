import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { CaptionSegment } from './captions.ts';

const execFileAsync = promisify(execFile);

/** whisper.cpp (MIT) runs locally on CPU. Set WHISPER_CPP_BIN (whisper-cli) and WHISPER_MODEL (ggml-*.bin). */
export function whisperAvailable(): boolean {
  const bin = process.env.WHISPER_CPP_BIN?.trim();
  const model = process.env.WHISPER_MODEL?.trim();
  return Boolean(bin && model && fs.existsSync(bin) && fs.existsSync(model));
}

export function parseSrt(srt: string): CaptionSegment[] {
  const toSec = (t: string) => {
    const m = t.trim().match(/(\d+):(\d+):(\d+)[,.](\d+)/);
    return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0')) / 1000 : 0;
  };
  const out: CaptionSegment[] = [];
  for (const block of srt.replace(/\r/g, '').split(/\n\n+/)) {
    const lines = block.split('\n').filter(Boolean);
    const timing = lines.find((l) => l.includes('-->'));
    if (!timing) continue;
    const [a, b] = timing.split('-->');
    const text = lines.slice(lines.indexOf(timing) + 1).join(' ').trim();
    if (text) out.push({ start: toSec(a), end: toSec(b), text });
  }
  return out;
}

/** Transcribes Arabic speech into timed segments. Throws when whisper is not configured. */
export async function transcribeArabic(audioPath: string, timeoutMs = 10 * 60 * 1000): Promise<CaptionSegment[]> {
  if (!whisperAvailable()) throw new Error('whisper.cpp غير مُعدّ (WHISPER_CPP_BIN / WHISPER_MODEL).');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'whisper-'));
  try {
    const wav = path.join(work, 'in.wav');
    await execFileAsync('ffmpeg', ['-y', '-i', audioPath, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wav], {
      timeout: timeoutMs,
    });
    const outBase = path.join(work, 'out');
    await execFileAsync(
      process.env.WHISPER_CPP_BIN!,
      ['-m', process.env.WHISPER_MODEL!, '-f', wav, '-l', 'ar', '-osrt', '-of', outBase, '-t', process.env.WHISPER_THREADS || '2'],
      { timeout: timeoutMs, maxBuffer: 20 * 1024 * 1024 }
    );
    return parseSrt(fs.readFileSync(`${outBase}.srt`, 'utf8'));
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
