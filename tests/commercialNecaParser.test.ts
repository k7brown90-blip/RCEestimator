import { describe, expect, it } from "vitest";
import Decimal from "decimal.js";
import { countLaborRowsIndependently } from "../src/commercial/neca/independentCount";
import { NECA_REPEAT_SUFFIX, necaPerUnit, necaStableKey, parseNeca, type NecaLaborRow, type NecaPageText } from "../src/commercial/neca/parse";
import { SyntheticPage, shuffled } from "./fixtures/neca-synthetic/pageBuilder";

/**
 * The labor-unit parser against SYNTHETIC pages (build plan M2a, row E12). Every item name and number below is invented;
 * the real-page fixtures live outside this repository and run from commercialNecaFixtures.test.ts.
 */

const rowsOf = (pages: NecaPageText[]): NecaLaborRow[] => parseNeca(pages).rows;
const labels = (rows: NecaLaborRow[]): string[] => rows.map((row) => row.rowLabel);

describe("NECA parser - hierarchy, units and keys", () => {
  const page = new SyntheticPage(10)
    .section("91 10 00: Sprocket Work")
    .banner("91 10 20: Sprockets and Cogs")
    .banner("Left-Handed Sprockets")
    .heading("Brass Sprockets")
    .note("Note: Add 10% for painted sprockets")
    .row("1/2-inch", ["1.25", "1.50", "1.75"], "E")
    .row("3/4-inch", ["4.50", "5.60", "6.70"], "C")
    .row("1-inch", ["12.00", "15.00", "18.00"], "M")
    .heading("Tin Sprockets")
    .row("1/2-inch", ["0.04", "0.05", "0.06"], "E")
    .build();
  const result = parseNeca([page]);

  it("rebuilds section, sub-section, group, heading and size-only rows", () => {
    expect(result.rows).toHaveLength(4);
    expect(result.rows[0]).toEqual({
      masterFormat: "91 10 20",
      division: 91,
      headingPath: ["Left-Handed Sprockets", "Brass Sprockets"],
      rowLabel: "1/2-inch",
      fullDescription: "91 10 20 › Left-Handed Sprockets › Brass Sprockets › 1/2-inch",
      unitBasis: "E",
      divisor: 1,
      rawNormal: "1.25",
      rawDifficult: "1.50",
      rawVeryDifficult: "1.75",
      perUnitNormal: "1.25",
      perUnitDifficult: "1.5",
      perUnitVeryDifficult: "1.75",
      page: 10,
      notes: "Note: Add 10% for painted sprockets",
      revised: false,
      stableKey: "91 10 20|left-handed sprockets|brass sprockets|1/2-inch",
    });
    // The same size under another heading is another row with another key.
    expect(result.rows[3].headingPath).toEqual(["Left-Handed Sprockets", "Tin Sprockets"]);
    expect(result.rows[3].stableKey).toBe("91 10 20|left-handed sprockets|tin sprockets|1/2-inch");
    expect(result.rows[3].notes).toBeNull();
    expect(result.report.repeatedKeys).toEqual([]);
  });

  it("divides per hundred and per thousand exactly, keeping the printed value as printed", () => {
    const [, perHundred, perThousand] = result.rows;
    expect(perHundred).toMatchObject({ unitBasis: "C", divisor: 100, rawNormal: "4.50", perUnitNormal: "0.045", perUnitDifficult: "0.056", perUnitVeryDifficult: "0.067" });
    expect(perThousand).toMatchObject({ unitBasis: "M", divisor: 1000, rawNormal: "12.00", perUnitNormal: "0.012", perUnitDifficult: "0.015", perUnitVeryDifficult: "0.018" });
  });

  it("lists sections with their parent and headings with their path", () => {
    expect(result.sections.map((section) => [section.masterFormat, section.title, section.parentMasterFormat, section.rowCount])).toEqual([
      ["91 10 00", "Sprocket Work", null, 0],
      ["91 10 20", "Sprockets and Cogs", "91 10 00", 4],
    ]);
    expect(result.headings.map((heading) => [heading.kind, heading.depth, heading.path.join(" > ")])).toEqual([
      ["group", 1, "Left-Handed Sprockets"],
      ["heading", 2, "Left-Handed Sprockets > Brass Sprockets"],
      ["heading", 2, "Left-Handed Sprockets > Tin Sprockets"],
    ]);
    expect(result.headings[1].notes).toEqual(["Note: Add 10% for painted sprockets"]);
  });

  it("scores a clean page 1 and reports the counts", () => {
    expect(result.pages).toEqual([{ page: 10, isTablePage: true, confidence: 1, rowCount: 4, issues: [] }]);
    expect(result.report.totalRows).toBe(4);
    expect(result.report.rowsPerSection).toEqual({ "91 10 20": 4 });
    expect(result.report.rowsPerDivision).toEqual({ "91": 4 });
    expect(result.report.unitBasisCounts).toEqual({ E: 2, C: 1, M: 1 });
    expect(result.report.lowConfidencePages).toEqual([]);
  });

  it("gives the same rows whatever order the page's text arrives in, and the same keys on every run", () => {
    expect(parseNeca(shuffled([page])).rows).toEqual(result.rows);
    expect(parseNeca([page]).rows.map((row) => row.stableKey)).toEqual(result.rows.map((row) => row.stableKey));
  });
});

