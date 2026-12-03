import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';

export const PART_SUFFIX = '.part';

type DiskOpts = Parameters<typeof multer.diskStorage>[0];

/**
 * Disk storage that writes to <name>.part and renames to <name> only after the upload finished.
 * A process kill mid-write leaves a *.part file, never a half file under its final name.
 */
export function partDiskStorage(opts: DiskOpts): multer.StorageEngine {
  const inner = multer.diskStorage({
    ...opts,
    filename: (req, file, cb) => {
      (opts.filename as NonNullable<DiskOpts['filename']>)(req, file, (err, name) =>
        cb(err, err || !name ? (name as string) : name + PART_SUFFIX),
      );
    },
  });
  return {
    _handleFile(req, file, cb) {
      inner._handleFile(req, file, (err, info) => {
        if (err || !info?.path) return cb(err);
        const finalPath = info.path.slice(0, -PART_SUFFIX.length);
        try {
          fs.renameSync(info.path, finalPath);
        } catch (e) {
          try { fs.unlinkSync(info.path); } catch { /* already gone */ }
          return cb(e);
        }
        cb(null, { ...info, path: finalPath, filename: path.basename(finalPath) });
      });
    },
    _removeFile(req, file, cb) {
      inner._removeFile(req, file, cb);
    },
  };
}

/** Deletes leftover *.part files in a directory (a kill during upload). Returns how many were removed. */
export function sweepPartFiles(dir: string): number {
  let n = 0;
  let names: string[] = [];
  try { names = fs.readdirSync(dir); } catch { return 0; }
  for (const f of names) {
    if (!f.endsWith(PART_SUFFIX)) continue;
    try { fs.unlinkSync(path.join(dir, f)); n++; } catch { /* ignore */ }
  }
  return n;
}
