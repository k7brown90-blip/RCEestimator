/**
 * NECA Manual of Labor Units parser (commercial blueprint 4.2 / 4.3 step 1). A PURE function over positioned text: it takes
 * the text items of every page (see extract.ts for how pdf.js produces them) and rebuilds
 *
 *   division -> MasterFormat section -> headings -> labor rows
 *
 * from font weight, font size and position. It never reads a file and never touches the database.
 *
 * How the manual is laid out (measured on the 2019-2020 edition; every rule below is stated in terms of these roles, never
 * in terms of a page number):
 *   - A table page carries a column header line: Description | Rev | Normal | Difficult | Very Difficult | Company
 *     Experience | Unit. A page without it (front matter, division introductions, advertisements, index) emits nothing.
 *   - Above the column header, in bold, the division the page belongs to ("Section N: Division NN-Title").
 *   - Bold italic, larger: a MasterFormat section title ("NN NN NN: Title"). Bold italic, smaller, with a code: a
 *     sub-section. Bold italic, smaller, without a code: a group heading inside the section.
 *   - Bold upright: a table heading. Italic: a note. Regular: a labor row.
 *   - Number cells are right-aligned under their column header; the unit basis sits under "Unit".
 *   - Every printed table row is one grid row. A description that wraps is printed as two lines in one grid row with the
 *     numbers centred between them, so the numbers sit on a line of their own a few points from each text line.
 *
 * A regular-weight line with no value cells is the one genuinely ambiguous thing in the manual. The rules, in order:
 *   1. It is tight against a numbers-only line (closer than a row pitch): it is that row's wrapped description.
 *   2. It starts with "*": a footnote, kept as a note.
 *   3. It starts with "-" and the line above it is a note: one more bullet of that note.
 *   4. It is tight against the line above AND tight against a labor row below: a sub-heading (caption) for the rows under it.
 *   5. Anything else: a printed row with no values. All three hours stay null - never zero.
 * Every such line is listed in the report (`reviewLines`) and lowers its page's confidence, so a person sees each one.
 */
import Decimal from "decimal.js";

// ---------------------------------------------------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------------------------------------------------

export interface NecaTextItem {
  str: string;
  /** Left edge, PDF points from the page's left. */
  x: number;
  /** Baseline, PDF points from the page's BOTTOM (so a larger y is higher on the page). */
  y: number;
  width: number;
  fontSize: number;
  fontName: string;
  bold: boolean;
  italic: boolean;
}

export interface NecaPageText {
  /** 1-based page number in the PDF. */
  page: number;
  width: number;
  height: number;
  items: NecaTextItem[];
}

// ---------------------------------------------------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------------------------------------------------

/** Unit bases the manual defines: E each, C per hundred, M per thousand, and the per-one measures LF, SF, CY, FT. */
export const NECA_UNIT_DIVISORS: Readonly<Record<string, number>> = Object.freeze({
  E: 1,
  C: 100,
  M: 1000,
  LF: 1,
  SF: 1,
  CY: 1,
  FT: 1,
});

export interface NecaLaborRow {
  /** The innermost MasterFormat code the row sits under, e.g. "26 05 33". */
  masterFormat: string;
  division: number | null;
  /** Group heading, table heading, sub-heading - whichever of them the row sits under, outermost first. */
  headingPath: string[];
  rowLabel: string;
  /** masterFormat › heading path › row label. */
  fullDescription: string;
  /** As printed. null when the row prints no unit. */
  unitBasis: string | null;
  /** 1, 100 or 1000. null when the unit is missing or is one the manual does not define. */
  divisor: number | null;
  /** As printed (decimal strings). A blank cell is null - never zero. */
  rawNormal: string | null;
  rawDifficult: string | null;
  rawVeryDifficult: string | null;
  /** raw ÷ divisor, exact decimal strings. */
  perUnitNormal: string | null;
  perUnitDifficult: string | null;
  perUnitVeryDifficult: string | null;
  page: number;
  /** Notes printed with the row's table (and any text printed in place of its hours), one per line. */
  notes: string | null;
  /** The "Rev" column carries a mark on the row or on its heading. */
  revised: boolean;
  stableKey: string;
}

export interface NecaSection {
  masterFormat: string;
  title: string;
  division: number | null;
  /** The broader section this one is printed under ("26 05 00" for "26 05 33"); null for a top-level section. */
  parentMasterFormat: string | null;
  pageStart: number;
  pageEnd: number;
  notes: string[];
  rowCount: number;
}

export interface NecaHeading {
  masterFormat: string;
  /** Full path of the heading inside its section, outermost first; the last entry is this heading's own title. */
  path: string[];
  title: string;
  depth: number;
  sortOrder: number;
  page: number;
  kind: "group" | "heading" | "subheading";
  notes: string[];
}

