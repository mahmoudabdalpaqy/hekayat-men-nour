/**
 * Upload inspection by real content (magic bytes), not by file name or the browser-declared type.
 * Books: PDF, DOCX, TXT. Audio: MP3, WAV, OGG, M4A/MP4, FLAC, WebM, AAC. Legacy .doc is refused with a clear message.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import { PublicError } from './publicError.ts';

const execFileAsync = promisify(execFile);

export class UploadRejected extends PublicError {
  constructor(public status: number, message: string, public code: string) {
    super(message);
  }
}

export const BOOK_EXTENSIONS = ['.pdf', '.docx', '.txt'] as const;
export const AUDIO_EXTENSIONS = ['.mp3', '.wav', '.ogg', '.oga', '.m4a', '.mp4', '.flac', '.webm', '.aac'] as const;

export const LEGACY_DOC_MESSAGE = 'ملفات Word القديمة (.doc) غير مدعومة. افتح الملف في Word واحفظه بصيغة DOCX ثم ارفعه.';

const DECLARED_MIME: Record<string, string[]> = {
  '.pdf': ['application/pdf'],
  '.docx': ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  '.txt': ['text/plain'],
};
const GENERIC_MIME = new Set(['', 'application/octet-stream', 'binary/octet-stream']);

function readHead(filePath: string, n: number): Buffer {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(n);
    const read = fs.readSync(fd, buf, 0, n, 0);
    return buf.subarray(0, read);
  } finally {
    fs.closeSync(fd);
  }
}
function readTail(filePath: string, n: number): Buffer {
  const size = fs.statSync(filePath).size;
  const len = Math.min(n, size);
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    return buf;
  } finally {
    fs.closeSync(fd);
  }
}

/** Name check before anything is written to disk (multer fileFilter). Returns the lower-case extension. */
export function checkBookName(originalName: string): string {
  const ext = originalName.toLowerCase().match(/\.[a-z0-9]+$/)?.[0] ?? '';
  if (ext === '.doc') throw new UploadRejected(415, LEGACY_DOC_MESSAGE, 'LEGACY_DOC_UNSUPPORTED');
  if (!(BOOK_EXTENSIONS as readonly string[]).includes(ext)) {
    throw new UploadRejected(415, 'صيغة الملف غير مدعومة. الصيغ المدعومة: PDF, DOCX, TXT.', 'UNSUPPORTED_BOOK_TYPE');
  }
  return ext;
}
export function checkAudioName(originalName: string): string {
  const ext = originalName.toLowerCase().match(/\.[a-z0-9]+$/)?.[0] ?? '';
  if (!(AUDIO_EXTENSIONS as readonly string[]).includes(ext)) {
    throw new UploadRejected(415, 'صيغة الملف الصوتي غير مدعومة. المدعوم: MP3, WAV, OGG, M4A, FLAC, WebM, AAC.', 'UNSUPPORTED_AUDIO_TYPE');
  }
  return ext;
}

/** Content check of a stored book file against its extension and declared MIME. Throws UploadRejected. */
export function inspectBookFile(filePath: string, ext: string, declaredMime: string): 'pdf' | 'docx' | 'txt' {
  const mismatch = () => new UploadRejected(415, 'محتوى الملف لا يطابق صيغته. ارفع ملف PDF أو DOCX أو TXT حقيقيًا.', 'CONTENT_MISMATCH');
  const mime = (declaredMime || '').toLowerCase().split(';')[0].trim();
  const allowedMime = DECLARED_MIME[ext] ?? [];
  if (!GENERIC_MIME.has(mime) && !allowedMime.includes(mime)) throw mismatch();

  const head = readHead(filePath, 64 * 1024);
  if (head.length === 0) throw new UploadRejected(400, 'الملف فارغ.', 'EMPTY_FILE');
  // Legacy OLE2 container (.doc, also .xls/.ppt): never accepted, whatever the name says.
  if (head.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) {
    throw new UploadRejected(415, LEGACY_DOC_MESSAGE, 'LEGACY_DOC_UNSUPPORTED');
  }
  if (ext === '.pdf') {
    if (head.subarray(0, 1024).indexOf('%PDF-') === -1) throw mismatch();
    return 'pdf';
  }
  if (ext === '.docx') {
    if (!(head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04)) throw mismatch();
    // A real DOCX is a zip with [Content_Types].xml and word/document.xml (names are in the central directory at the end).
    const tail = readTail(filePath, 256 * 1024);
    const blob = Buffer.concat([head.subarray(0, 8 * 1024), tail]).toString('latin1');
    if (!blob.includes('[Content_Types].xml') || !blob.includes('word/')) throw mismatch();
    return 'docx';
  }
  // .txt: no binary signatures, no NUL bytes, valid UTF-8
  const sig = head.subarray(0, 4);
  const binarySig =
    sig.equals(Buffer.from('%PDF')) || (sig[0] === 0x50 && sig[1] === 0x4b) || (sig[0] === 0x4d && sig[1] === 0x5a) ||
    sig.equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])) || sig.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) ||
    (sig[0] === 0xff && sig[1] === 0xd8) || sig.equals(Buffer.from('GIF8'));
  if (binarySig || head.includes(0)) throw mismatch();
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: true });
  } catch {
    throw mismatch();
  }
  return 'txt';
}

function looksLikeAudio(head: Buffer): boolean {
  if (head.length < 12) return false;
  const s = (a: number, b: number) => head.subarray(a, b).toString('latin1');
  if (s(0, 3) === 'ID3') return true; // MP3 with tag
  if (head[0] === 0xff && (head[1] & 0xe0) === 0xe0) return true; // MP3 / AAC frame sync
  if (s(0, 4) === 'RIFF' && s(8, 12) === 'WAVE') return true;
  if (s(0, 4) === 'OggS') return true;
  if (s(0, 4) === 'fLaC') return true;
  if (s(4, 8) === 'ftyp') return true; // M4A / MP4
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return true; // WebM / Matroska
  return false;
}

/**
 * Audio must have audio magic bytes AND ffprobe must find an audio stream. If ffprobe is not installed the file is
 * refused (fail closed): the production image installs ffmpeg.
 */
export async function inspectAudioFile(filePath: string): Promise<void> {
  const bad = () => new UploadRejected(415, 'الملف ليس ملفًا صوتيًا صالحًا. ارفع MP3 أو WAV أو OGG أو M4A أو FLAC.', 'CONTENT_MISMATCH');
  const head = readHead(filePath, 64);
  if (!looksLikeAudio(head)) throw bad();
  try {
    const { stdout } = await execFileAsync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', filePath], { timeout: 20_000 });
    if (!stdout.includes('audio')) throw bad();
  } catch (e) {
    if (e instanceof UploadRejected) throw e;
    throw bad();
  }
}