describe("NECA parser - titles that wrap", () => {
  it("joins a two-line section title and a two-line heading", () => {
    const page = new SyntheticPage(11)
      .section("91 20 00: Flange Fitting, Flange Dressing and")
      .gap(-10)
      .section("Flange Polishing")
      .heading("Flange Adapters for Imaginary Pipework - Bolted and")
      .heading("Gasketed", { continuation: true })
      .row("Small", ["1.00", "1.20", "1.40"], "E")
      .build();
    const result = parseNeca([page]);
    expect(result.sections.map((section) => section.title)).toEqual(["Flange Fitting, Flange Dressing and Flange Polishing"]);
    expect(result.rows[0].headingPath).toEqual(["Flange Adapters for Imaginary Pipework - Bolted and Gasketed"]);
    expect(result.headings).toHaveLength(1);
  });

  it("reads a bold-italic title set at the left edge as a table heading, not a group banner", () => {
    const page = new SyntheticPage(12)
      .section("91 20 00: Flange Fitting")
      .heading("Flange Stands")
      .row("Short", ["1.00", "1.20", "1.40"], "E")
      .leftBanner("Spare Parts")
      .row("Foot Pad", ["0.10", "0.12", "0.14"], "E")
      .heading("Flange Trolleys")
      .row("Two-Wheel", ["2.00", "2.40", "2.80"], "E")
      .build();
    const rows = rowsOf([page]);
    expect(rows.map((row) => row.headingPath)).toEqual([["Flange Stands"], ["Spare Parts"], ["Flange Trolleys"]]);
  });
});

describe("NECA parser - a table that crosses pages", () => {
  const first = new SyntheticPage(20)
    .section("91 30 00: Imaginary Flanges")
    .heading("Copper Flanges", { rev: true })
    .note("Note: Use two washers on every")
    .note("second flange")
    .note("- Lifting gear not included")
    .row("2-inch", ["0.50", "0.60", "0.70"], "E")
    .row("3-inch", ["0.60", "0.70", "0.80"], "E")
    .build();
  const intro = new SyntheticPage(21, { tablePage: false }).build();
  const second = new SyntheticPage(22)
    .row("4-inch", ["0.70", "0.80", "0.90"], "E")
    .row("5-inch", ["0.80", "0.90", "1.00"], "E")
    .note("Note: Sizes above 5-inch are priced by the guild")
    .heading("Zinc Flanges")
    .row("2-inch", ["0.55", "0.65", "0.75"], "E")
    .build();
  const result = parseNeca([first, intro, second]);

  it("keeps the heading for the rows that continue on the next table page", () => {
    expect(result.rows.map((row) => [row.page, row.headingPath.join("/"), row.rowLabel])).toEqual([
      [20, "Copper Flanges", "2-inch"],
      [20, "Copper Flanges", "3-inch"],
      [22, "Copper Flanges", "4-inch"],
      [22, "Copper Flanges", "5-inch"],
      [22, "Zinc Flanges", "2-inch"],
    ]);
    expect(result.rows[2].fullDescription).toBe("91 30 00 › Copper Flanges › 4-inch");
    expect(result.rows[2].division).toBe(91);
  });

  it("joins a note that runs on to a second line, and gives every row of the table all of its notes", () => {
    const expected = ["Note: Use two washers on every second flange", "- Lifting gear not included", "Note: Sizes above 5-inch are priced by the guild"].join("\n");
    for (const row of result.rows.slice(0, 4)) expect(row.notes).toBe(expected);
    expect(result.rows[4].notes).toBeNull();
  });

  it("carries a Rev mark on the heading to its rows, on both pages", () => {
    expect(result.rows.map((row) => row.revised)).toEqual([true, true, true, true, false]);
  });

  it("emits nothing for a page that is not a table page, even though it has numbers on it", () => {
    expect(result.pages[1]).toEqual({ page: 21, isTablePage: false, confidence: null, rowCount: 0, issues: [] });
    expect(result.report.tablePages).toBe(2);
    expect(result.sections[0]).toMatchObject({ pageStart: 20, pageEnd: 22, rowCount: 5 });
  });
});

