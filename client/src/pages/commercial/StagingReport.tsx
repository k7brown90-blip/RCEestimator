import { useState } from "react";
import { NECA_COUNT_TOLERANCE, NECA_READ_ONLY_TEXT, NECA_RETIRED_READ_ONLY_TEXT } from "../../../../shared/commercial/neca";
import { necaApi, type NecaEditionView, type NecaReport, type UnitRef } from "./necaApi";
import { differenceText } from "./necaKeys";
import { pageLabel, printedOf } from "./necaPages";
import { RepeatControls } from "./RepeatControls";

/**
 * The staging report: what the import found, and what still needs a person before the edition can be approved. Every page is named by its
 * PRINTED number (the one on the page of the manual) and is a button that opens Review on it. Lists are read from the rows themselves, so a
 * correction made in Review takes a row off them; each list says how many there are and pages on with "Show more".
 * A repeated key (ruling G12) can be confirmed or renamed here or in Review - the same control (RepeatControls) in both places.
 */
export function StagingReport({ edition, report, onOpenPage }: {
  edition: NecaEditionView;
  report: NecaReport;
  onOpenPage: (page: number, unitId?: string) => void;
}) {
  const withinTolerance = edition.countDifference !== null && edition.countDifference <= NECA_COUNT_TOLERANCE;
  const printed = report.printedPages;
  return (
    <section className="card space-y-5 p-4" aria-label="Staging report">
      <h2 className="text-lg font-semibold">Staging report</h2>

      <div data-testid="report-counts" className="rounded-md border border-rce-border p-3 text-sm">
        <p>
          Parser's count: <strong>{report.parserRows?.toLocaleString() ?? "—"}</strong> rows · independent count of the same PDF:{" "}
          <strong>{report.independentRows?.toLocaleString() ?? "—"}</strong> · difference <strong>{differenceText(edition.countDifference)}</strong>
        </p>
        <p className={withinTolerance ? "text-green-800" : "text-red-700"}>
          {withinTolerance ? "The two counts agree within 1%." : "The two counts differ by more than 1%, so this edition cannot be approved."}
        </p>
        <p className="text-xs text-rce-muted">{report.pdfPages} PDF pages, {report.tablePages} with labor tables · duplicate final keys: <strong data-testid="duplicate-final-keys">{report.duplicateFinalKeys}</strong> (must be 0)</p>
        {report.pagesWhereCountsDiffer.length > 0 && (
          <p className="mt-1 text-xs text-rce-muted">
            Pages where the two counts differ:{" "}
            {report.pagesWhereCountsDiffer.slice(0, 40).map((p) => (
              <PageLink key={p.page} pdfPage={p.page} printed={printedOf(printed, p.page)} onOpenPage={onOpenPage} suffix={` (${p.parser} vs ${p.independent})`} />
            ))}
            {report.pagesWhereCountsDiffer.length > 40 && " …"}
          </p>
        )}
      </div>

      <RepeatedKeys edition={edition} report={report} onOpenPage={onOpenPage} />

      <RowList key={`blank-${report.rowsWithBlankColumn.count}`} editionId={edition.id} flag="blank" title="Rows with a blank column" empty="No row has a blank column." list={report.rowsWithBlankColumn} onOpenPage={onOpenPage} />
      <RowList key={`desc-${report.nonAscendingRows.count}`} editionId={edition.id} flag="descending" title="Rows whose three columns do not rise" empty="Every row rises: Normal, then Difficult, then Very difficult." list={report.nonAscendingRows} onOpenPage={onOpenPage} />
      <RowList key={`nounit-${report.rowsWithoutKnownUnit.count}`} editionId={edition.id} flag="nounit" title="Rows with no known unit" empty="Every row has a unit." list={report.rowsWithoutKnownUnit} onOpenPage={onOpenPage} />

      <LowConfidence report={report} onOpenPage={onOpenPage} />

      <details>
        <summary className="cursor-pointer font-semibold">Rows per section ({report.rowsPerSection.length} sections)</summary>
        <p className="mt-1 text-xs text-rce-muted">
          By division: {Object.entries(report.rowsPerDivision).map(([d, n]) => `${d}: ${n.toLocaleString()}`).join(" · ")} · by unit: {Object.entries(report.unitBasisCounts).map(([u, n]) => `${u} ${n.toLocaleString()}`).join(" · ")}
        </p>
        <ul className="mt-1 divide-y divide-rce-border text-sm">
          {report.rowsPerSection.map((s) => (
            <li key={s.sectionId} className="flex flex-wrap justify-between gap-2 py-1">
              <span>{s.masterFormat} {s.title}</span>
              <span className="text-rce-muted">{s.rows.toLocaleString()} rows · printed pages {printedOf(printed, s.pageStart) ?? `(PDF ${s.pageStart})`}–{printedOf(printed, s.pageEnd) ?? `(PDF ${s.pageEnd})`}</span>
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}

function PageLink({ pdfPage, printed, onOpenPage, unitId, suffix }: { pdfPage: number; printed: number | null; onOpenPage: (page: number, unitId?: string) => void; unitId?: string; suffix?: string }) {
  const text = pageLabel(printed, pdfPage);
  return (
    <button className="mr-2 underline" type="button" onClick={() => onOpenPage(pdfPage, unitId)} aria-label={`Open ${text} in Review`}>
      {text.toLowerCase()}{suffix}
    </button>
  );
}

function LowConfidence({ report, onOpenPage }: { report: NecaReport; onOpenPage: (page: number, unitId?: string) => void }) {
  const [shown, setShown] = useState(100);
  const list = report.lowConfidencePages;
  return (
    <div>
      <h3 className="font-semibold">Low-confidence pages ({list.length})</h3>
      {list.length === 0 ? (
        <p className="text-sm text-rce-muted">No page was read with low confidence.</p>
      ) : (
        <>
          <ul className="mt-1 divide-y divide-rce-border text-sm">
            {list.slice(0, shown).map((p) => (
              <li key={p.page} className="py-1" data-testid="low-confidence-page">
                <PageLink pdfPage={p.page} printed={printedOf(report.printedPages, p.page)} onOpenPage={onOpenPage} /> confidence {p.confidence.toFixed(2)} — {p.issues.join("; ")}
              </li>
            ))}
          </ul>
          {list.length > shown && <button className="btn btn-secondary mt-1" type="button" onClick={() => setShown(shown + 100)}>Show more ({list.length - shown} more)</button>}
        </>
      )}
    </div>
  );
}

/** One list of rows with its true count, the first rows, and "Show more" for the rest (the server pages it). */
function RowList({ editionId, flag, title, empty, list, onOpenPage }: {
  editionId: string;
  flag: "blank" | "descending" | "nounit";
  title: string;
  empty: string;
  list: { count: number; rows: UnitRef[] };
  onOpenPage: (page: number, unitId?: string) => void;
}) {
  const [extra, setExtra] = useState<UnitRef[]>([]);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const rows = [...list.rows, ...extra];
  const more = async () => {
    setLoading(true);
    setProblem(null);
    try {
      const next = await necaApi.units(editionId, { flag, offset: rows.length });
      setExtra((e) => [...e, ...next.units.map((u) => ({ id: u.id, page: u.page, printedPage: u.printedPage, stableKey: u.stableKey, rowLabel: u.rowLabel, fullDescription: u.fullDescription }))]);
    } catch (err) {
      setProblem((err as Error).message);
    } finally {
      setLoading(false);
    }
  };
  return (
    <div>
      <h3 className="font-semibold">{title} ({list.count})</h3>
      {list.count === 0 ? (
        <p className="text-sm text-rce-muted">{empty}</p>
      ) : (
        <>
          <ul className="mt-1 divide-y divide-rce-border text-sm">
            {rows.map((r) => (
              <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-2 py-1" data-testid="report-row">
                <span className="min-w-0 flex-1 break-words">{r.fullDescription}</span>
                <PageLink pdfPage={r.page} printed={r.printedPage} unitId={r.id} onOpenPage={onOpenPage} />
              </li>
            ))}
          </ul>
          {problem && <p className="text-sm text-red-700" role="alert">{problem}</p>}
          {list.count > rows.length && (
            <button className="btn btn-secondary mt-1" type="button" onClick={() => void more()} disabled={loading}>
              {loading ? "Loading…" : `Show more (${(list.count - rows.length).toLocaleString()} more)`}
            </button>
          )}
        </>
      )}
    </div>
  );
}

function RepeatedKeys({ edition, report, onOpenPage }: { edition: NecaEditionView; report: NecaReport; onOpenPage: (page: number, unitId?: string) => void }) {
  const readOnly = edition.status === "staged" ? null : edition.status === "retired" ? NECA_RETIRED_READ_ONLY_TEXT : NECA_READ_ONLY_TEXT;
  return (
    <div>
      <h3 className="font-semibold">
        Repeated rows ({report.repeatedKeys.length}) <span className="font-normal text-rce-muted">— {edition.unconfirmedRepeats} unconfirmed</span>
      </h3>
      <p className="text-xs text-rce-muted">
        The manual prints these more than once (a possible missed sub-heading), so each repeat after the first was given its own number. Look at each beside the printed page in Review, then confirm it is as printed, or rename it. Approve stays unavailable until every one is done.
      </p>
      {readOnly && report.repeatedKeys.length > 0 && <p className="text-xs text-amber-800" data-testid="repeat-readonly">{readOnly}</p>}
      {report.repeatedKeys.length === 0 && <p className="text-sm text-rce-muted">No row repeats.</p>}
      <ul className="mt-1 space-y-3">
        {report.repeatedKeys.map((group) => (
          <li key={group.originalKey} className="rounded-md border border-rce-border p-2 text-sm" data-testid="repeated-key">
            <p className="break-words font-medium">{group.rows[0]?.description}</p>
            <ul className="mt-1 divide-y divide-rce-border">
              {group.rows.map((row) => (
                <li key={row.unitId} className="flex flex-wrap items-center justify-between gap-2 py-1">
                  <span className="min-w-0 flex-1 text-xs">
                    <PageLink pdfPage={row.page} printed={row.printedPage} unitId={row.unitId} onOpenPage={onOpenPage} />
                    {row.confirmed === null ? "the first one (nothing to confirm)" : "a repeat of the row above"}
                  </span>
                  {row.confirmed !== null && (
                    <RepeatControls
                      unitId={row.unitId}
                      confirmed={row.confirmed}
                      confirmedBy={row.confirmedBy}
                      stableKey={row.stableKey}
                      readOnly={readOnly}
                      label={`the repeated row on ${pageLabel(row.printedPage, row.page).toLowerCase()}`}
                    />
                  )}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </div>
  );
}
