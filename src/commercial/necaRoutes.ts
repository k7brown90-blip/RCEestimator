/**
 * Commercial estimating, M2 - the NECA routes (build plan section 10; blueprint 4.2-4.4). Mounted by routes.ts at /commercial/neca,
 * so every route sits behind requireCommercialAccess (owner PIN, owner / admin / office logins). The actions that change what an
 * edition IS - import, approve, discard, retire - and every override also need the power commercial_neca_import.
 *
 * Every path that WRITES something this file owns, its guard, and what records it. Each change and its ComHistory row are ONE
 * prisma transaction. An edition's rows change only while it is staged: each edit locks the edition row (FOR SHARE) and checks its
 * status inside the transaction, and approve / discard lock it FOR UPDATE, so an edit and an approval can never interleave.
 *   NecaEdition      create   POST /commercial/neca/uploads + /commercial/uploads/:id/complete (uploads.ts)      -> history "edition"
 *                    rows     the import job (necaImport.ts)                                                      -> history "rows"
 *                    approve  POST   /editions/:id/approve   [power; staged only; gate reasons]                  -> history "status"
 *                    retire   POST   /editions/:id/retire    [power; active only; necaEditionInUse]              -> history "status"
 *                    discard  DELETE /editions/:id           [power; staged only; the PDF goes too]              -> history "edition"
 *   NecaLaborUnit    edit     PATCH  /units/:id             [staged only]                                       -> history per changed field
 *                    confirm  POST   /units/:id/confirm-repeat [staged only]                                     -> history "repeat"
 *                    rename   POST   /units/:id/rename-repeat  [staged only]                                     -> history "stableKey"
 *                    undo     POST   /units/:id/unconfirm-repeat [staged only; a rename goes back to the numbered key]       -> history "repeat"
 *                    (never deleted one by one; they go only with their staged edition)
 *   NecaOverride     add / edit / remove  POST /units/:id/overrides, PATCH|DELETE /overrides/:id  [power]        -> history "override" on the NECA row
 *                    (the NECA row's own numbers are never touched; an override can be added only to an ACTIVE edition's row)
 *   CompanyLaborUnit add / edit / remove  POST|PATCH|DELETE /company-units                                       -> history on "CompanyUnit" (shown as "RCE labor unit")
 *   RceLaborAssembly create / edit / void  POST /rce-assemblies, PATCH /rce-assemblies/:id, POST /rce-assemblies/:id/void -> history on "RceLaborAssembly"
 *                    (rceAssemblies.ts lists every write path; there is no delete)
 */
import express from "express";
import { Prisma, type NecaEdition, type NecaLaborUnit } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { actorNameOf } from "../lib/actorName";
import { asyncHandler, readParam } from "../lib/routeHelpers";
import { requireKylePower } from "../middleware/kylePowers";
import {
  NECA_DEFAULT_DIVISIONS,
  NECA_READ_ONLY_TEXT,
  NECA_RETIRED_READ_ONLY_TEXT,
  NECA_UNIT_BASES,
  NECA_UNIT_BASIS_DIVISOR,
  necaApproveBlockers,
  showHours,
} from "../../shared/commercial/neca";
import { logStorageError } from "./storageLog";
import { writeHistory, type HistoryEntry } from "./history";
import { necaEditionInUse, parsedReport, unconfirmedRepeatCount } from "./necaGates";
import { isNecaDecimal, necaFullDescription, necaPerUnit, NECA_REPEAT_SUFFIX } from "./neca/parse";
import {
  companyUnitView,
  necaEditionView,
  overrideView,
  rawText,
  unitView,
  withOverrides,
  type NecaUnitView,
} from "./necaViews";
import { dayOf } from "../../shared/calendarDay";
import { getStorage, STORAGE_NOT_SET_UP_MESSAGE } from "./storage";
import { streamStoredObject } from "./streamObject";
import { createAssembly, getAssembly, listAssemblies, parseAssemblyInput, searchExtras, updateAssembly, voidAssembly } from "./rceAssemblies";

export const necaRouter = express.Router();

const POWER = "commercial_neca_import" as const;

/** A refusal with a plain sentence. The app's error handler answers anything carrying `statusCode` with `{ error: message }`. */
class HttpError extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message);
    this.name = "HttpError";
  }
}

function parseBody<S extends z.ZodTypeAny>(schema: S, body: unknown): z.infer<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "Check what was entered.");
  return parsed.data as z.infer<S>;
}

const MAX_PLACES = 6;
/** The hours columns are DECIMAL(14,6): 8 digits before the point, 6 after. */
const MAX_WHOLE_DIGITS = 8;

/** One hours cell as typed. undefined: not sent (leave it). null: blank (stays blank - never zero). Otherwise the exact text. */
function readHours(value: unknown, label: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const text = (typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "").trim();
  if (typeof value !== "string" && typeof value !== "number") throw new HttpError(400, `${label}: type a number, or leave it blank.`);
  if (text === "") return null;
  if (!isNecaDecimal(text) || text.startsWith("-")) throw new HttpError(400, `${label}: "${text}" is not a number of hours.`);
  const places = text.includes(".") ? text.length - text.indexOf(".") - 1 : 0;
  if (places > MAX_PLACES) throw new HttpError(400, `${label}: use at most ${MAX_PLACES} decimal places.`);
  const whole = (text.includes(".") ? text.slice(0, text.indexOf(".")) : text).length;
  if (whole > MAX_WHOLE_DIGITS) throw new HttpError(400, `${label}: use at most ${MAX_WHOLE_DIGITS} digits before the point.`);
  return text;
}

const COLUMN_LABELS = { rawNormal: "Normal", rawDifficult: "Difficult", rawVeryDifficult: "Very difficult" } as const;
type RawColumn = keyof typeof COLUMN_LABELS;
const RAW_COLUMNS = Object.keys(COLUMN_LABELS) as RawColumn[];
const PER_UNIT_OF: Record<RawColumn, "perUnitNormal" | "perUnitDifficult" | "perUnitVeryDifficult"> = {
  rawNormal: "perUnitNormal",
  rawDifficult: "perUnitDifficult",
  rawVeryDifficult: "perUnitVeryDifficult",
};

function perUnitOf(raw: string | null, divisor: number | null): string | null {
  return necaPerUnit(raw, divisor);
}

type Tx = Prisma.TransactionClient;

interface LockedEdition {
  id: string;
  status: "staged" | "active" | "retired";
  parsedAt: Date | null;
}

/** Take the edition row's lock and read its status. `update` for approve / discard / retire, `share` for an edit of its rows. */
async function lockEdition(tx: Tx, id: string, mode: "share" | "update"): Promise<LockedEdition | null> {
  const rows =
    mode === "update"
      ? await tx.$queryRaw<LockedEdition[]>`SELECT "id", "status"::text AS "status", "parsedAt" FROM "NecaEdition" WHERE "id" = ${id} FOR UPDATE`
      : await tx.$queryRaw<LockedEdition[]>`SELECT "id", "status"::text AS "status", "parsedAt" FROM "NecaEdition" WHERE "id" = ${id} FOR SHARE`;
  return rows[0] ?? null;
}

