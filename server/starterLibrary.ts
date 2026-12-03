import fs from 'node:fs';
import { writeFileAtomic } from './atomicFile.ts';
import path from 'node:path';
import {
  DATA_DIR,
  STARTER_OWNER_ID,
  getBookIndex,
  indexUploadedBook,
  reindexTenantEmbeddings,
  type BookIndexFile,
} from './libraryStore.ts';
import { ensureTenantDirectories } from './tenantRegistry.ts';
import { INDEX_VERSION } from './libraryStore.ts';

export interface StarterManifestEntry {
  id: string;
  title: string;
  author: string;
  category: string;
  volumes: number;
  edition: string;
  pages: number;
  chars: number;
  source: string;
  licence: string;
  sourceName: string;
}

export const STARTER_SRC_DIR = path.resolve(process.cwd(), 'data', 'starter');

export function readStarterManifest(srcDir = STARTER_SRC_DIR): StarterManifestEntry[] {
  const file = path.join(srcDir, 'manifest.json');
  if (!fs.existsSync(file)) return [];
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as StarterManifestEntry[];
  } catch {
    return [];
  }
}

function readHeadings(srcDir: string, id: string): Array<{ page: number; text: string }> | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(srcDir, `${id}.headings.json`), 'utf8'));
  } catch {
    return undefined; // no real headings for this book: the line-shape guess is used
  }
}

/** Builds (once) a lexical index for every starter book under the shared `starter` tenant. */
export async function ensureStarterLibrary(
  dataDir = DATA_DIR,
  srcDir = STARTER_SRC_DIR
): Promise<{ indexed: string[]; skipped: string[] }> {
  const indexed: string[] = [];
  const skipped: string[] = [];
  const dirs = ensureTenantDirectories(dataDir, STARTER_OWNER_ID);
  for (const entry of readStarterManifest(srcDir)) {
    const txtPath = path.join(srcDir, `${entry.id}.txt`);
    if (!fs.existsSync(txtPath)) continue;
    const existing = path.join(dirs.indexes, `${entry.id}.json`);
    if (fs.existsSync(existing)) {
      let version = 0;
      try { version = (JSON.parse(fs.readFileSync(existing, 'utf8')) as BookIndexFile).indexVersion ?? 0; } catch { /* unreadable: rebuild */ }
      if (version >= INDEX_VERSION) {
        skipped.push(entry.id);
        continue;
      }
      // older index (no headings): rebuilt below, atomically replacing it; embeddings are re-made in the background
    }
    await indexUploadedBook({
      bookId: entry.id,
      ownerId: STARTER_OWNER_ID,
      title: entry.title,
      author: entry.author,
      category: entry.category,
      edition: entry.edition,
      volumesCount: entry.volumes,
      fileBuffer: fs.readFileSync(txtPath),
      fileName: `${entry.id}.txt`,
      fileType: 'txt',
      fileUrl: entry.source,
      skipEmbeddings: true,
      sectionHeadings: readHeadings(srcDir, entry.id),
      dataDir,
    });
    const idxPath = path.join(dirs.indexes, `${entry.id}.json`);
    const idx = JSON.parse(fs.readFileSync(idxPath, 'utf8')) as BookIndexFile;
    idx.licence = entry.licence;
    idx.sourceUrl = entry.source;
    idx.sourceName = entry.sourceName;
    writeFileAtomic(idxPath, JSON.stringify(idx));
    indexed.push(entry.id);
  }
  return { indexed, skipped };
}

/** Adds free local embeddings to the starter books (no Gemini quota). Slow on CPU, so run in background. */
export async function embedStarterLibrary(dataDir = DATA_DIR) {
  if (process.env.EMBEDDING_PROVIDER?.trim().toLowerCase() === 'none') return { reindexed: [], skipped: [] };
  return reindexTenantEmbeddings(STARTER_OWNER_ID, dataDir);
}

export function listStarterBooks(dataDir = DATA_DIR, srcDir = STARTER_SRC_DIR) {
  return readStarterManifest(srcDir).map((e) => {
    const idx = getBookIndex(e.id, STARTER_OWNER_ID, dataDir);
    return {
      bookId: e.id,
      title: e.title,
      author: e.author,
      category: e.category,
      edition: e.edition,
      totalPages: idx?.totalPages ?? 0,
      ready: Boolean(idx),
      sourceName: e.sourceName,
      sourceUrl: e.source,
      licence: e.licence,
    };
  });
}
