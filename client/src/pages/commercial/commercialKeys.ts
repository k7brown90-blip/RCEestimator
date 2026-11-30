import { checkerSilent, JOB_POLL_MS, JOB_SLOW_POLL_MS } from "../../../../shared/commercial/constants";
import type { BidFileView, ComProjectView } from "./commercialApi";

export const COMMERCIAL_PROJECTS_KEY = ["commercial", "projects"] as const;
export const projectKey = (projectId: string) => ["commercial", "project", projectId] as const;
export const filesKey = (projectId: string) => ["commercial", "files", projectId] as const;
export const STORAGE_STATUS_KEY = ["commercial", "storage-status"] as const;
export const historyKey = (projectId: string) => ["commercial", "history", projectId] as const;

/** "1 Example Way · Exampleton, TN 37000" - whatever of the address was typed. */
export function addressLine(p: Pick<ComProjectView, "addressLine1" | "city" | "state" | "postalCode">): string {
  const cityState = [p.city, p.state].filter(Boolean).join(", ");
  return [p.addressLine1, [cityState, p.postalCode].filter(Boolean).join(" ")].filter(Boolean).join(" · ");
}

/** True while any file's check is still queued or running - the page then asks again every 2 seconds (build plan ruling G2). */
export function anyJobActive(files: BidFileView[] | undefined): boolean {
  return !!files?.some((f) => f.job && (f.job.state === "queued" || f.job.state === "running"));
}

/**
 * How long until the Files panel asks again (build plan ruling G2): every 2 seconds while a check is moving; every 30 seconds when a
 * check has been waiting to start for over a minute (the worker is not running - asking fast would change nothing); never once every
 * check is done or failed.
 */
export function pollIntervalFor(files: BidFileView[] | undefined, nowMs: number = Date.now()): number | false {
  if (!anyJobActive(files)) return false;
  if (files?.some((f) => checkerSilent(f.job, nowMs))) return JOB_SLOW_POLL_MS;
  return JOB_POLL_MS;
}