function readOnlyError(status: string): HttpError {
  return new HttpError(409, status === "retired" ? NECA_RETIRED_READ_ONLY_TEXT : NECA_READ_ONLY_TEXT);
}

async function loadEdition(req: express.Request): Promise<NecaEdition> {
  const edition = await prisma.necaEdition.findUnique({ where: { id: readParam(req, "editionId") } });
  if (!edition) throw new HttpError(404, "That edition was not found.");
  return edition;
}

// ─── Editions: list, one, report, tree, rows, source PDF, history ─────────────────────────────────────

necaRouter.get("/editions", asyncHandler(async (_req, res) => {
  const rows = await prisma.necaEdition.findMany({ orderBy: [{ importedAt: "desc" }, { id: "asc" }] });
  res.json(await Promise.all(rows.map((e) => necaEditionView(e))));
}));

necaRouter.get("/editions/:editionId", asyncHandler(async (req, res) => {
  res.json(await necaEditionView(await loadEdition(req)));
}));

interface UnitRef {
  id: string;
  page: number;
  printedPage: number | null;
  stableKey: string;
  rowLabel: string;
  fullDescription: string;
}

const REF_SELECT = { id: true, page: true, printedPage: true, stableKey: true, rowLabel: true, fullDescription: true } as const;
const REF_LIMIT = 300;

async function descendingIds(editionId: string, limit: number): Promise<{ ids: string[]; total: number }> {
  const rows = await prisma.$queryRaw<Array<{ id: string; total: bigint }>>`
    SELECT "id", COUNT(*) OVER () AS "total" FROM "NecaLaborUnit"
    WHERE "editionId" = ${editionId} AND "rawNormal" IS NOT NULL AND "rawDifficult" IS NOT NULL AND "rawVeryDifficult" IS NOT NULL
      AND ("rawNormal" > "rawDifficult" OR "rawDifficult" > "rawVeryDifficult")
    ORDER BY "sortOrder" LIMIT ${limit}`;
  return { ids: rows.map((r) => r.id), total: rows.length ? Number(rows[0].total) : 0 };
}

const BLANK_WHERE = (editionId: string): Prisma.NecaLaborUnitWhereInput => ({
  editionId,
  OR: [{ rawNormal: null }, { rawDifficult: null }, { rawVeryDifficult: null }],
});
const NO_UNIT_WHERE = (editionId: string): Prisma.NecaLaborUnitWhereInput => ({ editionId, OR: [{ unitBasis: null }, { divisor: null }] });

necaRouter.get("/editions/:editionId/report", asyncHandler(async (req, res) => {
  const edition = await loadEdition(req);
  const view = await necaEditionView(edition);
  const stored = parsedReport(edition.reportJson);
  if (!edition.parsedAt || !stored) {
    res.json({ edition: view, report: null });
    return;
  }
  const [sections, blankCount, blankRows, noUnitCount, noUnitRows, descending, repeated] = await Promise.all([
    prisma.necaSection.findMany({
      where: { editionId: edition.id },
      orderBy: { sortOrder: "asc" },
      select: { id: true, masterFormat: true, title: true, division: true, parentMasterFormat: true, pageStart: true, pageEnd: true, rowCount: true },
    }),
    prisma.necaLaborUnit.count({ where: BLANK_WHERE(edition.id) }),
    prisma.necaLaborUnit.findMany({ where: BLANK_WHERE(edition.id), orderBy: { sortOrder: "asc" }, take: REF_LIMIT, select: REF_SELECT }),
    prisma.necaLaborUnit.count({ where: NO_UNIT_WHERE(edition.id) }),
    prisma.necaLaborUnit.findMany({ where: NO_UNIT_WHERE(edition.id), orderBy: { sortOrder: "asc" }, take: REF_LIMIT, select: REF_SELECT }),
    descendingIds(edition.id, REF_LIMIT),
    prisma.necaLaborUnit.findMany({
      where: { editionId: edition.id, repeatOriginalKey: { not: null } },
      orderBy: { sortOrder: "asc" },
      select: { id: true, page: true, printedPage: true, stableKey: true, repeatOriginalKey: true, repeatConfirmedAt: true, repeatConfirmedBy: true, fullDescription: true },
    }),
  ]);
  const nonAscendingRows: UnitRef[] = descending.ids.length
    ? await prisma.necaLaborUnit.findMany({ where: { id: { in: descending.ids } }, orderBy: { sortOrder: "asc" }, select: REF_SELECT })
    : [];
  // The first row of each repeated key kept the original key; it is shown beside its numbered repeats for context (nothing to confirm on it).
  const originals = repeated.length
    ? await prisma.necaLaborUnit.findMany({
        where: { editionId: edition.id, stableKey: { in: [...new Set(repeated.map((r) => r.repeatOriginalKey as string))] } },
        select: { id: true, page: true, printedPage: true, stableKey: true, fullDescription: true },
      })
    : [];
  const groups = new Map<string, Array<{ unitId: string; page: number; printedPage: number | null; stableKey: string; description: string; confirmed: boolean | null; confirmedBy: string | null }>>();
  for (const first of originals) groups.set(first.stableKey, [{ unitId: first.id, page: first.page, printedPage: first.printedPage, stableKey: first.stableKey, description: first.fullDescription, confirmed: null, confirmedBy: null }]);
  for (const r of repeated) {
    const key = r.repeatOriginalKey as string;
    groups.set(key, [
      ...(groups.get(key) ?? []),
      { unitId: r.id, page: r.page, printedPage: r.printedPage, stableKey: r.stableKey, description: r.fullDescription, confirmed: r.repeatConfirmedAt !== null, confirmedBy: r.repeatConfirmedBy },
    ]);
  }
  const rowsPerDivision: Record<string, number> = {};
  for (const s of sections) {
    const key = s.division === null ? "unknown" : String(s.division).padStart(2, "0");
    rowsPerDivision[key] = (rowsPerDivision[key] ?? 0) + s.rowCount;
  }
  res.json({
    edition: view,
    report: {
      parserRows: edition.parserRowCount,
      independentRows: edition.independentRowCount,
      pdfPages: stored.pdfPages,
      tablePages: stored.report.tablePages,
      unitBasisCounts: stored.report.unitBasisCounts,
      rowsPerDivision,
      rowsPerSection: sections.map((s) => ({ sectionId: s.id, masterFormat: s.masterFormat, title: s.title, division: s.division, rows: s.rowCount, pageStart: s.pageStart, pageEnd: s.pageEnd })),
      // Live from the rows themselves, so a correction made in Review takes a row off these lists.
      rowsWithBlankColumn: { count: blankCount, rows: blankRows as UnitRef[] },
      nonAscendingRows: { count: descending.total, rows: nonAscendingRows },
      rowsWithoutKnownUnit: { count: noUnitCount, rows: noUnitRows as UnitRef[] },
      lowConfidencePages: stored.report.lowConfidencePages,
      reviewLines: stored.report.reviewLines,
      pagesWhereCountsDiffer: stored.pagesWhereCountsDiffer,
      repeatedKeys: [...groups].map(([originalKey, rows]) => ({ originalKey, label: "possible missed sub-heading", rows })),
      duplicateFinalKeys: stored.report.duplicateFinalKeys.length,
      rowListLimit: REF_LIMIT,
      printedPages: stored.printedPages ?? {},
    },
  });
}));