export interface NecaPageReport {
  page: number;
  isTablePage: boolean;
  /** 0..1; null for a page that is not a table page. */
  confidence: number | null;
  rowCount: number;
  issues: string[];
}

export interface NecaReviewLine {
  page: number;
  /** How the parser read a regular-weight line that carries no values. */
  readAs: "wrapped description" | "footnote" | "note bullet" | "sub-heading" | "row with no values";
  text: string;
}

/**
 * A key the manual prints more than once (ruling G12, 2026-12-01: "Number the repeats"). The first row, in reading order,
 * keeps the key; the 2nd, 3rd... get NECA_REPEAT_SUFFIX and their occurrence number appended. Every repeat is listed here so
 * the review screen can require each one to be confirmed or renamed before the edition is approved.
 */
export interface NecaRepeatedKey {
  /** The key all of these rows produced before numbering. */
  originalKey: string;
  /** One entry per row, in reading order; rows[0] kept the original key. */
  rows: { page: number; stableKey: string }[];
  label: "possible missed sub-heading";
}

/**
 * What a repeat's key ends with, before its occurrence number: "...|1-inch|REPEAT-2". A normalized key is lower-cased, so
 * the upper-case word cannot be part of a real one, and a numbered key can never equal another row's own key.
 */
export const NECA_REPEAT_SUFFIX = "|REPEAT-";

export interface NecaParseReport {
  totalRows: number;
  tablePages: number;
  rowsPerSection: Record<string, number>;
  rowsPerDivision: Record<string, number>;
  unitBasisCounts: Record<string, number>;
  /** Rows with at least one of the three hours blank. */
  rowsWithNullColumn: { page: number; stableKey: string }[];
  /** Rows with all three hours where Normal <= Difficult <= Very Difficult does not hold. */
  nonAscendingRows: { page: number; stableKey: string }[];
  /** Rows whose unit is missing or not one the manual defines. */
  rowsWithoutKnownUnit: { page: number; stableKey: string; unitBasis: string | null }[];
  lowConfidencePages: { page: number; confidence: number; issues: string[] }[];
  /** Keys printed more than once; their 2nd, 3rd... rows carry a numbered key. Each needs a person's confirmation. */
  repeatedKeys: NecaRepeatedKey[];
  /** Keys still shared by two rows AFTER numbering. Always empty; the edition cannot be stored otherwise. */
  duplicateFinalKeys: string[];
  reviewLines: NecaReviewLine[];
}

export interface NecaParseResult {
  sections: NecaSection[];
  headings: NecaHeading[];
  rows: NecaLaborRow[];
  pages: NecaPageReport[];
  report: NecaParseReport;
}

export interface NecaParseOptions {
  /** A page scoring below this is listed as low-confidence. Default 0.9. */
  lowConfidenceBelow?: number;
}

// ---------------------------------------------------------------------------------------------------------------------
// Decimal helpers (hours are exact decimals, never floats)
// ---------------------------------------------------------------------------------------------------------------------

const ExactDecimal = Decimal.clone({ precision: 60, toExpNeg: -40, toExpPos: 40 });
const DECIMAL_TEXT = /^-?(?:\d+\.?\d*|\.\d+)$/;

/** True when `text` is a plain decimal as the manual prints one ("1.25", "10.00", "-0.15", ".5"). */
export function isNecaDecimal(text: string): boolean {
  return DECIMAL_TEXT.test(text);
}

/** raw ÷ divisor as an exact decimal string ("1.25" per C -> "0.0125"). null in, null out - a blank never becomes zero. */
export function necaPerUnit(raw: string | null, divisor: number | null): string | null {
  if (raw === null || divisor === null) return null;
  if (!isNecaDecimal(raw)) return null;
  return new ExactDecimal(raw).div(divisor).toFixed();
}

