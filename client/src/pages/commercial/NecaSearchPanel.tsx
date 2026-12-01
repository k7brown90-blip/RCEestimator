import { useState } from "react";
import type { FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { NECA_DEFAULT_DIVISIONS } from "../../../../shared/commercial/neca";
import { useCan } from "../../lib/session";
import { HoursLine } from "./HoursLine";
import { necaApi, type NecaUnitView } from "./necaApi";
import { NECA_EDITIONS_KEY, NECA_KEY } from "./necaKeys";
import { pageLabel } from "./necaPages";
import { OverrideControls } from "./OverrideControls";

type Scope = "default" | "all";

/**
 * Search the active edition's rows. It opens on Divisions 26 and 27; "All divisions" is one click away (R4). Every word typed must be in the
 * row's description ("sprocket 3/4"). Each result names its section and division and has the one override control ("Add override", needing
 * the power commercial_neca_import) - the NECA row's own numbers are never changed.
 */
export function NecaSearchPanel() {
  const queryClient = useQueryClient();
  const power = useCan("commercial_neca_import");
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<Scope>("default");
  const [picked, setPicked] = useState<string>("");

  const { data: editions = [] } = useQuery({ queryKey: NECA_EDITIONS_KEY, queryFn: necaApi.editions });
  const active = editions.filter((e) => e.status === "active").sort((a, b) => (b.approvedAt ?? "").localeCompare(a.approvedAt ?? ""));

  const { data: result, isFetching, error } = useQuery({
    queryKey: [...NECA_KEY, "search", query, scope, picked],
    queryFn: () => necaApi.search({ q: query, divisions: scope, editionId: picked || undefined }),
    enabled: query.trim() !== "",
  });

  const submit = (e: FormEvent) => { e.preventDefault(); setQuery(text.trim()); };
  const refresh = () => { void queryClient.invalidateQueries({ queryKey: NECA_KEY }); };

  return (
    <section className="card space-y-3 p-4" aria-label="Search NECA rows">
      <h2 className="text-lg font-semibold">Search NECA rows</h2>
      {active.length === 0 ? (
        <p className="text-sm text-rce-muted">Search reads an approved edition. None is active yet - import one and click "Approve edition".</p>
      ) : (
        <>
          <form className="flex flex-wrap items-end gap-2" onSubmit={submit} role="search">
            <label className="min-w-48 flex-1 text-sm font-medium">
              Search
              <input className="field mt-1" value={text} onChange={(e) => setText(e.target.value)} placeholder="for example: sprocket 3/4" />
            </label>
            <button className="btn btn-primary" type="submit">Search</button>
            {active.length > 1 && (
              <label className="text-sm font-medium">
                Edition
                <select className="field mt-1" value={picked} onChange={(e) => setPicked(e.target.value)} aria-label="Edition to search">
                  <option value="">Newest ({active[0].code})</option>
                  {active.map((e) => <option key={e.id} value={e.id}>{e.code}</option>)}
                </select>
              </label>
            )}
          </form>
          <p className="text-sm text-rce-muted" data-testid="search-scope">
            {scope === "default" ? `Searching Divisions ${NECA_DEFAULT_DIVISIONS[0]} and ${NECA_DEFAULT_DIVISIONS[1]}. ` : "Searching all divisions. "}
            <button className="underline" type="button" onClick={() => setScope(scope === "default" ? "all" : "default")}>
              {scope === "default" ? "All divisions" : `Back to Divisions ${NECA_DEFAULT_DIVISIONS[0]} and ${NECA_DEFAULT_DIVISIONS[1]}`}
            </button>
          </p>
        </>
      )}
      {error ? <p className="text-sm text-red-600" role="alert">{(error as Error).message}</p> : null}
      {isFetching && <p className="text-sm text-rce-muted">Searching…</p>}
      {result && query && !isFetching && (
        <p className="text-sm text-rce-muted" data-testid="search-count">
          {result.total === 0 ? "No rows match." : `${result.total} ${result.total === 1 ? "row" : "rows"} in ${result.editionCode}${result.truncated ? ` (showing the first ${result.units.length})` : ""}.`}
        </p>
      )}
      <ul className="divide-y divide-rce-border">
        {result?.units.map((u) => (
          <SearchResultRow key={u.id} unit={u} powerReason={power.allowed ? null : power.reason} onChanged={refresh} />
        ))}
      </ul>
    </section>
  );
}

function SearchResultRow({ unit, powerReason, onChanged }: { unit: NecaUnitView; powerReason: string | null; onChanged: () => void }) {
  return (
    <li className="space-y-2 py-3" data-testid="search-result">
      <div className="min-w-0">
        <p className="break-words font-medium">{unit.fullDescription}</p>
        <p className="text-xs text-rce-muted" data-testid="search-where">
          {unit.sectionCode ? `Section ${unit.sectionCode} ${unit.sectionTitle ?? ""}` : "Section not named"}
          {unit.division !== null ? ` · Division ${unit.division}` : ""} · {pageLabel(unit.printedPage, unit.page)}
        </p>
      </div>
      <HoursLine hours={unit} unit={unit.unitBasis} />
      <OverrideControls unit={unit} powerReason={powerReason} addReason={null} onChanged={onChanged} />
    </li>
  );
}
