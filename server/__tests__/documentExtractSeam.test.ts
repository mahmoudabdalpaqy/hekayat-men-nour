import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getDocumentExtractor, setDocumentExtractorOverride, type DocumentExtractor } from '../documentExtract.ts';
import { hybridSearchLibrary, indexUploadedBook } from '../libraryStore.ts';

const LONG = 'غزوة بدر الكبرى كانت أول معركة فاصلة في تاريخ المسلمين، وخرج لها النبي صلى الله عليه وسلم بأصحابه '.repeat(2);

test('indexing asks the extractor seam and hands it bytes, so a non-Node adapter can supply the text', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dx-'));
  const calls: Array<{ kind: string; isUint8: boolean }> = [];
  const fake: DocumentExtractor = {
    async pdfPages(bytes) {
      calls.push({ kind: 'pdf', isUint8: bytes instanceof Uint8Array });
      return [
        { pdfPageNumber: 1, printedPageNumber: null, text: LONG },
        { pdfPageNumber: 2, printedPageNumber: null, text: LONG },
      ];
    },
    async docxText() {
      throw new Error('docxText must not be called for a PDF upload');
    },
  };

  setDocumentExtractorOverride(fake);
  try {
    await indexUploadedBook({
      bookId: 'seam', ownerId: 'u1', title: 'كتاب', author: 'م', category: 'السيرة النبوية',
      edition: '', volumesCount: 1, fileBuffer: new Uint8Array([1, 2, 3]), fileName: 'seam.pdf',
      fileType: 'pdf', fileUrl: 'x', skipEmbeddings: true, dataDir: dir,
    });
    assert.equal(calls.length, 1, 'the engine asked the seam exactly once');
    assert.equal(calls[0].isUint8, true, 'the engine hands over plain bytes');
    const hits = await hybridSearchLibrary({ query: 'غزوة بدر', ownerId: 'u1', topK: 2, dataDir: dir });
    assert.ok(hits.length > 0, 'text from the seam adapter is searchable');
  } finally {
    setDocumentExtractorOverride(null);
  }

  assert.equal(
    getDocumentExtractor().constructor.name,
    'NodeDocumentExtractor',
    'clearing the override restores the real PDF/DOCX extractor'
  );
});
