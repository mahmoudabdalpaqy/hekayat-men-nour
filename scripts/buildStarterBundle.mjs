// Builds the starter-library bundle the standalone app can ship inside the APK/exe.
// Strips what the engine can rebuild on the device (normalizedText) and drops per-chunk repetition of
// book-level fields, so the bundle is text + the fields search actually needs.
//   node scripts/buildStarterBundle.mjs [outDir]   (default: public/starter)
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const SRC = 'data/tenants/starter/indexes';
const OUT = process.argv[2] ?? 'public/starter';
fs.mkdirSync(OUT, { recursive: true });

const KEEP = new Set(['chunkId', 'pdfPageNumber', 'printedPageNumber', 'text', 'headings', 'headingTexts', 'section']);
let raw = 0, gz = 0, books = 0, chunks = 0;
const manifest = [];

for (const file of fs.readdirSync(SRC).filter((f) => f.endsWith('.json'))) {
  const full = JSON.parse(fs.readFileSync(path.join(SRC, file), 'utf8'));
  const slim = {
    bookId: full.bookId,
    ownerId: full.ownerId,
    bookTitle: full.bookTitle,
    author: full.author,
    category: full.category,
    edition: full.edition,
    fileType: full.fileType,
    totalPages: full.totalPages,
    indexVersion: full.indexVersion,
    chunks: full.chunks.map((c) => Object.fromEntries(Object.entries(c).filter(([k]) => KEEP.has(k)))),
  };
  const body = JSON.stringify(slim);
  const compressed = zlib.gzipSync(Buffer.from(body), { level: 9 });
  fs.writeFileSync(path.join(OUT, file), body);
  raw += Buffer.byteLength(body);
  gz += compressed.length;
  manifest.push({ file, bookId: slim.bookId, bookTitle: slim.bookTitle, author: slim.author, category: slim.category, chunks: slim.chunks.length });
  books += 1;
  chunks += slim.chunks.length;
}

fs.writeFileSync(path.join(OUT, 'index.json'), JSON.stringify(manifest));
console.log(`starter bundle -> ${OUT}`);
console.log(`books=${books} chunks=${chunks} raw=${(raw / 1e6).toFixed(2)}MB gzip=${(gz / 1e6).toFixed(2)}MB`);
