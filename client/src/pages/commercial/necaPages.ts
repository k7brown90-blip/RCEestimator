import { printedPageText } from "../../../../shared/commercial/neca";

/** "Printed page 159" - or, for a page that prints no number, "PDF page 2 (no printed number)". */
export const pageLabel = (printed: number | null | undefined, pdfPage: number): string => printedPageText(printed ?? null, pdfPage);

/** The PDF page that prints this number, or null when no page of the edition does. */
export function pdfPageForPrinted(printedPages: Record<string, number> | undefined, printed: number): number | null {
  if (!printedPages) return null;
  for (const [pdf, number] of Object.entries(printedPages)) if (number === printed) return Number(pdf);
  return null;
}

/** The printed number of a PDF page, from the edition's map. */
export const printedOf = (printedPages: Record<string, number> | undefined, pdfPage: number): number | null => printedPages?.[String(pdfPage)] ?? null;
