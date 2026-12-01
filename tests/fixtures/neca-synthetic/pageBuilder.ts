/**
 * Builds SYNTHETIC positioned-text pages for the labor-unit parser tests. Every item name and every number a test passes in
 * here is invented; nothing in this folder is taken from a published manual. Only the page GEOMETRY is modelled: a column
 * header line, bold / bold-italic / italic / regular faces, right-aligned number cells, a unit column, a footer line.
 */
import type { NecaPageText, NecaTextItem } from "../../../src/commercial/neca/parse";

type Face = "regular" | "bold" | "italic" | "boldItalic";

const FACE_FONT: Record<Face, string> = {
  regular: "Synth-Regular",
  bold: "Synth-Bold",
  italic: "Synth-Italic",
  boldItalic: "Synth-BoldItalic",
};

/** Geometry of the synthetic table, in PDF points. */
export const GEOMETRY = {
  pageWidth: 612,
  pageHeight: 792,
  descLeft: 146,
  revX: 414,
  /** Right edges the three number columns are aligned to. */
  normalRight: 449,
  difficultRight: 477,
  veryRight: 505,
  companyRight: 537,
  unitX: 547,
  headerY: 720,
  rowPitch: 8,
};

const CHAR_WIDTH = 3;

function widthOf(text: string, size: number): number {
  return (text.length * CHAR_WIDTH * size) / 6;
}

function item(str: string, x: number, y: number, face: Face, size: number): NecaTextItem {
  return {
    str,
    x,
    y,
    width: widthOf(str, size),
    fontSize: size,
    fontName: FACE_FONT[face],
    bold: face === "bold" || face === "boldItalic",
    italic: face === "italic" || face === "boldItalic",
  };
}

export interface RowOptions {
  rev?: boolean;
  bold?: boolean;
  /** Text printed across the number columns instead of numbers. */
  valueText?: string;
  /** A number printed in the fourth (company) column. */
  company?: string;
}

export class SyntheticPage {
  private readonly items: NecaTextItem[] = [];
  private y = GEOMETRY.headerY;
  private lastY = GEOMETRY.headerY;

  constructor(
    readonly page: number,
    options: { division?: number; divisionTitle?: string; tablePage?: boolean; footer?: boolean } = {},
  ) {
    const { division = 91, divisionTitle = "Imaginary Works", tablePage = true, footer = true } = options;
    if (tablePage) {
      this.items.push(item(`Section 40: Division ${division}—${divisionTitle}`, 200, 736, "bold", 10.8));
      this.items.push(item("Very", 487, 727, "regular", 6), item("Company", 511, 727, "regular", 6));
      this.items.push(
        item("Description", 262, 720, "regular", 6),
        item("Rev", 411, 720, "bold", 6),
        { ...item("Normal", 428, 720, "regular", 6), width: 19.2 },
        { ...item("Difficult", 455.6, 720, "regular", 6), width: 20 },
        { ...item("Difficult", 483.2, 720, "regular", 6), width: 20 },
        { ...item("Experience", 509, 720, "regular", 6), width: 30 },
        { ...item("Unit", 544.2, 720, "regular", 6), width: 10.8 },
      );
      // The thumb tab in the outer margin: not table text.
      this.items.push(item("40", 590, 415, "bold", 8));
    } else {
      this.items.push(item("An introduction page with running text and no table.", 80, 700, "regular", 9));
      this.items.push(item("1.25 2.50 3.75", 80, 680, "regular", 9));
    }
    if (footer) {
      this.items.push(item("©2099 Synthetic Fixtures Guild", 239, 15, "italic", 6), item(String(page), 549, 15, "italic", 6));
    }
  }

  /** Move down by `points` more than the usual pitch (a blank spacer row, or more). */
  gap(points: number): this {
    this.y -= points;
    return this;
  }

  /** Place the next line at an exact y. */
  at(y: number): this {
    this.y = y + GEOMETRY.rowPitch;
    return this;
  }

  private next(pitch = GEOMETRY.rowPitch): number {
    this.y -= pitch;
    this.lastY = this.y;
    return this.y;
  }

  private centred(text: string, face: Face, size: number): this {
    const y = this.next();
    const centre = (GEOMETRY.descLeft + 408) / 2;
    this.items.push(item(text, centre - widthOf(text, size) / 2, y, face, size));
    return this;
  }

  /** Larger bold-italic section title, e.g. "91 10 00: Sprocket Work". */
  section(text: string): this {
    return this.gap(10).centred(text, "boldItalic", 8.4);
  }

  /** Smaller bold-italic line: a sub-section when it starts with a code, otherwise a group banner. */
  banner(text: string): this {
    return this.gap(8).centred(text, "boldItalic", 7.2);
  }

