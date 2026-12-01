/**
 * The independent second count of labor rows (build plan G4). It is deliberately NOT the parser: no positions, no fonts, no
 * column header, no hierarchy, and it looks at every page, table page or not. It reads each page's text in the order the PDF
 * draws it and counts every place where three decimals are followed by a unit basis - which is what a printed labor row ends
 * with. A row with a blank cell, or with a number the PDF stores in pieces, is not counted here; the two totals are expected
 * to agree within 1%, not exactly.
 */
const DECIMAL = /^-?\d*\.\d+$/;
const UNIT = /^(E|C|M|LF|SF|CY|FT)$/;

export interface IndependentCount {
  total: number;
  perPage: Record<number, number>;
}

export function countLaborRowsIndependently(pages: readonly { page: number; items: readonly { str: string }[] }[]): IndependentCount {
  const perPage: Record<number, number> = {};
  let total = 0;
  for (const page of pages) {
    const tokens: string[] = [];
    for (const item of page.items) for (const token of item.str.split(/\s+/)) if (token !== "") tokens.push(token);
    let count = 0;
    for (let i = 3; i < tokens.length; i++) {
      if (UNIT.test(tokens[i]) && DECIMAL.test(tokens[i - 1]) && DECIMAL.test(tokens[i - 2]) && DECIMAL.test(tokens[i - 3])) count++;
    }
    if (count > 0) perPage[page.page] = count;
    total += count;
  }
  return { total, perPage };
}