function normalizeKeyPart(text: string): string {
  // Quotes and dashes first: NFKC would turn a double prime into two primes.
  return text
    .replace(/[‘’′]/g, "'")
    .replace(/[“”″]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** masterFormat + heading path + row label, normalized. The same row gives the same key on every run and every re-import. */
export function necaStableKey(masterFormat: string, headingPath: readonly string[], rowLabel: string): string {
  return [masterFormat, ...headingPath, rowLabel].map(normalizeKeyPart).join("|");
}

export function necaFullDescription(masterFormat: string, headingPath: readonly string[], rowLabel: string): string {
  return [masterFormat, ...headingPath, rowLabel].filter((part) => part !== "").join(" › ");
}

// ---------------------------------------------------------------------------------------------------------------------
// Page -> lines
// ---------------------------------------------------------------------------------------------------------------------

type LineStyle = "boldItalic" | "bold" | "italic" | "regular";
type LineKind =
  | "section"
  | "sectionCont"
  | "group"
  | "groupCont"
  | "heading"
  | "headingCont"
  | "row"
  | "boldRow"
  | "note"
  | "plain"
  | "subheading"
  | "absorbed";

interface Columns {
  headerY: number;
  /** Items left of this are description text. */
  valueLeft: number;
  /** Centre of the description column (the "Description" header is centred over it); null when that header is missing. */
  descCentre: number | null;
  /** Right edge of the Rev band. */
  revRight: number;
  normalRight: number;
  difficultRight: number;
  veryRight: number;
  companyRight: number;
  unitRight: number;
}

interface Line {
  page: number;
  y: number;
  style: LineStyle;
  fontSize: number;
  /** Left and right edge of the description text. */
  left: number;
  right: number;
  desc: string;
  normal: string | null;
  difficult: string | null;
  very: string | null;
  company: string | null;
  unit: string | null;
  rev: boolean;
  /** Text printed across the value columns that is not a number, a unit or a Rev mark. */
  valueText: string | null;
  hasValues: boolean;
  kind: LineKind;
  /** Distance to the line above / below on the same page; null at the top / bottom of the table. */
  gapAbove: number | null;
  gapBelow: number | null;
  sectionLevel?: 1 | 2;
  readAs?: NecaReviewLine["readAs"];
  /** Issues this line raises against its page: [weight, text]. */
  issues: [number, string][];
}

/** Items closer than this in y are one printed line. Row pitch is about 7.6pt; a wrapped cell's lines sit about 4pt apart. */
const SAME_LINE_TOLERANCE = 2.5;
/** Two lines no farther apart than this are "tight" - consecutive grid rows with no spacer row between them. */
const TIGHT_GAP = 12;
/** A text line this close to a numbers-only line shares its grid row (a wrapped description, numbers centred). */
const WRAP_GAP = 6;
/** The page footer is the line that carries the copyright sign (the page number sits beside it); table rows can sit just above it. */
const FOOTER_TEXT = /©/;
/** Used only when a page has no footer line: nothing is printed this close to the bottom edge but the footer. */
const FOOTER_FALLBACK_Y = 20;
const SECTION_CODE = /^(\d{2} \d{2} \d{2})\s*:\s*(.*)$/;
const DIVISION_TITLE = /Division\s+(\d{1,2})\s*[—–-]\s*(.+)$/;
const UNIT_TEXT = /^[A-Za-z]{1,3}$/;

function cleanText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function styleOf(item: NecaTextItem): LineStyle {
  if (item.bold && item.italic) return "boldItalic";
  if (item.bold) return "bold";
  if (item.italic) return "italic";
  return "regular";
}

/** Join items left to right. Fragments that touch are concatenated (a number split into pieces); others get one space. */
function joinItems(items: NecaTextItem[], glue: "space" | "touching"): string {
  const sorted = [...items].sort((a, b) => a.x - b.x);
  let out = "";
  let prevRight: number | null = null;
  for (const item of sorted) {
    const text = item.str;
    if (text.trim() === "") continue;
    if (prevRight !== null && glue === "space" && item.x - prevRight > 0.6 && !out.endsWith(" ")) out += " ";
    out += text;
    prevRight = item.x + item.width;
  }
  return glue === "space" ? cleanText(out) : out.replace(/\s+/g, "");
}

function findColumns(page: NecaPageText): Columns | null {
  const named = (name: string) => page.items.filter((item) => item.str.trim() === name);
  const units = named("Unit").filter((item) => item.x > page.width / 2);
  for (const unit of units) {
    const onLine = (item: NecaTextItem) => Math.abs(item.y - unit.y) <= SAME_LINE_TOLERANCE;
    const normal = named("Normal").find(onLine);
    const rev = named("Rev").find(onLine);
    const difficult = named("Difficult").filter(onLine).sort((a, b) => a.x - b.x);
    const experience = named("Experience").find(onLine);
    const description = named("Description").find(onLine);
    if (!normal || difficult.length < 2) continue;
    const right = (item: NecaTextItem) => item.x + item.width;
    const normalRight = right(normal);
    const difficultRight = right(difficult[0]);
    const veryRight = right(difficult[1]);
    const companyRight = experience ? right(experience) : (veryRight + unit.x) / 2;
    const valueLeft = rev ? rev.x - 3 : normal.x - 20;
    return {
      headerY: unit.y,
      valueLeft,
      descCentre: description ? description.x + description.width / 2 : null,
      revRight: normal.x - 2,
      // A number belongs to the column whose header's right edge its own right edge is nearest to.
      normalRight: (normalRight + difficultRight) / 2,
      difficultRight: (difficultRight + veryRight) / 2,
      veryRight: (veryRight + companyRight) / 2,
      companyRight: companyRight + 2,
      unitRight: right(unit),
    };
  }
  return null;
}

function findDivision(page: NecaPageText, columns: Columns): { division: number; title: string } | null {
  const above = page.items.filter((item) => item.y > columns.headerY + SAME_LINE_TOLERANCE && item.bold && item.str.trim() !== "");
  const byLine = new Map<number, NecaTextItem[]>();
  for (const item of above) {
    const key = [...byLine.keys()].find((y) => Math.abs(y - item.y) <= SAME_LINE_TOLERANCE) ?? item.y;
    byLine.set(key, [...(byLine.get(key) ?? []), item]);
  }
  for (const items of byLine.values()) {
    const match = DIVISION_TITLE.exec(joinItems(items, "space"));
    if (match) return { division: Number(match[1]), title: cleanText(match[2]) };
  }
  return null;
}

function buildLines(page: NecaPageText, columns: Columns, carryIssues: [number, string][]): Line[] {
  // The table's own text: below the column header, above the footer, and inside the table's width (the thumb tab with the
  // section number sits in the outer margin and is not table text).
  const footerItems = page.items.filter((item) => item.y < page.height * 0.2 && FOOTER_TEXT.test(item.str));
  const footerY = footerItems.length ? Math.max(...footerItems.map((item) => item.y)) + SAME_LINE_TOLERANCE : FOOTER_FALLBACK_Y;
  const body = page.items.filter(
    (item) =>
      item.str.trim() !== "" &&
      item.y < columns.headerY - SAME_LINE_TOLERANCE &&
      item.y > footerY &&
      item.x >= 60 &&
      item.x <= columns.unitRight + 15,
  );
  const groups: { y: number; items: NecaTextItem[] }[] = [];
  for (const item of [...body].sort((a, b) => b.y - a.y)) {
    const group = groups.find((candidate) => Math.abs(candidate.y - item.y) <= SAME_LINE_TOLERANCE);
    if (group) group.items.push(item);
    else groups.push({ y: item.y, items: [item] });
  }
  groups.sort((a, b) => b.y - a.y);

  const lines: Line[] = [];
  /** Description text that the PDF prints on top of the line above it; it is the first line of the NEXT line's cell. */
  let overprint: { text: string; italic: boolean } | null = null;
  for (const group of groups) {
    const issues: [number, string][] = [];
    let descItems = group.items.filter((item) => item.x < columns.valueLeft);
    const valueItems = group.items.filter((item) => item.x >= columns.valueLeft);

    // Two description items that overlap: the lower one is the clipped first line of the cell below.
    let nextOverprint: { text: string; italic: boolean } | null = null;
    const overlapping = descItems.filter((item) =>
      descItems.some((other) => other !== item && other.x < item.x + item.width - 2 && item.x < other.x + other.width - 2),
    );
    if (overlapping.length >= 2) {
      const sorted = [...overlapping].sort((a, b) => b.y - a.y);
      const hidden = sorted.slice(1);
      descItems = descItems.filter((item) => !hidden.includes(item));
      nextOverprint = { text: joinItems(hidden, "space"), italic: hidden[0].italic };
      issues.push([0.25, "text printed on top of other text; read as the first line of the cell below"]);
    }

    let desc = joinItems(descItems, "space");
    const lead = descItems.length ? [...descItems].sort((a, b) => a.x - b.x)[0] : valueItems[0];
    if (overprint) {
      desc = cleanText(`${overprint.text} ${desc}`);
      overprint = null;
    }
    overprint = nextOverprint;

    const cells: Record<"normal" | "difficult" | "very" | "company", NecaTextItem[]> = { normal: [], difficult: [], very: [], company: [] };
    const unitItems: NecaTextItem[] = [];
    const other: NecaTextItem[] = [];
    let rev = false;
    for (const item of valueItems) {
      const text = item.str.trim();
      const right = item.x + item.width;
      if (/^x$/i.test(text) && item.x < columns.revRight) rev = true;
      else if (item.x > columns.companyRight - 4 && UNIT_TEXT.test(text)) unitItems.push(item);
      else if (/^[-\d.]+$/.test(text) && right <= columns.companyRight) {
        if (right <= columns.normalRight) cells.normal.push(item);
        else if (right <= columns.difficultRight) cells.difficult.push(item);
        else if (right <= columns.veryRight) cells.very.push(item);
        else cells.company.push(item);
      } else other.push(item);
    }
    const cell = (name: "normal" | "difficult" | "very" | "company"): string | null => {
      const items = cells[name];
      if (items.length === 0) return null;
      if (items.length > 1) issues.push([0.1, `the ${name} number is split into ${items.length} pieces of text; joined`]);
      const text = joinItems(items, "touching");
      if (!isNecaDecimal(text)) {
        issues.push([0.3, `the ${name} cell is not a number: "${text}"`]);
        other.push(...items);
        return null;
      }
      return text;
    };
    const normal = cell("normal");
    const difficult = cell("difficult");
    const very = cell("very");
    const company = cell("company");
    const unit = unitItems.length ? joinItems(unitItems, "touching").toUpperCase() : null;
    const valueText = other.length ? joinItems(other, "space") : null;
    const hasValues = normal !== null || difficult !== null || very !== null || company !== null || unit !== null || valueText !== null;

    lines.push({
      page: page.page,
      y: group.y,
      style: styleOf(lead),
      fontSize: lead.fontSize,
      left: lead.x,
      right: descItems.length ? Math.max(...descItems.map((item) => item.x + item.width)) : lead.x + lead.width,
      desc,
      normal,
      difficult,
      very,
      company,
      unit,
      rev,
      valueText,
      hasValues,
      kind: "plain",
      gapAbove: null,
      gapBelow: null,
      issues,
    });
  }
  if (overprint) carryIssues.push([0.25, "text printed on top of other text at the foot of the page; dropped"]);
  for (let i = 0; i < lines.length; i++) {
    lines[i].gapAbove = i > 0 ? lines[i - 1].y - lines[i].y : null;
    lines[i].gapBelow = i < lines.length - 1 ? lines[i].y - lines[i + 1].y : null;
  }
  return lines;
}

function classify(lines: Line[], columns: Columns): Line[] {
  // First pass: what the font, the position and the value cells say.
  const leftmost = lines.length ? Math.min(...lines.map((line) => line.left)) : 0;
  const columnCentre = columns.descCentre ?? (leftmost + columns.valueLeft) / 2;
  const descLeft = columns.descCentre !== null ? 2 * columns.descCentre - columns.valueLeft : leftmost;
  let prev: Line | null = null;
  for (const line of lines) {
    const tightAbove = prev !== null && line.gapAbove !== null && line.gapAbove <= TIGHT_GAP + 1;
    // A group banner is centred over the description column. A bold-italic title set at the left edge, where table headings
    // sit, is a table heading printed in the other face.
    const centred = Math.abs((line.left + line.right) / 2 - columnCentre) <= 15;
    const atLeftEdge = line.left <= descLeft + 3;
    if (line.style === "boldItalic" && !SECTION_CODE.test(line.desc) && atLeftEdge && !centred) {
      line.kind = "heading";
    } else if (line.style === "boldItalic") {
      if (SECTION_CODE.test(line.desc)) {
        line.kind = "section";
        line.sectionLevel = line.fontSize > 7.8 ? 1 : 2;
      } else if (prev && tightAbove && (prev.kind === "section" || prev.kind === "sectionCont") && Math.abs(prev.fontSize - line.fontSize) < 0.3) {
        line.kind = "sectionCont";
      } else if (prev && tightAbove && (prev.kind === "group" || prev.kind === "groupCont")) {
        line.kind = "groupCont";
      } else {
        line.kind = "group";
      }
    } else if (line.style === "bold") {
      const carriesHours = line.unit !== null || line.normal !== null || line.difficult !== null || line.very !== null;
      if (carriesHours) {
        // A bold line that carries hours is a one-row table of its own: it ends the table above and sits under no heading.
        line.kind = "boldRow";
        line.issues.push([0.05, "a row printed in bold; read as a one-row table of its own"]);
      } else {
        line.kind = prev && tightAbove && (prev.kind === "heading" || prev.kind === "headingCont") ? "headingCont" : "heading";
      }
    } else if (line.hasValues) {
      line.kind = "row";
      if (line.style === "italic") line.issues.push([0.1, "a row printed in italics"]);
    } else if (line.style === "italic") {
      line.kind = "note";
    } else {
      line.kind = "plain";
    }
    prev = line;
  }

  // A numbers-only line takes the text lines tight against it as its (wrapped) description.
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.kind !== "row" || line.desc !== "") continue;
    const above = i > 0 ? lines[i - 1] : null;
    const below = i < lines.length - 1 ? lines[i + 1] : null;
    const parts: string[] = [];
    if (above && above.kind === "plain" && line.gapAbove !== null && line.gapAbove <= WRAP_GAP) {
      parts.push(above.desc);
      above.kind = "absorbed";
      above.readAs = "wrapped description";
    }
    if (below && below.kind === "plain" && line.gapBelow !== null && line.gapBelow <= WRAP_GAP) {
      parts.push(below.desc);
      below.kind = "absorbed";
      below.readAs = "wrapped description";
    }
    line.desc = cleanText(parts.join(" "));
    if (line.desc === "") line.issues.push([0.4, "a row of numbers with no description"]);
    else line.issues.push([0.1, "a description wrapped over two lines; joined"]);
  }

  // The remaining regular-weight lines with no values (rules 2-5 in the header comment).
  const live = lines.filter((line) => line.kind !== "absorbed");
  for (let i = 0; i < live.length; i++) {
    const line = live[i];
    if (line.kind !== "plain") continue;
    const above = i > 0 ? live[i - 1] : null;
    const below = i < live.length - 1 ? live[i + 1] : null;
    const gapAbove = above ? above.y - line.y : null;
    const gapBelow = below ? line.y - below.y : null;
    const tightAbove = gapAbove === null || gapAbove <= TIGHT_GAP;
    const tightBelow = gapBelow !== null && gapBelow <= TIGHT_GAP;
    if (line.desc.startsWith("*")) {
      line.kind = "note";
      line.readAs = "footnote";
      line.issues.push([0.05, "a footnote printed in the row font"]);
    } else if (/^[-•]/.test(line.desc) && above && above.kind === "note" && tightAbove) {
      line.kind = "note";
      line.readAs = "note bullet";
      line.issues.push([0.05, "a note bullet printed in the row font"]);
    } else if (tightAbove && tightBelow && below && below.kind === "row" && below.desc !== "") {
      line.kind = "subheading";
      line.readAs = "sub-heading";
      line.issues.push([0.15, "a line with no values read as a sub-heading for the rows under it"]);
    } else {
      line.kind = "row";
      line.readAs = "row with no values";
      line.issues.push([0.2, "a line with no values and no unit read as a row with blank hours"]);
    }
  }
  return live;
}

