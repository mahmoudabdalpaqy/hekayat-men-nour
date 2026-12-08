import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import { DATA_DIR } from './libraryStore.ts';
import { buildAss, resolveFontsDir, timeCaptionPhrases } from './captions.ts';
import { ensureTenantDirectories } from './tenantRegistry.ts';
import { PublicError } from './publicError.ts';

const execFileAsync = promisify(execFile);

export const EXPORT_LIMITS = {
  maxScenes: 40,
  minDim: 64,
  maxDim: 1920,
  maxSceneImageBytes: 8 * 1024 * 1024,
  maxSceneDurationSec: 120,
  ffmpegTimeoutMs: 5 * 60 * 1000,
  /** Hard ceiling for one whole export (all ffmpeg steps together). */
  overallTimeoutMs: 20 * 60 * 1000,
  /** Total video length cap, so one request cannot render for hours or fill the disk. */
  maxTotalDurationSec: 30 * 60,
  /** Decoded-size guard against image "decompression bombs" (a small PNG that decodes to gigabytes). */
  maxImageSide: 4096,
  maxImagePixels: 4096 * 4096,
  /** Encoder threads per ffmpeg process, so two parallel exports cannot take every core. */
  ffmpegThreads: 2,
  /** Render folders older than this are leftovers from a crash and get deleted at startup. */
  staleWorkDirMs: 60 * 60 * 1000,
} as const;

/**
 * A refusal written for the owner: a missing tool or an export that ran past the time limit. Extends PublicError so
 * the exact Arabic text reaches the screen instead of the generic "export failed" fallback.
 */
export class ExportToolError extends PublicError {
  code: string;
  status: number;
  constructor(message: string, code: string, status = 503) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export const FFMPEG_MISSING_MESSAGE =
  'أداة التصدير (ffmpeg) غير متاحة على هذا الجهاز. في نسخة ويندوز ينزّلها التطبيق تلقائياً أول مرة ويحتاج إنترنت: تأكد من الاتصال ثم أعد المحاولة.';
export const EXPORT_TIMEOUT_MESSAGE =
  'التصدير أخد وقتاً أطول من المسموح على هذا الجهاز. جرّب جودة 480p أو قلّل عدد المشاهد، ثم أعد المحاولة.';

/** Turns a spawn failure into the message the owner should read. Anything else is rethrown untouched. */
export function classifyExportToolError(e: unknown): Error {
  const err = e as { code?: string; killed?: boolean; signal?: string } | null;
  if (err && err.code === 'ENOENT') return new ExportToolError(FFMPEG_MISSING_MESSAGE, 'FFMPEG_MISSING');
  if (err && (err.killed === true || err.signal === 'SIGKILL' || err.code === 'ABORT_ERR')) {
    return new ExportToolError(EXPORT_TIMEOUT_MESSAGE, 'EXPORT_TIMEOUT');
  }
  return e as Error;
}

/** Runs `ffmpeg -version` before an export starts, so a missing tool is explained up front, not after a generic failure. */
export async function assertExportToolsAvailable(): Promise<void> {
  try {
    await execFileAsync('ffmpeg', ['-version'], { timeout: 10_000 });
  } catch (e) {
    throw classifyExportToolError(e);
  }
}

/** Reads width/height from PNG (IHDR) or JPEG (SOF marker) headers without decoding the image. */
export function readImageDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = buf[i + 1];
      if (marker === 0xff) {
        i++;
        continue;
      }
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      i += 2 + buf.readUInt16BE(i + 2);
    }
  }
  return null;
}