describe("NECA parser - wrapped descriptions", () => {
  it("joins two text lines that share a grid row with the numbers centred between them", () => {
    const page = new SyntheticPage(30)
      .section("91 40 00: Imaginary Brackets")
      .heading("Wall Brackets")
      .row("Plain Bracket", ["1.00", "1.25", "1.50"], "E")
      .wrappedRow("Reinforced Bracket with a Backing Plate for Thick Imaginary", "Walls", ["2.00", "2.50", "3.00"], "E")
      .wrappedRow("Reinforced Bracket with a Backing Plate for Thin Imaginary", "Walls", ["2.10", "2.60", "3.10"], "E")
      .row("Corner Bracket", ["1.10", "1.35", "1.60"], "E")
      .build();
    const result = parseNeca([page]);
    expect(labels(result.rows)).toEqual([
      "Plain Bracket",
      "Reinforced Bracket with a Backing Plate for Thick Imaginary Walls",
      "Reinforced Bracket with a Backing Plate for Thin Imaginary Walls",
      "Corner Bracket",
    ]);
    expect(result.rows[1]).toMatchObject({ rawNormal: "2.00", rawDifficult: "2.50", rawVeryDifficult: "3.00", unitBasis: "E" });
    expect(result.report.rowsWithNullColumn).toEqual([]);
    expect(result.pages[0].confidence).toBeLessThan(1);
  });

  it("reads text the PDF draws on top of the line above as the first line of the cell below", () => {
    const page = new SyntheticPage(31)
      .section("91 40 00: Imaginary Brackets")
      .heading("Bracket Kits")
      .row("Fit the Base Rail", ["1.50", "1.80", "2.20"], "E")
      .overprint("Fit One Imaginary Bracket Kit Including Unpacking and")
      .row("Levelling", ["5.40", "6.70", "8.10"], "E")
      .build();
    const result = parseNeca([page]);
    expect(labels(result.rows)).toEqual(["Fit the Base Rail", "Fit One Imaginary Bracket Kit Including Unpacking and Levelling"]);
    expect(result.rows[1].rawNormal).toBe("5.40");
    expect(result.report.lowConfidencePages.map((low) => low.page)).toEqual([31]);
  });
});