necaRouter.get("/editions/:editionId/tree", asyncHandler(async (req, res) => {
  const edition = await loadEdition(req);
  const [sections, headings] = await Promise.all([
    prisma.necaSection.findMany({
      where: { editionId: edition.id },
      orderBy: { sortOrder: "asc" },
      select: { id: true, masterFormat: true, title: true, division: true, parentMasterFormat: true, pageStart: true, pageEnd: true, rowCount: true },
    }),
    prisma.necaHeading.findMany({
      where: { editionId: edition.id },
      orderBy: { sortOrder: "asc" },
      select: { id: true, sectionId: true, parentId: true, title: true, depth: true, page: true, kind: true },
    }),
  ]);
  res.json({ sections, headings, printedPages: parsedReport(edition.reportJson)?.printedPages ?? {} });
}));

const unitsQuery = z.object({
  sectionId: z.string().optional(),
  headingId: z.string().optional(),
  page: z.coerce.number().int().min(1).optional(),
  /** The page number PRINTED on the page (what Kyle names rows by). */
  printedPage: z.coerce.number().int().min(0).optional(),
  flag: z.enum(["blank", "descending", "nounit", "repeat", "unconfirmed"]).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(300),
  offset: z.coerce.number().int().min(0).default(0),
});

necaRouter.get("/editions/:editionId/units", asyncHandler(async (req, res) => {
  const edition = await loadEdition(req);
  const q = parseBody(unitsQuery, req.query);
  let where: Prisma.NecaLaborUnitWhereInput = { editionId: edition.id };
  if (q.sectionId) where = { ...where, sectionId: q.sectionId };
  if (q.headingId) where = { ...where, headingId: q.headingId };
  if (q.page) where = { ...where, page: q.page };
  if (q.printedPage !== undefined) where = { ...where, printedPage: q.printedPage };
  if (q.flag === "unconfirmed") where = { ...where, repeatOriginalKey: { not: null }, repeatConfirmedAt: null };
  if (q.flag === "blank") where = { ...where, OR: [{ rawNormal: null }, { rawDifficult: null }, { rawVeryDifficult: null }] };
  if (q.flag === "nounit") where = { ...where, OR: [{ unitBasis: null }, { divisor: null }] };
  if (q.flag === "repeat") where = { ...where, repeatOriginalKey: { not: null } };
  if (q.flag === "descending") where = { ...where, id: { in: (await descendingIds(edition.id, 5000)).ids } };
  const [total, rows] = await Promise.all([
    prisma.necaLaborUnit.count({ where }),
    prisma.necaLaborUnit.findMany({ where, orderBy: { sortOrder: "asc" }, skip: q.offset, take: q.limit }),
  ]);
  res.json({ total, units: await withOverrides(rows) });
}));

/** The source PDF, streamed through the CRM (Range supported) for the Review screen. The same streaming a project file's Download uses. */
necaRouter.get("/editions/:editionId/source", asyncHandler(async (req, res) => {
  const storage = getStorage();
  if (!storage) { res.status(503).json({ error: STORAGE_NOT_SET_UP_MESSAGE }); return; }
  const edition = await loadEdition(req);
  await streamStoredObject(req, res, storage, {
    storageKey: edition.storageKey,
    mime: "application/pdf",
    fileName: edition.sourceFileName,
    etag: edition.sourceFileSha256,
    logExtra: { editionId: edition.id },
  });
}));

interface HistoryRow {
  id: string;
  entityType: string;
  entityId: string;
  field: string;
  oldValue: string | null;
  newValue: string | null;
  by: string;
  at: Date;
  subject: string | null;
}

const historyJson = (rows: HistoryRow[]) =>
  rows.map((r) => ({ id: r.id, entityType: r.entityType, field: r.field, oldValue: r.oldValue, newValue: r.newValue, by: r.by, at: r.at.toISOString(), subject: r.subject }));

necaRouter.get("/editions/:editionId/history", asyncHandler(async (req, res) => {
  const edition = await loadEdition(req);
  const rows = await prisma.$queryRaw<HistoryRow[]>`
    SELECT h."id", h."entityType", h."entityId", h."field", h."oldValue", h."newValue", h."by", h."at", u."fullDescription" AS "subject"
    FROM "ComHistory" h
    LEFT JOIN "NecaLaborUnit" u ON h."entityType" = 'NecaUnit' AND u."id" = h."entityId"
    WHERE (h."entityType" = 'NecaEdition' AND h."entityId" = ${edition.id}) OR (h."entityType" = 'NecaUnit' AND u."editionId" = ${edition.id})
    ORDER BY h."at" DESC, h."id" DESC LIMIT 300`;
  res.json(historyJson(rows));
}));

// ─── Editing a row (staged editions only) ───────────────────────────────────────────────────────────

const unitPatch = z.object({
  rowLabel: z.string().trim().min(1, "A row needs a label.").max(500, "Keep the label under 500 characters.").optional(),
  unitBasis: z.enum(NECA_UNIT_BASES, "Pick one of the unit bases the manual prints: E, C, M, LF, FT, SF or CY.").nullable().optional(),
  rawNormal: z.unknown().optional(),
  rawDifficult: z.unknown().optional(),
  rawVeryDifficult: z.unknown().optional(),
});

async function headingTitles(tx: Tx, headingId: string | null): Promise<string[]> {
  const titles: string[] = [];
  let at = headingId;
  for (let depth = 0; at && depth < 10; depth += 1) {
    const heading = await tx.necaHeading.findUnique({ where: { id: at }, select: { title: true, parentId: true } });
    if (!heading) break;
    titles.unshift(heading.title);
    at = heading.parentId;
  }
  return titles;
}

