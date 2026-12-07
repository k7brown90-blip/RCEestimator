import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { unitBasisWords } from "../../../../shared/commercial/neca";
import { ActionButton } from "./ActionButton";
import { necaApi, type NecaHeadingView, type NecaSection, type NecaUnitView } from "./necaApi";
import { sourceKey, treeKey, unitsKey } from "./necaKeys";
import { pageLabel, pdfPageForPrinted } from "./necaPages";

/** The server's page size for rows (its default limit). */
const ROWS_PER_PAGE = 300;

export interface BrowseScope {
  sectionId?: string;
  headingId?: string;
  page?: number;
  printedPage?: number;
}

export type NecaBrowserState = ReturnType<typeof useNecaBrowser>;

/**
 * The state of THE NECA browser: which section / heading / page is picked, the row picked, the PDF page shown. Review and an RCE Labor
 * Assembly's "Browse by section" both hold one (two doors, one tool). `preferredUnitId` is a row to pick out of the list as soon as it
 * arrives (Review opened on a row from the staging report).
 */
export function useNecaBrowser(editionId: string, start: { page: number } | null = null, preferredUnitId: string | null = null) {
  const [scope, setScope] = useState<BrowseScope>(() => (start ? { page: start.page } : {}));
  const [selectedUnit, setSelectedUnit] = useState<NecaUnitView | null>(null);
  const [pdfPage, setPdfPage] = useState<number>(start?.page ?? 1);
  const [pageProblem, setPageProblem] = useState<string | null>(null);
  /** Rows are shown ROWS_PER_PAGE at a time; a big section is paged with "Previous rows" / "More rows". */
  const [offset, setOffset] = useState(0);

  const tree = useQuery({ queryKey: treeKey(editionId), queryFn: () => necaApi.tree(editionId), enabled: editionId !== "" });
  const printedPages = tree.data?.printedPages;
  const units = useQuery({
    queryKey: unitsKey(editionId, { ...scope, offset }),
    queryFn: () => necaApi.units(editionId, offset ? { ...scope, offset } : scope),
    enabled: editionId !== "" && Object.keys(scope).length > 0,
  });

  // The selected row is shown as the server last sent it (a save or a confirm refreshes the list), else as it was when picked.
  const wantedId = selectedUnit?.id ?? preferredUnitId;
  const selected = useMemo(() => units.data?.units.find((u) => u.id === wantedId) ?? selectedUnit, [units.data, wantedId, selectedUnit]);

  return {
    editionId,
    scope,
    offset,
    setOffset,
    pdfPage,
    pageProblem,
    tree,
    printedPages,
    units,
    selected,
    /** A section or heading picked in the tree. */
    pickScope: (s: BrowseScope) => { setScope(s); setOffset(0); setSelectedUnit(null); setPageProblem(null); },
    /** A row clicked in the list: it is selected and the PDF moves to its page. */
    pick: (u: NecaUnitView) => { setSelectedUnit(u); setPdfPage(u.page); },
    /** Show the rows of one PDF page and that page (nothing selected). */
    showPage: (page: number) => { setScope({ page }); setSelectedUnit(null); setPdfPage(page); setOffset(0); setPageProblem(null); },
    /** Show a row on its page, selected. */
    showRow: (u: NecaUnitView) => { setScope({ page: u.page }); setOffset(0); setSelectedUnit(u); setPdfPage(u.page); },
    /** "Go to page" with the number PRINTED on the page. */
    goToPrinted: (text: string) => {
      const t = text.trim();
      const n = Number(t);
      if (t === "" || !Number.isInteger(n) || n < 0) { setPageProblem("Type the page number printed on the page, like 159."); return; }
      const pdf = pdfPageForPrinted(printedPages, n);
      if (pdf === null) { setPageProblem(printedPages ? `No page of this edition prints the number ${n}.` : "The page list is still loading. Try again in a moment."); return; }
      setPageProblem(null);
      setScope({ printedPage: n });
      setOffset(0);
      setSelectedUnit(null);
      setPdfPage(pdf);
    },
  };
}

/**
 * THE NECA browser: "Printed page" / "Go to page", the tree of sections and headings ("Find a section"), the rows under the one picked, and
 * the PDF page beside them. What happens to the picked row is the caller's (`renderSelected`): Review corrects it; an assembly attaches it.
 */
