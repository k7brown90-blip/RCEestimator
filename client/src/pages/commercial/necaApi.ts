/**
 * Commercial estimating (build plan M2): the NECA screens' calls to the CRM server. Every call goes through the CRM (C0 ruling 1d) -
 * the PDF the Review screen shows is streamed by the CRM, with the session in the header, never in a URL.
 */
import { apiBase, authHeaders, request } from "../../lib/api";
import type { ComJobStateName } from "../../../../shared/commercial/constants";
import type { HoursColumn, HoursTriple } from "../../../../shared/commercial/assemblyHours";
import type { NecaEditionStatusName, NecaUnitBasis } from "../../../../shared/commercial/neca";

export interface NecaJobView {
  id: string;
  kind: string;
  state: ComJobStateName;
  progress: number;
  message: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface NecaEditionView {
  id: string;
  code: string;
  title: string;
  status: NecaEditionStatusName;
  sourceFileName: string;
  sourceBytes: number;
  importedAt: string;
  importedBy: string;
  approvedAt: string | null;
  approvedBy: string | null;
  retiredAt: string | null;
  retiredBy: string | null;
  parsed: boolean;
  pageCount: number;
  parserRows: number | null;
  independentRows: number | null;
  countDifference: number | null;
  unitCount: number;
  unconfirmedRepeats: number;
  job: NecaJobView | null;
  approveBlockers: string[];
  retireBlocker: string | null;
}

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

export interface NecaUnitView {
  id: string;
  editionId: string;
  sectionId: string;
  headingId: string | null;
  /** The heading this row is under (null where the server did not look it up, or the row has none). */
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
  /** The page number printed on that page of the manual - the one Kyle names rows by. null: the page prints none. */
  printedPage: number | null;
  /** The row's place in the manual's reading order. */
  sortOrder: number;
  sectionCode: string | null;
  sectionTitle: string | null;
  division: number | null;
  notes: string | null;
  revised: boolean;
  repeatOriginalKey: string | null;
  repeatConfirmed: boolean | null;
  repeatConfirmedBy: string | null;
  overrides: OverrideView[];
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

export interface NecaSection {
  id: string;
  masterFormat: string;
  title: string;
  division: number | null;
  parentMasterFormat: string | null;
  pageStart: number;
  pageEnd: number;
  rowCount: number;
}

export interface NecaHeadingView {
  id: string;
  sectionId: string;
  parentId: string | null;
  title: string;
  depth: number;
  page: number;
  kind: string;
}

export interface UnitRef {
  id: string;
  page: number;
  printedPage: number | null;
  stableKey: string;
  rowLabel: string;
  fullDescription: string;
}

export interface RepeatedRow {
  unitId: string;
  page: number;
  printedPage: number | null;
  stableKey: string;
  description: string;
  /** null on the first row (it kept the key); otherwise whether a person confirmed or renamed it. */
  confirmed: boolean | null;
  confirmedBy: string | null;
}

export interface NecaReport {
  parserRows: number | null;
  independentRows: number | null;
  pdfPages: number;
  tablePages: number;
  unitBasisCounts: Record<string, number>;
  rowsPerDivision: Record<string, number>;
  rowsPerSection: Array<{ sectionId: string; masterFormat: string; title: string; division: number | null; rows: number; pageStart: number; pageEnd: number }>;
  rowsWithBlankColumn: { count: number; rows: UnitRef[] };
  nonAscendingRows: { count: number; rows: UnitRef[] };
  rowsWithoutKnownUnit: { count: number; rows: UnitRef[] };
  lowConfidencePages: Array<{ page: number; confidence: number; issues: string[] }>;
  reviewLines: Array<{ page: number; readAs: string; text: string }>;
  pagesWhereCountsDiffer: Array<{ page: number; parser: number; independent: number }>;
  repeatedKeys: Array<{ originalKey: string; label: string; rows: RepeatedRow[] }>;
  duplicateFinalKeys: number;
  rowListLimit: number;
  /** PDF page -> the page number printed on it. */
  printedPages: Record<string, number>;
}

export interface NecaHistoryRow {
  id: string;
  entityType: string;
  field: string;
  oldValue: string | null;
  newValue: string | null;
  by: string;
  at: string;
  subject: string | null;
}

export interface AssemblyLineView {
  id: string;
  stableKey: string;
  /** The NECA row the hours come from (newest active edition); the row it was attached from when that edition has none (then `missing`). */
  necaUnit: NecaUnitView;
  /** In single units of the row's basis, as typed. */
  quantity: string;
  missing: boolean;
  overridden: boolean;
  /** Hours for ONE unit of the row's basis. */
  perUnit: HoursTriple;
  /** perUnit x quantity. */
  lineHours: HoursTriple;
  blankColumns: HoursColumn[];
}

export interface AssemblyView {
  id: string;
  name: string;
  notes: string | null;
  placement: { sectionId: string; headingId: string | null; sectionCode: string; sectionTitle: string; division: number | null; headingTitle: string | null };
  lines: AssemblyLineView[];
  totals: HoursTriple & {
    complete: boolean;
    lacking: Array<{ column: HoursColumn; lineId: string; description: string }>;
    missingLines: number;
    /** Those lines, named. While any exists every column total is null. */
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

/** A search hit that is an assembly: shown just before the NECA row `beforeUnitId` (null: after the NECA rows). */
export interface SearchAssembly extends AssemblyView {
  beforeUnitId: string | null;
}

export interface AssemblyInput {
  name?: string;
  notes?: string | null;
  /** Where it is listed: the heading (and its section) of one of the attached units. */
  headingId?: string | null;
  sectionId?: string;
  lines?: Array<{ necaUnitId: string; quantity: string }>;
}

export interface NecaSearchResult {
  editionId: string | null;
  editionCode: string | null;
  divisions: number[] | null;
  units: NecaUnitView[];
  total: number;
  truncated: boolean;
  /** RCE Labor Assemblies that match (each with the row it goes before), and RCE labor units whose description matches. */
  assemblies?: SearchAssembly[];
  rceUnits?: CompanyUnitView[];
}

/** What "Correct this row" sends. Per-unit hours are never sent: the server works them out. */
export interface UnitCorrection {
  rowLabel?: string;
  unitBasis?: NecaUnitBasis | null;
  rawNormal?: string | null;
  rawDifficult?: string | null;
  rawVeryDifficult?: string | null;
}

export interface HoursInput {
  rawNormal: string | null;
  rawDifficult: string | null;
  rawVeryDifficult: string | null;
}

export interface CompanyUnitInput extends HoursInput {
  description: string;
  unitBasis: NecaUnitBasis;
  sourceNote: string;
  evidence: string | null;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
}

export interface OverrideInput extends HoursInput {
  reason: string;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
}

const json = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });
const base = "/commercial/neca";

export const necaApi = {
  editions: () => request<NecaEditionView[]>(`${base}/editions`),
  edition: (id: string) => request<NecaEditionView>(`${base}/editions/${id}`),
  report: (id: string) => request<{ edition: NecaEditionView; report: NecaReport | null }>(`${base}/editions/${id}/report`),
  tree: (id: string) => request<{ sections: NecaSection[]; headings: NecaHeadingView[]; printedPages: Record<string, number> }>(`${base}/editions/${id}/tree`),
  units: (id: string, params: { sectionId?: string; headingId?: string; page?: number; printedPage?: number; flag?: string; offset?: number }) => {
    const query = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") query.set(k, String(v));
    return request<{ total: number; units: NecaUnitView[] }>(`${base}/editions/${id}/units${query.size ? `?${query}` : ""}`);
  },
  history: (id: string) => request<NecaHistoryRow[]>(`${base}/editions/${id}/history`),

  /** The edition's source PDF, through the CRM (session in the header), as a Blob the Review screen shows. */
  source: async (id: string): Promise<Blob> => {
    const response = await fetch(`${apiBase()}${base}/editions/${id}/source`, { headers: authHeaders() });
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { error?: string } | null;
      throw new Error(body?.error ?? `The PDF could not be loaded (${response.status}).`);
    }
    return response.blob();
  },