necaRouter.patch("/units/:unitId", asyncHandler(async (req, res) => {
  const unitId = readParam(req, "unitId");
  const found = await prisma.necaLaborUnit.findUnique({ where: { id: unitId }, select: { editionId: true } });
  if (!found) throw new HttpError(404, "That row was not found.");
  const body = parseBody(unitPatch, req.body);
  const hours: Partial<Record<RawColumn, string | null>> = {};
  for (const column of RAW_COLUMNS) {
    const value = readHours(body[column], COLUMN_LABELS[column]);
    if (value !== undefined) hours[column] = value;
  }
  const by = await actorNameOf(req);
  const updated = await prisma.$transaction(async (tx) => {
    const edition = await lockEdition(tx, found.editionId, "share");
    if (!edition) throw new HttpError(404, "That edition was not found.");
    if (edition.status !== "staged") throw readOnlyError(edition.status);
    const unit = await tx.necaLaborUnit.findUniqueOrThrow({ where: { id: unitId } });

    const entries: HistoryEntry[] = [];
    const data: Prisma.NecaLaborUnitUncheckedUpdateInput = {};
    const note = (field: string, before: string | null, after: string | null) => {
      if (before !== after) entries.push({ entityType: "NecaUnit", entityId: unit.id, field, oldValue: before, newValue: after });
    };

    let label = unit.rowLabel;
    if (body.rowLabel !== undefined && body.rowLabel !== unit.rowLabel) {
      label = body.rowLabel;
      data.rowLabel = label;
      const section = await tx.necaSection.findUniqueOrThrow({ where: { id: unit.sectionId }, select: { masterFormat: true } });
      data.fullDescription = necaFullDescription(section.masterFormat, await headingTitles(tx, unit.headingId), label);
      note("rowLabel", unit.rowLabel, label);
    }
    let basis = unit.unitBasis;
    let divisor = unit.divisor;
    if (body.unitBasis !== undefined && body.unitBasis !== unit.unitBasis) {
      basis = body.unitBasis;
      divisor = body.unitBasis === null ? null : NECA_UNIT_BASIS_DIVISOR[body.unitBasis];
      data.unitBasis = basis;
      data.divisor = divisor;
      note("unitBasis", unit.unitBasis, basis);
    }
    for (const column of RAW_COLUMNS) {
      const before = unit[column];
      const next = column in hours ? (hours[column] as string | null) : (before === null ? null : before.toFixed());
      const changed = column in hours && (next === null ? before !== null : before === null || !before.equals(next));
      if (changed) {
        data[column] = next;
        note(column, rawText(before), next === null ? null : showHours(next));
      }
      // Per-unit is ALWAYS worked out from what the row holds now, on the server, with decimal.js - never typed, never sent.
      if (changed || divisor !== unit.divisor) data[PER_UNIT_OF[column]] = perUnitOf(next, divisor);
    }
    if (entries.length === 0) return unit;
    const row = await tx.necaLaborUnit.update({ where: { id: unit.id }, data });
    await writeHistory(entries, by, tx);
    return row;
  });
  res.json(unitView(updated));
}));

necaRouter.post("/units/:unitId/confirm-repeat", asyncHandler(async (req, res) => {
  const unitId = readParam(req, "unitId");
  const found = await prisma.necaLaborUnit.findUnique({ where: { id: unitId }, select: { editionId: true } });
  if (!found) throw new HttpError(404, "That row was not found.");
  const by = await actorNameOf(req);
  const row = await prisma.$transaction(async (tx) => {
    const edition = await lockEdition(tx, found.editionId, "share");
    if (!edition) throw new HttpError(404, "That edition was not found.");
    if (edition.status !== "staged") throw readOnlyError(edition.status);
    const unit = await tx.necaLaborUnit.findUniqueOrThrow({ where: { id: unitId } });
    if (unit.repeatOriginalKey === null) throw new HttpError(409, "This row's key was not repeated, so there is nothing to confirm.");
    if (unit.repeatConfirmedAt) return unit;
    const next = await tx.necaLaborUnit.update({ where: { id: unit.id }, data: { repeatConfirmedAt: new Date(), repeatConfirmedBy: by } });
    await writeHistory([{ entityType: "NecaUnit", entityId: unit.id, field: "repeat", oldValue: "unconfirmed", newValue: `confirmed as printed (${unit.stableKey})` }], by, tx);
    return next;
  });
  res.json(unitView(row));
}));

const renameBody = z.object({ stableKey: z.string().trim().min(1, "Type the new key.").max(500, "Keep the key under 500 characters.") });

necaRouter.post("/units/:unitId/rename-repeat", asyncHandler(async (req, res) => {
  const unitId = readParam(req, "unitId");
  const found = await prisma.necaLaborUnit.findUnique({ where: { id: unitId }, select: { editionId: true } });
  if (!found) throw new HttpError(404, "That row was not found.");
  const { stableKey } = parseBody(renameBody, req.body);
  if (stableKey.toUpperCase().includes(NECA_REPEAT_SUFFIX)) throw new HttpError(400, "Pick a name that tells this row apart, not another numbered repeat.");
  const by = await actorNameOf(req);
  try {
    const row = await prisma.$transaction(async (tx) => {
      const edition = await lockEdition(tx, found.editionId, "share");
      if (!edition) throw new HttpError(404, "That edition was not found.");
      if (edition.status !== "staged") throw readOnlyError(edition.status);
      const unit = await tx.necaLaborUnit.findUniqueOrThrow({ where: { id: unitId } });
      if (unit.repeatOriginalKey === null) throw new HttpError(409, "This row's key was not repeated, so it cannot be renamed here.");
      if (unit.stableKey === stableKey) throw new HttpError(409, "That is already this row's key.");
      const clash = await tx.necaLaborUnit.findFirst({ where: { editionId: unit.editionId, stableKey }, select: { id: true } });
      if (clash) throw new HttpError(409, "Another row in this edition already has that key. Pick a different name.");
      const next = await tx.necaLaborUnit.update({ where: { id: unit.id }, data: { stableKey, repeatConfirmedAt: new Date(), repeatConfirmedBy: by } });
      await writeHistory(
        [
          { entityType: "NecaUnit", entityId: unit.id, field: "stableKey", oldValue: unit.stableKey, newValue: stableKey },
          { entityType: "NecaUnit", entityId: unit.id, field: "repeat", oldValue: "unconfirmed", newValue: "confirmed by renaming" },
        ],
        by,
        tx,
      );
      return next;
    });
    res.json(unitView(row));
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") throw new HttpError(409, "Another row in this edition already has that key. Pick a different name.");
    throw err;
  }
}));

/**
 * "Undo confirm": a confirmed or renamed repeat goes back to unconfirmed while the edition is staged (nothing the app creates is permanent).
 * A rename is undone too: the row gets back the numbered key the parser gave it.
 */
