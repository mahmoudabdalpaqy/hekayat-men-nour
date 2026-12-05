/**
 * Text-extraction seam for uploaded books (PDF / DOCX).
 *
 * The engine asks this interface for text; it never imports a PDF or Word library itself.
 * Bytes are `Uint8Array`, not Node `Buffer`, so an on-device adapter (or the browser build of the
 * same libraries) can implement the interface without Node types. The fs/Node adapter below keeps
 * the exact behaviour the desktop build always had: pdf.js for PDF, mammoth for DOCX.
 */
import { detectPrintedPageFromText, pdfItemsToLines } from './libraryCore.ts';

export interface ExtractedPage {
  pdfPageNumber: number;
  printedPageNumber: string | null;
  text: string;
  lineText?: string;
}

export interface DocumentExtractor {
  /** One entry per PDF page, in page order. */
  pdfPages(bytes: Uint8Array): Promise<ExtractedPage[]>;
  /** Raw text of a Word document, paragraphs separated by newlines. */
  docxText(bytes: Uint8Array): Promise<string>;
}

export class NodeDocumentExtractor implements DocumentExtractor {
  async pdfPages(bytes: Uint8Array): Promise<ExtractedPage[]> {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const loadingTask = pdfjs.getDocument({
      data: new Uint8Array(bytes),
      useSystemFonts: true,
      disableFontFace: true,
    });
    const doc = await loadingTask.promise;
    const pages: ExtractedPage[] = [];

    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      const items = content.items as Array<{ str?: string; hasEOL?: boolean; transform?: number[] }>;
      const strings = items.map((item) => item.str || '').filter(Boolean);
      const pageText = strings.join(' ').replace(/\s+/g, ' ').trim();
      const rawLines = items.map((item) => item.str || '').join('\n');
      pages.push({
        pdfPageNumber: i,
        printedPageNumber: detectPrintedPageFromText(rawLines),
        text: pageText,
        lineText: pdfItemsToLines(items),
      });
    }

    return pages;
  }

  async docxText(bytes: Uint8Array): Promise<string> {
    const mammoth = (await import('mammoth')).default;
    // mammoth's Node entry point takes a Buffer; this adapter is the Node one, so the conversion stays here.
    const res = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
    return res.value || '';
  }
}

let override: DocumentExtractor | null = null;
const nodeExtractor = new NodeDocumentExtractor();

/** The extractor the engine uses. Tests may swap in any implementation. */
export function getDocumentExtractor(): DocumentExtractor {
  return override ?? nodeExtractor;
}

/** Test hook: force one extractor everywhere (pass null to restore the Node one). */
export function setDocumentExtractorOverride(extractor: DocumentExtractor | null): void {
  override = extractor;
}
