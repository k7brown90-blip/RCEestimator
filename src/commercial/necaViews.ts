/**
 * How NECA editions, rows, overrides and company units are shown to the CRM (build plan M2). Decimals leave the database as
 * exact strings - never floats. Raw hours print the way the manual prints them (two places at least); per-unit hours keep every
 * place they have.
 */
import type { CompanyLaborUnit, ComJob, NecaEdition, NecaLaborUnit, NecaOverride, Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { NECA_IMPORT_JOB, necaApproveBlockers, necaCountDifference, showHours } from "../../shared/commercial/neca";
import { jobView, type JobView } from "./jobs";
import { necaEditionInUse, parsedReport, unconfirmedRepeatCount } from "./necaGates";

type DecimalLike = Prisma.Decimal | null;

/** A stored decimal as its exact text, or null. */
export const dec = (value: DecimalLike): string | null => (value === null ? null : value.toFixed());

/** Raw hours as printed: "10" is shown "10.00", "0.045" stays "0.045". */
export const rawText = (value: DecimalLike): string | null => (value === null ? null : showHours(value.toFixed()));

export interface OverrideView {
  id: string;
  necaUnitId: string;
  rawNormal: string | null;
  rawDifficult: string | null;
  rawVeryDifficult: string | null;
  perUnitNormal: string | null;
  perUnitDifficult: string | null;
  perUnitVeryDifficult: string | null;
  reason: string;
  approvedBy: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  createdAt: string;
}

export function overrideView(o: NecaOverride): OverrideView {
  return {
    id: o.id,
    necaUnitId: o.necaUnitId,
    rawNormal: rawText(o.rawNormal),
    rawDifficult: rawText(o.rawDifficult),
    rawVeryDifficult: rawText(o.rawVeryDifficult),
    perUnitNormal: dec(o.perUnitNormal),
    perUnitDifficult: dec(o.perUnitDifficult),
    perUnitVeryDifficult: dec(o.perUnitVeryDifficult),
    reason: o.reason,
    approvedBy: o.approvedBy,
    effectiveFrom: o.effectiveFrom.toISOString(),
    effectiveTo: o.effectiveTo?.toISOString() ?? null,
    createdAt: o.createdAt.toISOString(),
  };
}

export interface NecaUnitView {
  id: string;
  editionId: string;
  sectionId: string;
  headingId: string | null;
  /** The heading this row is under, for the search results and the assembly screens. null where the caller did not look it up (or the row has none). */
  headingTitle: string | null;
  stableKey: string;
  rowLabel: string;
  fullDescription: string;
  unitBasis: string | null;
  divisor: number | null;
  rawNormal: string | null;
  rawDifficult: string | null;
  rawVeryDifficult: string | null;
  perUnitNormal: string | null;
  perUnitDifficult: string | null;
  perUnitVeryDifficult: string | null;
  /** The PDF's own page number. */
  page: number;
  /** The page number printed on that page of the manual (the one Kyle names rows by); null when the page prints none. */
  printedPage: number | null;
  /** The row's place in the manual's reading order ("Next unconfirmed repeat" steps forward from the row on screen by it). */
  sortOrder: number;
  /** The section this row is in, for the search results. null where the caller did not look it up. */
  sectionCode: string | null;
  sectionTitle: string | null;
  division: number | null;
  notes: string | null;
  revised: boolean;
  /** The key the manual printed more than once, when this row's key was numbered (ruling G12). */
  repeatOriginalKey: string | null;
  /** null for a row whose key was never repeated; otherwise whether a person confirmed or renamed it. */
  repeatConfirmed: boolean | null;
  repeatConfirmedBy: string | null;
  overrides: OverrideView[];
}

export function unitView(
  u: NecaLaborUnit,
  overrides: NecaOverride[] = [],
  section: { masterFormat: string; title: string; division: number | null } | null = null,
  headingTitle: string | null = null,
): NecaUnitView {
  return {
    id: u.id,
    editionId: u.editionId,
    sectionId: u.sectionId,
    headingId: u.headingId,
    headingTitle,
    stableKey: u.stableKey,
    rowLabel: u.rowLabel,
    fullDescription: u.fullDescription,
    unitBasis: u.unitBasis,
    divisor: u.divisor,
    rawNormal: rawText(u.rawNormal),
    rawDifficult: rawText(u.rawDifficult),
    rawVeryDifficult: rawText(u.rawVeryDifficult),
    perUnitNormal: dec(u.perUnitNormal),
    perUnitDifficult: dec(u.perUnitDifficult),
    perUnitVeryDifficult: dec(u.perUnitVeryDifficult),
    page: u.page,
    printedPage: u.printedPage,
    sortOrder: u.sortOrder,
    sectionCode: section?.masterFormat ?? null,
    sectionTitle: section?.title ?? null,
    division: section?.division ?? null,
    notes: u.notes,
    revised: u.revised,
    repeatOriginalKey: u.repeatOriginalKey,
    repeatConfirmed: u.repeatOriginalKey === null ? null : u.repeatConfirmedAt !== null,
    repeatConfirmedBy: u.repeatConfirmedBy,
    overrides: overrides.map(overrideView),
  };
}

/** A page of NECA rows as the CRM shows them: each with ITS overrides (every one, in the order added) and its section. */
export async function withOverrides(units: NecaLaborUnit[]): Promise<NecaUnitView[]> {
  if (units.length === 0) return [];
  const headingIds = [...new Set(units.map((u) => u.headingId).filter((h): h is string => h !== null))];
  const [overrides, sections, headings] = await Promise.all([
    prisma.necaOverride.findMany({ where: { necaUnitId: { in: units.map((u) => u.id) } }, orderBy: { createdAt: "asc" } }),
    prisma.necaSection.findMany({ where: { id: { in: [...new Set(units.map((u) => u.sectionId))] } }, select: { id: true, masterFormat: true, title: true, division: true } }),
    headingIds.length ? prisma.necaHeading.findMany({ where: { id: { in: headingIds } }, select: { id: true, title: true } }) : Promise.resolve([]),
  ]);
  const sectionOf = new Map(sections.map((s) => [s.id, s]));
  const headingOf = new Map(headings.map((h) => [h.id, h.title]));
  return units.map((u) => unitView(u, overrides.filter((o) => o.necaUnitId === u.id), sectionOf.get(u.sectionId) ?? null, u.headingId ? headingOf.get(u.headingId) ?? null : null));
}

export interface CompanyUnitView {
  id: string;
  description: string;
  unitBasis: string;
  divisor: number;
  rawNormal: string | null;
  rawDifficult: string | null;
  rawVeryDifficult: string | null;
  perUnitNormal: string | null;
  perUnitDifficult: string | null;
  perUnitVeryDifficult: string | null;
  sourceNote: string;
  evidence: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  createdBy: string;
  createdAt: string;
}

export function companyUnitView(u: CompanyLaborUnit): CompanyUnitView {
  return {
    id: u.id,
    description: u.description,
    unitBasis: u.unitBasis,
    divisor: u.divisor,
    rawNormal: rawText(u.rawNormal),
    rawDifficult: rawText(u.rawDifficult),
    rawVeryDifficult: rawText(u.rawVeryDifficult),
    perUnitNormal: dec(u.perUnitNormal),
    perUnitDifficult: dec(u.perUnitDifficult),
    perUnitVeryDifficult: dec(u.perUnitVeryDifficult),
    sourceNote: u.sourceNote,
    evidence: u.evidence,
    effectiveFrom: u.effectiveFrom.toISOString(),
    effectiveTo: u.effectiveTo?.toISOString() ?? null,
    createdBy: u.createdBy,
    createdAt: u.createdAt.toISOString(),
  };
}

export interface NecaEditionView {
  id: string;
  code: string;
  title: string;
  status: "staged" | "active" | "retired";
  sourceFileName: string;
  sourceBytes: number;
  importedAt: string;
  importedBy: string;
  approvedAt: string | null;
  approvedBy: string | null;
  retiredAt: string | null;
  retiredBy: string | null;
  /** The import job has written the rows. False while importing, and for an import that failed. */
  parsed: boolean;
  pageCount: number;
  parserRows: number | null;
  independentRows: number | null;
  /** |parser - independent| / independent, as a fraction (0.00065 is 0.065%). null when either count is missing. */
  countDifference: number | null;
  unitCount: number;
  unconfirmedRepeats: number;
  job: JobView | null;
  /** Why "Approve edition" is unavailable. Empty: it may be approved (the power is checked on its own). */
  approveBlockers: string[];
  /** Why "Retire edition" is unavailable (M3 fills this when a draft bid uses the edition). null: it may be retired. */
  retireBlocker: string | null;
}

export async function latestImportJob(editionId: string): Promise<ComJob | null> {
  return prisma.comJob.findFirst({ where: { subjectType: "NecaEdition", subjectId: editionId, kind: NECA_IMPORT_JOB }, orderBy: { createdAt: "desc" } });
}

export async function necaEditionView(e: NecaEdition, job?: ComJob | null): Promise<NecaEditionView> {
  const importJob = job === undefined ? await latestImportJob(e.id) : job;
  const parsed = e.parsedAt !== null;
  const [unitCount, unconfirmedRepeats] = parsed
    ? await Promise.all([prisma.necaLaborUnit.count({ where: { editionId: e.id } }), unconfirmedRepeatCount(prisma, e.id)])
    : [0, 0];
  const stored = parsedReport(e.reportJson);
  const blockers = necaApproveBlockers({
    status: e.status,
    parsed,
    unconfirmedRepeats,
    duplicateFinalKeys: stored?.report.duplicateFinalKeys.length ?? 0,
    parserRows: e.parserRowCount,
    independentRows: e.independentRowCount,
  });
  return {
    id: e.id,
    code: e.code,
    title: e.title,
    status: e.status,
    sourceFileName: e.sourceFileName,
    sourceBytes: e.sourceBytes,
    importedAt: e.importedAt.toISOString(),
    importedBy: e.importedBy,
    approvedAt: e.approvedAt?.toISOString() ?? null,
    approvedBy: e.approvedBy,
    retiredAt: e.retiredAt?.toISOString() ?? null,
    retiredBy: e.retiredBy,
    parsed,
    pageCount: e.pageCount,
    parserRows: e.parserRowCount,
    independentRows: e.independentRowCount,
    countDifference: necaCountDifference(e.parserRowCount, e.independentRowCount),
    unitCount,
    unconfirmedRepeats,
    job: importJob ? jobView(importJob) : null,
    approveBlockers: blockers,
    retireBlocker: e.status === "active" ? (await necaEditionInUse(e.id)).reason : null,
  };
}
