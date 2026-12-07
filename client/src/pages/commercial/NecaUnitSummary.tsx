import type { NecaUnitView } from "./necaApi";
import { HoursLine } from "./HoursLine";
import { pageLabel } from "./necaPages";

/**
 * One NECA row as people read it: the full description, where it is in the manual, and its three printed columns with the unit in words.
 * Used by the NECA search results and by a Price Book item's "NECA unit" (the picked row and the search results there).
 */
export function NecaUnitSummary({ unit }: { unit: NecaUnitView }) {
  return (
    <>
      <div className="min-w-0">
        <p className="break-words font-medium" data-testid="neca-unit-description">{unit.fullDescription}</p>
        <p className="text-xs text-rce-muted" data-testid="search-where">
          {unit.sectionCode ? `Section ${unit.sectionCode} ${unit.sectionTitle ?? ""}` : "Section not named"}
          {unit.division !== null ? ` · Division ${unit.division}` : ""} · {pageLabel(unit.printedPage, unit.page)}
        </p>
      </div>
      <HoursLine hours={unit} unit={unit.unitBasis} />
    </>
  );
}
