/**
 * The NECA import job (build plan M2): load the stored PDF, extract positioned text, run the parser and the independent count,
 * and write a STAGED edition - its sections, headings and labor rows - with the staging report. Runs in the worker
 * (queue commercial.neca.import) and reports progress on a ComJob row the page polls every 2 seconds (ruling G2).
 *
 * Nothing here changes how the manual is parsed: parse.ts, extract.ts and independentCount.ts (M2a) are imported as they are.
 * pdf.js needs Node 22 (production runs 22.23); a test can hand `deps.extract` its own pages and never touch pdf.js.
 *
 * Every path that WRITES the rows of an edition, and its guard (so a guard on one cannot be missing from another):
 *   NecaSection / NecaHeading / NecaLaborUnit  create   here, ONE transaction that first locks the edition row (FOR UPDATE) and
 *                                                       refuses unless the edition is still staged and has no rows yet, and locks the
 *                                                       job row and refuses unless the job is still `running` (the sweep may have
 *                                                       failed it); the same transaction sets parsedAt and writes the edition's history row
 *   (edit, confirm, rename, undo, approve, discard)     necaRoutes.ts - each locks the edition row and checks its status
 *
 * Memory: the PDF is read straight into ONE buffer sized from the object's length, handed to pdf.js as a view of it (pdf.js makes its own
 * single copy), and let go of before the rows are written.
 */
import { randomUUID } from "node:crypto";
import { prisma } from "../lib/prisma";
import { STORAGE_READ_BACK_TEXT } from "../../shared/commercial/constants";
import { NECA_IMPORT_JOB, NECA_MAX_PAGES } from "../../shared/commercial/neca";
import { logSystemEvent } from "../services/systemEvents";
import { extractNecaPages, NecaExtractError } from "./neca/extract";
import { countLaborRowsIndependently } from "./neca/independentCount";
import { parseNeca, type NecaLaborRow, type NecaPageText, type NecaParseResult } from "./neca/parse";
import { markDone, markFailed, markRunning, setProgress } from "./jobs";
import { writeHistory } from "./history";
import type { StoredNecaReport } from "./necaGates";
import { printedPages } from "./necaPrintedPage";
import { countPdfPages, PdfReadError } from "./pdfPages";
import type { ObjectStorage } from "./storage";
import { COMMERCIAL_LOG_SOURCE, errorFacts, logStorageError } from "./storageLog";

export interface NecaImportDeps {
  /** Turn the PDF's bytes into positioned text. Default: pdf.js. Tests pass synthetic pages. */
  extract?: (bytes: Uint8Array, onPage: (page: number, pages: number) => void) => Promise<NecaPageText[]>;
}

/** The import cannot go on, and this is the sentence the page shows. */
class ImportStop extends Error {}

/** A stored hours value holds at most this many places after the point and digits before it (the columns are DECIMAL(14,6)). */
const MAX_RAW_PLACES = 6;
const MAX_RAW_WHOLE_DIGITS = 8;
const ROWS_PER_INSERT = 1000;

/** Read the whole object into one buffer of exactly its length. */
async function readAll(storage: ObjectStorage, key: string, bytes: number): Promise<Buffer> {
  const out = Buffer.allocUnsafe(bytes);
  let at = 0;
  for await (const chunk of await storage.get(key)) {
    const piece = chunk as Buffer;
    if (at + piece.length > bytes) throw new ImportStop("The stored PDF is larger than it was when it was uploaded.");
    piece.copy(out, at);
    at += piece.length;
  }
  if (at !== bytes) throw new ImportStop("The stored PDF is shorter than it was when it was uploaded.");
  return out;
}

function placesOf(raw: string | null): number {
  if (raw === null) return 0;
  const dot = raw.indexOf(".");
  return dot < 0 ? 0 : raw.length - dot - 1;
}

function wholeDigitsOf(raw: string | null): number {
  if (raw === null) return 0;
  const dot = raw.indexOf(".");
  return (dot < 0 ? raw : raw.slice(0, dot)).replace("-", "").length;
}