// ---------------------------------------------------------------------------------------------------------------------
// Lines -> hierarchy
// ---------------------------------------------------------------------------------------------------------------------

interface OpenSection {
  out: NecaSection;
}

interface PendingRow {
  row: NecaLaborRow;
  ownNotes: string[];
}

/** Add a note line to a list of notes: a line that opens a note starts a new entry, anything else continues the last one. */
function pushNote(notes: string[], text: string, continuesPrevious: boolean): void {
  if (continuesPrevious && notes.length > 0) notes[notes.length - 1] = cleanText(`${notes[notes.length - 1]} ${text}`);
  else notes.push(text);
}

const NOTE_OPENER = /^(notes?\s*:|[-*•])/i;

export function parseNeca(pages: readonly NecaPageText[], options: NecaParseOptions = {}): NecaParseResult {
  const lowBelow = options.lowConfidenceBelow ?? 0.9;
  const sections: NecaSection[] = [];
  const headings: NecaHeading[] = [];
  const rows: NecaLaborRow[] = [];
  const pageReports: NecaPageReport[] = [];
  const reviewLines: NecaReviewLine[] = [];
  const pageIssues = new Map<number, [number, string][]>();
  const issue = (page: number, weight: number, text: string) => {
    pageIssues.set(page, [...(pageIssues.get(page) ?? []), [weight, text]]);
  };

  let division: number | null = null;
  let top: OpenSection | null = null;
  let sub: OpenSection | null = null;
  let group: NecaHeading | null = null;
  let heading: NecaHeading | null = null;
  let subheading: NecaHeading | null = null;
  let headingRev = false;
  /** Rows of the table being read, and the notes printed with it. They are joined when the table ends. */
  let block: PendingRow[] = [];
  let blockNotes: string[] = [];
  let lastWasNote = false;
  let lastSectionLine: NecaSection | null = null;
  let sortOrder = 0;

  const currentSection = (): OpenSection | null => sub ?? top;
  const currentPath = (): string[] => [group, heading, subheading].filter((h): h is NecaHeading => h !== null).map((h) => h.title);

  const closeBlock = () => {
    for (const pending of block) {
      const all = [...pending.ownNotes, ...blockNotes];
      pending.row.notes = all.length ? all.join("\n") : null;
    }
    // The notes also stay on the heading they were printed under (or, with no heading yet, on the group or section).
    const owner = (heading ?? group)?.notes ?? currentSection()?.out.notes;
    if (owner) owner.push(...blockNotes);
    block = [];
    blockNotes = [];
  };
  const openHeading = (kind: NecaHeading["kind"], title: string, page: number): NecaHeading => {
    const parents = kind === "group" ? [] : kind === "heading" ? [group] : [group, heading];
    const path = [...parents.filter((h): h is NecaHeading => h !== null).map((h) => h.title), title];
    const node: NecaHeading = {
      masterFormat: currentSection()?.out.masterFormat ?? "",
      path,
      title,
      depth: path.length,
      sortOrder: sortOrder++,
      page,
      kind,
      notes: [],
    };
    headings.push(node);
    return node;
  };

  const emitRow = (line: Line): void => {
    const section = currentSection();
    if (!section) {
      issue(line.page, 0.3, "a row printed before any MasterFormat section title");
    }
    if (!heading && !group && line.kind !== "boldRow") issue(line.page, 0.1, "a row printed under no heading");
    const masterFormat = section?.out.masterFormat ?? "";
    const headingPath = currentPath();
    const unitBasis = line.unit;
    const divisor = unitBasis !== null && unitBasis in NECA_UNIT_DIVISORS ? NECA_UNIT_DIVISORS[unitBasis] : null;
    const ownNotes: string[] = [];
    if (line.valueText) ownNotes.push(line.valueText);
    if (line.company !== null) {
      ownNotes.push(`Company Experience column: ${line.company}`);
      issue(line.page, 0.2, "a number printed in the Company Experience column");
    }
    if (!line.readAs) {
      if (line.valueText) issue(line.page, 0.2, "text printed in place of the hours; kept as a note");
      if (unitBasis === null) issue(line.page, 0.15, "a row with no unit");
      else if (divisor === null) issue(line.page, 0.2, `a unit the manual does not define: ${unitBasis}`);
      if (unitBasis !== null && (line.normal === null || line.difficult === null || line.very === null)) {
        issue(line.page, 0.1, "a row with a unit and a blank hours cell");
      }
    }
    const row: NecaLaborRow = {
      masterFormat,
      division,
      headingPath,
      rowLabel: line.desc,
      fullDescription: necaFullDescription(masterFormat, headingPath, line.desc),
      unitBasis,
      divisor,
      rawNormal: line.normal,
      rawDifficult: line.difficult,
      rawVeryDifficult: line.very,
      perUnitNormal: necaPerUnit(line.normal, divisor),
      perUnitDifficult: necaPerUnit(line.difficult, divisor),
      perUnitVeryDifficult: necaPerUnit(line.very, divisor),
      page: line.page,
      notes: null,
      revised: line.rev || headingRev,
      stableKey: necaStableKey(masterFormat, headingPath, line.desc),
    };
    rows.push(row);
    block.push({ row, ownNotes });
    if (section) {
      section.out.rowCount++;
      section.out.pageEnd = line.page;
      if (top && top !== section) top.out.pageEnd = line.page;
    }
  };

  for (const page of pages) {
    const columns = findColumns(page);
    if (!columns) {
      pageReports.push({ page: page.page, isTablePage: false, confidence: null, rowCount: 0, issues: [] });
      continue;
    }
    const carry: [number, string][] = [];
    const div = findDivision(page, columns);
    if (!div) issue(page.page, 0.2, "no division title above the column header");
    else if (div.division !== division) {
      closeBlock();
      division = div.division;
      top = null;
      sub = null;
      group = null;
      heading = null;
      subheading = null;
      lastWasNote = false;
    }

    const lines = classify(buildLines(page, columns, carry), columns);
    for (const [weight, text] of carry) issue(page.page, weight, text);
    let rowsOnPage = 0;

    for (const line of lines) {
      for (const [weight, text] of line.issues) issue(page.page, weight, text);
      if (line.readAs) reviewLines.push({ page: page.page, readAs: line.readAs, text: line.desc });
      const wasNote = lastWasNote;
      lastWasNote = false;

      switch (line.kind) {
        case "section": {
          closeBlock();
          const match = SECTION_CODE.exec(line.desc);
          const code = match ? match[1] : line.desc;
          const out: NecaSection = {
            masterFormat: code,
            title: match ? cleanText(match[2]) : "",
            division,
            parentMasterFormat: null,
            pageStart: page.page,
            pageEnd: page.page,
            notes: [],
            rowCount: 0,
          };
          if (division !== null && Number(code.slice(0, 2)) !== division) {
            issue(page.page, 0.2, `section ${code} is printed under Division ${division}`);
          }
          if (line.sectionLevel === 1 || !top) {
            top = { out };
            sub = null;
          } else {
            out.parentMasterFormat = top.out.masterFormat;
            sub = { out };
          }
          sections.push(out);
          lastSectionLine = out;
          group = null;
          heading = null;
          subheading = null;
          headingRev = false;
          break;
        }
        case "sectionCont": {
          if (lastSectionLine) lastSectionLine.title = cleanText(`${lastSectionLine.title} ${line.desc}`);
          break;
        }
        case "group": {
          closeBlock();
          heading = null;
          subheading = null;
          group = openHeading("group", line.desc, page.page);
          headingRev = false;
          break;
        }
        case "groupCont": {
          if (group) {
            group.title = cleanText(`${group.title} ${line.desc}`);
            group.path[group.path.length - 1] = group.title;
          }
          break;
        }
        case "heading": {
          closeBlock();
          subheading = null;
          heading = openHeading("heading", line.desc, page.page);
          headingRev = line.rev;
          break;
        }
        case "boldRow": {
          closeBlock();
          heading = null;
          subheading = null;
          headingRev = false;
          emitRow(line);
          rowsOnPage++;
          closeBlock();
          break;
        }
        case "headingCont": {
          if (heading) {
            heading.title = cleanText(`${heading.title} ${line.desc}`);
            heading.path[heading.path.length - 1] = heading.title;
            headingRev = headingRev || line.rev;
          }
          break;
        }
        case "subheading": {
          subheading = openHeading("subheading", line.desc, page.page);
          break;
        }
        case "note": {
          const tight = line.gapAbove !== null && line.gapAbove <= TIGHT_GAP;
          pushNote(blockNotes, line.desc, wasNote && tight && !NOTE_OPENER.test(line.desc));
          lastWasNote = true;
          break;
        }
        case "row": {
          emitRow(line);
          rowsOnPage++;
          break;
        }
        default:
          break;
      }
    }
    pageReports.push({ page: page.page, isTablePage: true, confidence: 1, rowCount: rowsOnPage, issues: [] });
  }
  closeBlock();

  // ----- report -----
  const byKey = new Map<string, NecaLaborRow[]>();
  for (const row of rows) byKey.set(row.stableKey, [...(byKey.get(row.stableKey) ?? []), row]);
  const repeatedKeys: NecaRepeatedKey[] = [];
  // `rows` is in reading order (page, then position on the page), so the occurrence numbers are the same on every run.
  for (const [originalKey, same] of byKey) {
    if (same.length < 2) continue;
    same.forEach((row, index) => {
      if (index > 0) row.stableKey = `${originalKey}${NECA_REPEAT_SUFFIX}${index + 1}`;
    });
    repeatedKeys.push({
      originalKey,
      rows: same.map((row) => ({ page: row.page, stableKey: row.stableKey })),
      label: "possible missed sub-heading",
    });
    for (const pageNo of new Set(same.map((row) => row.page))) issue(pageNo, 0.3, "a key printed more than once; the repeats are numbered: possible missed sub-heading");
  }
  const finalCounts = new Map<string, number>();
  for (const row of rows) finalCounts.set(row.stableKey, (finalCounts.get(row.stableKey) ?? 0) + 1);
  const duplicateFinalKeys = [...finalCounts].filter(([, count]) => count > 1).map(([key]) => key);

  const rowsWithNullColumn: NecaParseReport["rowsWithNullColumn"] = [];
  const nonAscendingRows: NecaParseReport["nonAscendingRows"] = [];
  const rowsWithoutKnownUnit: NecaParseReport["rowsWithoutKnownUnit"] = [];
  const rowsPerSection: Record<string, number> = {};
  const rowsPerDivision: Record<string, number> = {};
  const unitBasisCounts: Record<string, number> = {};
  for (const row of rows) {
    rowsPerSection[row.masterFormat] = (rowsPerSection[row.masterFormat] ?? 0) + 1;
    const divKey = row.division === null ? "unknown" : String(row.division).padStart(2, "0");
    rowsPerDivision[divKey] = (rowsPerDivision[divKey] ?? 0) + 1;
    const unitKey = row.unitBasis ?? "(none)";
    unitBasisCounts[unitKey] = (unitBasisCounts[unitKey] ?? 0) + 1;
    if (row.divisor === null) rowsWithoutKnownUnit.push({ page: row.page, stableKey: row.stableKey, unitBasis: row.unitBasis });
    if (row.rawNormal === null || row.rawDifficult === null || row.rawVeryDifficult === null) {
      rowsWithNullColumn.push({ page: row.page, stableKey: row.stableKey });
    } else {
      const n = new ExactDecimal(row.rawNormal);
      const d = new ExactDecimal(row.rawDifficult);
      const v = new ExactDecimal(row.rawVeryDifficult);
      if (n.gt(d) || d.gt(v)) {
        nonAscendingRows.push({ page: row.page, stableKey: row.stableKey });
        issue(row.page, 0.05, "a row whose three hours do not rise");
      }
    }
  }

  const lowConfidencePages: NecaParseReport["lowConfidencePages"] = [];
  for (const report of pageReports) {
    if (!report.isTablePage) continue;
    const found = pageIssues.get(report.page) ?? [];
    const penalty = found.reduce((sum, [weight]) => sum + weight, 0);
    report.confidence = Math.max(0, Math.round((1 - penalty) * 100) / 100);
    const counted = new Map<string, number>();
    for (const [, text] of found) counted.set(text, (counted.get(text) ?? 0) + 1);
    report.issues = [...counted].map(([text, count]) => (count > 1 ? `${text} (x${count})` : text));
    if (report.confidence < lowBelow) lowConfidencePages.push({ page: report.page, confidence: report.confidence, issues: report.issues });
  }
  lowConfidencePages.sort((a, b) => a.confidence - b.confidence || a.page - b.page);

  return {
    sections,
    headings,
    rows,
    pages: pageReports,
    report: {
      totalRows: rows.length,
      tablePages: pageReports.filter((report) => report.isTablePage).length,
      rowsPerSection,
      rowsPerDivision,
      unitBasisCounts,
      rowsWithNullColumn,
      nonAscendingRows,
      rowsWithoutKnownUnit,
      lowConfidencePages,
      repeatedKeys,
      duplicateFinalKeys,
      reviewLines,
    },
  };
}