necaRouter.post("/units/:unitId/unconfirm-repeat", asyncHandler(async (req, res) => {
  const unitId = readParam(req, "unitId");
  const found = await prisma.necaLaborUnit.findUnique({ where: { id: unitId }, select: { editionId: true } });
  if (!found) throw new HttpError(404, "That row was not found.");
  const by = await actorNameOf(req);
  try {
    const row = await prisma.$transaction(async (tx) => {
      const edition = await lockEdition(tx, found.editionId, "share");
      if (!edition) throw new HttpError(404, "That edition was not found.");
      if (edition.status !== "staged") throw readOnlyError(edition.status);
      const unit = await tx.necaLaborUnit.findUniqueOrThrow({ where: { id: unitId } });
      if (unit.repeatOriginalKey === null) throw new HttpError(409, "This row's key was not repeated, so there is nothing to undo.");
      if (unit.repeatConfirmedAt === null) return unit;
      const restore = unit.repeatNumberedKey !== null && unit.stableKey !== unit.repeatNumberedKey ? unit.repeatNumberedKey : null;
      const next = await tx.necaLaborUnit.update({
        where: { id: unit.id },
        data: { repeatConfirmedAt: null, repeatConfirmedBy: null, ...(restore ? { stableKey: restore } : {}) },
      });
      const entries: HistoryEntry[] = [];
      if (restore) entries.push({ entityType: "NecaUnit", entityId: unit.id, field: "stableKey", oldValue: unit.stableKey, newValue: restore });
      entries.push({ entityType: "NecaUnit", entityId: unit.id, field: "repeat", oldValue: "confirmed", newValue: "unconfirmed (undone)" });
      await writeHistory(entries, by, tx);
      return next;
    });
    res.json(unitView(row));
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") throw new HttpError(409, "Another row now has the key this one had before it was renamed. Rename this row to something else instead.");
    throw err;
  }
}));

// ─── Approve, retire, discard ───────────────────────────────────────────────────────────────────────

necaRouter.post("/editions/:editionId/approve", requireKylePower(POWER), asyncHandler(async (req, res) => {
  const editionId = readParam(req, "editionId");
  const by = await actorNameOf(req);
  const edition = await prisma.$transaction(async (tx) => {
    const locked = await lockEdition(tx, editionId, "update");
    if (!locked) throw new HttpError(404, "That edition was not found.");
    const current = await tx.necaEdition.findUniqueOrThrow({ where: { id: editionId } });
    const blockers = necaApproveBlockers({
      status: current.status,
      parsed: current.parsedAt !== null,
      unconfirmedRepeats: await unconfirmedRepeatCount(tx, editionId),
      duplicateFinalKeys: parsedReport(current.reportJson)?.report.duplicateFinalKeys.length ?? 0,
      parserRows: current.parserRowCount,
      independentRows: current.independentRowCount,
    });
    if (blockers.length > 0) throw new HttpError(409, blockers.join(" "));
    const next = await tx.necaEdition.update({ where: { id: editionId }, data: { status: "active", approvedAt: new Date(), approvedBy: by } });
    await writeHistory([{ entityType: "NecaEdition", entityId: editionId, field: "status", oldValue: "staged", newValue: "active" }], by, tx);
    return next;
  });
  res.json(await necaEditionView(edition));
}));

necaRouter.post("/editions/:editionId/retire", requireKylePower(POWER), asyncHandler(async (req, res) => {
  const editionId = readParam(req, "editionId");
  const by = await actorNameOf(req);
  const edition = await prisma.$transaction(async (tx) => {
    const locked = await lockEdition(tx, editionId, "update");
    if (!locked) throw new HttpError(404, "That edition was not found.");
    if (locked.status !== "active") throw new HttpError(409, locked.status === "retired" ? "This edition is already retired." : "Only an active edition can be retired. Discard a staged one instead.");
    const use = await necaEditionInUse(editionId);
    if (use.inUse) throw new HttpError(409, use.reason ?? "A draft bid uses this edition, so it cannot be retired.");
    const next = await tx.necaEdition.update({ where: { id: editionId }, data: { status: "retired", retiredAt: new Date(), retiredBy: by } });
    await writeHistory([{ entityType: "NecaEdition", entityId: editionId, field: "status", oldValue: "active", newValue: "retired" }], by, tx);
    return next;
  });
  res.json(await necaEditionView(edition));
}));

necaRouter.delete("/editions/:editionId", requireKylePower(POWER), asyncHandler(async (req, res) => {
  const edition = await loadEdition(req);
  if (edition.status !== "staged") {
    throw new HttpError(409, edition.status === "active" ? "An approved edition cannot be discarded. Retire it instead." : "A retired edition cannot be discarded.");
  }
  const by = await actorNameOf(req);
  // The database goes FIRST, under the edition's lock, and the stored PDF only after that commit: an edition approved a moment ago is
  // refused before anything is deleted, and a refused bucket can never leave an edition whose PDF is gone. About 14,000 rows go with it, so
  // the transaction is given minutes, not the default five seconds.
  const removed = await prisma.$transaction(
    async (tx) => {
      const locked = await lockEdition(tx, edition.id, "update");
      if (!locked) return false; // someone else discarded it
      if (locked.status !== "staged") throw new HttpError(409, "This edition was approved while you were discarding it. Retire it instead.");
      await tx.comJob.deleteMany({ where: { subjectType: "NecaEdition", subjectId: edition.id } });
      await tx.necaEdition.delete({ where: { id: edition.id } });
      await writeHistory([{ entityType: "NecaEdition", entityId: edition.id, field: "edition", oldValue: `${edition.code} (${edition.sourceFileName}) discarded while staged`, newValue: null }], by, tx);
      return true;
    },
    { maxWait: 15_000, timeout: 5 * 60_000 },
  );
  if (removed) {
    const storage = getStorage();
    if (storage) {
      try {
        await storage.delete(edition.storageKey);
      } catch (err) {
        // The edition is gone; the PDF is an orphan under neca/ that no edition owns. The worker's sweep (sweep.ts sweepOrphanNecaObjects)
        // lists neca/ and removes any object no edition and no open upload owns, so it is cleaned up there; this line is the record.
        logStorageError("removing a discarded NECA edition's PDF (the sweep will remove it)", err, { editionId: edition.id });
      }
    }
  }
  res.status(204).end();
}));

// ─── Search ─────────────────────────────────────────────────────────────────────────────────────────

const SEARCH_LIMIT = 200;