/** Removes leftover render folders (crash, kill -9, restart mid-export). Returns how many were removed. */
export function sweepStaleRenderDirs(dataDir: string, maxAgeMs: number = EXPORT_LIMITS.staleWorkDirMs, nowMs = Date.now()): number {
  let removed = 0;
  const tenantsRoot = path.join(path.resolve(dataDir), 'tenants');
  let tenantIds: string[] = [];
  try {
    tenantIds = fs.readdirSync(tenantsRoot);
  } catch {
    return 0;
  }
  for (const uid of tenantIds) {
    const tmp = path.join(tenantsRoot, uid, 'tmp_render');
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(tmp, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const full = path.join(tmp, e.name);
      try {
        if (nowMs - fs.statSync(full).mtimeMs > maxAgeMs) {
          fs.rmSync(full, { recursive: true, force: true });
          removed++;
        }
      } catch {
        // ignore: another process may be cleaning it
      }
    }
  }
  return removed;
}

/** Validates untrusted export parameters. Width/height are interpolated into an ffmpeg filter graph,
 *  so they MUST be plain integers (a string like "1,movie=/etc/passwd" would otherwise inject filters). */
export function validateExportParams(input: {
  width: unknown;
  height: unknown;
  scenes: unknown;
}): { width: number; height: number } {
  const dim = (v: unknown, fallback: number): number => {
    const n = v === undefined || v === null ? fallback : v;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < EXPORT_LIMITS.minDim || n > EXPORT_LIMITS.maxDim) {
      throw new PublicError(`أبعاد الفيديو غير صالحة (المسموح ${EXPORT_LIMITS.minDim}–${EXPORT_LIMITS.maxDim} بكسل).`);
    }
    return n % 2 === 0 ? n : n - 1; // yuv420p requires even dimensions
  };
  if (!Array.isArray(input.scenes) || input.scenes.length === 0 || input.scenes.length > EXPORT_LIMITS.maxScenes) {
    throw new PublicError(`عدد المشاهد يجب أن يكون بين 1 و ${EXPORT_LIMITS.maxScenes}.`);
  }
  for (const [i, sc] of (input.scenes as Array<Record<string, unknown>>).entries()) {
    if (!sc || typeof sc.pngDataUrl !== 'string' || sc.pngDataUrl.length > EXPORT_LIMITS.maxSceneImageBytes * 1.4) {
      throw new PublicError(`صورة المشهد رقم ${i + 1} مفقودة أو كبيرة جداً.`);
    }
    if (sc.captionText !== undefined && (typeof sc.captionText !== 'string' || sc.captionText.length > 4000)) {
      throw new PublicError(`نص تسمية المشهد رقم ${i + 1} غير صالح.`);
    }
    if (sc.durationSec !== undefined && (typeof sc.durationSec !== 'number' || !Number.isFinite(sc.durationSec))) {
      throw new PublicError(`مدة المشهد رقم ${i + 1} غير صالحة.`);
    }
  }
  return { width: dim(input.width, 1280), height: dim(input.height, 720) };
}

/** Runs at most N renders at once so a few users cannot saturate the server CPU. */
let activeExports = 0;
const activeOwners = new Set<string>();
const MAX_CONCURRENT_EXPORTS = 2;
/** Global cap of 2 renders, and (when an owner is given) only one render per user at a time. */
export async function withExportSlot<T>(fn: () => Promise<T>, ownerId?: string): Promise<T> {
  if (ownerId && activeOwners.has(ownerId)) {
    const err = new PublicError('لديك عملية تصدير قيد التنفيذ بالفعل. انتظر حتى تنتهي.') as PublicError & { status?: number };
    err.status = 429;
    throw err;
  }
  if (activeExports >= MAX_CONCURRENT_EXPORTS) {
    const err = new PublicError('الخادم مشغول بتصدير فيديوهات أخرى، حاول بعد دقائق.') as PublicError & { status?: number };
    err.status = 503;
    throw err;
  }
  activeExports++;
  if (ownerId) activeOwners.add(ownerId);
  try {
    return await fn();
  } finally {
    activeExports--;
    if (ownerId) activeOwners.delete(ownerId);
  }
}
export function __exportSlotStateForTests(): { active: number; owners: number } {
  return { active: activeExports, owners: activeOwners.size };
}

