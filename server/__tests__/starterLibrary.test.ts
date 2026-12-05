import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureStarterLibrary, listStarterBooks, readStarterManifest } from '../starterLibrary.ts';
import { hybridSearchLibrary, getBookPageContent, STARTER_OWNER_ID } from '../libraryStore.ts';

test('starter library: every book has licence + source, indexes once, searchable by any tenant', async () => {
  const manifest = readStarterManifest();
  assert.ok(manifest.length >= 3);
  for (const b of manifest) {
    assert.match(b.source, /^https:\/\/raw\.githubusercontent\.com\/OpenITI\//);
    assert.ok(b.licence.includes('Creative Commons'));
    assert.equal(b.sourceName, 'OpenITI');
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'starter-'));
  const first = await ensureStarterLibrary(dir);
  assert.equal(first.indexed.length, manifest.length);
  const second = await ensureStarterLibrary(dir);
  assert.equal(second.indexed.length, 0);
  assert.ok((await listStarterBooks(dir)).every((b) => b.ready && b.totalPages > 100));

  const hits = await hybridSearchLibrary({ query: 'غزوة بدر', ownerId: 'some_user', topK: 3, dataDir: dir });
  assert.ok(hits.length > 0);
  assert.equal(hits[0].ownerId, STARTER_OWNER_ID);
  const page = await getBookPageContent(manifest[0].id, 20, STARTER_OWNER_ID, dir);
  assert.ok(page && page.text.length > 20 && !page.text.startsWith("لا يوجد"));
  assert.ok(!/PageV\d/.test(page.text));
});
