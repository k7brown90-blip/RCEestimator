import { useQuery } from "@tanstack/react-query";
import { commercialApi } from "./commercialApi";
import { describeChange } from "./describeChange";
import { historyKey } from "./commercialKeys";

/** The project's "History" panel (build plan E10): every create, edit, archive, restore and file add or remove, newest first. */
export function HistoryPanel({ projectId }: { projectId: string }) {
  const { data: rows = [], isLoading, error } = useQuery({
    queryKey: historyKey(projectId),
    queryFn: () => commercialApi.history(projectId),
  });
  return (
    <section className="card p-4" aria-label="History">
      <h2 className="text-lg font-semibold">History</h2>
      {isLoading && <p className="mt-2 text-sm text-rce-muted">Loading…</p>}
      {error ? <p className="mt-2 text-sm text-red-600" role="alert">{(error as Error).message}</p> : null}
      {!isLoading && !error && rows.length === 0 && <p className="mt-2 text-sm text-rce-muted">Nothing recorded yet.</p>}
      <ul className="mt-2 divide-y divide-rce-border text-sm">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2" data-testid="history-row">
            <span className="min-w-0 flex-1 break-words">{describeChange(r)}</span>
            <span className="text-xs text-rce-muted">{r.by} · {new Date(r.at).toLocaleString()}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