necaRouter.get("/search", asyncHandler(async (req, res) => {
  const text = typeof req.query.q === "string" ? req.query.q : "";
  const tokens = text.split(/\s+/).filter(Boolean).slice(0, 8);
  const divisionsParam = typeof req.query.divisions === "string" ? req.query.divisions : "";
  let divisions: number[] | null;
  if (divisionsParam === "all") divisions = null;
  else if (divisionsParam === "") divisions = [...NECA_DEFAULT_DIVISIONS]; // R4: search opens on Divisions 26 and 27
  else {
    divisions = divisionsParam.split(",").map((d) => Number(d)).filter((d) => Number.isInteger(d) && d >= 0 && d <= 99);
    if (divisions.length === 0) divisions = [...NECA_DEFAULT_DIVISIONS];
  }
  const editionId = typeof req.query.editionId === "string" && req.query.editionId ? req.query.editionId : null;
  const edition = editionId
    ? await prisma.necaEdition.findUnique({ where: { id: editionId } })
    : await prisma.necaEdition.findFirst({ where: { status: "active" }, orderBy: [{ approvedAt: "desc" }, { id: "asc" }] });
  if (editionId && (!edition || edition.status !== "active")) throw new HttpError(404, "Search reads an active edition. That one is not active.");
  if (!edition) {
    res.json({ editionId: null, editionCode: null, divisions, units: [], total: 0, truncated: false, ...(await searchExtras(tokens, divisions, [])) });
    return;
  }
  if (tokens.length === 0) {
    res.json({ editionId: edition.id, editionCode: edition.code, divisions, units: [], total: 0, truncated: false, assemblies: [], rceUnits: [] });
    return;
  }
  // position() is a plain substring test: nothing the person types is a pattern, so "3/4" or "50%" mean exactly what they say.
  const matches = Prisma.join(tokens.map((t) => Prisma.sql`position(lower(${t}) in lower(u."fullDescription")) > 0`), " AND ");
  const inDivision = divisions === null ? Prisma.empty : Prisma.sql`AND s."division" IN (${Prisma.join(divisions)})`;
  const rows = await prisma.$queryRaw<Array<{ id: string; total: bigint }>>`
    SELECT u."id", COUNT(*) OVER () AS "total"
    FROM "NecaLaborUnit" u JOIN "NecaSection" s ON s."id" = u."sectionId"
    WHERE u."editionId" = ${edition.id} ${inDivision} AND ${matches}
    ORDER BY s."sortOrder", u."sortOrder" LIMIT ${SEARCH_LIMIT}`;
  const total = rows.length ? Number(rows[0].total) : 0;
  const units = rows.length ? await prisma.necaLaborUnit.findMany({ where: { id: { in: rows.map((r) => r.id) } } }) : [];
  const order = new Map(rows.map((r, i) => [r.id, i]));
  units.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  const extras = await searchExtras(tokens, divisions, units);
  res.json({ editionId: edition.id, editionCode: edition.code, divisions, units: await withOverrides(units), total, truncated: total > units.length, ...extras });
}));

// ─── RCE labor units (own hours) - the table is CompanyLaborUnit ──────────────────────────────────────────────────────────────────────────────────

const optionalDate = (label: string) =>
  z
    .union([z.string(), z.null()])
    .optional()
    .transform((value, ctx) => {
      if (value === undefined) return undefined;
      if (value === null || value.trim() === "") return null;
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) {
        ctx.addIssue({ code: "custom", message: `${label}: that is not a date.` });
        return z.NEVER;
      }
      if (date.getUTCFullYear() < 1990 || date.getUTCFullYear() > 2100) {
        ctx.addIssue({ code: "custom", message: `${label}: the year must be between 1990 and 2100.` });
        return z.NEVER;
      }
      return date;
    });

const noteText = (label: string, max: number) => z.string().trim().min(1, `${label} is required.`).max(max, `Keep ${label.toLowerCase()} under ${max} characters.`);

const companyBody = z.object({
  description: noteText("The description", 500).optional(),
  unitBasis: z.enum(NECA_UNIT_BASES, "Pick the unit the hours are for: E, C, M, LF, FT, SF or CY.").optional(),
  rawNormal: z.unknown().optional(),
  rawDifficult: z.unknown().optional(),
  rawVeryDifficult: z.unknown().optional(),
  sourceNote: noteText("The source note", 2000).optional(),
  evidence: z.union([z.string().trim().max(2000, "Keep the evidence under 2000 characters."), z.null()]).optional(),
  effectiveFrom: optionalDate("Effective from"),
  effectiveTo: optionalDate("Effective to"),
});

necaRouter.get("/company-units", asyncHandler(async (_req, res) => {
  const rows = await prisma.companyLaborUnit.findMany({ orderBy: [{ description: "asc" }, { id: "asc" }] });
  res.json(rows.map(companyUnitView));
}));

/** The ONE history of the "RCE labor units" section: own-hours units (entity "CompanyUnit") and RCE Labor Assemblies together. An assembly's rows carry its current name as the subject. */
necaRouter.get("/company-units/history", asyncHandler(async (_req, res) => {
  const rows = await prisma.comHistory.findMany({ where: { entityType: { in: ["CompanyUnit", "RceLaborAssembly"] } }, orderBy: [{ at: "desc" }, { id: "desc" }], take: 300 });
  const assemblyIds = [...new Set(rows.filter((r) => r.entityType === "RceLaborAssembly").map((r) => r.entityId))];
  const names = new Map((assemblyIds.length ? await prisma.rceLaborAssembly.findMany({ where: { id: { in: assemblyIds } }, select: { id: true, name: true } }) : []).map((a) => [a.id, a.name]));
  res.json(rows.map((r) => ({ id: r.id, entityType: r.entityType, field: r.field, oldValue: r.oldValue, newValue: r.newValue, by: r.by, at: r.at.toISOString(), subject: r.entityType === "RceLaborAssembly" ? names.get(r.entityId) ?? null : null })));
}));

function hoursOf(body: Record<string, unknown>): Partial<Record<RawColumn, string | null>> {
  const out: Partial<Record<RawColumn, string | null>> = {};
  for (const column of RAW_COLUMNS) {
    const value = readHours(body[column], COLUMN_LABELS[column]);
    if (value !== undefined) out[column] = value;
  }
  return out;
}

necaRouter.post("/company-units", asyncHandler(async (req, res) => {
  const body = parseBody(companyBody, req.body);
  if (!body.description) throw new HttpError(400, "The description is required.");
  if (!body.unitBasis) throw new HttpError(400, "Pick the unit the hours are for: E, C, M, LF, FT, SF or CY.");
  if (!body.sourceNote) throw new HttpError(400, "The source note is required - say where these hours come from.");
  const hours = hoursOf(req.body as Record<string, unknown>);
  if (RAW_COLUMNS.every((c) => (hours[c] ?? null) === null)) throw new HttpError(400, "Enter at least one of the three hours columns.");
  const divisor = NECA_UNIT_BASIS_DIVISOR[body.unitBasis];
  const from = body.effectiveFrom ?? undefined;
  const to = body.effectiveTo ?? null;
  if (from && to && dayOf(to) < dayOf(from)) throw new HttpError(400, "Effective to cannot be before effective from.");
  const by = await actorNameOf(req);
  const created = await prisma.$transaction(async (tx) => {
    const row = await tx.companyLaborUnit.create({
      data: {
        description: body.description as string,
        unitBasis: body.unitBasis as string,
        divisor,
        rawNormal: hours.rawNormal ?? null,
        rawDifficult: hours.rawDifficult ?? null,
        rawVeryDifficult: hours.rawVeryDifficult ?? null,
        perUnitNormal: perUnitOf(hours.rawNormal ?? null, divisor),
        perUnitDifficult: perUnitOf(hours.rawDifficult ?? null, divisor),
        perUnitVeryDifficult: perUnitOf(hours.rawVeryDifficult ?? null, divisor),
        sourceNote: body.sourceNote as string,
        evidence: body.evidence ? body.evidence : null,
        ...(from ? { effectiveFrom: from } : {}),
        effectiveTo: to,
        createdBy: by,
      },
    });
    await writeHistory([{ entityType: "CompanyUnit", entityId: row.id, field: "unit", oldValue: null, newValue: row.description }], by, tx);
    return row;
  });
  res.status(201).json(companyUnitView(created));
}));

