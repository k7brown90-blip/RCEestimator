/**
 * Commercial estimating, M3 slice 2 - the hours of an RCE Labor Assembly, in ONE place the server and the CRM share (the form's live
 * preview and the saved assembly's totals must never disagree). All math is decimal.js on exact text; nothing here is a JS float.
 *
 * Per-unit hours are already per ONE unit of the row's basis (raw / divisor, worked out when the row was imported), so a line's hours are
 * per-unit x quantity - never divided by the divisor again.
 */
import Decimal from "decimal.js";
import { chicagoToday, dayOf } from "../calendarDay";

export const HOURS_COLUMNS = ["normal", "difficult", "veryDifficult"] as const;
export type HoursColumn = (typeof HOURS_COLUMNS)[number];
export const HOURS_COLUMN_WORDS: Record<HoursColumn, string> = { normal: "Normal", difficult: "Difficult", veryDifficult: "Very difficult" };

export interface HoursTriple {
  normal: string | null;
  difficult: string | null;
  veryDifficult: string | null;
}

export interface OverrideLike {
  perUnitNormal: string | null;
  perUnitDifficult: string | null;
  perUnitVeryDifficult: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  createdAt: string;
}

export interface UnitHoursLike {
  perUnitNormal: string | null;
  perUnitDifficult: string | null;
  perUnitVeryDifficult: string | null;
  overrides: OverrideLike[];
}

const PER_UNIT = { normal: "perUnitNormal", difficult: "perUnitDifficult", veryDifficult: "perUnitVeryDifficult" } as const;

/**
 * Override dates are calendar days, inclusive at both ends: in effect when its first day <= today (Chicago) <= its last day. No last day
 * means open-ended. (A from = to override is in effect for that one day.)
 *
 * The day a stored date means is the app's one calendar-day rule, `dayOf` (shared/calendarDay.ts): a value at UTC midnight (what the date
 * picker stores) or noon reads as its UTC date; any other instant is a timestamp the server stamped (an override added with no "Effective
 * from" starts "now") and reads as its Chicago day. (A server stamp landing on exactly 00:00:00.000 or 12:00:00.000 UTC would read as its
 * UTC date instead - the odds are negligible and it is left alone.) "Today" is `chicagoToday`.
 */
export function overrideInEffect(o: Pick<OverrideLike, "effectiveFrom" | "effectiveTo">, now: Date): boolean {
  const today = chicagoToday(now);
  return dayOf(o.effectiveFrom) <= today && (o.effectiveTo === null || today <= dayOf(o.effectiveTo));
}

/**
 * The hours ONE unit of a NECA row counts for: the override in effect (the one that started last, then the one added last, when several
 * are), else NECA's own number. A column the override leaves blank falls back to NECA's number for that column. null: the row has no
 * hours in that column (never zero).
 */
export function effectivePerUnit(unit: UnitHoursLike, now: Date): { perUnit: HoursTriple; overridden: boolean } {
  const active = unit.overrides
    .filter((o) => overrideInEffect(o, now))
    // The one that STARTED last by calendar day (a stamped "now" and a picked date on the same day tie), then the one added last.
    .sort((a, b) => dayOf(b.effectiveFrom).localeCompare(dayOf(a.effectiveFrom)) || b.createdAt.localeCompare(a.createdAt))[0];
  const perUnit: HoursTriple = { normal: null, difficult: null, veryDifficult: null };
  let overridden = false;
  for (const column of HOURS_COLUMNS) {
    const over = active ? active[PER_UNIT[column]] : null;
    if (over !== null && over !== undefined) overridden = true;
    perUnit[column] = over ?? unit[PER_UNIT[column]];
  }
  return { perUnit, overridden };
}

const blank: HoursTriple = { normal: null, difficult: null, veryDifficult: null };

/** Hours per unit x quantity, per column; a blank stays blank. */
export function lineHours(perUnit: HoursTriple, quantity: string): HoursTriple {
  const q = new Decimal(quantity);
  const out = { ...blank };
  for (const column of HOURS_COLUMNS) out[column] = perUnit[column] === null ? null : new Decimal(perUnit[column] as string).times(q).toFixed();
  return out;
}

/** The column sums of the lines; a column is null when ANY line has no hours in it. */
export function sumHours(lines: HoursTriple[]): HoursTriple {
  const out = { ...blank };
  for (const column of HOURS_COLUMNS) {
    let sum: Decimal | null = new Decimal(0);
    for (const line of lines) {
      const hours = line[column];
      if (hours === null) { sum = null; break; }
      sum = sum.plus(hours);
    }
    out[column] = sum === null ? null : sum.toFixed();
  }
  return out;
}

/**
 * What a quantity is counted in, for the label "Quantity (...)". Quantities are ALWAYS single units of the row's basis - a per-100 (C) or
 * per-1,000 (M) row says so, so nobody types "1" meaning one hundred.
 */
export function quantityUnitWords(basis: string | null): string {
  switch (basis) {
    case "LF":
    case "FT":
      return "feet";
    case "SF":
      return "square feet";
    case "CY":
      return "cubic yards";
    case "E":
      return "each";
    case "C":
      return "single units — NECA lists this row per 100";
    case "M":
      return "single units — NECA lists this row per 1,000";
    default:
      return "units";
  }
}

/** The same, short, for "Quantity: 50 single units (NECA per 100)". */
export function quantityUnitShort(basis: string | null): string {
  if (basis === "C") return "single units (NECA per 100)";
  if (basis === "M") return "single units (NECA per 1,000)";
  return quantityUnitWords(basis);
}

export const RCE_ASSEMBLY_LABEL = "RCE Labor Assembly";
