/**
 * What the commercial module writes to the system log when the bucket misbehaves (build plan M1 review fix 3). Every storage
 * failure on upload / part / complete / download / remove is logged as an error with the error's name and message, and every
 * cleanup that is allowed to fail quietly (deleting a half-sent object, aborting a multipart upload) is logged as a warn -
 * nothing is swallowed. Only the error's own name and message are recorded, never settings or environment values.
 */
import { logSystemEvent } from "../services/systemEvents";

export const COMMERCIAL_LOG_SOURCE = "commercial";

export function errorFacts(err: unknown): { errorName: string; errorMessage: string } {
  if (err instanceof Error) return { errorName: err.name, errorMessage: err.message };
  return { errorName: "Error", errorMessage: typeof err === "string" ? err : "Unknown error" };
}

/** `action` finishes the sentence "File storage failed while ...", e.g. "storing part 2 of an upload". */
export function logStorageError(action: string, err: unknown, extra: Record<string, unknown> = {}): void {
  logSystemEvent("error", COMMERCIAL_LOG_SOURCE, `File storage failed while ${action}.`, { ...extra, ...errorFacts(err) });
}

/** A cleanup that failed. The caller carries on; the log says what was left behind. */
export function logStorageCleanupWarning(action: string, err: unknown, extra: Record<string, unknown> = {}): void {
  logSystemEvent("warn", COMMERCIAL_LOG_SOURCE, `Cleanup failed while ${action}; something may be left in storage.`, { ...extra, ...errorFacts(err) });
}

/** Run a cleanup and never let it throw: a failure is logged as a warn. */
export async function cleanupQuietly(action: string, fn: () => Promise<unknown>, extra: Record<string, unknown> = {}): Promise<void> {
  try {
    await fn();
  } catch (err) {
    logStorageCleanupWarning(action, err, extra);
  }
}
