/**
 * Positioned text out of the NECA manual PDF, for parse.ts. pdf.js (the legacy build, which runs in Node) is an ES module and
 * this program compiles to CommonJS, so it is loaded with import() exactly as src/commercial/pdfPages.ts does.
 *
 * pdf.js 5 needs Node 22 (Promise.withResolvers). Production runs Node 22; a caller on an older Node gets a NecaExtractError
 * that says so, and the tests that read the real PDF skip with that reason.
 */
import type { NecaPageText, NecaTextItem } from "./parse";

export class NecaExtractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NecaExtractError";
  }
}

interface PdfJsTextItem {
  str?: string;
  transform?: number[];
  width?: number;
  fontName?: string;
}

interface PdfJsPage {
  getViewport: (params: { scale: number }) => { width: number; height: number };
  getTextContent: () => Promise<{ items: PdfJsTextItem[]; styles: Record<string, { fontFamily?: string }> }>;
  getOperatorList: () => Promise<unknown>;
  commonObjs: { get: (id: string) => { name?: string } | null };
  cleanup: () => void;
}

interface PdfJsDocument {
  numPages: number;
  getPage: (pageNumber: number) => Promise<PdfJsPage>;
  destroy: () => Promise<void>;
}

type PdfJs = {
  getDocument: (src: Record<string, unknown>) => { promise: Promise<PdfJsDocument>; destroy: () => Promise<void> };
};

const PDFJS_SPECIFIER = "pdfjs-dist/legacy/build/pdf.mjs";

/** Why pdf.js cannot run here, or null when it can. */
export function pdfJsUnavailableReason(): string | null {
  if (typeof (Promise as unknown as { withResolvers?: unknown }).withResolvers !== "function") {
    return `pdf.js needs Node 22 or newer (this is Node ${process.versions.node})`;
  }
  return null;
}

const BOLD_FONT = /bold|black|heavy|demi/i;
const ITALIC_FONT = /italic|oblique/i;

export interface ExtractOptions {
  /** Called after each page, for progress. */
  onPage?: (page: number, pages: number) => void;
}

/**
 * Every page of the PDF as positioned text. Items keep the order the PDF draws them in (the independent row count relies on
 * that order; the parser does not).
 */
export async function extractNecaPages(data: Uint8Array, options: ExtractOptions = {}): Promise<NecaPageText[]> {
  const reason = pdfJsUnavailableReason();
  if (reason) throw new NecaExtractError(reason);
  const pdfjs = (await (import(PDFJS_SPECIFIER) as Promise<unknown>)) as PdfJs;
  // pdf.js takes ownership of the bytes it is given, so it gets a copy.
  const task = pdfjs.getDocument({ data: new Uint8Array(data), isEvalSupported: false, useSystemFonts: false, verbosity: 0 });
  const pages: NecaPageText[] = [];
  try {
    const doc = await task.promise;
    /** pdf.js names fonts per document ("g_d0_f7"); the real name ("Arial-BoldMT") is what tells bold from regular. */
    const realNames = new Map<string, string>();
    let namedAny = false;
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
      const page = await doc.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      // Loading the page's drawing operations is what makes pdf.js resolve the real font names.
      await page.getOperatorList();
      const items: NecaTextItem[] = [];
      for (const item of content.items) {
        if (typeof item.str !== "string" || item.str === "" || !item.transform) continue;
        const fontId = item.fontName ?? "";
        let name = realNames.get(fontId);
        if (name === undefined) {
          let resolved: string | null = null;
          try {
            resolved = page.commonObjs.get(fontId)?.name ?? null;
          } catch {
            resolved = null;
          }
          if (resolved) namedAny = true;
          name = (resolved ?? content.styles[fontId]?.fontFamily ?? fontId).split("+").pop() ?? fontId;
          realNames.set(fontId, name);
        }
        const [, , c, d, x, y] = item.transform;
        items.push({
          str: item.str,
          x,
          y,
          width: item.width ?? 0,
          fontSize: Math.hypot(c, d),
          fontName: name,
          bold: BOLD_FONT.test(name),
          italic: ITALIC_FONT.test(name),
        });
      }
      pages.push({ page: pageNumber, width: viewport.width, height: viewport.height, items });
      page.cleanup();
      options.onPage?.(pageNumber, doc.numPages);
    }
    await doc.destroy().catch(() => undefined);
    if (!namedAny) throw new NecaExtractError("The font names in the PDF could not be read, so headings cannot be told from rows.");
  } finally {
    await task.destroy().catch(() => undefined);
  }
  return pages;
}