  /** Bold-italic title set at the left edge (not centred). */
  leftBanner(text: string): this {
    this.gap(8);
    this.items.push(item(text, GEOMETRY.descLeft + 1, this.next(), "boldItalic", 7.2));
    return this;
  }

  heading(text: string, options: { rev?: boolean; continuation?: boolean } = {}): this {
    if (!options.continuation) this.gap(12);
    const y = this.next(options.continuation ? 9 : GEOMETRY.rowPitch);
    this.items.push(item(text, GEOMETRY.descLeft + 1, y, "bold", 7.2));
    if (options.rev) this.items.push(item("x", GEOMETRY.revX, y, "bold", 6));
    return this;
  }

  note(text: string): this {
    this.items.push(item(text, GEOMETRY.descLeft, this.next(), "italic", 6));
    return this;
  }

  /** A regular-weight line with no values. */
  plain(text: string): this {
    this.items.push(item(text, GEOMETRY.descLeft, this.next(), "regular", 6));
    return this;
  }

  private values(y: number, hours: (string | null)[], unit: string | null, options: RowOptions, face: Face): void {
    const rights = [GEOMETRY.normalRight, GEOMETRY.difficultRight, GEOMETRY.veryRight];
    hours.forEach((text, index) => {
      if (text === null) return;
      this.items.push(item(text, rights[index] - widthOf(text, 6), y, face === "bold" ? "regular" : face, 6));
    });
    if (options.company) this.items.push(item(options.company, GEOMETRY.companyRight - widthOf(options.company, 6), y, "regular", 6));
    if (options.valueText) this.items.push(item(options.valueText, 425, y, "regular", 6));
    if (unit !== null) this.items.push(item(unit, GEOMETRY.unitX, y, "regular", 6));
    if (options.rev) this.items.push(item("x", GEOMETRY.revX, y, "regular", 6));
  }

  /** A labor row. `hours` is [normal, difficult, veryDifficult]; null leaves that cell blank. */
  row(label: string, hours: (string | null)[], unit: string | null, options: RowOptions = {}): this {
    if (options.bold) this.gap(12);
    const y = this.next();
    const face: Face = options.bold ? "bold" : "regular";
    this.items.push(item(label, GEOMETRY.descLeft + (options.bold ? 1 : 0), y, face, options.bold ? 7.2 : 6));
    this.values(y, hours, unit, options, face);
    return this;
  }

  /** A description printed on two lines in one grid row, with the numbers centred between the lines. */
  wrappedRow(line1: string, line2: string, hours: (string | null)[], unit: string | null): this {
    const top = this.next();
    this.items.push(item(line1, GEOMETRY.descLeft, top, "regular", 6));
    this.values(top - 3.7, hours, unit, {}, "regular");
    this.items.push(item(line2, GEOMETRY.descLeft, top - 7.4, "regular", 6));
    this.y = top - 7.4;
    this.lastY = this.y;
    return this;
  }

  /** A row whose numbers are stored as several pieces of text each (e.g. ["0.1", "5"] for 0.15). */
  splitRow(label: string, pieces: string[][], unit: string): this {
    const y = this.next();
    this.items.push(item(label, GEOMETRY.descLeft, y, "regular", 6));
    const rights = [GEOMETRY.normalRight, GEOMETRY.difficultRight, GEOMETRY.veryRight];
    pieces.forEach((parts, index) => {
      let x = rights[index] - widthOf(parts.join(""), 6);
      for (const part of parts) {
        this.items.push(item(part, x, y, "regular", 6));
        x += widthOf(part, 6);
      }
    });
    this.items.push(item(unit, GEOMETRY.unitX, y, "regular", 6));
    return this;
  }

  /**
   * Text drawn on top of the line just written (half a point lower), as the PDF does for the clipped first line of a
   * two-line cell: it belongs to the NEXT line.
   */
  overprint(text: string, face: Face = "regular"): this {
    this.items.push(item(text, GEOMETRY.descLeft, this.lastY - 0.5, face, 6));
    return this;
  }

  build(): NecaPageText {
    return { page: this.page, width: GEOMETRY.pageWidth, height: GEOMETRY.pageHeight, items: [...this.items] };
  }
}

/** The same pages with every page's items in a different (deterministic) order: the parser must not depend on item order. */
export function shuffled(pages: NecaPageText[]): NecaPageText[] {
  return pages.map((page) => {
    const items = [...page.items];
    let seed = page.page * 7919 + 13;
    for (let i = items.length - 1; i > 0; i--) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      const j = seed % (i + 1);
      [items[i], items[j]] = [items[j], items[i]];
    }
    return { ...page, items };
  });
}
