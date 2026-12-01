/**
 * Run the NECA parser and the independent row count over the manual and print the report as JSON. A local tool, not a route.
 * It needs Node 22 (pdf.js):
 *
 *   npx tsx scripts/necaParseReport.ts "<path to Neca Labor Units.pdf>"
 *
 * It prints counts and page numbers only - never the manual's text.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { extractNecaPages, pdfJsUnavailableReason } from "../src/commercial/neca/extract";
import { countLaborRowsIndependently } from "../src/commercial/neca/independentCount";
import { parseNeca } from "../src/commercial/neca/parse";

async function main(): Promise<void> {
  const pdfPath = process.argv[2];
  if (!pdfPath) {
    console.error('Usage: tsx scripts/necaParseReport.ts "<path to the NECA manual PDF>"');
    process.exit(2);
  }
  const reason = pdfJsUnavailableReason();
  if (reason) {
    console.error(reason);
    process.exit(2);
  }
  const bytes = new Uint8Array(readFileSync(pdfPath));
  const pages = await extractNecaPages(bytes);
  const result = parseNeca(pages);
  const independent = countLaborRowsIndependently(pages);
  const { report } = result;
  const difference = independent.total === 0 ? null : Math.abs(report.totalRows - independent.total) / independent.total;
  const pagesOf = (list: { page: number }[]) => [...new Set(list.map((entry) => entry.page))].sort((a, b) => a - b);
  const pagesWhereCountsDiffer = result.pages
    .filter((page) => page.rowCount !== (independent.perPage[page.page] ?? 0))
    .map((page) => ({ page: page.page, parser: page.rowCount, independent: independent.perPage[page.page] ?? 0 }));
  console.log(
    JSON.stringify(
      {
        sourceFileSha256: createHash("sha256").update(bytes).digest("hex"),
        pdfPages: pages.length,
        tablePages: report.tablePages,
        parserRows: report.totalRows,
        independentRows: independent.total,
        differencePercent: difference === null ? null : Math.round(difference * 100000) / 1000,
        withinOnePercent: difference !== null && difference <= 0.01,
        pagesWhereCountsDiffer,
        sections: result.sections.length,
        headings: result.headings.length,
        rowsPerDivision: report.rowsPerDivision,
        rowsPerSection: report.rowsPerSection,
        unitBasisCounts: report.unitBasisCounts,
        rowsWithNullColumn: { count: report.rowsWithNullColumn.length, pages: pagesOf(report.rowsWithNullColumn) },
        nonAscendingRows: { count: report.nonAscendingRows.length, pages: pagesOf(report.nonAscendingRows) },
        rowsWithoutKnownUnit: { count: report.rowsWithoutKnownUnit.length, pages: pagesOf(report.rowsWithoutKnownUnit) },
        duplicateFinalKeys: report.duplicateFinalKeys.length,
        repeatedKeys: {
          count: report.repeatedKeys.length,
          numberedRows: report.repeatedKeys.reduce((sum, repeated) => sum + repeated.rows.length - 1, 0),
          label: "possible missed sub-heading",
          pages: report.repeatedKeys.map((repeated) => repeated.rows.map((row) => row.page)),
        },
        reviewLines: report.reviewLines.map((line) => ({ page: line.page, readAs: line.readAs })),
        lowConfidencePages: report.lowConfidencePages.map((page) => ({ page: page.page, confidence: page.confidence, issues: page.issues })),
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