/** Everything the parser produced, as rows ready for createMany (ids chosen here, so rows can point at headings in the same transaction). */
export function planNecaRows(editionId: string, result: NecaParseResult, printed: ReadonlyMap<number, number> = new Map()) {
  const sectionIds: Array<{ id: string; masterFormat: string; pageStart: number; pageEnd: number }> = [];
  const sectionRows = result.sections.map((section, index) => {
    const id: string = randomUUID();
    sectionIds.push({ id, masterFormat: section.masterFormat, pageStart: section.pageStart, pageEnd: section.pageEnd });
    return {
      id,
      editionId,
      masterFormat: section.masterFormat,
      title: section.title,
      parentMasterFormat: section.parentMasterFormat,
      division: section.division,
      pageStart: section.pageStart,
      pageEnd: section.pageEnd,
      rowCount: 0,
      sortOrder: index,
    };
  });

  /** A section code can be printed again later (a division restarting); the one whose pages hold the row's page is the row's. */
  const sectionFor = (masterFormat: string, page: number): string | null => {
    const same = sectionIds.filter((s) => s.masterFormat === masterFormat);
    if (same.length === 0) return null;
    return (same.find((s) => page >= s.pageStart && page <= s.pageEnd) ?? [...same].reverse().find((s) => s.pageStart <= page) ?? same[0]).id;
  };
  /** Rows (or headings) printed under no section get one catch-all section per code, so every row has a home and none is dropped. */
  const fallbackSections = new Map<string, string>();
  const homeOf = (masterFormat: string, page: number, division: number | null): string => {
    const found = sectionFor(masterFormat, page);
    if (found) return found;
    const key = `${masterFormat}\u0001${division ?? ""}`;
    let id: string | undefined = fallbackSections.get(key);
    if (!id) {
      id = randomUUID();
      fallbackSections.set(key, id);
      sectionRows.push({
        id,
        editionId,
        masterFormat,
        title: "(printed under no section title)",
        parentMasterFormat: null,
        division,
        pageStart: page,
        pageEnd: page,
        rowCount: 0,
        sortOrder: sectionRows.length,
      });
    }
    return id;
  };
  /** A heading's division is the one its page's rows carry (the parser keeps the division on rows), else its code's first two digits. */
  const divisionOfPage = new Map<number, number | null>();
  for (const row of result.rows) if (!divisionOfPage.has(row.page)) divisionOfPage.set(row.page, row.division);
  const divisionOfHeading = (masterFormat: string, page: number): number | null =>
    divisionOfPage.get(page) ?? (/^\d{2}/.test(masterFormat) ? Number(masterFormat.slice(0, 2)) : null);

  const pathKey = (masterFormat: string, path: readonly string[]) => [masterFormat, ...path].join("\u0001");
  const headingIndex = new Map<string, Array<{ id: string; page: number }>>();
  const headingRows = result.headings.map((heading, index) => {
    const id = randomUUID();
    const parentList = heading.path.length > 1 ? headingIndex.get(pathKey(heading.masterFormat, heading.path.slice(0, -1))) : undefined;
    const parent = parentList ? ([...parentList].reverse().find((h) => h.page <= heading.page) ?? parentList[0]) : undefined;
    const key = pathKey(heading.masterFormat, heading.path);
    headingIndex.set(key, [...(headingIndex.get(key) ?? []), { id, page: heading.page }]);
    return {
      id,
      editionId,
      sectionId: homeOf(heading.masterFormat, heading.page, divisionOfHeading(heading.masterFormat, heading.page)),
      parentId: parent?.id ?? null,
      title: heading.title,
      depth: heading.depth,
      sortOrder: index,
      page: heading.page,
      kind: heading.kind,
      notes: heading.notes.length ? heading.notes.join("\n") : null,
    };
  });

  /** Which numbered keys are repeats, and what they were before numbering (ruling G12). */
  const originalKeyOf = new Map<string, string>();
  for (const repeated of result.report.repeatedKeys) for (const row of repeated.rows.slice(1)) originalKeyOf.set(row.stableKey, repeated.originalKey);

  const unitRows = result.rows.map((row: NecaLaborRow, index) => {
    const list = row.headingPath.length ? headingIndex.get(pathKey(row.masterFormat, row.headingPath)) : undefined;
    const heading = list ? ([...list].reverse().find((h) => h.page <= row.page) ?? list[0]) : undefined;
    for (const raw of [row.rawNormal, row.rawDifficult, row.rawVeryDifficult]) {
      if (placesOf(raw) > MAX_RAW_PLACES || wholeDigitsOf(raw) > MAX_RAW_WHOLE_DIGITS) {
        throw new ImportStop(
          `The row "${row.rowLabel}" on PDF page ${row.page} prints hours of "${raw}", which is more than ${MAX_RAW_WHOLE_DIGITS} digits before the point or ${MAX_RAW_PLACES} after it. Discard this edition; the parser read that page wrongly.`,
        );
      }
    }
    const original = originalKeyOf.get(row.stableKey) ?? null;
    return {
      id: randomUUID(),
      editionId,
      sectionId: homeOf(row.masterFormat, row.page, row.division),
      headingId: heading?.id ?? null,
      stableKey: row.stableKey,
      rowLabel: row.rowLabel,
      fullDescription: row.fullDescription,
      unitBasis: row.unitBasis,
      divisor: row.divisor,
      rawNormal: row.rawNormal,
      rawDifficult: row.rawDifficult,
      rawVeryDifficult: row.rawVeryDifficult,
      perUnitNormal: row.perUnitNormal,
      perUnitDifficult: row.perUnitDifficult,
      perUnitVeryDifficult: row.perUnitVeryDifficult,
      page: row.page,
      printedPage: printed.get(row.page) ?? null,
      notes: row.notes,
      revised: row.revised,
      sortOrder: index,
      repeatOriginalKey: original,
      repeatNumberedKey: original === null ? null : row.stableKey,
    };
  });

  // Rows per section as actually assigned (the catch-all sections are counted too, so rows-per-division adds up).
  const counted = new Map<string, number>();
  for (const unit of unitRows) counted.set(unit.sectionId, (counted.get(unit.sectionId) ?? 0) + 1);
  for (const section of sectionRows) section.rowCount = counted.get(section.id) ?? 0;
  return { sectionRows, headingRows, unitRows };
}

