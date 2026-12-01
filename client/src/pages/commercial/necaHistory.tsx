import { useQuery } from "@tanstack/react-query";
import type { NecaHistoryRow } from "./necaApi";
import { describeNecaChange } from "./describeNecaChange";

/** The History list used on an edition's page and under Company units: who changed what, newest first. */
export function NecaHistoryList({ title, queryKey, load }: { title: string; queryKey: readonly unknown[]; load: () => Promise<NecaHistoryRow[]> }) {
  const { data: rows = [], isLoading, error } = useQuery({ queryKey, queryFn: load });
  return (
    <section className="card p-4" aria-label={title}>
      <h2 className="text-lg font-semibold">{title}</h2>
      {isLoading && <p className="mt-2 text-sm text-rce-muted">Loading…</p>}
      {error ? <p className="mt-2 text-sm text-red-600" role="alert">{(error as Error).message}</p> : null}
      {!isLoading && !error && rows.length === 0 && <p className="mt-2 text-sm text-rce-muted">Nothing recorded yet.</p>}
      <ul className="mt-2 divide-y divide-rce-border text-sm">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2" data-testid="neca-history-row">
            <span className="min-w-0 flex-1 break-words">{describeNecaChange(r)}</span>
            <span className="text-xs text-rce-muted">{r.by} · {new Date(r.at).toLocaleString()}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
