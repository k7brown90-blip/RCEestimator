import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  NECA_READ_ONLY_TEXT,
  NECA_RETIRED_READ_ONLY_TEXT,
  NECA_UNIT_BASES,
  NECA_UNIT_BASIS_LABELS,
  unitBasisWords,
  type NecaUnitBasis,
} from "../../../../shared/commercial/neca";
import { useCan } from "../../lib/session";
import { ActionButton } from "./ActionButton";
import { HoursFields } from "./HoursFields";
import { hoursToSend, type HoursDraft } from "./hoursDraft";
import { HoursLine } from "./HoursLine";
import { necaApi, type NecaEditionView, type NecaHeadingView, type NecaSection, type NecaUnitView } from "./necaApi";
import { NECA_KEY, sourceKey, treeKey, unitsKey } from "./necaKeys";
import { pageLabel, pdfPageForPrinted } from "./necaPages";
import { OverrideControls } from "./OverrideControls";
import { RepeatControls } from "./RepeatControls";

export interface ReviewTarget {
  /** The PDF page to show. */
  page: number;
  unitId?: string;
}

/** The server's page size for rows (its default limit). */
const ROWS_PER_PAGE = 300;

interface Scope {
  sectionId?: string;
  headingId?: string;
  page?: number;
  printedPage?: number;
}

/**
 * Review: the tree of sections and headings, the rows under the one picked, the row being corrected, and the PDF page it was read from
 * beside them. Pages are named by the number PRINTED on them (the one Kyle reads off the manual); the viewer is moved to the matching PDF page.
 *  - "Correct this row" / "Save" is the only way to change a row's numbers, and only while the edition is staged (the server refuses it otherwise).
 *  - A repeated row has "Confirm" / "Rename" right there (RepeatControls), and "Next unconfirmed repeat" walks through them, one click each.
 *  - On an active edition the selected row has "Add override" (OverrideControls, the same control the search uses).
 */
