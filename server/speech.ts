import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { DATA_DIR } from './libraryStore.ts';
import { ensureTenantDirectories } from './tenantRegistry.ts';

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Read a book aloud with the local Egyptian voice (tools/hekayat-oss/say.py).
 *
 * Why page by page: Mahmoud wants to listen to a long book while he works. Rendering a whole book
 * before he can hear anything would take hours and fill the disk; one page is 1-3 minutes of audio
 * and is ready in seconds, and the player fetches the next page while the current one plays.
 *
 * Free and offline: Apache-2.0 model (23 MB), CPU only, no key, no quota. The audio is cached per
 * owner under audio/speech/<bookId>/<page>-<voice>.mp3, so listening twice costs nothing.
 */

export const SPEECH_LAYER_DIR = path.join(ROOT, 'tools', 'hekayat-oss');
const PYTHON = process.env.HEKAYAT_PYTHON || 'python3';
const FFMPEG = process.env.HEKAYAT_FFMPEG || 'ffmpeg';
export const EGY_MODEL_DIR =
  process.env.HEKAYAT_EGY_MODEL_DIR || path.join(SPEECH_LAYER_DIR, 'models', 'tiny-voca-neural');

export const SPEECH_VOICES = {
  arzcs_male: { label: 'صوت رجالي مصري', engine: 'egyptian' },
  arzcs_female: { label: 'صوت نسائي مصري', engine: 'egyptian' },
} as const;
export type SpeechVoice = keyof typeof SPEECH_VOICES;

export function isSpeechVoice(v: unknown): v is SpeechVoice {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(SPEECH_VOICES, v);
}

export class SpeechNotInstalledError extends Error {
  constructor() {
    super(
      'القراءة الصوتية مش جاهزة على الجهاز ده: محرّك الصوت المصري المحلي مش متسطّب. ' +
        'جهّز مجلد الصوت (hekayat-voice) وحدّد مكانه في HEKAYAT_PYTHON و HEKAYAT_EGY_MODEL_DIR، ' +
        'وبعدها القراءة تشتغل بلا إنترنت.'
    );
  }
}

/** Is the voice actually installed? Checked on disk, never assumed. */
export function speechInstalled(modelDir = EGY_MODEL_DIR): boolean {
  return (
    fs.existsSync(path.join(modelDir, 'code')) &&
    fs.existsSync(path.join(modelDir, 'tiny-voca-neural-egyptian-code-switching.pt')) &&
    fs.existsSync(path.join(modelDir, 'espeak-arz', 'build', 'src', 'espeak-ng'))
  );
}

function speechDir(dataDir: string, ownerId: string, bookId: string): string {
  const dirs = ensureTenantDirectories(dataDir, ownerId);
  return path.join(dirs.audio, 'speech', bookId);
}

export function speechPaths(
  dataDir: string,
  ownerId: string,
  bookId: string,
  page: number,
  voice: SpeechVoice
): { dir: string; mp3: string; meta: string } {
  const dir = speechDir(dataDir, ownerId, bookId);
  return { dir, mp3: path.join(dir, `${page}-${voice}.mp3`), meta: path.join(dir, `${page}-${voice}.json`) };
}

export interface SpokenPage {
  page: number;
  voice: SpeechVoice;
  seconds: number;
  chunks: number;
  bytes: number;
  cached: boolean;
}

const inFlight = new Map<string, Promise<SpokenPage>>();

/** One page of a book, spoken. Cached on disk; concurrent asks for the same page share one render. */
export async function speakPage(params: {
  ownerId: string;
  bookId: string;
  page: number;
  text: string;
  voice: SpeechVoice;
  dataDir?: string;
}): Promise<SpokenPage> {
  const dataDir = params.dataDir ?? DATA_DIR;
  const { dir, mp3, meta } = speechPaths(dataDir, params.ownerId, params.bookId, params.page, params.voice);
  const key = mp3;
  if (fs.existsSync(mp3) && fs.existsSync(meta)) {
    const saved = JSON.parse(fs.readFileSync(meta, 'utf8')) as { seconds: number; chunks: number };
    return {
      page: params.page,
      voice: params.voice,
      seconds: Number(saved.seconds) || 0,
      chunks: Number(saved.chunks) || 0,
      bytes: fs.statSync(mp3).size,
      cached: true,
    };
  }
  const running = inFlight.get(key);
  if (running) return running;

  const job = (async (): Promise<SpokenPage> => {
    if (!speechInstalled()) throw new SpeechNotInstalledError();
    const text = params.text.replace(/\s+/g, ' ').trim();
    if (!text) {
      const out: SpokenPage = { page: params.page, voice: params.voice, seconds: 0, chunks: 0, bytes: 0, cached: false };
      return out;
    }
    fs.mkdirSync(dir, { recursive: true });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-speech-'));
    const textFile = path.join(tmp, 'page.txt');
    const wav = path.join(tmp, 'page.wav');
    fs.writeFileSync(textFile, text, 'utf8');
    try {
      const pron = path.join(SPEECH_LAYER_DIR, 'pron-eg.json');
      const { stdout } = await execFileAsync(
        PYTHON,
        [
          path.join(SPEECH_LAYER_DIR, 'say.py'),
          '--text-file', textFile,
          '--out', wav,
          '--voice', params.voice,
          '--model-dir', EGY_MODEL_DIR,
          ...(fs.existsSync(pron) ? ['--pron', pron] : []),
        ],
        { cwd: SPEECH_LAYER_DIR, timeout: 30 * 60 * 1000, maxBuffer: 8 * 1024 * 1024 }
      );
      const line = stdout.trim().split('\n').filter(Boolean).pop() ?? '{}';
      const spoken = JSON.parse(line) as { seconds?: number; chunks?: number };
      // MP3 at 96 kbps mono: a 3-minute page is ~2 MB instead of 17 MB of WAV, and it streams with range requests.
      await execFileAsync(
        FFMPEG,
        ['-v', 'error', '-y', '-i', wav, '-c:a', 'libmp3lame', '-b:a', '96k', '-ar', '24000', '-ac', '1', mp3],
        { timeout: 5 * 60 * 1000 }
      );
      const bytes = fs.statSync(mp3).size;
      const seconds = Number(spoken.seconds) || 0;
      fs.writeFileSync(meta, JSON.stringify({ seconds, chunks: Number(spoken.chunks) || 0, voice: params.voice }), 'utf8');
      return { page: params.page, voice: params.voice, seconds, chunks: Number(spoken.chunks) || 0, bytes, cached: false };
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  })().finally(() => inFlight.delete(key));

  inFlight.set(key, job);
  return job;
}
