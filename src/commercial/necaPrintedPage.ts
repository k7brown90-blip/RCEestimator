/**
 * The page number PRINTED on a page of the manual, as opposed to the PDF's own page number (the printed number is the PDF page minus one on
 * the 2019-2020 edition, because the cover is not numbered). Kyle names rows by the printed number, so every row stores both.
 *
 * Read from the page footer: the line that carries the copyright sign also carries the page number, as a number on its own. A page with no
 * such number has none (null) - nothing is guessed from the PDF page. This lives beside the parser, not in it: the M2a parser's rows, keys
 * and reports are unchanged.
 */
import type { NecaPageText } from "./neca/parse";

const FOOTER_TEXT = /©/;
const NUMBER_ONLY = /^\d{1,4}$/;
/** Items this close in y are one printed line. */
const SAME_LINE = 2.5;
/** With no copyright sign on the page, a number alone this close to the bottom edge is the page number. */
const FALLBACK_Y = 25;
/** Two pieces of text no farther apart than this (points) were stored as one number. */
const TOUCHING = 1.5;

export function printedPageOf(page: NecaPageText): number | null {
  const low = page.items.filter((item) => item.y < page.height * 0.2);
  const footer = low.filter((item) => FOOTER_TEXT.test(item.str));
  let candidates: typeof low;
  if (footer.length > 0) {
    const footerY = Math.max(...footer.map((item) => item.y));
    candidates = low.filter((item) => Math.abs(item.y - footerY) <= SAME_LINE && NUMBER_ONLY.test(item.str.trim()));
  } else {
    candidates = low.filter((item) => item.y < FALLBACK_Y && NUMBER_ONLY.test(item.str.trim()));
  }
  if (candidates.length === 0) return null;
  // The number can be stored in pieces that touch ("3" then "37" for 337); pieces that touch are one number. With several numbers on the
  // line (a page on each side), the right-most one is the page number.
  const sorted = [...candidates].sort((x, y) => x.x - y.x);
  const groups: string[] = [];
  let right = -Infinity;
  for (const item of sorted) {
    if (item.x - right <= TOUCHING && groups.length > 0) groups[groups.length - 1] += item.str.trim();
    else groups.push(item.str.trim());
    right = item.x + item.width;
  }
  return Number(groups[groups.length - 1]);
}

/** PDF page number -> printed page number, for the pages that have one. */
export function printedPages(pages: readonly NecaPageText[]): Map<number, number> {
  const out = new Map<number, number>();
  for (const page of pages) {
    const printed = printedPageOf(page);
    if (printed !== null) out.set(page.page, printed);
  }
  return out;
}
