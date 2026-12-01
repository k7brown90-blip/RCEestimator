/**
 * The worker's housekeeping (build plan M1 review fix 2b): nothing in the commercial module may sit "Checking…" or "Uploading…"
 * forever. Every few minutes this
 *   - fails a check job that has been `running` longer than the check's expiry (the worker died or hung mid-check);
 *   - fails a check job that has been `queued` for more than 10 minutes (nothing picked it up);
 *   - aborts an upload that is still `open` and untouched for 24 hours (the person closed the page), freeing the parts in the bucket;
 *   - cleans up an upload stuck `completing` for over an hour (the web program died between claiming it and finishing): the bucket's
 *     upload is aborted and, if no file record points at the object, the object is deleted; the row is marked aborted.
 * Each failure carries a plain sentence the file's row shows. Importable by tests; it must not import src/app.ts or src/server.ts.
 */
import { prisma } from "../lib/prisma";
import {
  FILE_CHECK_EXPIRE_SECONDS,
  FILE_CHECK_JOB,
  QUEUED_JOB_FAIL_AFTER_MS,
  UPLOAD_ABANDON_AFTER_MS,
  UPLOAD_COMPLETING_STALE_MS,
} from "../../shared/commercial/constants";
import { NECA_IMPORT_EXPIRE_SECONDS, NECA_IMPORT_JOB } from "../../shared/commercial/neca";
import type { ObjectStorage } from "./storage";
import { logStorageCleanupWarning } from "./storageLog";

export const STUCK_RUNNING_MESSAGE = "The check took too long and was stopped. The file is stored and can be downloaded.";
export const STUCK_QUEUED_MESSAGE = "The file checker did not pick this up within 10 minutes. The file is stored and can be downloaded.";

export const STUCK_IMPORT_RUNNING_MESSAGE = "The import took too long and was stopped. Discard this edition and import it again.";
export const STUCK_IMPORT_QUEUED_MESSAGE = "The import worker did not pick this up in time. Discard this edition and import it again.";
/**
 * A NECA import waits behind a running one (one parse at a time). If the running one died, the queue holds its place until pg-boss expires it
 * after NECA_IMPORT_EXPIRE_SECONDS - so a waiting import is failed only after that, plus this margin. Any shorter and the next import would be
 * failed on screen for the previous one's death.
 */
export const IMPORT_QUEUED_MARGIN_MS = 10 * 60_000;
/** A NECA object nobody owns is given this long before it is removed (an upload or a discard may be mid-flight). */
export const ORPHAN_GRACE_MS = 2 * 60 * 60_000;

export interface SweepSummary {
  runningFailed: number;
  queuedFailed: number;
  uploadsAborted: number;
  /** NECA PDFs under neca/ that no edition and no open upload owned (left by a discard whose bucket delete failed), removed. */
  orphansRemoved?: number;
}