describe("NECA parser - lines with no values", () => {
  const page = new SyntheticPage(40)
    .section("91 50 00: Imaginary Elbows")
    .heading("Painted Elbows")
    .note("Note: For colours see the guild catalogue:")
    .plain("- www.example.invalid")
    .row("1-inch", ["1.00", "1.20", "1.40"], "E")
    .plain("Long Radius")
    .row("1-inch", ["1.10", "1.30", "1.50"], "E")
    .row("*over 9-inch, add per inch", ["0.10", "0.12", "0.14"], "E")
    .plain("*not including elbow dressing")
    .heading("Bare Elbows")
    .row("5-inch", ["2.00", "2.40", "2.80"], "C")
    .plain("6-inch")
    .gap(16)
    .plain("Model 77B Elbow Clamp")
    .row("Model 78 Elbow Clamp", ["0.30", "0.36", "0.42"], "E")
    .build();
  const result = parseNeca([page]);

  it("reads a caption between rows as a sub-heading, so the same size under it is not a duplicate", () => {
    expect(result.rows.slice(0, 3).map((row) => row.fullDescription)).toEqual([
      "91 50 00 › Painted Elbows › 1-inch",
      "91 50 00 › Painted Elbows › Long Radius › 1-inch",
      "91 50 00 › Painted Elbows › Long Radius › *over 9-inch, add per inch",
    ]);
    expect(result.report.repeatedKeys).toEqual([]);
    expect(result.headings.map((heading) => heading.kind)).toEqual(["heading", "subheading", "heading"]);
  });

  it("keeps footnotes and note bullets as notes, never as rows", () => {
    expect(labels(result.rows)).not.toContain("*not including elbow dressing");
    expect(labels(result.rows)).not.toContain("- www.example.invalid");
    expect(result.rows[0].notes).toBe(["Note: For colours see the guild catalogue:", "- www.example.invalid", "*not including elbow dressing"].join("\n"));
  });

  it("keeps a printed row with no values as a row whose hours are null - never zero", () => {
    const blankRows = result.rows.filter((row) => row.rowLabel === "6-inch" || row.rowLabel === "Model 77B Elbow Clamp");
    expect(blankRows).toHaveLength(2);
    for (const row of blankRows) {
      expect(row).toMatchObject({
        unitBasis: null,
        divisor: null,
        rawNormal: null,
        rawDifficult: null,
        rawVeryDifficult: null,
        perUnitNormal: null,
        perUnitDifficult: null,
        perUnitVeryDifficult: null,
      });
    }
    // A line set off by blank space above is a row of its own, not a caption for the row under it.
    expect(result.rows[result.rows.length - 1].headingPath).toEqual(["Bare Elbows"]);
    expect(result.report.rowsWithNullColumn.map((entry) => entry.stableKey)).toEqual([
      "91 50 00|bare elbows|6-inch",
      "91 50 00|bare elbows|model 77b elbow clamp",
    ]);
  });

  it("lists every such line for review and marks the page low-confidence", () => {
    expect(result.report.reviewLines).toEqual([
      { page: 40, readAs: "note bullet", text: "- www.example.invalid" },
      { page: 40, readAs: "sub-heading", text: "Long Radius" },
      { page: 40, readAs: "footnote", text: "*not including elbow dressing" },
      { page: 40, readAs: "row with no values", text: "6-inch" },
      { page: 40, readAs: "row with no values", text: "Model 77B Elbow Clamp" },
    ]);
    expect(result.report.lowConfidencePages.map((low) => low.page)).toEqual([40]);
  });
});

