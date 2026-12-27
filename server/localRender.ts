import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { DATA_DIR } from './libraryStore.ts';
import { ensureTenantDirectories } from './tenantRegistry.ts';

const execFileAsync = promisify(execFile);

/**
 * Local render layer (tools/hekayat-oss): cards, voice, captions and assembly with free tools, no cloud, no key.
 *
 * The app's export path was already free; only the scene images and the voice were tied to Gemini, and Gemini is
 * locked under ZERO_COST_LOCKED. This module is the wiring for those two steps plus the assembly around them. It
 * shells out to the layer's own entry point, the same way videoExporter.ts shells out to ffmpeg.
 *
 * Missing-step rule: if a piece is absent the caller gets an Arabic message that names the piece, and there is no
 * silent fall back to Gemini. A locked service that answers anyway is how a person ends up with a button that lies.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const LOCAL_LAYER_DIR = path.join(ROOT, 'tools', 'hekayat-oss');
const PYTHON = process.env.HEKAYAT_PYTHON || 'python3';
const CAPABILITIES_TTL_MS = 60_000;

export interface LocalCapabilities {
  ok: boolean;
  missing: string[];
  tools: Record<string, unknown>;
}

export class LocalStepMissingError extends Error {
  constructor(public missing: string[]) {
    super(localMissingMessage(missing));
  }
}

export const DEFAULT_VOICE_ENGINE = 'egyptian';
export const DEFAULT_VOICE = 'arzcs_male';
const EGY_MODEL_DIR =
  process.env.HEKAYAT_EGY_MODEL_DIR || path.join(ROOT, 'tools', 'hekayat-oss', 'models', 'tiny-voca-neural');

const PIECE_NAMES: Record<string, string> = {
  ffmpeg: 'ffmpeg (تجميع الفيديو)',
  ffprobe: 'ffprobe (قراءة مدة الملفات)',
  piper: 'محرّك الصوت المحلي piper (pip install piper-tts)',
  pillow: 'مكتبة الرسم Pillow (pip install pillow)',
  node: 'Node 22 أو أحدث',
  python: 'بايثون 3',
  'egy-model': 'محرّك الصوت المصري المحلي (نزّله بالأمر: bash tools/hekayat-oss/setup_egy_voice.sh)',
  torch: 'مكتبة torch للصوت المحلي (pip install torch numpy --index-url https://download.pytorch.org/whl/cpu)',
};

/** The Arabic message for a probe result: it names what is missing and never pretends the step ran. */
export function localMissingMessage(missing: string[]): string {
  const named = missing.map((m) =>
    m.startsWith('voice:')
      ? `ملف الصوت ${m.slice(6)} (نزّله بالأمر: python3 get_voice.py)`
      : PIECE_NAMES[m] ?? m
  );
  return (
    `التوليد المحلي لا يعمل الآن: الناقص هو ${named.join('، ')}. ` +
    'لا يوجد تحويل صامت إلى Gemini — الخدمة مقفولة في وضع صفر التكلفة، والخطوة الناقصة مسمّاة هنا حتى تُثبَّت.'
  );
}

let cached: { at: number; caps: LocalCapabilities } | null = null;

/** Asks the layer what it has. Cached briefly: the probe spawns Python. */
export async function probeLocalRender(force = false, voiceEngine: string = DEFAULT_VOICE_ENGINE): Promise<LocalCapabilities> {
  if (!force && cached && Date.now() - cached.at < CAPABILITIES_TTL_MS) return cached.caps;
  const parse = (text: string): LocalCapabilities | null => {
    try {
      const parsed = JSON.parse(text) as LocalCapabilities;
      return typeof parsed?.ok === 'boolean' && Array.isArray(parsed.missing) ? parsed : null;
    } catch {
      return null;
    }
  };
  try {
    const { stdout } = await execFileAsync(
      PYTHON,
      [
        path.join(LOCAL_LAYER_DIR, 'run.py'),
        '--capabilities',
        '--voice-engine', voiceEngine,
        '--egy-model-dir', EGY_MODEL_DIR,
      ],
      {
        cwd: LOCAL_LAYER_DIR,
        timeout: 30_000,
      }
    );
    const caps = parse(stdout);
    if (caps) {
      cached = { at: Date.now(), caps };
      return caps;
    }
  } catch (e) {
    // The probe exits 3 when something is missing and prints the same JSON on stdout.
    const caps = parse((e as { stdout?: string }).stdout ?? '');
    if (caps) {
      cached = { at: Date.now(), caps };
      return caps;
    }
  }
  const caps: LocalCapabilities = { ok: false, missing: ['python'], tools: {} };
  cached = { at: Date.now(), caps };
  return caps;
}

