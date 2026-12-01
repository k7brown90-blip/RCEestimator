import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { formatBytes } from "../../../../shared/commercial/constants";
import { NECA_STATUS_LABELS } from "../../../../shared/commercial/neca";
import { useCan } from "../../lib/session";
import { ActionButton } from "./ActionButton";
import { EditionActions } from "./EditionActions";
import { ImportEditionForm } from "./ImportEditionForm";
import { necaApi } from "./necaApi";
import { differenceText, importStatusText, NECA_EDITIONS_KEY, necaPollInterval } from "./necaKeys";

/** Commercial -> NECA labor units -> the editions: "Import edition", and one row per edition with Open / Review and its lifecycle buttons. */
export function EditionsPanel() {
  const power = useCan("commercial_neca_import");
  const [importing, setImporting] = useState(false);
  const { data: editions = [], isLoading, error } = useQuery({
    queryKey: NECA_EDITIONS_KEY,
    queryFn: necaApi.editions,
    refetchInterval: (q) => necaPollInterval(q.state.data),
  });

  const anyQueued = editions.some((e) => e.job?.state === "queued" && !e.parsed);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!anyQueued) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, [anyQueued]);

  return (
    <section className="card space-y-3 p-4" aria-label="Editions">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Editions</h2>
        <ActionButton variant="primary" reason={power.allowed ? null : power.reason} onClick={() => setImporting(true)} busy={importing}>Import edition</ActionButton>
      </div>
      {importing && <ImportEditionForm onClose={() => setImporting(false)} />}
      {isLoading && <p className="text-sm text-rce-muted">Loading…</p>}
      {error ? <p className="text-sm text-red-600" role="alert">{(error as Error).message}</p> : null}
      {!isLoading && !error && editions.length === 0 && <p className="text-sm text-rce-muted">No edition yet. Click "Import edition" and choose the NECA manual PDF.</p>}
      <ul className="divide-y divide-rce-border">
        {editions.map((e) => (
          <li key={e.id} className="space-y-2 py-3" data-testid="edition-row">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div className="min-w-0">
                <p className="font-medium">
                  {e.code}{" "}
                  <span className="ml-1 rounded bg-rce-accentBg px-2 py-0.5 text-xs font-semibold" data-testid="edition-status">{NECA_STATUS_LABELS[e.status]}</span>
                </p>
                <p className="text-sm text-rce-muted">{e.title} · {e.sourceFileName} ({formatBytes(e.sourceBytes)}) · imported by {e.importedBy}</p>
              </div>
              {/* One button per edition: "Review" lands on the staging report with Review open and in view; an edition that is not read yet has only its page ("Open"). */}
              {e.parsed ? (
                <Link className="btn btn-primary" to={`/commercial/neca/editions/${e.id}?review=1`} aria-label={`Review ${e.code}`}>Review</Link>
              ) : (
                <Link className="btn btn-secondary" to={`/commercial/neca/editions/${e.id}`} aria-label={`Open ${e.code}`}>Open</Link>
              )}
            </div>
            <p className={`text-sm ${e.job?.state === "failed" && !e.parsed ? "text-red-700" : "text-rce-muted"}`} data-testid="edition-import-status">
              {importStatusText(e, now)}
              {e.parsed && e.parserRows !== null && e.independentRows !== null && ` · parser ${e.parserRows.toLocaleString()} rows, independent count ${e.independentRows.toLocaleString()} (${differenceText(e.countDifference)} apart)`}
            </p>
            {!e.parsed && e.job && (e.job.state === "running" || e.job.state === "queued") && (
              <progress className="w-full" max={100} value={e.job.progress} aria-label={`Import progress for ${e.code}`} />
            )}
            <EditionActions edition={e} />
          </li>
        ))}
      </ul>
    </section>
  );
}
