/**
 * Background jobs for the commercial module: the ComJob rows the page polls (build plan ruling G2) and the job bodies the
 * worker runs. The web program creates a ComJob (state "queued") and sends its id to the queue; the worker moves it
 * queued -> running -> done | failed and writes progress and a plain message on the row.
 *
 * This file is imported by BOTH programs and must not import src/app.ts or src/server.ts.
 */
import type { ComJob, Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { FILE_CHECK_JOB, STORAGE_READ_BACK_TEXT } from "../../shared/commercial/constants";
import { countPdfPages, PdfReadError, type CountPagesOptions } from "./pdfPages";
import { getQueue, QUEUE_FILE_CHECK, QUEUE_NECA_IMPORT } from "./queue";
import type { ObjectStorage } from "./storage";
import { COMMERCIAL_LOG_SOURCE, errorFacts, logStorageError } from "./storageLog";
import { logSystemEvent } from "../services/systemEvents";
import { createHash } from "node:crypto";

export interface JobView {
  id: string;
  kind: string;
  subjectType: string;
  subjectId: string;
  state: "queued" | "running" | "done" | "failed";
  progress: number;
  message: string | null;
  result: unknown;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export function jobView(job: ComJob): JobView {
  let result: unknown = null;
  if (job.resultJson) {
    try {
      result = JSON.parse(job.resultJson);
    } catch {
      result = null;
    }
  }
  return {
    id: job.id,
    kind: job.kind,
    subjectType: job.subjectType,
    subjectId: job.subjectId,
    state: job.state,
    progress: job.progress,
    message: job.message,
    result,
    createdAt: job.createdAt.toISOString(),
    startedAt: job.startedAt?.toISOString() ?? null,
    finishedAt: job.finishedAt?.toISOString() ?? null,
  };
}

export async function createJob(
  input: { kind: string; subjectType: string; subjectId: string },
  db: Pick<Prisma.TransactionClient, "comJob"> = prisma,
): Promise<ComJob> {
  return db.comJob.create({ data: { ...input, state: "queued", progress: 0, message: "Waiting to start" } });
}

/**
 * A job moves one way: queued -> running -> done | failed, and once it is done or failed NOTHING changes it (review: settled results
 * must not flip). Each change below is a conditional update on the job's current state; a late result that finds the job already
 * settled (the sweep failed it, or a retry finished it) is ignored and logged as info.
 *   markRunning - from queued, or from running (a pg-boss retry of the same job)
 *   markDone    - from running only
 *   markFailed  - from queued (the queue could not be reached, the worker had no storage) or running
 * Each returns true when it changed the row.
 */
async function ignoreLate(id: string, attempted: string): Promise<false> {
  const job = await prisma.comJob.findUnique({ where: { id }, select: { state: true } });
  if (job) logSystemEvent("info", COMMERCIAL_LOG_SOURCE, `A late result was ignored: the check job was already ${job.state}.`, { jobId: id, attempted });
  return false;
}

export async function markRunning(id: string, message = "Checking…"): Promise<boolean> {
  const r = await prisma.comJob.updateMany({
    where: { id, state: { in: ["queued", "running"] } },
    data: { state: "running", progress: 5, message, startedAt: new Date() },
  });
  return r.count > 0 ? true : ignoreLate(id, "running");
}

export async function setProgress(id: string, progress: number, message?: string): Promise<void> {
  await prisma.comJob.updateMany({
    where: { id, state: "running" },
    data: { progress: Math.max(0, Math.min(100, Math.round(progress))), ...(message !== undefined ? { message } : {}) },
  });
}

export async function markDone(id: string, message: string, result: unknown): Promise<boolean> {
  const r = await prisma.comJob.updateMany({
    where: { id, state: "running" },
    data: { state: "done", progress: 100, message, resultJson: JSON.stringify(result ?? null), finishedAt: new Date() },
  });
  return r.count > 0 ? true : ignoreLate(id, "done");
}

export async function markFailed(id: string, message: string): Promise<boolean> {
  const r = await prisma.comJob.updateMany({
    where: { id, state: { in: ["queued", "running"] } },
    data: { state: "failed", message, finishedAt: new Date() },
  });
  return r.count > 0 ? true : ignoreLate(id, "failed");
}

/** Hand an already-created check job to the queue. A queue that is down fails the job on screen; the stored file stands. */
export async function queueFileCheck(job: ComJob): Promise<ComJob> {
  try {
    await getQueue().send(QUEUE_FILE_CHECK, { jobId: job.id });
  } catch (err) {
    console.error("[commercial] could not queue the file check:", err);
    logSystemEvent("error", COMMERCIAL_LOG_SOURCE, "The file check could not be sent to the queue.", { jobId: job.id, ...errorFacts(err) });
    await markFailed(job.id, "The file checker could not be reached.");
    return (await prisma.comJob.findUnique({ where: { id: job.id } })) ?? job;
  }
  return job;
}

/** Hand an already-created NECA import job to the queue. A queue that is down fails the job on screen; the stored PDF stands, and the edition can be discarded. */
export async function queueNecaImport(job: ComJob): Promise<ComJob> {
  try {
    await getQueue().send(QUEUE_NECA_IMPORT, { jobId: job.id });
  } catch (err) {
    console.error("[commercial] could not queue the NECA import:", err);
    logSystemEvent("error", COMMERCIAL_LOG_SOURCE, "The NECA import could not be sent to the queue.", { jobId: job.id, ...errorFacts(err) });
    await markFailed(job.id, "The import worker could not be reached. Discard this edition and import it again.");
    return (await prisma.comJob.findUnique({ where: { id: job.id } })) ?? job;
  }
  return job;
}

export async function hashStored(storage: ObjectStorage, key: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of await storage.get(key)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

function pagesLabel(n: number): string {
  return `Received — ${n} ${n === 1 ? "page" : "pages"}`;
}

/**
 * The `file.check` job: open the uploaded PDF from storage and count its pages; for any other kind of file just record its size.
 * Never throws - a failure is written on the job's row so the page shows the reason.
 */
export async function runFileCheck(jobId: string, storage: ObjectStorage, options: CountPagesOptions = {}): Promise<void> {
  const job = await prisma.comJob.findUnique({ where: { id: jobId } });
  if (!job) return; // the file (and its job) were removed before the worker got here
  if (job.state === "done" || job.state === "failed") return; // a redelivered message, or the sweep already failed it: final
  try {
    if (!(await markRunning(jobId))) return;
    const file = await prisma.bidFile.findUnique({ where: { id: job.subjectId } });
    if (!file) {
      await markFailed(jobId, "The file was removed before it could be checked.");
      return;
    }
    let head;
    try {
      head = await storage.head(file.storageKey);
    } catch (err) {
      logStorageError("reading a stored file to check it", err, { jobId });
      await markFailed(jobId, STORAGE_READ_BACK_TEXT);
      return;
    }
    if (!head) {
      await markFailed(jobId, "The file is not in storage.");
      return;
    }
    await setProgress(jobId, 10);
    if (!file.sha256) {
      // The web program lost its running hash (it restarted mid-upload), so the fingerprint is worked out here, from storage.
      let digest: string;
      try {
        digest = await hashStored(storage, file.storageKey);
      } catch (err) {
        logStorageError("reading a stored file to fingerprint it", err, { jobId });
        await markFailed(jobId, STORAGE_READ_BACK_TEXT);
        return;
      }
      await prisma.bidFile.update({ where: { id: file.id }, data: { sha256: digest } });
    }
    await setProgress(jobId, 20);
    const isPdf = file.mime.toLowerCase().split(";")[0].trim() === "application/pdf";
    if (!isPdf) {
      await markDone(jobId, "Received", { bytes: head.bytes });
      return;
    }
    const pages = await countPdfPages(storage, file.storageKey, head.bytes, options);
    await markDone(jobId, pagesLabel(pages), { bytes: head.bytes, pages });
  } catch (err) {
    const message = err instanceof PdfReadError ? err.message : "The file could not be checked.";
    if (!(err instanceof PdfReadError)) {
      console.error("[commercial] file.check failed:", err);
      logSystemEvent("error", COMMERCIAL_LOG_SOURCE, "A file check failed.", { jobId, ...errorFacts(err) });
    }
    await markFailed(jobId, message);
  }
}
