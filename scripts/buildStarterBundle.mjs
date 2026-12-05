// Builds the starter-library bundle the standalone app can ship inside the APK/exe.
// Strips what the engine can rebuild on the device (normalizedText) and drops per-chunk repetition of
// book-level fields, so the bundle is text + the fields search actually needs.
//   node scripts/buildStarterBundle.mjs [outDir]   (default: public/starter)
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const SRC = 'data/tenants/starter/indexes';
const META = 'data/starter/manifest.json';
const OUT = process.argv[2] ?? 'public/starter';
fs.mkdirSync(OUT, { recursive: true });

// A clean checkout (CI, or the owner's new machine) has no data folder: the books are generated data, not
// source. The bundle that was built from them is committed in desktop/starter-bundle, so a build machine
// without the source copies that one instead of failing. Same bytes, same manifest.
if (!fs.existsSync(SRC) || !fs.existsSync(META)) {
  const FALLBACK = 'desktop/starter-bundle';
  if (!fs.existsSync(FALLBACK)) {
    console.error(`No starter source (${SRC}) and no committed bundle (${FALLBACK}). The app would ship with no books, so this build stops here.`);
    process.exit(1);
  }
  const files = fs.readdirSync(FALLBACK).filter((f) => f.endsWith('.json'));
  if (files.length === 0) {
    console.error(`${FALLBACK} exists but has no .json bundle files. Refusing to build an app with no books.`);
    process.exit(1);
  }
  for (const f of files) fs.copyFileSync(`${FALLBACK}/${f}`, `${OUT}/${f}`);
  console.log(`Starter source not on this machine: copied ${files.length} committed bundle files from ${FALLBACK} to ${OUT}.`);
  process.exit(0);
}

const KEEP = new Set(['chunkId', 'pdfPageNumber', 'printedPageNumber', 'text', 'headings', 'headingTexts', 'section']);
let raw = 0, gz = 0, books = 0, chunks = 0;
const manifest = [];
// title, author, source and licence come from the same manifest the server uses, so the device shows
// exactly what the desktop shows.
const meta = new Map(
  (JSON.parse(fs.readFileSync(META, 'utf8'))).map((m) => [m.id, m])
);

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
  const m = meta.get(slim.bookId);
  manifest.push({
    file,
    bookId: slim.bookId,
    title: m?.title ?? slim.bookTitle,
    author: m?.author ?? slim.author,
    category: m?.category ?? slim.category,
    edition: m?.edition ?? slim.edition,
    totalPages: slim.totalPages ?? m?.pages ?? 0,
    ready: true,
    sourceName: 'OpenITI',
    sourceUrl: m?.source ?? '',
    licence: m?.licence ?? '',
    chunks: slim.chunks.length,
  });
  books += 1;
  chunks += slim.chunks.length;
}

fs.writeFileSync(path.join(OUT, 'index.json'), JSON.stringify(manifest));
console.log(`starter bundle -> ${OUT}`);
console.log(`books=${books} chunks=${chunks} raw=${(raw / 1e6).toFixed(2)}MB gzip=${(gz / 1e6).toFixed(2)}MB`);