export interface ExportSceneInput {
  pngDataUrl: string;
  durationSec: number;
  audioUrl?: string;
  captionText?: string;
  /** The headline already drawn on the page, so the caption can skip a repeat of it. */
  title?: string;
}

function resolveTenantAudioPath(tenantAudioDir: string, audioUrl?: string): string | null {
  if (!audioUrl) return null;
  const cleanName = path.basename(audioUrl.split('?')[0]);
  if (!cleanName || cleanName.includes('..')) return null;
  const resolvedBase = path.resolve(tenantAudioDir);
  const candidate = path.resolve(resolvedBase, cleanName);
  if (!candidate.startsWith(resolvedBase + path.sep)) {
    return null;
  }
  return fs.existsSync(candidate) ? candidate : null;
}

async function getMediaDuration(filePath: string): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'default=noprint_wrappers=1:nokey=1',
      filePath,
    ], { timeout: 15_000 });
    const val = parseFloat(stdout.trim());
    return Number.isFinite(val) && val > 0 ? val : null;
  } catch {
    return null;
  }
}

export async function exportScenesToMp4(params: {
  ownerId: string;
  projectId: string;
  width: number;
  height: number;
  scenes: ExportSceneInput[];
  customAudioUrl?: string;
  burnCaptions?: boolean;
  /** Whiteboard-style pen sweep: the slide is revealed right-to-left over the first seconds of the scene. */
  reveal?: boolean;
  /** Ken Burns: slow zoom/pan over each slide (free, ffmpeg zoompan). */
  kenBurns?: boolean;
  dataDir?: string;
  /** Aborts every running ffmpeg (e.g. the client disconnected). */
  signal?: AbortSignal;
}): Promise<{ videoUrl: string; fileName: string; sizeBytes: number; totalDurationSec: number }> {
  await assertExportToolsAvailable();
  const tenantDirs = ensureTenantDirectories(params.dataDir || DATA_DIR, params.ownerId);
  const workDir = path.join(tenantDirs.tmpRender, `${params.projectId}_${Date.now()}`);
  fs.mkdirSync(workDir, { recursive: true });
  let outPath = '';
  const deadline = AbortSignal.timeout(EXPORT_LIMITS.overallTimeoutMs);
  const signal = params.signal ? AbortSignal.any([deadline, params.signal]) : deadline;
  const run = async (bin: string, args: string[], cwd?: string) => {
    try {
      return await execFileAsync(bin, args, {
        maxBuffer: 20 * 1024 * 1024,
        timeout: EXPORT_LIMITS.ffmpegTimeoutMs,
        signal,
        killSignal: 'SIGKILL',
        ...(cwd ? { cwd } : {}),
      });
    } catch (e) {
      throw classifyExportToolError(e);
    }
  };

  try {
    const declaredTotal = params.scenes.reduce(
      (sum, sc) => sum + Math.min(EXPORT_LIMITS.maxSceneDurationSec, Math.max(3, sc.durationSec || 6)),
      0
    );
    if (declaredTotal > EXPORT_LIMITS.maxTotalDurationSec) {
      throw new PublicError(`مدة الفيديو الإجمالية تتجاوز الحد المسموح (${EXPORT_LIMITS.maxTotalDurationSec / 60} دقيقة).`);
    }
    const segmentPaths: string[] = [];
    let totalDurationSec = 0;
    const globalAudioPath = resolveTenantAudioPath(tenantDirs.audio, params.customAudioUrl);

    for (let i = 0; i < params.scenes.length; i++) {
      const scene = params.scenes[i];
      const base64Body = scene.pngDataUrl.replace(/^data:image\/\w+;base64,/, '');
      const imgBuffer = Buffer.from(base64Body, 'base64');
      const isPng =
        imgBuffer.length >= 8 &&
        imgBuffer[0] === 0x89 &&
        imgBuffer[1] === 0x50 &&
        imgBuffer[2] === 0x4e &&
        imgBuffer[3] === 0x47;
      const isJpeg =
        imgBuffer.length >= 3 &&
        imgBuffer[0] === 0xff &&
        imgBuffer[1] === 0xd8 &&
        imgBuffer[2] === 0xff;
      if (!isPng && !isJpeg) {
        throw new PublicError(`بيانات صورة المشهد رقم ${i + 1} تالفة أو غير صالحة للتصدير.`);
      }
      const dims = readImageDimensions(imgBuffer);
      if (
        !dims ||
        dims.width < 1 ||
        dims.height < 1 ||
        dims.width > EXPORT_LIMITS.maxImageSide ||
        dims.height > EXPORT_LIMITS.maxImageSide ||
        dims.width * dims.height > EXPORT_LIMITS.maxImagePixels
      ) {
        throw new PublicError(`أبعاد صورة المشهد رقم ${i + 1} غير مسموحة (الحد ${EXPORT_LIMITS.maxImageSide} بكسل).`);
      }
      const imgPath = path.join(workDir, `scene_${i}.${isJpeg ? 'jpg' : 'png'}`);
      fs.writeFileSync(imgPath, imgBuffer);

      const segPath = path.join(workDir, `seg_${i}.mp4`);
      const sceneAudioPath = !globalAudioPath
        ? resolveTenantAudioPath(tenantDirs.audio, scene.audioUrl)
        : null;

      let duration = Math.min(EXPORT_LIMITS.maxSceneDurationSec, Math.max(3, scene.durationSec || 6));
      if (sceneAudioPath) {
        const audioDur = await getMediaDuration(sceneAudioPath);
        if (audioDur) {
          duration = Math.max(duration, Math.ceil(audioDur) + 0.6);
        }
      }
      totalDurationSec += duration;
      if (totalDurationSec > EXPORT_LIMITS.maxTotalDurationSec) {
        throw new PublicError(`مدة الفيديو الإجمالية تتجاوز الحد المسموح (${EXPORT_LIMITS.maxTotalDurationSec / 60} دقيقة).`);
      }

      const scaleFilter = `scale=${params.width}:${params.height}:force_original_aspect_ratio=decrease,pad=${params.width}:${params.height}:(ow-iw)/2:(oh-ih)/2,format=yuv420p`;

      // Burned Arabic captions (libass shapes RTL text). Paths stay relative to workDir so no filter escaping is needed.
      let vf = scaleFilter;
      let captionFilter = '';
      // One sentence is one caption. Splitting it into short phrases showed a hadith or a verse in
      // fragments across the scene; the renderer now shrinks and wraps instead.
      // When the caption repeats the headline that is already drawn on the page, it is not burned
      // again: one sentence appears once on screen, at the large size.
      const rawCaption =
        params.burnCaptions && typeof scene.captionText === 'string'
          ? scene.captionText.replace(/\s+/g, ' ').trim().slice(0, 2000)
          : '';
      const captionText = rawCaption && rawCaption !== (scene.title ?? '').replace(/\s+/g, ' ').trim() ? rawCaption : '';
      if (captionText) {
        const assName = `cap_${i}.ass`;
        fs.writeFileSync(
          path.join(workDir, assName),
          buildAss(timeCaptionPhrases([captionText], duration), params.width, params.height),
          'utf8'
        );
        const fontsDir = resolveFontsDir();
        captionFilter = `subtitles=${assName}${fontsDir ? `:fontsdir=${fontsDir}` : ''}`;
        vf += `,${captionFilter}`;
      }

      const args: string[] = ['-y', '-loop', '1', '-i', imgPath];

      if (sceneAudioPath) {
        args.push('-i', sceneAudioPath);
      } else {
        args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=mono:sample_rate=24000');
      }

      const revealSec = params.reveal ? Math.max(1, Math.min(4, duration * 0.6)) : 0;
      if (params.kenBurns && revealSec === 0) {
        const frames = Math.max(1, Math.round(duration * 24));
        const zoomEnd = 0.09;
        // alternate: zoom in, zoom out, pan across; scale up first so the motion stays smooth
        const variant = i % 3;
        const z =
          variant === 1
            ? `${(1 + zoomEnd).toFixed(3)}-${zoomEnd}*on/${frames}`
            : `1+${zoomEnd}*on/${frames}`;
        const x = variant === 2 ? `(iw-iw/zoom)*on/${frames}` : 'iw/2-(iw/zoom/2)';
        const y = 'ih/2-(ih/zoom/2)';
        const big = (n: number) => Math.round((n * 1.5) / 2) * 2;
        const kb =
          `scale=${big(params.width)}:${big(params.height)}:force_original_aspect_ratio=increase,crop=${big(params.width)}:${big(params.height)},` +
          `zoompan=z='${z}':x='${x}':y='${y}':d=1:s=${params.width}x${params.height}:fps=24,format=yuv420p`;
        vf = captionFilter ? `${kb},${captionFilter}` : kb;
        // the base chain already scales + pads to the output size before zoompan
        vf = `${scaleFilter.replace(',format=yuv420p', '')},${vf}`;
      }
      if (revealSec > 0) {
        args.push('-f', 'lavfi', '-i', `color=c=white:s=${params.width}x${params.height}:r=24`);
        const graph =
          `[0:v]${scaleFilter}[a];[2:v]format=yuv420p[c];` +
          `[a][c]overlay=x='-W*min(t/${revealSec.toFixed(2)}\\,1)':y=0:shortest=1[v2];` +
          `[v2]${captionFilter || 'null'}[v]`;
        args.push('-filter_complex', graph, '-map', '[v]', '-map', '1:a');
      }

      args.push(
        '-threads',
        String(EXPORT_LIMITS.ffmpegThreads),
        '-t',
        duration.toFixed(2),
        ...(revealSec > 0 ? [] : ['-vf', vf]),
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-pix_fmt',
        'yuv420p',
        '-r',
        '24',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-ar',
        '44100',
        '-ac',
        '2',
        '-shortest',
        segPath
      );

      await run('ffmpeg', args, workDir);
      segmentPaths.push(segPath);
    }

    const concatListPath = path.join(workDir, 'concat.txt');
    const concatContent = segmentPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n');
    fs.writeFileSync(concatListPath, concatContent, 'utf8');

    const safeId = params.projectId.replace(/[^a-zA-Z0-9_-]/g, '');
    const outFileName = `hekayat_${safeId}_${Date.now()}.mp4`;
    outPath = path.join(tenantDirs.videos, outFileName);

    if (globalAudioPath) {
      const silentConcatPath = path.join(workDir, 'visual_only.mp4');
      await run('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', concatListPath, '-c', 'copy', silentConcatPath]);
      await run(
        'ffmpeg',
        [
          '-y',
          '-i',
          silentConcatPath,
          '-i',
          globalAudioPath,
          '-map',
          '0:v:0',
          '-map',
          '1:a:0',
          '-c:v',
          'copy',
          '-c:a',
          'aac',
          '-b:a',
          '128k',
          '-shortest',
          '-movflags',
          '+faststart',
          outPath,
        ]
      );
    } else {
      await run(
        'ffmpeg',
        [
          '-y',
          '-f',
          'concat',
          '-safe',
          '0',
          '-i',
          concatListPath,
          '-c',
          'copy',
          '-movflags',
          '+faststart',
          outPath,
        ]
      );
    }

    const stat = fs.statSync(outPath);
    return {
      videoUrl: `/media/videos/${outFileName}`,
      fileName: outFileName,
      sizeBytes: stat.size,
      totalDurationSec: Math.round(totalDurationSec),
    };
  } catch (err) {
    if (outPath && fs.existsSync(outPath)) {
      try {
        fs.unlinkSync(outPath);
      } catch {
        // ignore cleanup failure
      }
    }
    throw err;
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}
