import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { IDBFactory } from 'fake-indexeddb';
import { IndexedDbBookIndexStorage } from '../../src/ondevice/indexedDbStorage.ts';

// The device modules read the build-time bundle over HTTP; here we serve the same files from disk and
// point IndexedDB at a fresh in-memory factory, so this is the real code path without a browser.
const BUNDLE = path.join(process.cwd(), 'public', 'starter');

test('a starter book page and its chapter index come back from the on-device bundle', async () => {
  if (!fs.existsSync(path.join(BUNDLE, 'index.json'))) {
    const built = spawnSync('node', ['scripts/buildStarterBundle.mjs', BUNDLE], { encoding: 'utf8' });
    assert.equal(built.status, 0, `bundle build failed: ${built.stderr}`);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(BUNDLE, 'index.json'), 'utf8')) as Array<{ file: string; bookId: string }>;

  // the device adapter uses the global indexedDB when no factory is injected
  (globalThis as { IDBFactory?: unknown }).IDBFactory = IDBFactory;
  (globalThis as { indexedDB?: unknown }).indexedDB = new IDBFactory();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const name = url.split('/').pop() ?? '';
    const file = path.join(BUNDLE, name);
    if (!url.startsWith('/starter/') || !fs.existsSync(file)) return new Response('not found', { status: 404 });
    return new Response(fs.readFileSync(file), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;

  try {
    const { bookPage, bookSections, starterBooks } = await import('../../src/ondevice/starterLibrary.ts');
    const books = await starterBooks();
    assert.equal(books.length, manifest.length, 'every bundled book is indexed on the device');

    const first = manifest[0];
    const page = await bookPage(first.bookId, 1, 'demo-user');
    assert.ok(page, 'page 1 exists');
    assert.ok((page?.text ?? '').length > 0, 'the page carries real text');
    assert.equal(page?.pdfPageNumber, 1);

    const sections = await bookSections(first.bookId, 'demo-user');
    assert.ok(sections, 'sections come back');
    assert.equal(sections?.bookId, first.bookId);
    assert.ok((sections?.sections.length ?? 0) > 0, 'the book has detected chapters');

    assert.equal(await bookPage('does-not-exist', 1, 'demo-user'), null, 'an unknown book is null, not a crash');

    // deleting: the user's own book goes, a starter book is refused, an unknown id is not-found
    const { deleteBook } = await import('../../src/ondevice/starterLibrary.ts');
    assert.deepEqual(await deleteBook('does-not-exist', 'demo-user'), { deleted: false, reason: 'not-found' });
    assert.deepEqual(await deleteBook(first.bookId, 'demo-user'), { deleted: false, reason: 'starter' });
    assert.ok(await bookPage(first.bookId, 1, 'demo-user'), 'the starter book is still readable after the refused delete');
  } finally {
    globalThis.fetch = realFetch;
    const { IndexedDbBookIndexStorage: S } = await import('../../src/ondevice/indexedDbStorage.ts');
    void S;
  }
});