necaRouter.patch("/company-units/:id", asyncHandler(async (req, res) => {
  const id = readParam(req, "id");
  const body = parseBody(companyBody, req.body);
  const hours = hoursOf(req.body as Record<string, unknown>);
  const by = await actorNameOf(req);
  const row = await prisma.$transaction(async (tx) => {
    const unit = await tx.companyLaborUnit.findUnique({ where: { id } });
    if (!unit) throw new HttpError(404, "That RCE labor unit was not found.");
    const entries: HistoryEntry[] = [];
    const data: Prisma.CompanyLaborUnitUncheckedUpdateInput = {};
    const note = (field: string, before: string | null, after: string | null) => {
      if (before !== after) entries.push({ entityType: "CompanyUnit", entityId: unit.id, field, oldValue: before, newValue: after });
    };
    if (body.description !== undefined && body.description !== unit.description) { data.description = body.description; note("description", unit.description, body.description); }
    if (body.sourceNote !== undefined && body.sourceNote !== unit.sourceNote) { data.sourceNote = body.sourceNote; note("sourceNote", unit.sourceNote, body.sourceNote); }
    if (body.evidence !== undefined) {
      const next = body.evidence ? body.evidence : null;
      if (next !== unit.evidence) { data.evidence = next; note("evidence", unit.evidence, next); }
    }
    // Dates are calendar days: a date that names the day already stored is no change (the stored value may be a "now" stamp, and re-saving
    // the picked day must not move it to midnight - or a day later).
    if (body.effectiveFrom !== undefined && body.effectiveFrom !== null && dayOf(body.effectiveFrom) !== dayOf(unit.effectiveFrom)) {
      data.effectiveFrom = body.effectiveFrom;
      note("effectiveFrom", dayOf(unit.effectiveFrom), dayOf(body.effectiveFrom));
    }
    if (body.effectiveTo !== undefined && (body.effectiveTo ? dayOf(body.effectiveTo) : null) !== (unit.effectiveTo ? dayOf(unit.effectiveTo) : null)) {
      data.effectiveTo = body.effectiveTo;
      note("effectiveTo", unit.effectiveTo ? dayOf(unit.effectiveTo) : null, body.effectiveTo ? dayOf(body.effectiveTo) : null);
    }
    let basis = unit.unitBasis;
    let divisor = unit.divisor;
    if (body.unitBasis !== undefined && body.unitBasis !== unit.unitBasis) {
      basis = body.unitBasis;
      divisor = NECA_UNIT_BASIS_DIVISOR[body.unitBasis];
      data.unitBasis = basis;
      data.divisor = divisor;
      note("unitBasis", unit.unitBasis, basis);
    }
    const finalRaw: Record<RawColumn, string | null> = {
      rawNormal: unit.rawNormal === null ? null : unit.rawNormal.toFixed(),
      rawDifficult: unit.rawDifficult === null ? null : unit.rawDifficult.toFixed(),
      rawVeryDifficult: unit.rawVeryDifficult === null ? null : unit.rawVeryDifficult.toFixed(),
    };
    for (const column of RAW_COLUMNS) {
      const before = unit[column];
      if (column in hours) {
        const next = hours[column] as string | null;
        const changed = next === null ? before !== null : before === null || !before.equals(next);
        if (changed) {
          data[column] = next;
          note(column, rawText(before), next === null ? null : showHours(next));
        }
        finalRaw[column] = next;
      }
      if ((column in hours) || divisor !== unit.divisor) data[PER_UNIT_OF[column]] = perUnitOf(finalRaw[column], divisor);
    }
    if (RAW_COLUMNS.every((c) => finalRaw[c] === null)) throw new HttpError(400, "Keep at least one of the three hours columns.");
    const finalFrom = (data.effectiveFrom as Date | undefined) ?? unit.effectiveFrom;
    const finalTo = "effectiveTo" in data ? (data.effectiveTo as Date | null) : unit.effectiveTo;
    if (finalTo && dayOf(finalTo) < dayOf(finalFrom)) throw new HttpError(400, "Effective to cannot be before effective from.");
    if (entries.length === 0) return unit;
    const next = await tx.companyLaborUnit.update({ where: { id }, data });
    await writeHistory(entries, by, tx);
    return next;
  });
  res.json(companyUnitView(row));
}));

necaRouter.delete("/company-units/:id", asyncHandler(async (req, res) => {
  const id = readParam(req, "id");
  const by = await actorNameOf(req);
  await prisma.$transaction(async (tx) => {
    const unit = await tx.companyLaborUnit.findUnique({ where: { id } });
    if (!unit) throw new HttpError(404, "That RCE labor unit was not found.");
    await tx.companyLaborUnit.delete({ where: { id } });
    await writeHistory([{ entityType: "CompanyUnit", entityId: id, field: "unit", oldValue: unit.description, newValue: null }], by, tx);
  });
  res.status(204).end();
}));

// ─── RCE Labor Assemblies (NECA units attached, fixed quantities; hours locked to NECA) ─────────────

necaRouter.get("/rce-assemblies", asyncHandler(async (req, res) => {
  res.json(await listAssemblies(req.query.voided === "1"));
}));

necaRouter.get("/rce-assemblies/:id", asyncHandler(async (req, res) => {
  res.json(await getAssembly(readParam(req, "id")));
}));

necaRouter.post("/rce-assemblies", asyncHandler(async (req, res) => {
  const input = parseAssemblyInput(req.body, true);
  res.status(201).json(await createAssembly(input, await actorNameOf(req)));
}));

necaRouter.patch("/rce-assemblies/:id", asyncHandler(async (req, res) => {
  const input = parseAssemblyInput(req.body, false);
  res.json(await updateAssembly(readParam(req, "id"), input, await actorNameOf(req)));
}));

necaRouter.post("/rce-assemblies/:id/void", asyncHandler(async (req, res) => {
  const reason = (req.body as { reason?: unknown } | undefined)?.reason;
  res.json(await voidAssembly(readParam(req, "id"), reason, await actorNameOf(req)));
}));

// ─── Overrides of a NECA row (power commercial_neca_import) ─────────────────────────────────────────

const overrideBody = z.object({
  rawNormal: z.unknown().optional(),
  rawDifficult: z.unknown().optional(),
  rawVeryDifficult: z.unknown().optional(),
  reason: noteText("The reason", 2000).optional(),
  effectiveFrom: optionalDate("Effective from"),
  effectiveTo: optionalDate("Effective to"),
});