export function NecaBrowser({ browser, heading, actions, notice, renderSelected, rowNote }: {
  browser: NecaBrowserState;
  heading: ReactNode;
  /** Buttons beside "Go to page". */
  actions?: ReactNode;
  /** A line shown under the header (Review's "Next unconfirmed repeat" notes). */
  notice?: ReactNode;
  renderSelected?: (unit: NecaUnitView) => ReactNode;
  /** A short word after a row in the list (for example "attached"). */
  rowNote?: (unit: NecaUnitView) => string | null;
}) {
  const { scope, offset, units, selected, printedPages } = browser;
  const [pageText, setPageText] = useState("");

  // The selected row is scrolled into view in the row list (a jump to a row lands on one the list may not be showing).
  const rowList = useRef<HTMLUListElement>(null);
  const selectedId = selected?.id ?? null;
  useEffect(() => {
    const row = rowList.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    row?.scrollIntoView?.({ block: "nearest" });
  }, [selectedId, units.data]);

  const goToPage = (e: FormEvent) => { e.preventDefault(); e.stopPropagation(); browser.goToPrinted(pageText); };

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        {heading}
        <div className="flex flex-wrap items-end gap-3">
          <form className="flex items-end gap-2" onSubmit={goToPage} aria-label="Go to a page">
            <label className="text-sm font-medium">Printed page
              <input className="field mt-1 w-24" inputMode="numeric" value={pageText} onChange={(e) => setPageText(e.target.value)} placeholder="159" />
            </label>
            <button className="btn btn-secondary" type="submit">Go to page</button>
          </form>
          {actions}
        </div>
      </div>
      {browser.pageProblem && <p className="text-sm text-red-700" role="alert">{browser.pageProblem}</p>}
      {notice}
      <div className="grid gap-4 xl:grid-cols-2">
        <div className="space-y-3">
          <SectionTree
            sections={browser.tree.data?.sections ?? []}
            headings={browser.tree.data?.headings ?? []}
            loading={browser.tree.isLoading}
            error={browser.tree.error as Error | null}
            scope={scope}
            onPick={browser.pickScope}
          />
          <div>
            <h3 className="font-semibold">
              Rows {scope.printedPage !== undefined ? `on printed page ${scope.printedPage}` : scope.page ? `on ${pageLabel(printedPages?.[String(scope.page)] ?? null, scope.page).toLowerCase()}` : scope.headingId ? "under this heading" : scope.sectionId ? "in this section" : ""}
              {units.data ? ` (${units.data.total.toLocaleString()})` : ""}
            </h3>
            {Object.keys(scope).length === 0 && <p className="text-sm text-rce-muted">Pick a section or heading, or type a printed page and click "Go to page".</p>}
            {units.isLoading && <p className="text-sm text-rce-muted">Loading…</p>}
            {units.error ? <p className="text-sm text-red-600" role="alert">{(units.error as Error).message}</p> : null}
            <ul ref={rowList} className="mt-1 max-h-80 divide-y divide-rce-border overflow-y-auto rounded-md border border-rce-border text-sm" data-testid="review-rows">
              {units.data?.units.map((u) => {
                const note = rowNote?.(u) ?? null;
                return (
                  <li key={u.id}>
                    <button
                      type="button"
                      className={`flex w-full flex-wrap justify-between gap-2 px-2 py-1 text-left hover:bg-rce-accentBg ${u.id === selected?.id ? "bg-rce-accentBg" : ""}`}
                      onClick={() => browser.pick(u)}
                      aria-pressed={u.id === selected?.id}
                    >
                      <span className="min-w-0 flex-1 break-words">{u.rowLabel}{note ? <span className="ml-2 text-xs font-semibold text-green-800">{note}</span> : null}</span>
                      <span className="font-mono text-xs text-rce-muted">
                        {u.rawNormal ?? "—"} / {u.rawDifficult ?? "—"} / {u.rawVeryDifficult ?? "—"} {unitBasisWords(u.unitBasis)} · {pageLabel(u.printedPage, u.page).replace("Printed page", "printed page")}
                        {u.repeatConfirmed === false ? " · repeat? " : ""}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {units.data && units.data.total > ROWS_PER_PAGE && (
              <div className="mt-1 flex items-center gap-2 text-sm">
                <button className="btn btn-secondary" type="button" onClick={() => browser.setOffset(Math.max(0, offset - ROWS_PER_PAGE))} disabled={offset === 0}>Previous rows</button>
                <span className="text-rce-muted">{offset + 1}–{Math.min(offset + ROWS_PER_PAGE, units.data.total)} of {units.data.total.toLocaleString()}</span>
                <button className="btn btn-secondary" type="button" onClick={() => browser.setOffset(offset + ROWS_PER_PAGE)} disabled={offset + ROWS_PER_PAGE >= units.data.total}>More rows</button>
              </div>
            )}
          </div>
          {selected && renderSelected?.(selected)}
        </div>
        <NecaPdfPane editionId={browser.editionId} page={browser.pdfPage} printed={printedPages?.[String(browser.pdfPage)] ?? null} />
      </div>
    </>
  );
}

function SectionTree({ sections, headings, loading, error, scope, onPick }: {
  sections: NecaSection[];
  headings: NecaHeadingView[];
  loading: boolean;
  error: Error | null;
  scope: BrowseScope;
  onPick: (scope: BrowseScope) => void;
}) {
  const [filter, setFilter] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return f ? sections.filter((s) => `${s.masterFormat} ${s.title}`.toLowerCase().includes(f)) : sections;
  }, [sections, filter]);
  // Kyle, 2026-12-07: "I don't see a way to revert back and search all sections." Closes the open section, clears "Find a section" and puts
  // the list back at the top. The rows already shown stay until another section or heading is picked.
  const backToAll = () => {
    setOpen(null);
    setFilter("");
    if (list.current) list.current.scrollTop = 0;
  };
  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <h3 className="font-semibold">Sections and headings</h3>
        <ActionButton onClick={backToAll} reason={open === null && filter.trim() === "" ? "Showing all sections." : null}>Back to all sections</ActionButton>
      </div>
      <label className="mt-1 block text-sm font-medium">Find a section
        <input className="field mt-1" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="a code or a word in the title" />
      </label>
      {loading && <p className="text-sm text-rce-muted">Loading…</p>}
      {error && <p className="text-sm text-red-600" role="alert">{error.message}</p>}
      <ul ref={list} className="mt-1 max-h-72 divide-y divide-rce-border overflow-y-auto rounded-md border border-rce-border text-sm" data-testid="section-tree">
        {shown.map((s) => (
          <li key={s.id}>
            <button
              type="button"
              className={`flex w-full justify-between gap-2 px-2 py-1 text-left hover:bg-rce-accentBg ${scope.sectionId === s.id && !scope.headingId ? "bg-rce-accentBg" : ""}`}
              onClick={() => { setOpen(open === s.id ? null : s.id); onPick({ sectionId: s.id }); }}
              aria-expanded={open === s.id}
            >
              <span className="min-w-0 break-words">{s.masterFormat} {s.title}</span>
              <span className="text-xs text-rce-muted">{s.rowCount.toLocaleString()} rows</span>
            </button>
            {open === s.id && (
              <ul>
                {headings.filter((h) => h.sectionId === s.id).map((h) => (
                  <li key={h.id}>
                    <button
                      type="button"
                      className={`block w-full px-2 py-1 text-left text-xs hover:bg-rce-accentBg ${scope.headingId === h.id ? "bg-rce-accentBg" : ""}`}
                      style={{ paddingLeft: `${0.5 + h.depth * 0.9}rem` }}
                      onClick={() => onPick({ headingId: h.id })}
                    >
                      {h.title}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
        {!loading && shown.length === 0 && <li className="px-2 py-1 text-rce-muted">No section matches.</li>}
      </ul>
    </div>
  );
}

/**
 * The edition's source PDF, from the file the CRM streams (session in the header), shown by the browser's own PDF viewer at the page asked
 * for. The file is fetched once per visit and held in memory; nothing goes in a URL but the page number. The viewer is NOT remounted when the
 * page changes (only its #page changes) and is not tied to any query a save invalidates, so it keeps its zoom and place across Save and Confirm.
 */
export function NecaPdfPane({ editionId, page, printed }: { editionId: string; page: number; printed: number | null }) {
  // The query hands back a browser address for the fetched file. gcTime 0: when the pane closes the address is revoked below AND the
  // cache entry is dropped, so a later visit fetches again instead of reusing a revoked address.
  const { data: url, isLoading, error } = useQuery({
    queryKey: sourceKey(editionId),
    queryFn: async () => URL.createObjectURL(await necaApi.source(editionId)),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  return (
    <div className="space-y-2" aria-label="The printed page">
      <h3 className="font-semibold">The printed page — {pageLabel(printed, page)}</h3>
      {isLoading && <p className="text-sm text-rce-muted">Loading the PDF…</p>}
      {error ? <p className="text-sm text-red-600" role="alert">{(error as Error).message}</p> : null}
      {url && (
        <iframe
          key={url}
          title={`NECA manual, PDF page ${page}`}
          src={`${url}#page=${page}&view=FitH`}
          className="h-[75vh] w-full rounded-md border border-rce-border bg-white"
          data-testid="pdf-frame"
        />
      )}
    </div>
  );
}
