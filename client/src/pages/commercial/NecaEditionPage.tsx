import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { PageHeader } from "../../components/PageHeader";
import { NECA_STATUS_LABELS, NECA_STILL_IMPORTING_TEXT } from "../../../../shared/commercial/neca";
import { ActionButton } from "./ActionButton";
import { CommercialAccess } from "./CommercialAccess";
import { EditionActions } from "./EditionActions";
import { necaApi } from "./necaApi";
import { editionHistoryKey, editionKey, importActive, importStatusText, necaPollInterval, reportKey } from "./necaKeys";
import { NecaHistoryList } from "./necaHistory";
import { ReviewPanel, type ReviewTarget } from "./ReviewPanel";
import { StagingReport } from "./StagingReport";

/**
 * One NECA edition: its staging report, "Review" (the tree beside the printed page, correcting a row), its lifecycle buttons and its
 * History. Click path from the Dashboard: Commercial (menu) -> NECA labor units -> the edition's "Open" (or "Review", which opens it
 * with Review already showing).
 */
export function NecaEditionPage() {
  return (
    <CommercialAccess>
      <EditionView />
    </CommercialAccess>
  );
}

function EditionView() {
  const { editionId = "" } = useParams();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [reviewing, setReviewing] = useState(params.get("review") === "1");
  const [target, setTarget] = useState<ReviewTarget | null>(null);
  const reviewRef = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(() => Date.now());

  const { data: edition, isLoading, error } = useQuery({
    queryKey: editionKey(editionId),
    queryFn: () => necaApi.edition(editionId),
    // Every 2 seconds while the import moves; every 30 seconds when the worker has been silent for a minute (as the list does); never when settled.
    refetchInterval: (q) => necaPollInterval(q.state.data ? [q.state.data] : undefined),
  });
  const parsed = edition?.parsed === true;
  const { data: reportData, error: reportError } = useQuery({
    queryKey: reportKey(editionId),
    queryFn: () => necaApi.report(editionId),
    enabled: parsed,
  });

  const moving = importActive(edition);
  useEffect(() => {
    if (!moving) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, [moving]);

  const showReview = () => {
    setReviewing(true);
    setTimeout(() => reviewRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" }), 50);
  };
  const openPage = (page: number, unitId?: string) => {
    setTarget({ page, unitId });
    showReview();
  };

  // "Review" on the editions list lands here with ?review=1: bring the Review panel into view as soon as it exists.
  const scrolled = useRef(false);
  const panelShown = reviewing && parsed;
  useEffect(() => {
    if (panelShown && !scrolled.current && params.get("review") === "1") {
      scrolled.current = true;
      reviewRef.current?.scrollIntoView?.({ block: "start" });
    }
  }, [panelShown, params]);

  if (isLoading) return <p className="text-sm text-rce-muted">Loading…</p>;
  if (error || !edition) return <p className="text-sm text-red-600" role="alert">{(error as Error | null)?.message ?? "That edition was not found."}</p>;

  return (
    <div className="space-y-5 pb-24">
      <PageHeader
        title={edition.code}
        subtitle={`${edition.title} — ${NECA_STATUS_LABELS[edition.status]}`}
        backTo="/commercial/neca"
        backLabel="NECA labor units"
        actions={
          <>
            {/* Always "Review": it opens the panel if it is closed and takes you to it. The panel has its own "Close review". */}
            <ActionButton variant="primary" reason={parsed ? null : NECA_STILL_IMPORTING_TEXT} onClick={showReview}>Review</ActionButton>
            <EditionActions edition={edition} onDiscarded={() => navigate("/commercial/neca")} />
          </>
        }
      />

      {edition.status === "active" && (
        <p className="rounded-md border border-green-300 bg-green-50 px-3 py-2 text-sm text-green-900">
          This edition is Active and read-only{edition.approvedBy ? ` — approved by ${edition.approvedBy}` : ""}. NECA's numbers cannot be edited; use "Add override" on a row in the search instead.
        </p>
      )}
      {edition.status === "retired" && <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">This edition is retired and read-only.</p>}

      {!parsed && (
        <section className="card space-y-2 p-4" aria-label="Import progress">
          <h2 className="text-lg font-semibold">Import</h2>
          <p className={`text-sm ${edition.job?.state === "failed" ? "text-red-700" : "text-rce-muted"}`} data-testid="edition-import-status">{importStatusText(edition, now)}</p>
          {edition.job && (edition.job.state === "running" || edition.job.state === "queued") && <progress className="w-full" max={100} value={edition.job.progress} aria-label="Import progress" />}
          {edition.job?.state === "failed" && <p className="text-sm text-rce-muted">Click "Discard staged edition" to remove it, then import again.</p>}
        </section>
      )}

      {parsed && reportError ? <p className="text-sm text-red-600" role="alert">{(reportError as Error).message}</p> : null}
      {parsed && reportData?.report && <StagingReport edition={reportData.edition} report={reportData.report} onOpenPage={openPage} />}

      {reviewing && parsed && (
        <div ref={reviewRef}>
          <ReviewPanel edition={edition} target={target} onClose={() => setReviewing(false)} />
        </div>
      )}

      <NecaHistoryList title="History" queryKey={editionHistoryKey(editionId)} load={() => necaApi.history(editionId)} />
    </div>
  );
}