export async function sweepStaleWork(storage: ObjectStorage | null, now: Date = new Date()): Promise<SweepSummary> {
  const runningCutoff = new Date(now.getTime() - FILE_CHECK_EXPIRE_SECONDS * 1000);
  const queuedCutoff = new Date(now.getTime() - QUEUED_JOB_FAIL_AFTER_MS);
  const uploadCutoff = new Date(now.getTime() - UPLOAD_ABANDON_AFTER_MS);

  const running = await prisma.comJob.updateMany({
    where: { kind: FILE_CHECK_JOB, state: "running", startedAt: { lt: runningCutoff } },
    data: { state: "failed", message: STUCK_RUNNING_MESSAGE, finishedAt: now },
  });
  const queued = await prisma.comJob.updateMany({
    where: { kind: FILE_CHECK_JOB, state: "queued", createdAt: { lt: queuedCutoff } },
    data: { state: "failed", message: STUCK_QUEUED_MESSAGE, finishedAt: now },
  });

  // A NECA import is given 30 minutes, not 3 (it reads ~500 pages), so its cutoffs are its own. A job whose edition ALREADY has its rows
  // (parsedAt) finished its work and only lost its last status write: it is settled as done, never failed.
  const importRunningCutoff = new Date(now.getTime() - NECA_IMPORT_EXPIRE_SECONDS * 1000);
  const importQueuedCutoff = new Date(now.getTime() - (NECA_IMPORT_EXPIRE_SECONDS * 1000 + IMPORT_QUEUED_MARGIN_MS));
  let importRunningFailed = 0;
  let importQueuedFailed = 0;
  const staleImports = await prisma.comJob.findMany({
    where: {
      kind: NECA_IMPORT_JOB,
      OR: [
        { state: "running", startedAt: { lt: importRunningCutoff } },
        { state: "queued", createdAt: { lt: importQueuedCutoff } },
      ],
    },
  });
  for (const job of staleImports) {
    const edition = await prisma.necaEdition.findUnique({ where: { id: job.subjectId }, select: { parsedAt: true, parserRowCount: true } });
    if (edition?.parsedAt) {
      await prisma.comJob.updateMany({
        where: { id: job.id, state: job.state },
        data: { state: "done", progress: 100, message: `${edition.parserRowCount ?? 0} rows read`, finishedAt: now },
      });
      continue;
    }
    const failed = await prisma.comJob.updateMany({
      where: { id: job.id, state: job.state },
      data: { state: "failed", message: job.state === "running" ? STUCK_IMPORT_RUNNING_MESSAGE : STUCK_IMPORT_QUEUED_MESSAGE, finishedAt: now },
    });
    if (job.state === "running") importRunningFailed += failed.count;
    else importQueuedFailed += failed.count;
  }
  const importRunning = { count: importRunningFailed };
  const importQueued = { count: importQueuedFailed };

  let uploadsAborted = 0;
  const abandoned = await prisma.comUpload.findMany({ where: { state: "open", updatedAt: { lt: uploadCutoff } } });
  for (const upload of abandoned) {
    if (!storage) continue; // no bucket to clean: leave the row open for a sweep that has one
    try {
      await storage.abortMultipartUpload(upload.storageKey, upload.s3UploadId);
    } catch (err) {
      // Leave the row open so the next sweep tries again; the log says what is waiting.
      logStorageCleanupWarning("aborting an abandoned upload", err, { uploadId: upload.id });
      continue;
    }
    // The bucket's copy of the parts is gone; the row records that this upload is over.
    const marked = await prisma.comUpload.updateMany({ where: { id: upload.id, state: "open" }, data: { state: "aborted" } });
    uploadsAborted += marked.count;
  }

  const stuck = await prisma.comUpload.findMany({ where: { state: "completing", updatedAt: { lt: new Date(now.getTime() - UPLOAD_COMPLETING_STALE_MS) } } });
  for (const upload of stuck) {
    if (!storage) continue;
    try {
      await storage.abortMultipartUpload(upload.storageKey, upload.s3UploadId);
      // Only an object no file record (or NECA edition) points at is an orphan of the dead attempt.
      const claimedByFile = await prisma.bidFile.findUnique({ where: { storageKey: upload.storageKey }, select: { id: true } });
      const claimedByEdition = await prisma.necaEdition.findUnique({ where: { storageKey: upload.storageKey }, select: { id: true } });
      if (!claimedByFile && !claimedByEdition) await storage.delete(upload.storageKey);
    } catch (err) {
      logStorageCleanupWarning("cleaning up an upload that never finished", err, { uploadId: upload.id });
      continue;
    }
    const marked = await prisma.comUpload.updateMany({ where: { id: upload.id, state: "completing" }, data: { state: "aborted" } });
    uploadsAborted += marked.count;
  }

  const orphansRemoved = storage ? await sweepOrphanNecaObjects(storage, now) : 0;
  // orphansRemoved appears only when something was removed, so an idle sweep still reports exactly its three counts (M1 tests).
  return { runningFailed: running.count + importRunning.count, queuedFailed: queued.count + importQueued.count, uploadsAborted, ...(orphansRemoved > 0 ? { orphansRemoved } : {}) };
}

/**
 * Remove a PDF under neca/ that no NecaEdition owns and no open upload is still writing - what a discard leaves behind when the bucket
 * refuses the delete after the edition is already gone. Anything younger than ORPHAN_GRACE_MS is left alone (an upload may be about to claim it).
 */
export async function sweepOrphanNecaObjects(storage: ObjectStorage, now: Date = new Date()): Promise<number> {
  let removed = 0;
  let objects;
  try {
    objects = await storage.list("neca/");
  } catch (err) {
    logStorageCleanupWarning("listing neca/ for PDFs nobody owns", err, {});
    return 0;
  }
  for (const object of objects) {
    if (!object.lastModified || now.getTime() - object.lastModified.getTime() < ORPHAN_GRACE_MS) continue;
    const owner = await prisma.necaEdition.findUnique({ where: { storageKey: object.key }, select: { id: true } });
    if (owner) continue;
    const uploading = await prisma.comUpload.findFirst({ where: { storageKey: object.key, state: { in: ["open", "completing"] } }, select: { id: true } });
    if (uploading) continue;
    try {
      await storage.delete(object.key);
      removed += 1;
    } catch (err) {
      logStorageCleanupWarning("removing a NECA PDF no edition owns", err, { key: object.key });
    }
  }
  return removed;
}
