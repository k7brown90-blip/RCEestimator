/**
 * The nightly copy of the commercial files to a second S3-compatible location (build plan D1). A pg-boss schedule in the
 * worker runs it once a night; it copies every object that is new or changed and leaves the rest. It never deletes at the
 * backup location, so a file removed from the CRM stays in the backup.
 *
 * "Changed" means the size differs or the source's modified time is not the one recorded on the backup's copy (the copy
 * stores the source's modified time as object metadata, since a copy's own modified time is always "now").
 *
 * When the BACKUP_S3_* variables are not all set, the run logs ONE warn SystemEvent - "Backup location not set up yet" -
 * and does nothing else.
 */
import { logSystemEvent } from "../services/systemEvents";
import type { ObjectStorage } from "./storage";
import { COMMERCIAL_LOG_SOURCE, errorFacts } from "./storageLog";

export const BACKUP_NOT_SET_UP_MESSAGE = "Backup location not set up yet";
/** Project files, and the NECA editions' source PDFs (M2) - the PDF behind an approved edition is as irreplaceable as a drawing. */
export const BACKUP_PREFIXES = ["projects/", "neca/"] as const;
export const BACKUP_PREFIX = BACKUP_PREFIXES[0];
const SOURCE_MODIFIED_KEY = "source-modified";

export interface BackupSummary {
  ran: boolean;
  copied: number;
  skipped: number;
  failed: number;
}

let running = false;

/**
 * One backup at a time (review fix 4): the queue is singleton with a 6-hour expiry and no automatic retry, and this flag
 * also refuses a second run in the same program. ANY failure - listing the source, or anything outside the per-object
 * try/catch below - writes an error SystemEvent before it is rethrown, so a failed night is never silent.
 */
export async function runBackup(source: ObjectStorage | null, destination: ObjectStorage | null): Promise<BackupSummary> {
  if (running) {
    logSystemEvent("warn", COMMERCIAL_LOG_SOURCE, "A backup is already running, so this one was not started.");
    return { ran: false, copied: 0, skipped: 0, failed: 0 };
  }
  running = true;
  try {
    return await copyAll(source, destination);
  } catch (err) {
    logSystemEvent("error", COMMERCIAL_LOG_SOURCE, "The nightly backup failed before it finished.", errorFacts(err));
    throw err;
  } finally {
    running = false;
  }
}

async function copyAll(source: ObjectStorage | null, destination: ObjectStorage | null): Promise<BackupSummary> {
  if (!destination) {
    logSystemEvent("warn", COMMERCIAL_LOG_SOURCE, BACKUP_NOT_SET_UP_MESSAGE);
    return { ran: false, copied: 0, skipped: 0, failed: 0 };
  }
  if (!source) {
    logSystemEvent("warn", COMMERCIAL_LOG_SOURCE, "File storage is not set up yet, so there is nothing to back up.");
    return { ran: false, copied: 0, skipped: 0, failed: 0 };
  }

  const summary: BackupSummary = { ran: true, copied: 0, skipped: 0, failed: 0 };
  const objects: Awaited<ReturnType<ObjectStorage["list"]>> = [];
  for (const prefix of BACKUP_PREFIXES) objects.push(...(await source.list(prefix)));
  for (const object of objects) {
    const modified = object.lastModified?.toISOString() ?? "";
    try {
      const existing = await destination.head(object.key);
      if (existing && existing.bytes === object.bytes && existing.metadata[SOURCE_MODIFIED_KEY] === modified) {
        summary.skipped += 1;
        continue;
      }
      const info = await source.head(object.key);
      const body = await source.get(object.key);
      await destination.put(object.key, body, {
        contentType: info?.contentType ?? undefined,
        metadata: { [SOURCE_MODIFIED_KEY]: modified },
      });
      summary.copied += 1;
    } catch (err) {
      summary.failed += 1;
      logSystemEvent("error", COMMERCIAL_LOG_SOURCE, `Backup of ${object.key} failed.`, errorFacts(err));
    }
  }
  logSystemEvent(
    summary.failed > 0 ? "warn" : "info",
    COMMERCIAL_LOG_SOURCE,
    `Nightly backup: ${summary.copied} copied, ${summary.skipped} already there, ${summary.failed} failed.`,
  );
  return summary;
}
