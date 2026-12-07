import { checkerSilent, JOB_POLL_MS, JOB_SLOW_POLL_MS } from "../../../../shared/commercial/constants";
import { NECA_IMPORT_NOT_RUNNING_TEXT } from "../../../../shared/commercial/neca";
import type { NecaEditionView } from "./necaApi";

/** Every NECA query starts with this, so one invalidate refreshes whatever a change touched. */
export const NECA_KEY = ["commercial", "neca"] as const;
export const NECA_EDITIONS_KEY = [...NECA_KEY, "editions"] as const;
export const editionKey = (id: string) => [...NECA_KEY, "edition", id] as const;
export const reportKey = (id: string) => [...NECA_KEY, "report", id] as const;
export const treeKey = (id: string) => [...NECA_KEY, "tree", id] as const;
export const unitsKey = (id: string, scope: object) => [...NECA_KEY, "units", id, scope] as const;
export const editionHistoryKey = (id: string) => [...NECA_KEY, "history", id] as const;
/** NOT under NECA_KEY: a save or a confirm invalidates every NECA query, and the 25 MB PDF must not be fetched again (nor the viewer lose its place) because of it. */
export const sourceKey = (id: string) => ["commercial-neca-source", id] as const;
export const COMPANY_UNITS_KEY = [...NECA_KEY, "company-units"] as const;
export const ASSEMBLIES_KEY = [...NECA_KEY, "assemblies"] as const;
export const ASSEMBLIES_VOIDED_KEY = [...NECA_KEY, "assemblies-voided"] as const;
export const COMPANY_HISTORY_KEY = [...NECA_KEY, "company-history"] as const;

/** An edition whose import is still moving (queued or running). */
export function importActive(e: NecaEditionView | undefined): boolean {
  return !!e && !e.parsed && (e.job?.state === "queued" || e.job?.state === "running");
}

/**
 * How long until the page asks again (build plan ruling G2): every 2 seconds while an import is moving; every 30 seconds when an import has waited
 * over a minute to start (the worker is not running - asking fast would change nothing); never once nothing is moving.
 */
export function necaPollInterval(editions: NecaEditionView[] | undefined, nowMs: number = Date.now()): number | false {
  const moving = (editions ?? []).filter(importActive);
  if (moving.length === 0) return false;
  if (moving.some((e) => e.job && checkerSilent(e.job, nowMs))) return JOB_SLOW_POLL_MS;
  return JOB_POLL_MS;
}

/** 0.00065 -> "0.065%". */
export function differenceText(fraction: number | null): string {
  if (fraction === null) return "n/a";
  return `${Number((fraction * 100).toFixed(3))}%`;
}

/** What the import is doing, in words: waiting, the page it is on, done, or why it failed. */
export function importStatusText(e: NecaEditionView, nowMs: number): string {
  if (e.parsed) return `${e.unitCount.toLocaleString()} rows read from ${e.pageCount} pages`;
  const job = e.job;
  if (!job) return "Waiting to start";
  if (job.state === "failed") return `Import failed — ${job.message ?? "no reason was recorded"}`;
  if (job.state === "queued") return checkerSilent(job, nowMs) ? NECA_IMPORT_NOT_RUNNING_TEXT : "Waiting to start";
  return `${job.message ?? "Reading…"} (${job.progress}%)`;
}