  correctUnit: (unitId: string, input: UnitCorrection) => request<NecaUnitView>(`${base}/units/${unitId}`, { method: "PATCH", body: JSON.stringify(input) }),
  confirmRepeat: (unitId: string) => request<NecaUnitView>(`${base}/units/${unitId}/confirm-repeat`, { method: "POST" }),
  renameRepeat: (unitId: string, stableKey: string) => request<NecaUnitView>(`${base}/units/${unitId}/rename-repeat`, json({ stableKey })),
  /** "Undo confirm": a confirmed or renamed repeat goes back to unconfirmed (a rename gets its numbered key back). */
  unconfirmRepeat: (unitId: string) => request<NecaUnitView>(`${base}/units/${unitId}/unconfirm-repeat`, { method: "POST" }),

  approve: (id: string) => request<NecaEditionView>(`${base}/editions/${id}/approve`, { method: "POST" }),
  retire: (id: string) => request<NecaEditionView>(`${base}/editions/${id}/retire`, { method: "POST" }),
  discard: (id: string) => request<void>(`${base}/editions/${id}`, { method: "DELETE" }),

  search: (params: { q: string; divisions: "default" | "all"; editionId?: string }) => {
    const query = new URLSearchParams({ q: params.q });
    if (params.divisions === "all") query.set("divisions", "all");
    if (params.editionId) query.set("editionId", params.editionId);
    return request<NecaSearchResult>(`${base}/search?${query}`);
  },

  companyUnits: () => request<CompanyUnitView[]>(`${base}/company-units`),
  companyHistory: () => request<NecaHistoryRow[]>(`${base}/company-units/history`),
  createCompanyUnit: (input: CompanyUnitInput) => request<CompanyUnitView>(`${base}/company-units`, json(input)),
  updateCompanyUnit: (id: string, input: Partial<CompanyUnitInput>) => request<CompanyUnitView>(`${base}/company-units/${id}`, { method: "PATCH", body: JSON.stringify(input) }),
  removeCompanyUnit: (id: string) => request<void>(`${base}/company-units/${id}`, { method: "DELETE" }),

  assemblies: (voided = false) => request<AssemblyView[]>(`${base}/rce-assemblies${voided ? "?voided=1" : ""}`),
  assembly: (id: string) => request<AssemblyView>(`${base}/rce-assemblies/${id}`),
  createAssembly: (input: AssemblyInput) => request<AssemblyView>(`${base}/rce-assemblies`, json(input)),
  updateAssembly: (id: string, input: AssemblyInput) => request<AssemblyView>(`${base}/rce-assemblies/${id}`, { method: "PATCH", body: JSON.stringify(input) }),
  voidAssembly: (id: string, reason: string) => request<AssemblyView>(`${base}/rce-assemblies/${id}/void`, json({ reason })),

  addOverride: (unitId: string, input: OverrideInput) => request<OverrideView>(`${base}/units/${unitId}/overrides`, json(input)),
  updateOverride: (id: string, input: Partial<OverrideInput>) => request<OverrideView>(`${base}/overrides/${id}`, { method: "PATCH", body: JSON.stringify(input) }),
  removeOverride: (id: string) => request<void>(`${base}/overrides/${id}`, { method: "DELETE" }),
};
