import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hybridSearchLibrary, indexUploadedBook } from '../libraryStore.ts';

test('sectionHeadings: section carries across pages until the next real heading, and search returns it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-'));
  // 3 pages of plain prose, no heading-like lines in the text itself
  const prose = 'قال ابن اسحاق حدثني فلان عن فلان أن رسول الله صلى الله عليه وسلم مضى في سيرته. '.repeat(8);
  const txt = ['غزوة بدر الكبرى\n' + prose, prose + ' تابع', 'غزوة أحد\n' + prose + ' ختام'].join('\f');
  await indexUploadedBook({
    bookId: 'sh', ownerId: 'u1', title: 'كتاب', author: 'م', category: 'السيرة النبوية', edition: '', volumesCount: 1,
    fileBuffer: Buffer.from(txt), fileName: 'sh.txt', fileType: 'txt', fileUrl: 'x', skipEmbeddings: true, dataDir: dir,
    sectionHeadings: [{ page: 1, text: 'غزوة بدر الكبرى' }, { page: 3, text: 'غزوة أحد' }],
  });
  const idx = JSON.parse(fs.readFileSync(path.join(dir, 'tenants', 'u1', 'indexes', 'sh.json'), 'utf8'));
  const sections = new Set(idx.chunks.map((c: any) => c.section));
  assert.deepEqual([...sections].sort(), ['غزوة أحد', 'غزوة بدر الكبرى']);
  // chunks before the page-3 heading keep the page-1 section (carried across page 2)
  const page2 = idx.chunks.filter((c: any) => c.pdfPageNumber === 2);
  assert.ok(page2.length > 0 && page2.every((c: any) => c.section === 'غزوة بدر الكبرى'));
  const page3 = idx.chunks.filter((c: any) => c.pdfPageNumber === 3);
  assert.ok(page3.every((c: any) => c.section === 'غزوة أحد'));
  // search returns the section on the hit
  const r = await hybridSearchLibrary({ query: 'رسول الله', ownerId: 'u1', topK: 3, dataDir: dir });
  assert.ok(r.length > 0 && r.every((m: any) => m.section === 'غزوة بدر الكبرى' || m.section === 'غزوة أحد'));
});
