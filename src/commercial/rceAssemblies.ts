/**
 * Commercial estimating, M3 slice 2 - RCE Labor Assemblies (Kyle, 2026-12-06 evening, Amendment 2). An assembly is a list of NECA labor
 * units, each with a fixed quantity. Its hours are the sum of the attached units' hours x quantity - locked to NECA, never typed.
 * It is listed and searched beside the NECA rows of the heading it is placed under.
 *
 * Every path that WRITES an assembly or its lines, and what guards it (all three take the SAME advisory lock inside their transaction,
 * so the "one live assembly per name" check and the write can never interleave, and a void can never interleave with an edit):
 *   RceLaborAssembly      create  POST  /rce-assemblies            createAssembly   -> name check, units check, placement check, history "assembly"
 *                         edit    PATCH /rce-assemblies/:id        updateAssembly   -> voided is refused (409), name check excludes itself, history per field
 *   RceLaborAssemblyLine  replace (inside updateAssembly only)     the whole set is deleted and re-written in the same transaction
 *   RceLaborAssembly      void    POST  /rce-assemblies/:id/void   voidAssembly     -> a reason is required, already voided is refused (409)
 *   (there is no hard delete: a voided assembly stays as the record)
 */
import { Prisma, type NecaLaborUnit, type RceLaborAssembly, type RceLaborAssemblyLine, type NecaSection, type NecaHeading, type CompanyLaborUnit } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { writeHistory, type HistoryEntry } from "./history";
import { effectivePerUnit, HOURS_COLUMNS, lineHours, sumHours, type HoursColumn as Column, type HoursTriple } from "../../shared/commercial/assemblyHours";
import { companyUnitView, withOverrides, type CompanyUnitView, type NecaUnitView } from "./necaViews";

/** A refusal with a plain sentence; the app's error handler answers anything carrying `statusCode` with `{ error: message }`. */
export class AssemblyError extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message);
    this.name = "AssemblyError";
  }
}

export const MAX_ASSEMBLY_LINES = 100;
export const MAX_QUANTITY = new Prisma.Decimal(100000);
/** One constant lock key for every assembly write (create, edit, void). */
const ASSEMBLY_LOCK_KEY = 7305100601;

type Tx = Prisma.TransactionClient;

// ─── Names ───────────────────────────────────────────────────────────────────────────────────────

/** The name as saved: trimmed, with runs of spaces collapsed to one. */
export const cleanAssemblyName = (name: string) => name.trim().replace(/\s+/g, " ");
/** What two names are compared by: the clean name, lower-case. */
export const assemblyNameKey = (name: string) => cleanAssemblyName(name).toLowerCase();

// ─── The view ────────────────────────────────────────────────────────────────────────────────────

export interface AssemblyLineView {
  id: string;
  stableKey: string;
  /** The NECA row the hours come from: the row with this key in the NEWEST active edition; the row it was attached from when that edition has none (then `missing`). */
  necaUnit: NecaUnitView;
  /** In single units of the row's basis (each, or feet for LF / FT ...), as typed - up to four places. */
  quantity: string;
  /** The row is not in the newest active edition: its hours cannot be read and the assembly's totals are incomplete. */
  missing: boolean;
  /** An override of the NECA row is in effect for at least one column. */
  overridden: boolean;
  /** Effective hours for ONE unit of the row's basis (override if in effect, else NECA). null where the row prints none. */
  perUnit: HoursTriple;
  /** perUnit x quantity. */
  lineHours: HoursTriple;
  /** The columns this row has no hours for. */
  blankColumns: Column[];
}

