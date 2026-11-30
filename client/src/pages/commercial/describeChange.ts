import { PROJECT_FIELD_LABELS } from "../../../../shared/commercial/constants";
import type { ComHistoryRow } from "./commercialApi";

const WORK_TYPE_WORDS: Record<string, string> = { NEW_CONSTRUCTION: "New construction", REMODEL: "Remodel", MIXED: "New construction and remodel" };

/** One history row as a sentence: who did what is the row's own "by"; this is the "what". */
export function describeChange(row: Pick<ComHistoryRow, "field" | "oldValue" | "newValue">): string {
  const { field, oldValue, newValue } = row;
  if (field === "project") return `Created the project "${newValue ?? ""}"`;
  if (field === "files") {
    if (oldValue === null && newValue !== null) return `Added the file ${newValue}`;
    if (newValue === null && oldValue !== null) return `Removed the file ${oldValue}`;
    return `Changed a file: ${oldValue ?? "—"} → ${newValue ?? "—"}`;
  }
  if (field === "fileKind") {
    // Stored as "<file name>: <Kind>" on each side; shown as "Kind of E-sheets.pdf: Specs → Drawings".
    const split = (v: string | null) => {
      const text = v ?? "";
      const at = text.lastIndexOf(": ");
      return at < 0 ? { name: text, kind: "" } : { name: text.slice(0, at), kind: text.slice(at + 2) };
    };
    const before = split(oldValue);
    const after = split(newValue);
    return `Kind of ${after.name || before.name}: ${before.kind || "—"} → ${after.kind || "—"}`;
  }
  if (field === "status") return newValue === "ARCHIVED" ? "Archived the project" : newValue === "ACTIVE" ? "Restored the project" : `Status: ${oldValue ?? "—"} → ${newValue ?? "—"}`;
  const label = PROJECT_FIELD_LABELS[field] ?? field;
  const show = (v: string | null) => (v === null ? "(blank)" : field === "workType" ? WORK_TYPE_WORDS[v] ?? v : v);
  return `${label}: ${show(oldValue)} → ${show(newValue)}`;
}
