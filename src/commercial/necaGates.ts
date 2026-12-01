/**
 * The checks the NECA lifecycle depends on, each in ONE named place: how many repeated keys still wait for a person (the approve
 * gate), what the stored staging report holds, and whether an edition is in use (the retire gate).
 */
import type { Prisma } from "@prisma/client";
import type { NecaParseReport } from "./neca/parse";

type Counter = Pick<Prisma.TransactionClient, "necaLaborUnit">;

/** Repeated keys (numbered by the parser, ruling G12) that nobody has confirmed or renamed yet. */
export async function unconfirmedRepeatCount(db: Counter, editionId: string): Promise<number> {
  return db.necaLaborUnit.count({ where: { editionId, repeatOriginalKey: { not: null }, repeatConfirmedAt: null } });
}

/** What the import job stores in NecaEdition.reportJson. */
export interface StoredNecaReport {
  report: NecaParseReport;
  pdfPages: number;
  independentRows: number;
  /** Table pages where the parser's row count and the independent count differ (counts only - the manual's text is never stored here). */
  pagesWhereCountsDiffer: { page: number; parser: number; independent: number }[];
  /** PDF page -> the page number printed on it (the PDF page minus one on the 2019-2020 edition). Pages that print none are absent. */
  printedPages?: Record<string, number>;
}

export function parsedReport(json: string): StoredNecaReport | null {
  try {
    const value = JSON.parse(json) as Partial<StoredNecaReport> | null;
    return value && typeof value === "object" && value.report ? (value as StoredNecaReport) : null;
  } catch {
    return null;
  }
}

/**
 * Is a NECA edition in use? Blueprint 4.3 / build plan section 10: an edition cannot be retired while a draft bid uses it.
 * Bids do not exist until M3, so nothing can use an edition yet and this answers "not in use". M3 FILLS THIS IN: it must ask the
 * bid tables whether any draft bid (one not yet locked) holds this edition, and return the reason with the bids' names. It is the
 * ONLY place the retire check lives - the retire route and the "Retire edition" button's greyed reason both come from here.
 */
export async function necaEditionInUse(_editionId: string): Promise<{ inUse: boolean; reason: string | null }> {
  return { inUse: false, reason: null };
}