export interface AssemblyView {
  id: string;
  name: string;
  notes: string | null;
  placement: { sectionId: string; headingId: string | null; sectionCode: string; sectionTitle: string; division: number | null; headingTitle: string | null };
  lines: AssemblyLineView[];
  totals: HoursTriple & {
    /** False when a line's row is not in the active edition, or a line has no hours in a column. */
    complete: boolean;
    /** Each (column, line) with no hours - the reason that column's total is blank. */
    lacking: Array<{ column: Column; lineId: string; description: string }>;
    /** Lines whose NECA row is not in the newest active edition. While any exists EVERY column total is null (never an under-count). */
    missingLines: number;
    /** Those lines, named. */
    missing: Array<{ lineId: string; description: string }>;
  };
  voided: boolean;
  voidedAt: string | null;
  voidedBy: string | null;
  voidReason: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

type AssemblyRow = RceLaborAssembly & {
  section: NecaSection;
  heading: NecaHeading | null;
  lines: Array<RceLaborAssemblyLine & { unit: NecaLaborUnit }>;
};

const ASSEMBLY_INCLUDE = {
  section: true,
  heading: true,
  lines: { orderBy: { sortOrder: "asc" }, include: { unit: true } },
} as const satisfies Prisma.RceLaborAssemblyInclude;

/** The edition a line's hours are read from: the newest active one (the same pick Search NECA rows makes). */
export async function newestActiveEdition(db: Pick<Tx, "necaEdition"> = prisma) {
  return db.necaEdition.findFirst({ where: { status: "active" }, orderBy: [{ approvedAt: "desc" }, { id: "asc" }] });
}

/** Views for many assemblies at once: the NECA rows, overrides and headings are each read in ONE query, not one per line. */
export async function assemblyViews(rows: AssemblyRow[], now: Date = new Date()): Promise<AssemblyView[]> {
  if (rows.length === 0) return [];
  const newest = await newestActiveEdition();
  const keys = [...new Set(rows.flatMap((r) => r.lines.map((l) => l.stableKey)))];
  const current = newest && keys.length ? await prisma.necaLaborUnit.findMany({ where: { editionId: newest.id, stableKey: { in: keys } } }) : [];
  const currentByKey = new Map(current.map((u) => [u.stableKey, u]));
  const shown = new Map<string, NecaLaborUnit>();
  for (const r of rows) for (const l of r.lines) {
    const unit = currentByKey.get(l.stableKey) ?? l.unit;
    shown.set(unit.id, unit);
  }
  const viewOf = new Map((await withOverrides([...shown.values()])).map((v) => [v.id, v]));

  return rows.map((row) => {
    const lacking: AssemblyView["totals"]["lacking"] = [];
    const counted: HoursTriple[] = [];
    const missingList: AssemblyView["totals"]["missing"] = [];
    let missingLines = 0;
    const lines = row.lines.map((line): AssemblyLineView => {
      const fresh = currentByKey.get(line.stableKey);
      const view = viewOf.get((fresh ?? line.unit).id) as NecaUnitView;
      const missing = fresh === undefined;
      const quantity = new Prisma.Decimal(line.quantity).toFixed();
      const blankColumns: Column[] = [];
      let perUnit: HoursTriple = { normal: null, difficult: null, veryDifficult: null };
      let hours: HoursTriple = perUnit;
      let overridden = false;
      if (missing) {
        missingLines += 1;
        missingList.push({ lineId: line.id, description: view.fullDescription });
      } else {
        const effective = effectivePerUnit(view, now);
        perUnit = effective.perUnit;
        overridden = effective.overridden;
        hours = lineHours(perUnit, quantity);
        counted.push(hours);
        for (const column of HOURS_COLUMNS) {
          if (perUnit[column] === null) {
            blankColumns.push(column);
            lacking.push({ column, lineId: line.id, description: view.fullDescription });
          }
        }
      }
      return { id: line.id, stableKey: line.stableKey, necaUnit: view, quantity, missing, overridden, perUnit, lineHours: hours, blankColumns };
    });
    return {
      id: row.id,
      name: row.name,
      notes: row.notes,
      placement: {
        sectionId: row.sectionId,
        headingId: row.headingId,
        sectionCode: row.section.masterFormat,
        sectionTitle: row.section.title,
        division: row.section.division,
        headingTitle: row.heading?.title ?? null,
      },
      lines,
      // A row that left the edition makes every column unknown: a number that leaves a line out would be read as the real hours.
      totals: { ...(counted.length && missingLines === 0 ? sumHours(counted) : { normal: null, difficult: null, veryDifficult: null }), complete: missingLines === 0 && lacking.length === 0, lacking, missingLines, missing: missingList },
      voided: row.voidedAt !== null,
      voidedAt: row.voidedAt?.toISOString() ?? null,
      voidedBy: row.voidedBy,
      voidReason: row.voidReason,
      createdBy: row.createdBy,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  });
}

export async function listAssemblies(voided: boolean): Promise<AssemblyView[]> {
  const rows = await prisma.rceLaborAssembly.findMany({
    where: voided ? { voidedAt: { not: null } } : { voidedAt: null },
    orderBy: voided ? [{ voidedAt: "desc" }, { id: "asc" }] : [{ name: "asc" }, { id: "asc" }],
    include: ASSEMBLY_INCLUDE,
  });
  return assemblyViews(rows);
}

export async function getAssembly(id: string): Promise<AssemblyView> {
  const row = await prisma.rceLaborAssembly.findUnique({ where: { id }, include: ASSEMBLY_INCLUDE });
  if (!row) throw new AssemblyError(404, "That RCE Labor Assembly was not found.");
  return (await assemblyViews([row]))[0];
}

// ─── Input ───────────────────────────────────────────────────────────────────────────────────────

export interface ParsedAssemblyInput {
  name?: string;
  notes?: string | null;
  lines?: Array<{ necaUnitId: string; quantity: Prisma.Decimal }>;
  placement?: { sectionId?: string; headingId?: string | null };
}

function readQuantity(value: unknown, label: string): Prisma.Decimal {
  const raw = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
  if (!/^\d+(\.\d+)?$/.test(raw)) throw new AssemblyError(400, `${label}: type the quantity as a number.`);
  const places = raw.includes(".") ? raw.length - raw.indexOf(".") - 1 : 0;
  if (places > 4) throw new AssemblyError(400, `${label}: use at most 4 decimal places in the quantity.`);
  const quantity = new Prisma.Decimal(raw);
  if (quantity.lte(0)) throw new AssemblyError(400, `${label}: the quantity must be more than zero.`);
  if (quantity.gt(MAX_QUANTITY)) throw new AssemblyError(400, `${label}: the quantity cannot be more than 100,000.`);
  return quantity;
}

/** Check and tidy a request body. `creating` makes the name and at least one line mandatory. */
export function parseAssemblyInput(raw: unknown, creating: boolean): ParsedAssemblyInput {
  const body = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: ParsedAssemblyInput = {};
  if (body.name !== undefined || creating) {
    const name = typeof body.name === "string" ? cleanAssemblyName(body.name) : "";
    if (name === "") throw new AssemblyError(400, "Give the RCE Labor Assembly a name.");
    if (name.length > 200) throw new AssemblyError(400, "Keep the name under 200 characters.");
    out.name = name;
  }
  if (body.notes !== undefined) {
    if (body.notes !== null && typeof body.notes !== "string") throw new AssemblyError(400, "The notes must be text.");
    const notes = body.notes === null ? "" : body.notes.trim();
    if (notes.length > 2000) throw new AssemblyError(400, "Keep the notes under 2000 characters.");
    out.notes = notes === "" ? null : notes;
  }
  if (body.lines !== undefined || creating) {
    if (!Array.isArray(body.lines) || body.lines.length === 0) throw new AssemblyError(400, "Attach at least one NECA unit.");
    if (body.lines.length > MAX_ASSEMBLY_LINES) throw new AssemblyError(400, `An assembly can hold at most ${MAX_ASSEMBLY_LINES} NECA units.`);
    out.lines = body.lines.map((entry, i) => {
      const line = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
      if (typeof line.necaUnitId !== "string" || line.necaUnitId === "") throw new AssemblyError(400, `Line ${i + 1}: pick the NECA unit to attach.`);
      return { necaUnitId: line.necaUnitId, quantity: readQuantity(line.quantity, `Line ${i + 1}`) };
    });
  }
  if (body.headingId !== undefined || body.sectionId !== undefined) {
    for (const key of ["headingId", "sectionId"] as const) {
      const v = body[key];
      if (v !== undefined && v !== null && typeof v !== "string") throw new AssemblyError(400, "Pick where the assembly is listed from the attached units' headings.");
    }
    out.placement = {
      ...(body.sectionId !== undefined ? { sectionId: (body.sectionId as string | null) ?? undefined } : {}),
      ...(body.headingId !== undefined ? { headingId: (body.headingId as string | null) ?? null } : {}),
    };
  }
  return out;
}

// ─── Writes ──────────────────────────────────────────────────────────────────────────────────────

async function lockAssemblies(tx: Tx): Promise<void> {
  // A constant integer, never user input: held until this transaction ends.
  await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(${ASSEMBLY_LOCK_KEY})`);
}

const duplicateNameText = (name: string) => `An RCE Labor Assembly named "${name}" already exists — open it and edit it instead.`;

async function refuseDuplicateName(tx: Tx, name: string, exceptId: string | null): Promise<void> {
  const clash = await tx.rceLaborAssembly.findFirst({
    where: { nameKey: assemblyNameKey(name), voidedAt: null, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { name: true },
  });
  if (clash) throw new AssemblyError(409, duplicateNameText(clash.name));
}

type UnitWithEdition = NecaLaborUnit & { edition: { status: string } };

/**
 * The rows to attach: each must exist, belong to the NEWEST active edition (an assembly's hours are read from it, so a row of any other
 * edition could never be priced), and appear once (by id and by NECA key).
 */
async function loadAttachableUnits(tx: Tx, lines: NonNullable<ParsedAssemblyInput["lines"]>): Promise<UnitWithEdition[]> {
  const newest = await newestActiveEdition(tx);
  if (!newest) throw new AssemblyError(400, "There is no active NECA edition to attach rows from. Approve an edition first.");
  const ids = lines.map((l) => l.necaUnitId);
  const found = await tx.necaLaborUnit.findMany({ where: { id: { in: ids } }, include: { edition: { select: { status: true } } } });
  const byId = new Map(found.map((u) => [u.id, u]));
  const seenKeys = new Map<string, string>();
  const ordered: UnitWithEdition[] = [];
  lines.forEach((line, i) => {
    const unit = byId.get(line.necaUnitId);
    if (!unit) throw new AssemblyError(400, `Line ${i + 1}: that NECA unit was not found.`);
    if (unit.editionId !== newest.id) {
      throw new AssemblyError(400, `Line ${i + 1}: "${unit.fullDescription}" is not in the newest active NECA edition (${newest.code}), where assembly hours are read from, so it cannot be attached. Remove it, or attach the same row from ${newest.code}.`);
    }
    if (seenKeys.has(unit.stableKey) || ordered.some((o) => o.id === unit.id)) {
      throw new AssemblyError(400, `"${unit.fullDescription}" is attached twice. Use one line and change its quantity.`);
    }
    seenKeys.set(unit.stableKey, unit.id);
    ordered.push(unit);
  });
  return ordered;
}

/** Where the assembly is listed: the section + heading of one of the attached units. */
function choosePlacement(
  units: UnitWithEdition[],
  asked: ParsedAssemblyInput["placement"],
  current: { sectionId: string; headingId: string | null } | null,
): { sectionId: string; headingId: string | null } {
  const options = units.map((u) => ({ sectionId: u.sectionId, headingId: u.headingId }));
  const matches = (p: { sectionId: string; headingId: string | null }) => options.some((o) => o.sectionId === p.sectionId && o.headingId === p.headingId);
  if (asked) {
    let sectionId = asked.sectionId;
    const headingId = asked.headingId ?? null;
    if (!sectionId && headingId) sectionId = options.find((o) => o.headingId === headingId)?.sectionId;
    const notHere = new AssemblyError(400, "The assembly can be listed only under the heading of one of its attached NECA units. Pick one of those headings.");
    if (!sectionId) throw headingId ? notHere : new AssemblyError(400, "Pick where the assembly is listed from the attached units' headings.");
    const pick = { sectionId, headingId };
    if (!matches(pick)) throw notHere;
    return pick;
  }
  if (current === null) return options[0]; // a new assembly: the first attached unit's heading
  if (matches(current)) return current;
  // An edit whose saved heading is no longer among the attached units' (a newer edition's rows): never moved quietly - the person picks.
  throw new AssemblyError(400, "Pick where this assembly is listed — its saved heading is not among the attached NECA units' headings.");
}

/** "Section 26 05 33 Sprocket Raceways · Sprocket Tube" - a placement as the history and the screens say it, never ids. */
async function placementText(tx: Tx, sectionId: string, headingId: string | null): Promise<string> {
  const section = await tx.necaSection.findUnique({ where: { id: sectionId }, select: { masterFormat: true, title: true } });
  const heading = headingId ? await tx.necaHeading.findUnique({ where: { id: headingId }, select: { title: true } }) : null;
  return `Section ${section?.masterFormat ?? "?"} ${section?.title ?? ""}${heading ? ` · ${heading.title}` : ""}`;
}

const linesSummary = (units: UnitWithEdition[], lines: NonNullable<ParsedAssemblyInput["lines"]>) =>
  lines.map((l, i) => `${units[i].fullDescription} × ${l.quantity.toFixed()}`).join("; ");

export async function createAssembly(input: ParsedAssemblyInput, by: string): Promise<AssemblyView> {
  const name = input.name as string;
  const lines = input.lines as NonNullable<ParsedAssemblyInput["lines"]>;
  const id = await prisma.$transaction(async (tx) => {
    await lockAssemblies(tx);
    await refuseDuplicateName(tx, name, null);
    const units = await loadAttachableUnits(tx, lines);
    const place = choosePlacement(units, input.placement, null);
    const row = await tx.rceLaborAssembly.create({
      data: {
        name,
        nameKey: assemblyNameKey(name),
        sectionId: place.sectionId,
        headingId: place.headingId,
        notes: input.notes ?? null,
        createdBy: by,
        lines: { create: lines.map((l, i) => ({ necaUnitId: l.necaUnitId, stableKey: units[i].stableKey, quantity: l.quantity, sortOrder: i })) },
      },
    });
    await writeHistory(
      [
        { entityType: "RceLaborAssembly", entityId: row.id, field: "assembly", oldValue: null, newValue: name },
        { entityType: "RceLaborAssembly", entityId: row.id, field: "lines", oldValue: null, newValue: linesSummary(units, lines) },
      ],
      by,
      tx,
    );
    return row.id;
  });
  return getAssembly(id);
}

export async function updateAssembly(id: string, input: ParsedAssemblyInput, by: string): Promise<AssemblyView> {
  await prisma.$transaction(async (tx) => {
    await lockAssemblies(tx);
    const row = await tx.rceLaborAssembly.findUnique({ where: { id }, include: { lines: { orderBy: { sortOrder: "asc" }, include: { unit: true } } } });
    if (!row) throw new AssemblyError(404, "That RCE Labor Assembly was not found.");
    if (row.voidedAt) {
      throw new AssemblyError(409, `This RCE Labor Assembly was voided on ${row.voidedAt.toISOString().slice(0, 10)} (${row.voidReason ?? "no reason recorded"}), so it cannot be edited. Create a new one instead.`);
    }
    const entries: HistoryEntry[] = [];
    const note = (field: string, before: string | null, after: string | null) => {
      if (before !== after) entries.push({ entityType: "RceLaborAssembly", entityId: id, field, oldValue: before, newValue: after });
    };
    const data: Prisma.RceLaborAssemblyUncheckedUpdateInput = {};
    if (input.name !== undefined) {
      await refuseDuplicateName(tx, input.name, id);
      data.nameKey = assemblyNameKey(input.name);
      if (input.name !== row.name) {
        data.name = input.name;
        note("name", row.name, input.name);
      }
    }
    if (input.notes !== undefined && input.notes !== row.notes) {
      data.notes = input.notes;
      note("notes", row.notes, input.notes);
    }
    // Placement and lines: both are checked against the units that will be attached when this edit is done.
    let units: UnitWithEdition[] | null = null;
    if (input.lines) units = await loadAttachableUnits(tx, input.lines);
    if (input.lines && units) {
      const before = row.lines.map((l) => `${l.unit.fullDescription} × ${l.quantity.toFixed()}`).join("; ");
      const after = linesSummary(units, input.lines);
      note("lines", before, after);
      const place = choosePlacement(units, input.placement, { sectionId: row.sectionId, headingId: row.headingId });
      data.sectionId = place.sectionId;
      data.headingId = place.headingId;
      await tx.rceLaborAssemblyLine.deleteMany({ where: { assemblyId: id } });
      await tx.rceLaborAssemblyLine.createMany({
        data: input.lines.map((l, i) => ({ assemblyId: id, necaUnitId: l.necaUnitId, stableKey: (units as UnitWithEdition[])[i].stableKey, quantity: l.quantity, sortOrder: i })),
      });
    } else if (input.placement) {
      // Placement alone: it must still be the heading of one of the units already attached.
      const attached = row.lines.map((l) => l.unit);
      const place = choosePlacement(attached.map((u) => ({ ...u, edition: { status: "active" } })), input.placement, null);
      data.sectionId = place.sectionId;
      data.headingId = place.headingId;
    }
    if ((data.sectionId !== undefined && data.sectionId !== row.sectionId) || (data.headingId !== undefined && data.headingId !== row.headingId)) {
      note(
        "placement",
        await placementText(tx, row.sectionId, row.headingId),
        await placementText(tx, (data.sectionId as string | undefined) ?? row.sectionId, data.headingId !== undefined ? (data.headingId as string | null) : row.headingId),
      );
    }
    await tx.rceLaborAssembly.update({ where: { id }, data });
    await writeHistory(entries, by, tx);
  });
  return getAssembly(id);
}

export async function voidAssembly(id: string, reasonRaw: unknown, by: string): Promise<AssemblyView> {
  const reason = typeof reasonRaw === "string" ? reasonRaw.trim() : "";
  if (reason === "") throw new AssemblyError(400, "Say why this RCE Labor Assembly is being voided.");
  if (reason.length > 2000) throw new AssemblyError(400, "Keep the reason under 2000 characters.");
  await prisma.$transaction(async (tx) => {
    await lockAssemblies(tx);
    const row = await tx.rceLaborAssembly.findUnique({ where: { id } });
    if (!row) throw new AssemblyError(404, "That RCE Labor Assembly was not found.");
    if (row.voidedAt) throw new AssemblyError(409, `This RCE Labor Assembly was already voided on ${row.voidedAt.toISOString().slice(0, 10)}.`);
    await tx.rceLaborAssembly.update({ where: { id }, data: { voidedAt: new Date(), voidedBy: by, voidReason: reason } });
    await writeHistory([{ entityType: "RceLaborAssembly", entityId: id, field: "voided", oldValue: row.name, newValue: reason }], by, tx);
  });
  return getAssembly(id);
}

// ─── Search ──────────────────────────────────────────────────────────────────────────────────────

export const SEARCH_EXTRA_LIMIT = 50;

export interface SearchAssembly extends AssemblyView {
  /** The id of the first NECA row in the results that sits in this assembly's heading (else its section): the assembly is shown just before it. null: after the NECA rows. */
  beforeUnitId: string | null;
}

const hasEvery = (haystack: string, tokens: string[]) => {
  const lower = haystack.toLowerCase();
  return tokens.every((t) => lower.includes(t.toLowerCase()));
};

/**
 * Live assemblies whose name, heading, section or attached rows' descriptions contain EVERY word (plain substring, like the NECA row
 * search), in the divisions searched, and the RCE labor units (own-hours units) whose description contains every word.
 */
export async function searchExtras(
  tokens: string[],
  divisions: number[] | null,
  units: Array<{ id: string; sectionId: string; headingId: string | null }>,
): Promise<{ assemblies: SearchAssembly[]; rceUnits: CompanyUnitView[] }> {
  if (tokens.length === 0) return { assemblies: [], rceUnits: [] };
  const rows = await prisma.rceLaborAssembly.findMany({
    where: { voidedAt: null, ...(divisions === null ? {} : { section: { division: { in: divisions } } }) },
    include: ASSEMBLY_INCLUDE,
  });
  const views = await assemblyViews(rows);
  const sectionOrder = new Map(rows.map((r) => [r.id, r.section.sortOrder]));
  const matched = views
    .filter((v) => hasEvery([v.name, v.placement.headingTitle ?? "", v.placement.sectionTitle, ...v.lines.map((l) => l.necaUnit.fullDescription)].join("\n"), tokens))
    .sort((a, b) => (sectionOrder.get(a.id) ?? 0) - (sectionOrder.get(b.id) ?? 0) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    .slice(0, SEARCH_EXTRA_LIMIT)
    .map((v): SearchAssembly => {
      const inHeading = v.placement.headingId ? units.find((u) => u.headingId === v.placement.headingId) : undefined;
      const before = inHeading ?? units.find((u) => u.sectionId === v.placement.sectionId);
      return { ...v, beforeUnitId: before?.id ?? null };
    });
  const company = await prisma.companyLaborUnit.findMany({ orderBy: [{ description: "asc" }, { id: "asc" }] });
  const rceUnits = company.filter((u: CompanyLaborUnit) => hasEvery(u.description, tokens)).slice(0, SEARCH_EXTRA_LIMIT).map(companyUnitView);
  return { assemblies: matched, rceUnits };
}