export function ReviewPanel({ edition, target, onClose }: { edition: NecaEditionView; target: ReviewTarget | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const power = useCan("commercial_neca_import");
  const [scope, setScope] = useState<Scope>(() => (target ? { page: target.page } : {}));
  const [selectedUnit, setSelectedUnit] = useState<NecaUnitView | null>(null);
  const [pdfPage, setPdfPage] = useState<number>(target?.page ?? 1);
  const [pageText, setPageText] = useState("");
  const [pageProblem, setPageProblem] = useState<string | null>(null);
  const [nextNote, setNextNote] = useState<string | null>(null);
  const [seenTarget, setSeenTarget] = useState(target);
  /** Rows are shown ROWS_PER_PAGE at a time; a big section is paged with "Previous rows" / "More rows". */
  const [offset, setOffset] = useState(0);

  // A page opened from the staging report (again) moves Review to it.
  if (target !== seenTarget) {
    setSeenTarget(target);
    if (target) {
      setScope({ page: target.page });
      setSelectedUnit(null);
      setPdfPage(target.page);
      setOffset(0);
      setPageProblem(null);
    }
  }

  const { data: tree, isLoading: treeLoading, error: treeError } = useQuery({ queryKey: treeKey(edition.id), queryFn: () => necaApi.tree(edition.id) });
  const printedPages = tree?.printedPages;
  const { data: units, isLoading: unitsLoading, error: unitsError } = useQuery({
    queryKey: unitsKey(edition.id, { ...scope, offset }),
    queryFn: () => necaApi.units(edition.id, offset ? { ...scope, offset } : scope),
    enabled: Object.keys(scope).length > 0,
  });

  // The selected row is shown as the server last sent it (a save or a confirm refreshes the list), else as it was when picked.
  // (A row opened from the staging report is picked out of the list as soon as the list arrives.)
  const wantedId = selectedUnit?.id ?? target?.unitId ?? null;
  const selected = useMemo(() => units?.units.find((u) => u.id === wantedId) ?? selectedUnit, [units, wantedId, selectedUnit]);
  const pick = (u: NecaUnitView) => { setSelectedUnit(u); setPdfPage(u.page); };

  // The selected row is scrolled into view in the row list (a jump to a repeat lands on a row the list may not be showing).
  const rowList = useRef<HTMLUListElement>(null);
  const selectedId = selected?.id ?? null;
  useEffect(() => {
    const row = rowList.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    row?.scrollIntoView?.({ block: "nearest" });
  }, [selectedId, units]);

  const goToPage = (e: FormEvent) => {
    e.preventDefault();
    const text = pageText.trim();
    const n = Number(text);
    if (text === "" || !Number.isInteger(n) || n < 0) {
      setPageProblem("Type the page number printed on the page, like 159.");
      return;
    }
    const pdf = pdfPageForPrinted(printedPages, n);
    if (pdf === null) {
      setPageProblem(printedPages ? `No page of this edition prints the number ${n}.` : "The page list is still loading. Try again in a moment.");
      return;
    }
    setPageProblem(null);
    setScope({ printedPage: n });
    setOffset(0);
    setSelectedUnit(null);
    setPdfPage(pdf);
  };

  /** Steps FORWARD from the row on screen (`from`) to the next unconfirmed repeat in reading order, and back to the first after the last. */
  const jumpToNextRepeat = async (from: NecaUnitView | null) => {
    setNextNote(null);
    const next = await necaApi.units(edition.id, { flag: "unconfirmed" });
    const after = from ? next.units.find((r) => r.sortOrder > from.sortOrder) : undefined;
    const u = after ?? next.units[0];
    if (!u) {
      setNextNote("No repeated row is waiting for you.");
      void queryClient.invalidateQueries({ queryKey: NECA_KEY });
      return;
    }
    if (from && u.id === from.id) setNextNote("This is the only unconfirmed repeat left.");
    else if (from && !after) setNextNote("That was the last one in the book; back to the first unconfirmed repeat.");
    setScope({ page: u.page });
    setOffset(0);
    setSelectedUnit(u);
    setPdfPage(u.page);
  };
  const nextReason = edition.status !== "staged" ? "Repeated rows are confirmed before the edition is approved." : edition.unconfirmedRepeats === 0 ? "No repeated row is waiting for you." : null;

  return (
    <section className="card space-y-3 p-4" aria-label="Review">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 className="text-lg font-semibold">Review</h2>
        <div className="flex flex-wrap items-end gap-3">
          <form className="flex items-end gap-2" onSubmit={goToPage} aria-label="Go to a page">
            <label className="text-sm font-medium">Printed page
              <input className="field mt-1 w-24" inputMode="numeric" value={pageText} onChange={(e) => setPageText(e.target.value)} placeholder="159" />
            </label>
            <button className="btn btn-secondary" type="submit">Go to page</button>
          </form>
          <ActionButton variant="primary" reason={nextReason} onClick={() => void jumpToNextRepeat(selected)}>
            Next unconfirmed repeat{edition.unconfirmedRepeats > 0 && edition.status === "staged" ? ` (${edition.unconfirmedRepeats} left)` : ""}
          </ActionButton>
          <button className="btn btn-secondary" type="button" onClick={onClose}>Close review</button>
        </div>
      </div>
      {pageProblem && <p className="text-sm text-red-700" role="alert">{pageProblem}</p>}
      {nextNote && <p className="text-sm text-rce-muted">{nextNote}</p>}
      <div className="grid gap-4 xl:grid-cols-2">
        <div className="space-y-3">
          <SectionTree
            sections={tree?.sections ?? []}
            headings={tree?.headings ?? []}
            loading={treeLoading}
            error={treeError as Error | null}
            scope={scope}
            onPick={(s) => { setScope(s); setOffset(0); setSelectedUnit(null); setPageProblem(null); }}
          />
          <div>
            <h3 className="font-semibold">
              Rows {scope.printedPage !== undefined ? `on printed page ${scope.printedPage}` : scope.page ? `on ${pageLabel(printedPages?.[String(scope.page)] ?? null, scope.page).toLowerCase()}` : scope.headingId ? "under this heading" : scope.sectionId ? "in this section" : ""}
              {units ? ` (${units.total.toLocaleString()})` : ""}
            </h3>
            {Object.keys(scope).length === 0 && <p className="text-sm text-rce-muted">Pick a section or heading, or type a printed page and click "Go to page".</p>}
            {unitsLoading && <p className="text-sm text-rce-muted">Loading…</p>}
            {unitsError ? <p className="text-sm text-red-600" role="alert">{(unitsError as Error).message}</p> : null}
            <ul ref={rowList} className="mt-1 max-h-80 divide-y divide-rce-border overflow-y-auto rounded-md border border-rce-border text-sm" data-testid="review-rows">
              {units?.units.map((u) => (
                <li key={u.id}>
                  <button
                    type="button"
                    className={`flex w-full flex-wrap justify-between gap-2 px-2 py-1 text-left hover:bg-rce-accentBg ${u.id === selected?.id ? "bg-rce-accentBg" : ""}`}
                    onClick={() => pick(u)}
                    aria-pressed={u.id === selected?.id}
                  >
                    <span className="min-w-0 flex-1 break-words">{u.rowLabel}</span>
                    <span className="font-mono text-xs text-rce-muted">
                      {u.rawNormal ?? "—"} / {u.rawDifficult ?? "—"} / {u.rawVeryDifficult ?? "—"} {unitBasisWords(u.unitBasis)} · {pageLabel(u.printedPage, u.page).replace("Printed page", "printed page")}
                      {u.repeatConfirmed === false ? " · repeat? " : ""}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {units && units.total > ROWS_PER_PAGE && (
              <div className="mt-1 flex items-center gap-2 text-sm">
                <button className="btn btn-secondary" type="button" onClick={() => setOffset(Math.max(0, offset - ROWS_PER_PAGE))} disabled={offset === 0}>Previous rows</button>
                <span className="text-rce-muted">{offset + 1}–{Math.min(offset + ROWS_PER_PAGE, units.total)} of {units.total.toLocaleString()}</span>
                <button className="btn btn-secondary" type="button" onClick={() => setOffset(offset + ROWS_PER_PAGE)} disabled={offset + ROWS_PER_PAGE >= units.total}>More rows</button>
              </div>
            )}
          </div>
          {selected && (
            <CorrectRow
              key={selected.id}
              edition={edition}
              unit={selected}
              powerReason={power.allowed ? null : power.reason}
              onRepeatDone={() => void jumpToNextRepeat(selected)}
              onChanged={() => { void queryClient.invalidateQueries({ queryKey: NECA_KEY }); }}
            />
          )}
        </div>
        <NecaPdfPane editionId={edition.id} page={pdfPage} printed={printedPages?.[String(pdfPage)] ?? null} />
      </div>
    </section>
  );
}

function SectionTree({ sections, headings, loading, error, scope, onPick }: {
  sections: NecaSection[];
  headings: NecaHeadingView[];
  loading: boolean;
  error: Error | null;
  scope: Scope;
  onPick: (scope: Scope) => void;
}) {
  const [filter, setFilter] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return f ? sections.filter((s) => `${s.masterFormat} ${s.title}`.toLowerCase().includes(f)) : sections;
  }, [sections, filter]);
  return (
    <div>
      <h3 className="font-semibold">Sections and headings</h3>
      <label className="mt-1 block text-sm font-medium">Find a section
        <input className="field mt-1" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="a code or a word in the title" />
      </label>
      {loading && <p className="text-sm text-rce-muted">Loading…</p>}
      {error && <p className="text-sm text-red-600" role="alert">{error.message}</p>}
      <ul className="mt-1 max-h-72 divide-y divide-rce-border overflow-y-auto rounded-md border border-rce-border text-sm" data-testid="section-tree">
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

function CorrectRow({ edition, unit, powerReason, onRepeatDone, onChanged }: {
  edition: NecaEditionView;
  unit: NecaUnitView;
  powerReason: string | null;
  onRepeatDone: () => void;
  onChanged: () => void;
}) {
  const [label, setLabel] = useState(unit.rowLabel);
  const [basis, setBasis] = useState<NecaUnitBasis | "">((unit.unitBasis as NecaUnitBasis | null) ?? "");
  const [hours, setHours] = useState<HoursDraft>({ rawNormal: unit.rawNormal ?? "", rawDifficult: unit.rawDifficult ?? "", rawVeryDifficult: unit.rawVeryDifficult ?? "" });
  // A new label on an unconfirmed repeat IS telling it apart, so Save also confirms it and Review moves on to the next repeat (Kyle,
  // 2026-12-06: Save, then Confirm, then re-finding the page for every row was too many steps). "Undo confirm" still reverses the confirm.
  const save = useMutation({
    mutationFn: async () => {
      await necaApi.correctUnit(unit.id, { rowLabel: label.trim(), unitBasis: basis === "" ? null : basis, ...hoursToSend(hours) });
      const settles = unit.repeatConfirmed === false && label.trim() !== unit.rowLabel;
      if (settles) await necaApi.confirmRepeat(unit.id);
      return settles;
    },
    onSuccess: (settles) => { onChanged(); if (settles) onRepeatDone(); },
  });
  const locked = edition.status === "staged" ? null : edition.status === "retired" ? NECA_RETIRED_READ_ONLY_TEXT : NECA_READ_ONLY_TEXT;
  const submit = (e: FormEvent) => { e.preventDefault(); if (!locked) save.mutate(); };
  const overrideAddReason = edition.status === "active" ? null : edition.status === "staged" ? "An override can be added once the edition is approved (active)." : "This edition is retired, so it can take no new override.";

  return (
    <div className="space-y-3">
      <form className="space-y-3 rounded-md border border-rce-border bg-rce-surface p-3" onSubmit={submit} aria-label="Correct this row">
        <h3 className="font-semibold">Correct this row</h3>
        <p className="break-words text-xs text-rce-muted">{unit.fullDescription} · {pageLabel(unit.printedPage, unit.page)}</p>
        <label className="block text-sm font-medium">Label
          <input className="field mt-1" value={label} onChange={(e) => setLabel(e.target.value)} disabled={!!locked || save.isPending} maxLength={500} />
        </label>
        <label className="block text-sm font-medium">Unit basis
          <select className="field mt-1" value={basis} onChange={(e) => setBasis(e.target.value as NecaUnitBasis | "")} disabled={!!locked || save.isPending}>
            <option value="">(no unit printed)</option>
            {NECA_UNIT_BASES.map((b) => <option key={b} value={b}>{NECA_UNIT_BASIS_LABELS[b]}</option>)}
          </select>
        </label>
        <HoursFields idPrefix={`correct-${unit.id}`} value={hours} onChange={setHours} disabled={!!locked || save.isPending} />
        <div>
          <p className="text-xs font-semibold text-rce-muted">Worked out by the server after you save</p>
          <HoursLine hours={unit} unit={unit.unitBasis} />
        </div>
        {save.error && <p className="text-sm text-red-700" role="alert">{(save.error as Error).message}</p>}
        {save.isSuccess && !save.isPending && <p className="text-sm text-green-800">Saved.</p>}
        <ActionButton type="submit" variant="primary" reason={locked} busy={save.isPending}>{save.isPending ? "Saving…" : "Save"}</ActionButton>
      </form>

      {unit.repeatOriginalKey !== null && (
        <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3" data-testid="review-repeat">
          <h3 className="font-semibold">This row repeats</h3>
          <p className="text-xs">
            The manual prints this row more than once, so this later copy was given its own number. Look at the printed page. If it needs a different label, change the Label above and click Save: that confirms it too and moves on to the next repeat. If it is right as printed, click Confirm.
          </p>
          <RepeatControls
            unitId={unit.id}
            confirmed={unit.repeatConfirmed === true}
            confirmedBy={unit.repeatConfirmedBy}
            stableKey={unit.stableKey}
            readOnly={locked}
            label={`the repeated row on ${pageLabel(unit.printedPage, unit.page).toLowerCase()}`}
            onDone={onRepeatDone}
          />
        </div>
      )}

      <div className="space-y-2 rounded-md border border-rce-border p-3">
        <h3 className="font-semibold">Override</h3>
        <p className="text-xs text-rce-muted">A company override of this row's hours, with a reason. NECA's own numbers above never change.</p>
        <OverrideControls unit={unit} powerReason={powerReason} addReason={overrideAddReason} onChanged={onChanged} />
      </div>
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