export interface LocalRenderParams {
  ownerId: string;
  projectId: string;
  scenes: Array<Record<string, unknown>>;
  width: number;
  height: number;
  fps: number;
  voice?: string;
  voiceEngine?: string;
  dataDir?: string;
}

export interface LocalRenderResult {
  videoUrl: string;
  fileName: string;
  sizeBytes: number;
  totalDurationSec: number;
  scenes: Array<{ sceneId: string; seconds: number }>;
  voice: string;
}

export async function renderLocalVideo(params: LocalRenderParams): Promise<LocalRenderResult> {
  const voiceEngine = params.voiceEngine ?? DEFAULT_VOICE_ENGINE;
  const caps = await probeLocalRender(false, voiceEngine);
  if (!caps.ok) throw new LocalStepMissingError(caps.missing);

  const dirs = ensureTenantDirectories(params.dataDir ?? DATA_DIR, params.ownerId);
  const work = path.join(dirs.tmpRender, `local_${params.projectId}_${Date.now()}`);
  fs.mkdirSync(work, { recursive: true });
  const scenesPath = path.join(work, 'scenes.json');
  const voice = params.voice ?? (voiceEngine === 'egyptian' ? DEFAULT_VOICE : 'ar_JO-kareem-medium');
  fs.writeFileSync(
    scenesPath,
    JSON.stringify(
      { width: params.width, height: params.height, fps: params.fps, voice, voiceEngine, scenes: params.scenes },
      null,
      2
    ),
    'utf8'
  );

  const outDir = path.join(work, 'out');
  const { stdout } = await execFileAsync(
    PYTHON,
    [
      path.join(LOCAL_LAYER_DIR, 'run.py'),
      '--scenes', scenesPath,
      '--out', outDir,
      '--width', String(params.width),
      '--height', String(params.height),
      '--fps', String(params.fps),
      '--voice-engine', voiceEngine,
      '--egy-model-dir', EGY_MODEL_DIR,
    ],
    { cwd: LOCAL_LAYER_DIR, timeout: 20 * 60 * 1000, maxBuffer: 16 * 1024 * 1024 }
  );

  const last = stdout.trim().split('\n').filter(Boolean).pop() ?? '{}';
  const summary = JSON.parse(last) as { video?: string; bytes?: number; seconds?: number; scenes?: number };
  if (!summary.video || !fs.existsSync(summary.video)) {
    throw new Error('local render finished without a video file');
  }

  const fileName = `hekayat_local_${params.projectId}_${Date.now()}.mp4`;
  const dest = path.join(dirs.videos, fileName);
  fs.copyFileSync(summary.video, dest);
  const manifestPath = path.join(path.dirname(summary.video), 'manifest.json');
  let scenes: Array<{ sceneId: string; seconds: number }> = [];
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { scenes?: Array<{ sceneId?: string; seconds?: number }> };
    scenes = (manifest.scenes ?? []).map((s) => ({ sceneId: String(s.sceneId ?? ''), seconds: Number(s.seconds ?? 0) }));
  } catch {
    // the video is what matters; the per-scene list is a convenience
  }

  return {
    videoUrl: `/media/videos/${fileName}`,
    fileName,
    sizeBytes: Number(summary.bytes ?? fs.statSync(dest).size),
    totalDurationSec: Number(summary.seconds ?? 0),
    scenes,
    voice,
  };
}
