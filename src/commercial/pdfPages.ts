/**
 * Count a PDF's pages straight from storage with pdf.js, reading byte ranges instead of the whole file, so a 500 MB
 * drawing set is never held in the worker's memory. pdf.js (pdfjs-dist, the legacy build that runs in Node) is an ES module
 * and this program compiles to CommonJS, so it is loaded with import() (see loadPdfJs).
 */
import type { ObjectStorage } from "./storage";
import { logStorageError } from "./storageLog";
import { STORAGE_READ_BACK_TEXT } from "../../shared/commercial/constants";

type PdfJs = {
  getDocument: (src: Record<string, unknown>) => { promise: Promise<{ numPages: number; destroy: () => Promise<void> }>; destroy: () => Promise<void> };
  PDFDataRangeTransport: new (length: number, initialData: Uint8Array | null) => {
    onDataRange: (begin: number, chunk: Uint8Array) => void;
    requestDataRange: (begin: number, end: number) => void;
  };
};

let pdfjsPromise: Promise<PdfJs> | null = null;

const PDFJS_SPECIFIER = "pdfjs-dist/legacy/build/pdf.mjs";

function loadPdfJs(): Promise<PdfJs> {
  if (!pdfjsPromise) {
    // pdf.js is an ES module. The compiled program is CommonJS, where TypeScript turns this import() into require(); Node 20.19+
    // and 22.12+ (production runs 22) load an ES module that way as long as it has no top-level await, and the tests' loader
    // handles import() natively. The specifier is a variable so TypeScript does not try to type the module.
    pdfjsPromise = (import(PDFJS_SPECIFIER) as Promise<unknown> as Promise<PdfJs>).catch((err) => {
      pdfjsPromise = null;
      throw err;
    });
  }
  return pdfjsPromise;
}

export class PdfReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PdfReadError";
  }
}

/**
 * Read bytes [start, endInclusive] of the stored object. ANY storage failure is logged (error, source "commercial") and thrown as a
 * PdfReadError saying the file could not be read back from storage - never mistaken for a bad PDF.
 */
async function readRange(storage: ObjectStorage, key: string, start: number, endInclusive: number): Promise<Uint8Array> {
  try {
    const stream = await storage.get(key, { start, end: endInclusive });
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const all = Buffer.concat(chunks);
    return new Uint8Array(all.buffer, all.byteOffset, all.byteLength);
  } catch (err) {
    logStorageError("reading a stored PDF to count its pages", err, { key, start, end: endInclusive });
    throw new PdfReadError(STORAGE_READ_BACK_TEXT);
  }
}

/** Said when reading by range failed for a reason other than storage and the file is too large to be read whole as a second try. */
const TOO_BIG_TO_RETRY_TEXT = "This PDF could not be read, and it is over 150 MB, too large to try a second way.";

/** Past this size the whole-file fallback is not attempted (the ranged read is the only path). */
const WHOLE_FILE_FALLBACK_MAX = 150 * 1024 * 1024;

export interface CountPagesOptions {
  /** How much of the front of the file is handed to pdf.js up front. The rest is fetched by range as it asks. */
  initialBytes?: number;
}

/** The number of pages in the PDF stored at `key` (`bytes` long). Throws PdfReadError with a plain sentence when it cannot be read. */
export async function countPdfPages(storage: ObjectStorage, key: string, bytes: number, options: CountPagesOptions = {}): Promise<number> {
  const pdfjs = await loadPdfJs();
  const initialBytes = Math.min(bytes, options.initialBytes ?? 64 * 1024);
  try {
    return await countByRange(pdfjs, storage, key, bytes, initialBytes);
  } catch (err) {
    if (err instanceof PdfReadError) throw err;
    const plain = plainPdfError(err);
    if (plain) throw new PdfReadError(plain);
    // The ranged read failed for some other reason; a smaller file can still be read whole.
    if (bytes > WHOLE_FILE_FALLBACK_MAX) throw new PdfReadError(TOO_BIG_TO_RETRY_TEXT);
    const whole = await readRange(storage, key, 0, bytes - 1); // a storage failure here is a PdfReadError already
    try {
      return await withDoc(pdfjs.getDocument({ data: whole, isEvalSupported: false, useSystemFonts: false, verbosity: 0 }));
    } catch (err2) {
      throw new PdfReadError(plainPdfError(err2) ?? "This PDF could not be read.");
    }
  }
}

async function countByRange(pdfjs: PdfJs, storage: ObjectStorage, key: string, bytes: number, initialBytes: number): Promise<number> {
  const initial = initialBytes > 0 ? await readRange(storage, key, 0, initialBytes - 1) : null;
  const transport = new pdfjs.PDFDataRangeTransport(bytes, initial);
  // pdf.js waits forever for a range that never arrives. A range that cannot be read from storage must END the load, so the
  // job fails with a reason instead of sitting at "Checking…" (review fix 2a): the failure rejects this race.
  let failLoad: (err: unknown) => void = () => undefined;
  const loadFailed = new Promise<never>((_resolve, reject) => { failLoad = reject; });
  loadFailed.catch(() => undefined); // the race below handles it; this stops a late failure being reported as unhandled
  transport.requestDataRange = (begin: number, end: number) => {
    // pdf.js asks for [begin, end); storage ranges are inclusive.
    // readRange has already logged a storage failure; it arrives here as a PdfReadError that ends the load.
    readRange(storage, key, begin, end - 1).then((chunk) => transport.onDataRange(begin, chunk)).catch((err: unknown) => failLoad(err));
  };
  const task = pdfjs.getDocument({
    range: transport,
    length: bytes,
    disableAutoFetch: true,
    disableStream: true,
    isEvalSupported: false,
    useSystemFonts: false,
    verbosity: 0,
  });
  try {
    return await Promise.race([pagesOf(task), loadFailed]);
  } finally {
    await task.destroy().catch(() => undefined);
  }
}

async function pagesOf(task: { promise: Promise<{ numPages: number; destroy: () => Promise<void> }> }): Promise<number> {
  const doc = await task.promise;
  const pages = doc.numPages;
  await doc.destroy().catch(() => undefined);
  return pages;
}

async function withDoc(task: { promise: Promise<{ numPages: number; destroy: () => Promise<void> }>; destroy: () => Promise<void> }): Promise<number> {
  try {
    const doc = await task.promise;
    const pages = doc.numPages;
    await doc.destroy().catch(() => undefined);
    return pages;
  } finally {
    await task.destroy().catch(() => undefined);
  }
}

function plainPdfError(err: unknown): string | null {
  const name = (err as { name?: string } | null)?.name;
  if (name === "PasswordException") return "This PDF is password-protected.";
  if (name === "InvalidPDFException") return "This does not look like a valid PDF.";
  return null;
}