describe("NECA parser - cells", () => {
  const page = new SyntheticPage(50)
    .section("91 60 00: Imaginary Gaskets")
    .heading("Felt Gaskets")
    .row("Thin", ["2.00", null, "3.00"], "E")
    .row("Thick", [null, null, null], "E")
    .row("Backwards", ["3.00", "2.00", "4.00"], "E", { rev: true })
    .row("Deduct for Reuse", ["-0.15", "-0.19", "-0.23"], "E")
    .splitRow("Split", [["0.1", "5"], ["0", ".", "20"], ["0.24"]], "E")
    .row("By the Foot", ["0.25", "0.28", "0.35"], "LF")
    .row("By the Furlong", ["0.25", "0.28", "0.35"], "ZZ")
    .row("Ask the Guild", [null, null, null], null, { valueText: "Use hours agreed with the guild" })
    .row("Has a Fourth Number", ["1.00", "1.10", "1.20"], "E", { company: "9.99" })
    .row("Standalone Bold Gasket", ["0.55", "0.69", "0.83"], "E", { bold: true })
    .at(24)
    .row("Just Above the Footer", ["0.70", "0.80", "0.90"], "M")
    .build();
  const result = parseNeca([page]);
  const row = (label: string): NecaLaborRow => {
    const found = result.rows.find((candidate) => candidate.rowLabel === label);
    if (!found) throw new Error(`no row ${label}`);
    return found;
  };

  it("leaves a blank cell null in the column it is blank in", () => {
    expect(row("Thin")).toMatchObject({ rawNormal: "2.00", rawDifficult: null, rawVeryDifficult: "3.00", perUnitNormal: "2", perUnitDifficult: null, perUnitVeryDifficult: "3" });
    expect(row("Thick")).toMatchObject({ unitBasis: "E", divisor: 1, rawNormal: null, rawDifficult: null, rawVeryDifficult: null, perUnitNormal: null });
    expect(result.report.rowsWithNullColumn.map((entry) => entry.stableKey)).toEqual([
      "91 60 00|felt gaskets|thin",
      "91 60 00|felt gaskets|thick",
      "91 60 00|felt gaskets|ask the guild",
    ]);
  });

  it("reports rows whose three hours do not rise, and only rows that have all three", () => {
    expect(result.report.nonAscendingRows.map((entry) => entry.stableKey)).toEqual([
      "91 60 00|felt gaskets|backwards",
      "91 60 00|felt gaskets|deduct for reuse",
    ]);
    expect(row("Deduct for Reuse")).toMatchObject({ rawNormal: "-0.15", perUnitNormal: "-0.15" });
  });

  it("joins a number the PDF stores in pieces", () => {
    expect(row("Split")).toMatchObject({ rawNormal: "0.15", rawDifficult: "0.20", rawVeryDifficult: "0.24" });
  });

  it("keeps the unit as printed: per-one measures divide by 1, an unknown unit has no divisor and is reported", () => {
    expect(row("By the Foot")).toMatchObject({ unitBasis: "LF", divisor: 1, perUnitNormal: "0.25" });
    expect(row("By the Furlong")).toMatchObject({ unitBasis: "ZZ", divisor: null, rawNormal: "0.25", perUnitNormal: null });
    expect(result.report.rowsWithoutKnownUnit).toEqual([
      { page: 50, stableKey: "91 60 00|felt gaskets|by the furlong", unitBasis: "ZZ" },
      { page: 50, stableKey: "91 60 00|felt gaskets|ask the guild", unitBasis: null },
    ]);
  });

  it("keeps text printed in place of the hours as a note on that row, with null hours", () => {
    expect(row("Ask the Guild")).toMatchObject({ rawNormal: null, rawDifficult: null, rawVeryDifficult: null, unitBasis: null, notes: "Use hours agreed with the guild" });
  });

  it("never takes a number in the fourth column for one of the three hours", () => {
    expect(row("Has a Fourth Number")).toMatchObject({ rawNormal: "1.00", rawDifficult: "1.10", rawVeryDifficult: "1.20", notes: "Company Experience column: 9.99" });
  });

  it("carries a Rev mark on a row", () => {
    expect(row("Backwards").revised).toBe(true);
    expect(row("Thin").revised).toBe(false);
  });

  it("reads a bold line that carries hours as a one-row table of its own", () => {
    expect(row("Standalone Bold Gasket")).toMatchObject({ headingPath: [], fullDescription: "91 60 00 › Standalone Bold Gasket", rawNormal: "0.55", notes: null });
  });

  it("reads a row printed just above the footer, and ignores the footer and the thumb tab", () => {
    expect(row("Just Above the Footer")).toMatchObject({ unitBasis: "M", perUnitNormal: "0.0007" });
    expect(labels(result.rows).some((label) => label.includes("Guild 50") || label === "40")).toBe(false);
    expect(result.rows).toHaveLength(11);
  });
});

describe("NECA parser - keys printed more than once", () => {
  const first = new SyntheticPage(60)
    .section("91 70 00: Imaginary Clamps")
    .heading("Clamp Work")
    .row("1-inch", ["1.00", "1.20", "1.40"], "E")
    .row("2-inch", ["1.10", "1.30", "1.50"], "E")
    .row("1-inch", ["2.00", "2.40", "2.80"], "E")
    .build();
  const second = new SyntheticPage(61).heading("Clamp Work").row("1-inch", ["3.00", "3.60", "4.20"], "E").build();
  const result = parseNeca([first, second]);

  it("numbers the repeats in reading order: the first row keeps the key, the rest get an occurrence number", () => {
    expect(result.rows).toHaveLength(4);
    expect(result.rows.map((row) => [row.page, row.rawNormal, row.stableKey])).toEqual([
      [60, "1.00", "91 70 00|clamp work|1-inch"],
      [60, "1.10", "91 70 00|clamp work|2-inch"],
      [60, "2.00", "91 70 00|clamp work|1-inch|REPEAT-2"],
      [61, "3.00", "91 70 00|clamp work|1-inch|REPEAT-3"],
    ]);
    expect(result.report.duplicateFinalKeys).toEqual([]);
    // Only the key is numbered; what the row says is untouched.
    expect(result.rows[3]).toMatchObject({ rowLabel: "1-inch", fullDescription: "91 70 00 › Clamp Work › 1-inch" });
  });

  it("still lists every repeat, with the original key and every row's page, and marks the pages low-confidence", () => {
    expect(result.report.repeatedKeys).toEqual([
      {
        originalKey: "91 70 00|clamp work|1-inch",
        rows: [
          { page: 60, stableKey: "91 70 00|clamp work|1-inch" },
          { page: 60, stableKey: "91 70 00|clamp work|1-inch|REPEAT-2" },
          { page: 61, stableKey: "91 70 00|clamp work|1-inch|REPEAT-3" },
        ],
        label: "possible missed sub-heading",
      },
    ]);
    expect(result.report.lowConfidencePages.map((low) => low.page)).toEqual([60, 61]);
  });

  it("gives the same numbered keys on every run and whatever order the text arrives in", () => {
    expect(parseNeca(shuffled([first, second])).rows.map((row) => row.stableKey)).toEqual(result.rows.map((row) => row.stableKey));
  });

  it("uses a suffix no real key can contain: real keys are lower-cased", () => {
    expect(NECA_REPEAT_SUFFIX).toBe("|REPEAT-");
    expect(necaStableKey("91 70 00", ["Clamp Work"], "1-inch|REPEAT-2")).toBe("91 70 00|clamp work|1-inch|repeat-2");
  });

  it("normalizes case, spacing, quotes and dashes in the key, and nothing else", () => {
    expect(necaStableKey("91 70 00", ["Clamp  Work", "“C” Clamps"], " 3/4″ – Long ")).toBe('91 70 00|clamp work|"c" clamps|3/4" - long');
    expect(necaStableKey("91 70 00", ["Clamp Work"], "1-inch")).not.toBe(necaStableKey("91 70 00", ["Clamp Work"], "1 inch"));
  });
});

