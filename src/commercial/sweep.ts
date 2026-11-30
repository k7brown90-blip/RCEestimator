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
import type { ObjectStorage } from "./storage";
import { logStorageCleanupWarning } from "./storageLog";

export const STUCK_RUNNING_MESSAGE = "The check took too long and was stopped. The file is stored and can be downloaded.";
export const STUCK_QUEUED_MESSAGE = "The file checker did not pick this up within 10 minutes. The file is stored and can be downloaded.";

export interface SweepSummary {
  runningFailed: number;
  queuedFailed: number;
  uploadsAborted: number;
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
      // Only an object no file record points at is an orphan of the dead attempt.
      if (!(await prisma.bidFile.findUnique({ where: { storageKey: upload.storageKey }, select: { id: true } }))) await storage.delete(upload.storageKey);
    } catch (err) {
      logStorageCleanupWarning("cleaning up an upload that never finished", err, { uploadId: upload.id });
      continue;
    }
    const marked = await prisma.comUpload.updateMany({ where: { id: upload.id, state: "completing" }, data: { state: "aborted" } });
    uploadsAborted += marked.count;
  }

  return { runningFailed: running.count, queuedFailed: queued.count, uploadsAborted };
}
