import type { NecaHistoryRow } from "./necaApi";

const FIELD_WORDS: Record<string, string> = {
  rowLabel: "Label",
  unitBasis: "Unit basis",
  rawNormal: "Normal hours",
  rawDifficult: "Difficult hours",
  rawVeryDifficult: "Very difficult hours",
  stableKey: "Key",
  description: "Description",
  sourceNote: "Source note",
  evidence: "Evidence",
  effectiveFrom: "Effective from",
  effectiveTo: "Effective to",
};

const show = (v: string | null) => (v === null || v === "" ? "(blank)" : v);

/** One history row as a sentence ("who" and "when" are on the row itself). */
export function describeNecaChange(row: Pick<NecaHistoryRow, "entityType" | "field" | "oldValue" | "newValue" | "subject">): string {
  const { entityType, field, oldValue, newValue, subject } = row;
  const on = subject ? `${subject}: ` : "";
  if (entityType === "CompanyUnit" && field === "unit") {
    if (oldValue === null) return `Added the company unit "${newValue ?? ""}"`;
    if (newValue === null) return `Removed the company unit "${oldValue}"`;
    return `Company unit: ${oldValue} → ${newValue}`;
  }
  if (field === "edition") {
    if (oldValue === null) return `Edition ${newValue ?? ""}`;
    if (newValue === null) return `Edition ${oldValue}`;
    return `Edition: ${oldValue} → ${newValue}`;
  }
  if (field === "rows") return `Import finished: ${newValue ?? ""}`;
  if (field === "status") return `Edition status: ${oldValue ?? "—"} → ${newValue ?? "—"}`;
  if (field === "repeat") return `${on}Repeated key ${newValue ?? ""}`;
  if (field === "override") {
    if (oldValue === null) return `${on}Added an override — ${newValue ?? ""}`;
    if (newValue === null) return `${on}Removed an override — ${oldValue}`;
    return `${on}Changed an override — ${oldValue} → ${newValue}`;
  }
  return `${on}${FIELD_WORDS[field] ?? field}: ${show(oldValue)} → ${show(newValue)}`;
}