/** "Normal 1.10, Very difficult 1.40 - reason" - the whole override as one history line. */
function overrideLine(o: { rawNormal: Prisma.Decimal | null; rawDifficult: Prisma.Decimal | null; rawVeryDifficult: Prisma.Decimal | null; reason: string }): string {
  const parts = RAW_COLUMNS.map((c) => `${COLUMN_LABELS[c]} ${rawText(o[c]) ?? "—"}`);
  return `${parts.join(", ")} — ${o.reason}`;
}

necaRouter.post("/units/:unitId/overrides", requireKylePower(POWER), asyncHandler(async (req, res) => {
  const unitId = readParam(req, "unitId");
  const body = parseBody(overrideBody, req.body);
  if (!body.reason) throw new HttpError(400, "The reason is required - say why this row's hours are overridden.");
  const hours = hoursOf(req.body as Record<string, unknown>);
  if (RAW_COLUMNS.every((c) => (hours[c] ?? null) === null)) throw new HttpError(400, "Enter at least one of the three hours columns.");
  const to = body.effectiveTo ?? null;
  if (body.effectiveFrom && to && dayOf(to) < dayOf(body.effectiveFrom)) throw new HttpError(400, "Effective to cannot be before effective from.");
  const by = await actorNameOf(req);
  const created = await prisma.$transaction(async (tx) => {
    const unit = await tx.necaLaborUnit.findUnique({ where: { id: unitId } });
    if (!unit) throw new HttpError(404, "That row was not found.");
    // The edition is locked while the override is written, so it cannot be retired between the check and the write.
    const edition = await lockEdition(tx, unit.editionId, "share");
    if (!edition || edition.status !== "active") throw new HttpError(409, "An override can be added only to a row of an approved (active) edition.");
    if (unit.divisor === null) throw new HttpError(409, "NECA prints no unit for this row, so it cannot take an override.");
    const row = await tx.necaOverride.create({
      data: {
        necaUnitId: unit.id,
        rawNormal: hours.rawNormal ?? null,
        rawDifficult: hours.rawDifficult ?? null,
        rawVeryDifficult: hours.rawVeryDifficult ?? null,
        perUnitNormal: perUnitOf(hours.rawNormal ?? null, unit.divisor),
        perUnitDifficult: perUnitOf(hours.rawDifficult ?? null, unit.divisor),
        perUnitVeryDifficult: perUnitOf(hours.rawVeryDifficult ?? null, unit.divisor),
        reason: body.reason as string,
        approvedBy: by,
        ...(body.effectiveFrom ? { effectiveFrom: body.effectiveFrom } : {}),
        effectiveTo: to,
      },
    });
    await writeHistory([{ entityType: "NecaUnit", entityId: unit.id, field: "override", oldValue: null, newValue: overrideLine(row) }], by, tx);
    return row;
  });
  res.status(201).json(overrideView(created));
}));

necaRouter.patch("/overrides/:id", requireKylePower(POWER), asyncHandler(async (req, res) => {
  const id = readParam(req, "id");
  const body = parseBody(overrideBody, req.body);
  const hours = hoursOf(req.body as Record<string, unknown>);
  const by = await actorNameOf(req);
  const row = await prisma.$transaction(async (tx) => {
    const current = await tx.necaOverride.findUnique({ where: { id }, include: { unit: { select: { divisor: true, editionId: true } } } });
    if (!current) throw new HttpError(404, "That override was not found.");
    const edition = await lockEdition(tx, current.unit.editionId, "share");
    if (!edition || edition.status !== "active") throw new HttpError(409, "An override can be edited only while its edition is active. It can still be removed.");
    const divisor = current.unit.divisor;
    const data: Prisma.NecaOverrideUncheckedUpdateInput = {};
    const finalRaw: Record<RawColumn, string | null> = {
      rawNormal: current.rawNormal === null ? null : current.rawNormal.toFixed(),
      rawDifficult: current.rawDifficult === null ? null : current.rawDifficult.toFixed(),
      rawVeryDifficult: current.rawVeryDifficult === null ? null : current.rawVeryDifficult.toFixed(),
    };
    for (const column of RAW_COLUMNS) {
      if (column in hours) {
        finalRaw[column] = hours[column] as string | null;
        data[column] = finalRaw[column];
        data[PER_UNIT_OF[column]] = perUnitOf(finalRaw[column], divisor);
      }
    }
    if (RAW_COLUMNS.every((c) => finalRaw[c] === null)) throw new HttpError(400, "Keep at least one of the three hours columns.");
    if (body.reason !== undefined) data.reason = body.reason;
    // Calendar days (see the company-unit edit): a date naming the day already stored is no change, so saving the form unchanged keeps
    // the stored value - an override stamped 8 PM Central on Dec 6 stays Dec 6 and is never saved back as Dec 7.
    if (body.effectiveFrom && dayOf(body.effectiveFrom) !== dayOf(current.effectiveFrom)) data.effectiveFrom = body.effectiveFrom;
    if (body.effectiveTo !== undefined && (body.effectiveTo ? dayOf(body.effectiveTo) : null) !== (current.effectiveTo ? dayOf(current.effectiveTo) : null)) data.effectiveTo = body.effectiveTo;
    const finalFrom = (data.effectiveFrom as Date | undefined) ?? current.effectiveFrom;
    const finalTo = "effectiveTo" in data ? (data.effectiveTo as Date | null) : current.effectiveTo;
    if (finalTo && dayOf(finalTo) < dayOf(finalFrom)) throw new HttpError(400, "Effective to cannot be before effective from.");
    const next = await tx.necaOverride.update({ where: { id }, data });
    const before = overrideLine(current);
    const after = overrideLine(next);
    const dates = (o: { effectiveFrom: Date; effectiveTo: Date | null }) => `${dayOf(o.effectiveFrom)} to ${o.effectiveTo ? dayOf(o.effectiveTo) : "—"}`;
    if (before !== after || dates(current) !== dates(next)) {
      await writeHistory([{ entityType: "NecaUnit", entityId: current.necaUnitId, field: "override", oldValue: `${before} (${dates(current)})`, newValue: `${after} (${dates(next)})` }], by, tx);
    }
    return next;
  });
  res.json(overrideView(row));
}));

necaRouter.delete("/overrides/:id", requireKylePower(POWER), asyncHandler(async (req, res) => {
  const id = readParam(req, "id");
  const by = await actorNameOf(req);
  await prisma.$transaction(async (tx) => {
    const current = await tx.necaOverride.findUnique({ where: { id } });
    if (!current) throw new HttpError(404, "That override was not found.");
    await tx.necaOverride.delete({ where: { id } });
    await writeHistory([{ entityType: "NecaUnit", entityId: current.necaUnitId, field: "override", oldValue: overrideLine(current), newValue: null }], by, tx);
  });
  res.status(204).end();
}));
