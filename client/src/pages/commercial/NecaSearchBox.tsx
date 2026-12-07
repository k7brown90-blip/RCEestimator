import { Fragment, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { NECA_DEFAULT_DIVISIONS } from "../../../../shared/commercial/neca";
import { necaApi, type CompanyUnitView, type NecaUnitView, type SearchAssembly } from "./necaApi";
import { NECA_EDITIONS_KEY, NECA_KEY } from "./necaKeys";

type Scope = "default" | "all";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The ONE NECA row search: the box, the Search button, the "All divisions" switch, the edition picker when several are active, the count and
 * the list. It opens on Divisions 26 and 27 (R4); every word typed must be in the row's description. What each result row shows and does is
 * the caller's: the NECA page's "Search NECA rows" adds the override controls and shows the RCE Labor Assemblies and RCE labor units that
 * match (an assembly sits just before the NECA row it goes before), and an assembly's "Attach a NECA unit" adds its "Attach to this assembly"
 * button and shows NECA rows only (`renderAssembly` / `renderRceUnit` left out). Two places, one search.
 */
export function NecaSearchBox({ renderUnit, renderAssembly, renderRceUnit, newestEditionOnly = false, placeholder = "for example: sprocket 3/4" }: {
  renderUnit: (unit: NecaUnitView) => ReactNode;
  renderAssembly?: (assembly: SearchAssembly) => ReactNode;
  renderRceUnit?: (unit: CompanyUnitView) => ReactNode;
  /** Always search the newest active edition and offer no Edition picker (an assembly's hours are read from that edition only). */
  newestEditionOnly?: boolean;
  placeholder?: string;
}) {
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<Scope>("default");
  const [picked, setPicked] = useState<string>("");

  const { data: editions = [] } = useQuery({ queryKey: NECA_EDITIONS_KEY, queryFn: necaApi.editions });
  const active = editions.filter((e) => e.status === "active").sort((a, b) => (b.approvedAt ?? "").localeCompare(a.approvedAt ?? ""));

  const { data: result, isFetching, error } = useQuery({
    queryKey: [...NECA_KEY, "search", query, scope, newestEditionOnly ? `newest:${active[0]?.id ?? ""}` : picked],
    queryFn: () => necaApi.search({ q: query, divisions: scope, editionId: newestEditionOnly ? active[0]?.id : picked || undefined }),
    enabled: query.trim() !== "" && (!newestEditionOnly || active.length > 0),
  });

  const submit = (e: FormEvent) => { e.preventDefault(); e.stopPropagation(); setQuery(text.trim()); };

  const assemblies = renderAssembly ? result?.assemblies ?? [] : [];
  const rceUnits = renderRceUnit ? result?.rceUnits ?? [] : [];
  const shownIds = new Set(result?.units.map((u) => u.id));
  // An assembly goes just before its NECA row; one with no row to go before (or whose row is not in this list) goes after the NECA rows.
  const before = (unitId: string) => assemblies.filter((a) => a.beforeUnitId === unitId);
  const after = assemblies.filter((a) => a.beforeUnitId === null || !shownIds.has(a.beforeUnitId));
  const extras = [
    assemblies.length > 0 ? plural(assemblies.length, "RCE Labor Assembly", "RCE Labor Assemblies") : null,
    rceUnits.length > 0 ? plural(rceUnits.length, "RCE labor unit", "RCE labor units") : null,
  ].filter((t): t is string => t !== null);

  return (
    <>
      {active.length === 0 ? (
        <p className="text-sm text-rce-muted">Search reads an approved edition. None is active yet - import one under Commercial → NECA labor units and click "Approve edition".</p>
      ) : (
        <>
          <form className="flex flex-wrap items-end gap-2" onSubmit={submit} role="search">
            <label className="min-w-48 flex-1 text-sm font-medium">
              Search
              <input className="field mt-1" value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} />
            </label>
            <button className="btn btn-primary" type="submit">Search</button>
            {active.length > 1 && !newestEditionOnly && (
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
          {result.total === 0
            ? extras.length === 0 ? "No rows match." : "No NECA rows match."
            : `${plural(result.total, "row", "rows")} in ${result.editionCode}${result.truncated ? ` (showing the first ${result.units.length})` : ""}.`}
          {extras.length > 0 ? ` ${extras.join(" and ")} also ${extras.length === 1 && (assemblies.length + rceUnits.length) === 1 ? "matches" : "match"}.` : ""}
        </p>
      )}
      <ul className="divide-y divide-rce-border">
        {result?.units.map((u) => (
          <Fragment key={u.id}>
            {before(u.id).map((a) => <Fragment key={`assembly-${a.id}`}>{renderAssembly?.(a)}</Fragment>)}
            {renderUnit(u)}
          </Fragment>
        ))}
        {after.map((a) => <Fragment key={`assembly-${a.id}`}>{renderAssembly?.(a)}</Fragment>)}
        {rceUnits.map((u) => <Fragment key={`rce-${u.id}`}>{renderRceUnit?.(u)}</Fragment>)}
      </ul>
    </>
  );
}