describe("NECA hours - decimal round trip", () => {
  it("divides the printed value by the unit divisor with no float drift", () => {
    expect(necaPerUnit("1.25", 100)).toBe("0.0125");
    expect(necaPerUnit("10.00", 1000)).toBe("0.01");
    expect(necaPerUnit("0.07", 100)).toBe("0.0007");
    expect(necaPerUnit("216.00", 1000)).toBe("0.216");
    expect(necaPerUnit("2.00", 1)).toBe("2");
    expect(necaPerUnit("-0.15", 1)).toBe("-0.15");
    expect(necaPerUnit(".5", 100)).toBe("0.005");
  });

  it("never turns a blank into zero", () => {
    expect(necaPerUnit(null, 100)).toBeNull();
    expect(necaPerUnit("1.25", null)).toBeNull();
    expect(necaPerUnit("n/a", 100)).toBeNull();
  });

  it("round-trips every two-decimal value from 0.01 to 99.99 through all three divisors exactly", () => {
    for (const divisor of [1, 100, 1000]) {
      for (let cents = 1; cents <= 9999; cents++) {
        const raw = `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
        const perUnit = necaPerUnit(raw, divisor);
        if (perUnit === null) throw new Error(`no per-unit value for ${raw}`);
        // Back up: per-unit x divisor is the printed value again, compared as decimals, never as floats.
        expect(new Decimal(perUnit).times(divisor).equals(new Decimal(raw))).toBe(true);
        expect(perUnit).not.toMatch(/e/i);
        // And the digits are the printed digits moved, nothing more: 0.1 + 0.2 style drift would show here.
        expect(perUnit.replace(/[.-]/g, "").replace(/^0+/, "").replace(/0+$/, "")).toBe(String(cents).replace(/0+$/, ""));
      }
    }
  });
});

describe("NECA independent row count", () => {
  it("counts rows by a different method and agrees with the parser where every cell is printed whole", () => {
    const pages = [
      new SyntheticPage(70)
        .section("91 80 00: Imaginary Washers")
        .heading("Flat Washers")
        .row("Small", ["1.00", "1.20", "1.40"], "E")
        .row("Medium", ["1.10", "1.30", "1.50"], "C")
        .row("Large", ["1.20", "1.40", "1.60"], "LF", { rev: true })
        .build(),
      new SyntheticPage(71, { tablePage: false }).build(),
      new SyntheticPage(72).heading("Spring Washers").row("Small", ["2.00", "2.40", "2.80"], "M").row("No Hours", [null, null, null], "E").build(),
    ];
    const independent = countLaborRowsIndependently(pages);
    expect(independent).toEqual({ total: 4, perPage: { 70: 3, 72: 1 } });
    // The parser also keeps the row with blank hours; the independent count, by design, does not see it.
    expect(parseNeca(pages).report.totalRows).toBe(5);
  });
});