export async function runNecaImport(jobId: string, storage: ObjectStorage, deps: NecaImportDeps = {}): Promise<void> {
  const job = await prisma.comJob.findUnique({ where: { id: jobId } });
  if (!job) return; // the edition (and its job) were discarded before the worker got here
  if (job.state === "done" || job.state === "failed") return; // a redelivered message, or the sweep already failed it: final
  try {
    if (!(await markRunning(jobId, "Reading the PDF…"))) return;
    const edition = await prisma.necaEdition.findUnique({ where: { id: job.subjectId } });
    if (!edition) {
      await markFailed(jobId, "The edition was discarded before it could be read.");
      return;
    }
    if (edition.parsedAt) {
      await markDone(jobId, "Already imported", { rows: edition.parserRowCount });
      return;
    }

    if (!deps.extract) {
      // Count the pages first (reads only a few byte ranges), so a wrong, enormous file is refused before it is loaded.
      try {
        const pageCount = await countPdfPages(storage, edition.storageKey, edition.sourceBytes);
        if (pageCount > NECA_MAX_PAGES) {
          await markFailed(jobId, `This PDF has ${pageCount.toLocaleString()} pages. The NECA manual is about 500; imports are limited to ${NECA_MAX_PAGES.toLocaleString()}. Discard this edition and choose the right file.`);
          return;
        }
      } catch (err) {
        if (err instanceof PdfReadError) {
          await markFailed(jobId, err.message);
          return;
        }
        throw err;
      }
    }

    let bytes: Buffer | null;
    try {
      bytes = await readAll(storage, edition.storageKey, edition.sourceBytes);
    } catch (err) {
      if (err instanceof ImportStop) throw err;
      logStorageError("reading a stored NECA PDF to import it", err, { jobId });
      await markFailed(jobId, STORAGE_READ_BACK_TEXT);
      return;
    }
    await setProgress(jobId, 8, "Reading the pages…");

    // Progress while pdf.js reads the pages (8 -> 60): written when it moves by a few points, never once per page.
    let lastWritten = 8;
    let writing: Promise<void> = Promise.resolve();
    const onPage = (page: number, pages: number) => {
      const progress = 8 + Math.round((52 * page) / Math.max(pages, 1));
      if (progress - lastWritten < 3 && page < pages) return;
      lastWritten = progress;
      writing = writing.then(() => setProgress(jobId, progress, `Reading page ${page} of ${pages}…`)).catch(() => undefined);
    };
    const extract = deps.extract ?? ((data: Uint8Array, on: (page: number, pages: number) => void) => extractNecaPages(data, { onPage: on }));
    // A view of the same memory: pdf.js makes its one copy; this program makes none.
    const pages = await extract(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), onPage);
    bytes = null;
    await writing;
    if (pages.length > NECA_MAX_PAGES) {
      await markFailed(jobId, `This PDF has ${pages.length.toLocaleString()} pages. The NECA manual is about 500; imports are limited to ${NECA_MAX_PAGES.toLocaleString()}. Discard this edition and choose the right file.`);
      return;
    }

    await setProgress(jobId, 62, "Finding the headings and rows…");
    const result = parseNeca(pages);
    await setProgress(jobId, 70, "Counting the rows a second way…");
    const independent = countLaborRowsIndependently(pages);
    const printed = printedPages(pages);
    const pagesWhereCountsDiffer = result.pages
      .filter((page) => page.rowCount !== (independent.perPage[page.page] ?? 0))
      .map((page) => ({ page: page.page, parser: page.rowCount, independent: independent.perPage[page.page] ?? 0 }));
    const stored: StoredNecaReport = {
      report: result.report,
      pdfPages: pages.length,
      independentRows: independent.total,
      pagesWhereCountsDiffer,
      printedPages: Object.fromEntries(printed),
    };
    const counts = { pageCount: pages.length, parserRowCount: result.report.totalRows, independentRowCount: independent.total, reportJson: JSON.stringify(stored) };

    if (result.rows.length === 0) {
      await prisma.necaEdition.updateMany({ where: { id: edition.id, parsedAt: null }, data: counts });
      await markFailed(jobId, "No labor rows were found in this PDF. Is it the NECA Manual of Labor Units? Discard this edition and try the right file.");
      return;
    }
    if (result.report.duplicateFinalKeys.length > 0) {
      // Two rows cannot share a key, so the rows cannot be stored. The report is kept so the page can show what the parser found.
      await prisma.necaEdition.updateMany({ where: { id: edition.id, parsedAt: null }, data: counts });
      await markFailed(
        jobId,
        `The parser produced ${result.report.duplicateFinalKeys.length} duplicate keys after numbering the repeats, so the rows cannot be stored. Discard this edition.`,
      );
      return;
    }

    await setProgress(jobId, 75, "Saving the rows…");
    const plan = planNecaRows(edition.id, result, printed);
    await prisma.$transaction(
      async (tx) => {
        const locked = await tx.$queryRaw<Array<{ status: string; parsedAt: Date | null }>>`SELECT "status"::text AS "status", "parsedAt" FROM "NecaEdition" WHERE "id" = ${edition.id} FOR UPDATE`;
        if (locked.length === 0) throw new ImportStop("The edition was discarded while it was being read.");
        if (locked[0].status !== "staged" || locked[0].parsedAt) throw new ImportStop("This edition was already imported.");
        // The sweep fails an import that ran too long; if it already did, this attempt must not write rows under a failed job.
        const jobRow = await tx.$queryRaw<Array<{ state: string }>>`SELECT "state"::text AS "state" FROM "ComJob" WHERE "id" = ${jobId} FOR SHARE`;
        if (jobRow.length === 0 || jobRow[0].state !== "running") throw new ImportStop("This import was stopped before it finished, so nothing was saved. Discard this edition and import it again.");
        for (let at = 0; at < plan.sectionRows.length; at += ROWS_PER_INSERT) await tx.necaSection.createMany({ data: plan.sectionRows.slice(at, at + ROWS_PER_INSERT) });
        // Parents are written before their children (the list is in the parser's reading order, a parent always earlier).
        for (let at = 0; at < plan.headingRows.length; at += ROWS_PER_INSERT) await tx.necaHeading.createMany({ data: plan.headingRows.slice(at, at + ROWS_PER_INSERT) });
        for (let at = 0; at < plan.unitRows.length; at += ROWS_PER_INSERT) await tx.necaLaborUnit.createMany({ data: plan.unitRows.slice(at, at + ROWS_PER_INSERT) });
        await tx.necaEdition.update({ where: { id: edition.id }, data: { ...counts, parsedAt: new Date() } });
        await writeHistory(
          [{ entityType: "NecaEdition", entityId: edition.id, field: "rows", oldValue: null, newValue: `${plan.unitRows.length} rows in ${plan.sectionRows.length} sections read from ${pages.length} pages` }],
          edition.importedBy,
          tx,
        );
      },
      { maxWait: 15_000, timeout: 10 * 60_000 },
    );
    await markDone(jobId, `${plan.unitRows.length} rows in ${plan.sectionRows.length} sections`, {
      rows: plan.unitRows.length,
      sections: plan.sectionRows.length,
      headings: plan.headingRows.length,
      pages: pages.length,
    });
  } catch (err) {
    if (err instanceof ImportStop || err instanceof NecaExtractError) {
      await markFailed(jobId, err.message);
      return;
    }
    console.error("[commercial] neca.import failed:", err);
    logSystemEvent("error", COMMERCIAL_LOG_SOURCE, "A NECA import failed.", { jobId, kind: NECA_IMPORT_JOB, ...errorFacts(err) });
    await markFailed(jobId, "The import failed. Discard this edition and try again; the details are in the system log.");
  }
}
