import { HOURS_COLUMN_WORDS } from "../../../../shared/commercial/assemblyHours";
import type { AssemblyView } from "./necaApi";

export const PICK_PLACEMENT_TEXT = "Pick where this is listed — the saved heading is no longer among the attached units' headings.";

export const ASSEMBLY_MISSING_TEXT = "This NECA row is not in the active edition — hours incomplete";

/** "Section 26 05 33 Sprocket Raceways · Sprocket Tube" - where the assembly is listed. */
export const listedUnder = (a: AssemblyView): string =>
  `Section ${a.placement.sectionCode} ${a.placement.sectionTitle}${a.placement.headingTitle ? ` · ${a.placement.headingTitle}` : ""}`;

/** Why the hours are not complete, in words (one sentence per cause); empty when they are. */
export function incompleteSentences(totals: AssemblyView["totals"]): string[] {
  const out: string[] = [];
  if (totals.missingLines > 0) {
    const named = totals.missing.map((m) => m.description).join("; ");
    out.push(`Hours incomplete — ${totals.missingLines} attached NECA ${totals.missingLines === 1 ? "row is" : "rows are"} not in the active edition${named ? `: ${named}` : ""}. No total is shown until ${totals.missingLines === 1 ? "it is" : "they are"} removed or replaced.`);
  }
  for (const column of ["normal", "difficult", "veryDifficult"] as const) {
    const lacking = totals.lacking.filter((l) => l.column === column);
    if (lacking.length > 0) out.push(`No ${HOURS_COLUMN_WORDS[column]} total — ${lacking.map((l) => l.description).join("; ")} has no ${HOURS_COLUMN_WORDS[column]} hours.`);
  }
  return out;
}
