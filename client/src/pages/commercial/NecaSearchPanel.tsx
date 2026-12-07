import { useQueryClient } from "@tanstack/react-query";
import { useCan } from "../../lib/session";
import type { NecaUnitView } from "./necaApi";
import { NecaSearchBox } from "./NecaSearchBox";
import { NecaUnitSummary } from "./NecaUnitSummary";
import { NECA_KEY } from "./necaKeys";
import { OverrideControls } from "./OverrideControls";
import { RceAssemblyCard } from "./RceAssemblyCard";
import { RceUnitCard } from "./RceUnitCard";

/**
 * Search the active edition's rows (the search itself is NecaSearchBox, which an assembly's "Attach a NECA unit" uses too). It opens on
 * Divisions 26 and 27; "All divisions" is one click away (R4). Each NECA result names its section and division and has the one override
 * control ("Add override", needing the power commercial_neca_import) - the NECA row's own numbers are never changed. A matching RCE Labor
 * Assembly shows beside the NECA rows of its kind, labelled; a matching RCE labor unit (own hours) shows after them. Both carry the same Edit / Void (Edit / Remove) as the RCE labor units list; Edit opens the one form in that section.
 */
export function NecaSearchPanel() {
  const queryClient = useQueryClient();
  const power = useCan("commercial_neca_import");
  const refresh = () => { void queryClient.invalidateQueries({ queryKey: NECA_KEY }); };

  return (
    <section className="card space-y-3 p-4" aria-label="Search NECA rows">
      <h2 className="text-lg font-semibold">Search NECA rows</h2>
      <NecaSearchBox
        renderUnit={(u) => <SearchResultRow key={u.id} unit={u} powerReason={power.allowed ? null : power.reason} onChanged={refresh} />}
        renderAssembly={(a) => <RceAssemblyCard key={a.id} assembly={a} actions />}
        renderRceUnit={(u) => <RceUnitCard key={u.id} unit={u} testId="search-rce-unit" />}
      />
    </section>
  );
}

function SearchResultRow({ unit, powerReason, onChanged }: { unit: NecaUnitView; powerReason: string | null; onChanged: () => void }) {
  return (
    <li className="space-y-2 py-3" data-testid="search-result">
      <NecaUnitSummary unit={unit} />
      <OverrideControls unit={unit} powerReason={powerReason} addReason={null} onChanged={onChanged} />
    </li>
  );
}
