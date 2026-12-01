import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { extractNecaPages, pdfJsUnavailableReason } from "../src/commercial/neca/extract";
import { countLaborRowsIndependently, type IndependentCount } from "../src/commercial/neca/independentCount";
import { parseNeca, type NecaLaborRow, type NecaParseResult } from "../src/commercial/neca/parse";

/**
 * The parser against the REAL manual (build plan M2a, row E12). The manual is copyrighted and this repository is public, so
 * neither the PDF nor the hand-checked expected rows are in it. They sit beside the app folder:
 *
 *   <RCE Coding Agent>/Neca Labor Units.pdf
 *   <RCE Coding Agent>/neca-fixtures/page-NNN.json     one file per hard page: every row on that page, all fields
 *
 * (NECA_PDF_PATH and NECA_FIXTURES_DIR point somewhere else.) When either is missing - as on CI - or when this Node cannot
 * run pdf.js (it needs Node 22), the whole file SKIPS and says why in the test name. A skip is not a pass.
 */
const workspace = path.resolve(__dirname, "..", "..");
const pdfPath = process.env.NECA_PDF_PATH ?? path.join(workspace, "Neca Labor Units.pdf");
const fixturesDir = process.env.NECA_FIXTURES_DIR ?? path.join(workspace, "neca-fixtures");

interface PageFixture {
  page: number;
  why: string;
  rows: NecaLaborRow[];
}

const fixtureFiles = existsSync(fixturesDir) ? readdirSync(fixturesDir).filter((name) => /^page-\d+\.json$/.test(name)).sort() : [];

const skipReason: string | null = !existsSync(pdfPath)
  ? "the manual PDF is not on this machine"
  : !existsSync(fixturesDir) || fixtureFiles.length === 0
    ? "the real-page fixture folder is not on this machine"
    : pdfJsUnavailableReason();

const fixtures: PageFixture[] = skipReason ? [] : fixtureFiles.map((name) => JSON.parse(readFileSync(path.join(fixturesDir, name), "utf8")) as PageFixture);

describe.skipIf(skipReason !== null)(`NECA parser - real-page fixtures${skipReason ? ` (SKIPPED: ${skipReason})` : ""}`, () => {
  let result: NecaParseResult;
  let independent: IndependentCount;

  beforeAll(async () => {
    const pages = await extractNecaPages(new Uint8Array(readFileSync(pdfPath)));
    result = parseNeca(pages);
    independent = countLaborRowsIndependently(pages);
  }, 600_000);

  it("has at least 15 hand-checked pages", () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(15);
  });

  for (const fixture of fixtures) {
    it(`page ${fixture.page} matches its hand-checked rows exactly`, () => {
      const parsed = result.rows.filter((row) => row.page === fixture.page);
      expect(parsed.map((row) => row.rowLabel)).toEqual(fixture.rows.map((row) => row.rowLabel));
      expect(parsed).toEqual(fixture.rows);
    });
  }

  it("the parser's row count agrees with the independent count within 1%", () => {
    const difference = Math.abs(result.report.totalRows - independent.total) / independent.total;
    expect(independent.total).toBeGreaterThan(1000);
    expect(difference).toBeLessThanOrEqual(0.01);
  });

  it("no two rows share a final stableKey within the edition", () => {
    expect(result.report.duplicateFinalKeys).toEqual([]);
    expect(new Set(result.rows.map((row) => row.stableKey)).size).toBe(result.rows.length);
  });

  it("the keys this edition prints more than once are exactly the known 42, each listed with its pages", () => {
    // Ruling G12 (2026-12-01): repeats are numbered, never merged and never hidden. A parser change that creates a repeat
    // or makes one disappear changes this list. One entry per repeated key: the page of every row that produced it.
    const pages = result.report.repeatedKeys.map((repeated) => repeated.rows.map((row) => row.page).join("+"));
    expect(pages).toEqual([
      "111+111+111+111",
      "113+113+113+113",
      "138+138",
      ...Array<string>(5).fill("158+159"),
      "202+202",
      "270+270+270+270+270",
      "295+295",
      "324+324",
      ...Array<string>(4).fill("327+327"),
      "335+335+335+335",
      ...Array<string>(6).fill("346+348"),
      ...Array<string>(5).fill("383+383+383+383"),
      ...Array<string>(3).fill("398+398+398+398"),
      ...Array<string>(5).fill("399+399+399+399"),
      ...Array<string>(6).fill("400+400+400+400"),
    ]);
    expect(pages).toHaveLength(42);
    for (const repeated of result.report.repeatedKeys) {
      expect(repeated.rows[0].stableKey).toBe(repeated.originalKey);
      expect(repeated.rows.slice(1).map((row) => row.stableKey)).toEqual(repeated.rows.slice(1).map((_, index) => `${repeated.originalKey}|REPEAT-${index + 2}`));
    }
  });
});
