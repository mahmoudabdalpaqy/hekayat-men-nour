import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { BookIndexFile } from './libraryStore.ts';
import {
  ensureTenantDirectories,
  isValidSafeTenantId,
  type MediaCategory,
  type TenantRegistryStore,
} from './tenantRegistry.ts';

export interface MigrationReport {
  migratedBooks: number;
  migratedMedia: number;
  quarantinedFiles: string[];
  skippedAlreadyMigrated: number;
  errors: string[];
}

function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256');
  const buf = fs.readFileSync(filePath);
  hash.update(buf);
  return hash.digest('hex');
}

function copyAndVerifyThenUnlink(srcPath: string, destPath: string): boolean {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  if (fs.existsSync(destPath)) {
    // Check if already identical
    if (sha256File(srcPath) === sha256File(destPath)) {
      fs.unlinkSync(srcPath);
      return false; // skipped duplicate copy, removed legacy leftover
    }
  }
  const tmpDest = `${destPath}.${process.pid}.${Date.now()}.tmp`;
  fs.copyFileSync(srcPath, tmpDest);
  if (sha256File(srcPath) !== sha256File(tmpDest) || fs.statSync(srcPath).size !== fs.statSync(tmpDest).size) {
    if (fs.existsSync(tmpDest)) fs.unlinkSync(tmpDest);
    throw new Error(`فشل التحقق من تطابق SHA-256 أثناء نقل الملف: ${path.basename(srcPath)}`);
  }
  fs.renameSync(tmpDest, destPath);
  fs.unlinkSync(srcPath);
  return true;
}

/**
 * Safely migrates legacy shared folders (`uploads/books`, `index`, `audio`, `videos`, `images`, `exports`)
 * into physically isolated `data/tenants/{uid}/{category}/` directories.
 * Unowned legacy files are quarantined in `data/legacy_quarantine/` rather than deleted or guessed.
 */
export function migrateLegacyDataToTenants(options: {
  dataDir: string;
  registry: TenantRegistryStore;
}): MigrationReport {
  const baseDir = path.resolve(options.dataDir);
  const { registry } = options;

  const report: MigrationReport = {
    migratedBooks: 0,
    migratedMedia: 0,
    quarantinedFiles: [],
    skippedAlreadyMigrated: 0,
    errors: [],
  };

  const legacyIndexDir = path.join(baseDir, 'index');
  const legacyBooksDir = path.join(baseDir, 'uploads', 'books');

  // 1. Migrate legacy book index JSONs + corresponding raw book files
  if (fs.existsSync(legacyIndexDir)) {
    for (const file of fs.readdirSync(legacyIndexDir).filter((f) => f.endsWith('.json'))) {
      const srcIndexPath = path.join(legacyIndexDir, file);
      try {
        const parsed = JSON.parse(fs.readFileSync(srcIndexPath, 'utf8')) as BookIndexFile;
        if (!isValidSafeTenantId(parsed.ownerId) || !isValidSafeTenantId(parsed.bookId)) {
          const quarantinePath = path.join(baseDir, 'legacy_quarantine', 'index', file);
          copyAndVerifyThenUnlink(srcIndexPath, quarantinePath);
          report.quarantinedFiles.push(quarantinePath);
          continue;
        }

        const tenantDirs = ensureTenantDirectories(baseDir, parsed.ownerId);

        if (parsed.fileUrl) {
          const rawName = path.basename(parsed.fileUrl.split('?')[0]);
          const srcRawBook = path.join(legacyBooksDir, rawName);
          if (fs.existsSync(srcRawBook) && fs.statSync(srcRawBook).isFile()) {
            const destRawBook = path.join(tenantDirs.books, rawName);
            const copied = copyAndVerifyThenUnlink(srcRawBook, destRawBook);
            if (copied) report.migratedMedia += 1;
            else report.skippedAlreadyMigrated += 1;

            registry.registerMediaAsset({
              mediaType: 'books',
              fileName: rawName,
              ownerId: parsed.ownerId,
              bookId: parsed.bookId,
              sizeBytes: fs.statSync(destRawBook).size,
            });
          }
        }

        const destIndexPath = path.join(tenantDirs.indexes, `${parsed.bookId}.json`);
        const copiedIdx = copyAndVerifyThenUnlink(srcIndexPath, destIndexPath);
        if (copiedIdx) report.migratedBooks += 1;
        else report.skippedAlreadyMigrated += 1;

        registry.reconcileTenantUsage(parsed.ownerId);
      } catch (err) {
        report.errors.push(
          `Index migration failed (${file}): ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
  }

  // 2. Migrate remaining legacy media files based on verified ownership in media.json
  const legacyMediaLocations: Array<{ category: MediaCategory; dir: string }> = [
    { category: 'books', dir: legacyBooksDir },
    { category: 'audio', dir: path.join(baseDir, 'audio') },
    { category: 'videos', dir: path.join(baseDir, 'videos') },
    { category: 'images', dir: path.join(baseDir, 'images') },
    { category: 'exports', dir: path.join(baseDir, 'exports') },
  ];

  for (const loc of legacyMediaLocations) {
    if (!fs.existsSync(loc.dir)) continue;
    for (const entry of fs.readdirSync(loc.dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const srcFile = path.join(loc.dir, entry.name);
      try {
        const asset = registry.getMediaAsset(loc.category, entry.name);
        if (asset && isValidSafeTenantId(asset.ownerId)) {
          const tenantDirs = ensureTenantDirectories(baseDir, asset.ownerId);
          const destFile = path.join(tenantDirs[loc.category], entry.name);
          const copied = copyAndVerifyThenUnlink(srcFile, destFile);
          if (copied) report.migratedMedia += 1;
          else report.skippedAlreadyMigrated += 1;

          registry.reconcileTenantUsage(asset.ownerId);
        } else {
          // Do not delete or assign unowned files to arbitrary tenants
          const quarantinePath = path.join(baseDir, 'legacy_quarantine', loc.category, entry.name);
          copyAndVerifyThenUnlink(srcFile, quarantinePath);
          report.quarantinedFiles.push(quarantinePath);
        }
      } catch (err) {
        report.errors.push(
          `Media migration failed (${loc.category}/${entry.name}): ${
            err instanceof Error ? err.message : String(err)
          }`
        );
      }
    }
  }

  return report;
}
