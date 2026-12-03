import fs from 'node:fs';
import path from 'node:path';
import { sha256, type BlobStore } from './blobStore.ts';

export interface MigrationReport {
  copied: number;
  skippedAlreadyDone: number;
  failed: Array<{ ownerId: string; key: string; error: string }>;
  total: number;
}

/**
 * Copies every object from `source` to `target`. Restartable: a JSONL manifest records each verified copy, and a
 * skipped object is re-checked against the target hash, so a crash or a rerun never duplicates or trusts a partial copy.
 * The source is NEVER modified or deleted; removing it is a separate, human decision after verification.
 */
export async function migrateBlobs(opts: {
  source: BlobStore;
  target: BlobStore;
  manifestPath: string;
  dryRun?: boolean;
  /** Test hook to simulate a crash after N objects. */
  stopAfter?: number;
}): Promise<MigrationReport> {
  const done = new Map<string, string>();
  if (fs.existsSync(opts.manifestPath)) {
    for (const line of fs.readFileSync(opts.manifestPath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line) as { o: string; k: string; h: string };
        done.set(`${r.o}/${r.k}`, r.h);
      } catch {
        /* a torn last line from a crash is ignored; that object is simply copied again */
      }
    }
  }
  fs.mkdirSync(path.dirname(opts.manifestPath), { recursive: true });
  const report: MigrationReport = { copied: 0, skippedAlreadyDone: 0, failed: [], total: 0 };
  let processed = 0;
  for (const ownerId of await opts.source.listOwners()) {
    for (const key of await opts.source.list(ownerId)) {
      report.total++;
      if (opts.stopAfter !== undefined && processed >= opts.stopAfter) return report;
      try {
        const data = await opts.source.get(ownerId, key);
        if (!data) throw new Error('source object vanished');
        const h = sha256(data);
        const recorded = done.get(`${ownerId}/${key}`);
        if (recorded === h) {
          const there = await opts.target.get(ownerId, key);
          if (there && sha256(there) === h) {
            report.skippedAlreadyDone++;
            continue;
          }
        }
        if (opts.dryRun) {
          report.copied++;
          continue;
        }
        await opts.target.put(ownerId, key, data);
        fs.appendFileSync(opts.manifestPath, `${JSON.stringify({ o: ownerId, k: key, h })}\n`);
        report.copied++;
        processed++;
      } catch (err) {
        report.failed.push({ ownerId, key, error: err instanceof Error ? err.message : 'unknown' });
      }
    }
  }
  return report;
}
