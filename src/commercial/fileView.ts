/** How a stored file (BidFile) and its latest check job are shown to the CRM. No hash: the fingerprint stays in the database. */
import type { BidFile, ComJob } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { FILE_CHECK_JOB } from "../../shared/commercial/constants";
import { jobView, type JobView } from "./jobs";

export function fileView(f: BidFile, job: ComJob | null) {
  return {
    id: f.id,
    projectId: f.projectId,
    category: f.category,
    originalName: f.originalName,
    bytes: f.bytes,
    mime: f.mime,
    uploadedBy: f.uploadedBy,
    createdAt: f.createdAt.toISOString(),
    job: job ? jobView(job) : (null as JobView | null),
  };
}

export async function latestCheckJobs(fileIds: string[]): Promise<Map<string, ComJob>> {
  const out = new Map<string, ComJob>();
  if (fileIds.length === 0) return out;
  const jobs = await prisma.comJob.findMany({
    where: { subjectType: "BidFile", subjectId: { in: fileIds }, kind: FILE_CHECK_JOB },
    orderBy: { createdAt: "desc" },
  });
  for (const job of jobs) if (!out.has(job.subjectId)) out.set(job.subjectId, job);
  return out;
}

/** The file as shown, with `job` when the caller already has it, else its latest check job. */
export async function fileViewFor(file: BidFile, job?: ComJob | null) {
  if (job !== undefined) return fileView(file, job);
  return fileView(file, (await latestCheckJobs([file.id])).get(file.id) ?? null);
}
