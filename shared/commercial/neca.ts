/**
 * Commercial estimating, M2 - NECA labor units: the words, limits and rules the server and the CRM share (blueprint engineering
 * rule 1). The approve gate is ONE function here: the server runs it before it approves, and the screen shows the reasons the
 * server returned, so the button's greyed reason and the refusal are the same sentences.
 */

/** The unit bases the manual prints (build plan E13) and what each means. `divisor` is what raw hours are divided by for one unit. */
export const NECA_UNIT_BASES = ["E", "C", "M", "LF", "FT", "SF", "CY"] as const;
export type NecaUnitBasis = (typeof NECA_UNIT_BASES)[number];
export const NECA_UNIT_BASIS_DIVISOR: Record<NecaUnitBasis, number> = { E: 1, C: 100, M: 1000, LF: 1, FT: 1, SF: 1, CY: 1 };
/** Each unit basis in plain words, with the printed letter beside it so it matches the page. */
export const NECA_UNIT_BASIS_LABELS: Record<NecaUnitBasis, string> = {
  E: "per each (E)",
  C: "per 100 (C)",
  M: "per 1,000 (M)",
  LF: "per linear foot (LF)",
  FT: "per foot (FT)",
  SF: "per square foot (SF)",
  CY: "per cubic yard (CY)",
};

/** A row's unit basis for the screen: "per 100 (C)"; a row that prints none says so. */
export function unitBasisWords(basis: string | null): string {
  if (basis === null || basis === "") return "no unit printed";
  return (NECA_UNIT_BASIS_LABELS as Record<string, string>)[basis] ?? `unit ${basis}`;
}

export const NECA_STATUSES = ["staged", "active", "retired"] as const;
export type NecaEditionStatusName = (typeof NECA_STATUSES)[number];
export const NECA_STATUS_LABELS: Record<NecaEditionStatusName, string> = { staged: "Staged", active: "Active", retired: "Retired" };

/** The NECA manual PDF is about 25 MB; an upload over this is refused at the start (the general 500 MB limit is for drawings). */
export const NECA_MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
export const NECA_OVER_LIMIT_TEXT = "That file is over the 100 MB limit for the NECA manual (the manual itself is about 25 MB).";
/** The manual is about 500 pages; an import of more than this many pages is refused with a plain message. */
export const NECA_MAX_PAGES = 2000;

/** The job kind of the import (the worker's queue is commercial.neca.import). */
export const NECA_IMPORT_JOB = "neca.import";

/** How long the worker lets one import run: extracting ~500 pages and writing ~14,000 rows. The sweep fails a job still running after this. */
export const NECA_IMPORT_EXPIRE_SECONDS = 30 * 60;

/** The parser's count and the independent count must agree within this fraction (build plan G4). */
export const NECA_COUNT_TOLERANCE = 0.01;

/** Search opens on these divisions (build plan R4); "All divisions" is one click away. */
export const NECA_DEFAULT_DIVISIONS = [26, 27] as const;

/** An edition code: letters, digits, underscore, dash. */
export const NECA_EDITION_CODE_PATTERN = /^[A-Za-z0-9_-]{3,40}$/;
export const NECA_EDITION_CODE_TEXT = "Give the edition a code of 3 to 40 letters, numbers, underscores or dashes, like NECA_2019_2020.";

/** The text printed on an RCE labor unit (the table is still CompanyLaborUnit; Kyle, 2026-12-06: "label them RCE labor units") and on an override wherever they appear next to NECA's own rows (blueprint 4.4). */
export const COMPANY_UNIT_LABEL = "RCE labor unit";
export const OVERRIDE_LABEL = "Override";

export const NECA_READ_ONLY_TEXT = "This edition is approved, so it is read-only. NECA's numbers cannot be edited; add an override on the row instead.";
export const NECA_RETIRED_READ_ONLY_TEXT = "This edition is retired, so it is read-only.";
export const NECA_STILL_IMPORTING_TEXT = "This edition is still being read from the PDF.";
export const NECA_IMPORT_NOT_RUNNING_TEXT = "Waiting to start — the import worker is not running right now; it will start when it is back.";

/** The number columns, in the order they print. */
export const NECA_COLUMNS = ["Normal", "Difficult", "Very difficult"] as const;

export interface ApproveInput {
  status: NecaEditionStatusName;
  /** Has the import job written the rows? */
  parsed: boolean;
  unconfirmedRepeats: number;
  duplicateFinalKeys: number;
  parserRows: number | null;
  independentRows: number | null;
}

/** |parser - independent| / independent; null when there is no independent count to compare with. */
export function necaCountDifference(parserRows: number | null, independentRows: number | null): number | null {
  if (parserRows === null || independentRows === null || independentRows <= 0) return null;
  return Math.abs(parserRows - independentRows) / independentRows;
}

/** "0.065%" - at most three decimals, no trailing zeros. */
export function percentText(fraction: number): string {
  return `${Number((fraction * 100).toFixed(3))}%`;
}

/** Why "Approve edition" is unavailable, as plain sentences. An empty list means the edition may be approved (the power is checked separately). */
export function necaApproveBlockers(input: ApproveInput): string[] {
  if (input.status === "active") return ["This edition is already active."];
  if (input.status === "retired") return ["This edition is retired and cannot be approved."];
  if (!input.parsed) return [NECA_STILL_IMPORTING_TEXT];
  const reasons: string[] = [];
  if (input.unconfirmedRepeats > 0) {
    reasons.push(
      `${input.unconfirmedRepeats} repeated ${input.unconfirmedRepeats === 1 ? "key is" : "keys are"} still unconfirmed. Open Review and click "Next unconfirmed repeat" to confirm or relabel each one.`,
    );
  }
  if (input.duplicateFinalKeys > 0) {
    reasons.push(`${input.duplicateFinalKeys} duplicate final ${input.duplicateFinalKeys === 1 ? "key remains" : "keys remain"}. Two rows cannot share a key.`);
  }
  const difference = necaCountDifference(input.parserRows, input.independentRows);
  if (difference === null) {
    reasons.push("There is no independent row count to check the parser's count against.");
  } else if (difference > NECA_COUNT_TOLERANCE) {
    reasons.push(
      `The parser's row count (${input.parserRows}) and the independent count (${input.independentRows}) differ by ${percentText(difference)}; they must agree within 1%.`,
    );
  }
  return reasons;
}

/** What a stored decimal looks like on screen: the printed two places at least ("10" -> "10.00"), more only when the value has them. */
export function showHours(value: string | null): string {
  if (value === null || value === "") return "—";
  const dot = value.indexOf(".");
  if (dot < 0) return `${value}.00`;
  const places = value.length - dot - 1;
  return places >= 2 ? value : `${value}${"0".repeat(2 - places)}`;
}

/** Where a row is in the manual, the way Kyle names it: "Printed page 159". A page that prints no number is named by its PDF page. */
export function printedPageText(printed: number | null, pdfPage: number): string {
  return printed === null ? `PDF page ${pdfPage} (no printed number)` : `Printed page ${printed}`;
}
