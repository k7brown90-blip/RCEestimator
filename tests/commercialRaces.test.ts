import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import PDFDocument from "pdfkit";
import { app } from "../src/app";
import { prisma } from "../src/lib/prisma";
import { setPartBytesForTests } from "../src/commercial/routes";
import { forgetHeldHashesForTests } from "../src/commercial/uploads";
import { createJob, markDone, markFailed, markRunning, runFileCheck } from "../src/commercial/jobs";
import { InMemoryQueue, QUEUE_FILE_CHECK, setQueueForTests } from "../src/commercial/queue";
import { MemoryStorage, setStorageForTests } from "../src/commercial/storage";
import { STUCK_RUNNING_MESSAGE, sweepStaleWork } from "../src/commercial/sweep";
import { STORAGE_READ_BACK_TEXT } from "../shared/commercial/constants";
import { bearer, cleanCommercial, commercialEvents, disablePinGate, enablePinGate, pinToken } from "./helpers/commercialFixture";

/**
 * Review round 2: settled jobs never flip; cancel and complete race for the upload row and only the winner touches storage;
 * a storage failure in the check is logged and reported as "could not be read back"; a resend during the record window is
 * answered from the row; an upload finishing into an archived project is refused.
 */
let storage: MemoryStorage;
let queue: InMemoryQueue;
let token: string;
let projectId: string;
const PART = 1000;
const MIN = 60_000;

beforeAll(enablePinGate);
afterAll(async () => {
  await cleanCommercial();
  disablePinGate();
});
beforeEach(async () => {
  await cleanCommercial();
  storage = new MemoryStorage();
  queue = new InMemoryQueue();
  setStorageForTests(storage);
  setQueueForTests(queue);
  setPartBytesForTests(PART);
  token = await pinToken(app);
  projectId = (await request(app).post("/commercial/projects").set(bearer(token)).send({ name: "Harbor Medical Office" })).body.id;
});
afterEach(() => {
  vi.restoreAllMocks();
  setStorageForTests(undefined);
  setQueueForTests(undefined);
  setPartBytesForTests(undefined);
});

const startUpload = (kind: string, name: string, type: string, totalBytes: number) =>
  request(app).post(`/commercial/projects/${projectId}/uploads`).set(bearer(token)).send({ kind, name, type, totalBytes });
const sendPart = (uploadId: string, n: number, body: Buffer) =>
  request(app).put(`/commercial/uploads/${uploadId}/parts/${n}`).set(bearer(token)).set("Content-Type", "application/octet-stream").send(body);
const completeUpload = (id: string) => request(app).post(`/commercial/uploads/${id}/complete`).set(bearer(token));
const cancelUpload = (id: string) => request(app).delete(`/commercial/uploads/${id}`).set(bearer(token));
const stateOf = async (id: string) => (await prisma.comUpload.findUniqueOrThrow({ where: { id } })).state;

/** An upload with every byte received, not yet completed. */
async function fullyReceived(bytes = 1500) {
  const body = Buffer.alloc(bytes, 4);
  const { body: started } = await startUpload("OTHER", "a.bin", "application/octet-stream", body.length);
  for (let n = 1, at = 0; at < body.length; n += 1, at += PART) await sendPart(started.uploadId, n, body.subarray(at, at + PART));
  return started.uploadId as string;
}

/** A promise you resolve by hand. */
function gate() {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => { open = resolve; });
  let enter: () => void = () => undefined;
  const entered = new Promise<void>((resolve) => { enter = resolve; });
  return { open, opened, enter, entered };
}

function makePdf(pages: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ autoFirstPage: false });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    for (let i = 0; i < pages; i++) { doc.addPage({ size: [612, 792] }); doc.text(`Sheet ${i}`, 72, 72); }
    doc.end();
  });
}

describe("a settled job never changes", () => {
  it("a stalled attempt the sweep failed: a late 'done' is ignored and logged as info; the job stays failed", async () => {
    const job = await createJob({ kind: "file.check", subjectType: "BidFile", subjectId: "x" });
    expect(await markRunning(job.id)).toBe(true);
    await prisma.comJob.update({ where: { id: job.id }, data: { startedAt: new Date(Date.now() - 4 * MIN) } });
    expect((await sweepStaleWork(storage)).runningFailed).toBe(1);
    const failed = await prisma.comJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(failed).toMatchObject({ state: "failed", message: STUCK_RUNNING_MESSAGE });
    expect(STUCK_RUNNING_MESSAGE).toBe("The check took too long and was stopped. The file is stored and can be downloaded.");
    expect(STUCK_RUNNING_MESSAGE).not.toMatch(/upload/i);

    expect(await markDone(job.id, "Received — 9 pages", { pages: 9 })).toBe(false);
    expect(await markRunning(job.id)).toBe(false);
    const after = await prisma.comJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(after).toMatchObject({ state: "failed", message: STUCK_RUNNING_MESSAGE, resultJson: null });
    const events = await commercialEvents(1);
    expect(events.some((e) => e.level === "info" && /late result was ignored/.test(e.message) && /failed/.test(e.message))).toBe(true);
  });

  it("a 'done' job stays done when a late 'failed' arrives", async () => {
    const job = await createJob({ kind: "file.check", subjectType: "BidFile", subjectId: "x" });
    await markRunning(job.id);
    expect(await markDone(job.id, "Received — 3 pages", { pages: 3 })).toBe(true);
    expect(await markFailed(job.id, "The file could not be checked.")).toBe(false);
    expect(await prisma.comJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ state: "done", message: "Received — 3 pages" });
  });

  it("a job cannot be marked done without having run, and a retry of a running job may run again", async () => {
    const job = await createJob({ kind: "file.check", subjectType: "BidFile", subjectId: "x" });
    expect(await markDone(job.id, "Received", {})).toBe(false);
    expect((await prisma.comJob.findUniqueOrThrow({ where: { id: job.id } })).state).toBe("queued");
    expect(await markRunning(job.id)).toBe(true);
    expect(await markRunning(job.id)).toBe(true); // pg-boss retry of the same job
    expect(await markFailed(job.id, "No.")).toBe(true);
  });

  it("the worker leaves a job the sweep already failed alone", async () => {
    const job = await createJob({ kind: "file.check", subjectType: "BidFile", subjectId: "x" });
    await prisma.comJob.update({ where: { id: job.id }, data: { state: "failed", message: "The checker did not pick this up." } });
    await runFileCheck(job.id, storage);
    expect(await prisma.comJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ state: "failed", message: "The checker did not pick this up." });
  });
});

describe("cancel racing complete", () => {
  it("complete wins: cancel is refused with 409 and never touches storage; the file is stored", async () => {
    const id = await fullyReceived();
    const g = gate();
    const realComplete = storage.completeMultipartUpload.bind(storage);
    const realAbort = storage.abortMultipartUpload.bind(storage);
    let aborts = 0;
    storage.completeMultipartUpload = async (...args) => { g.enter(); await g.opened; return realComplete(...args); };
    storage.abortMultipartUpload = async (...args) => { aborts += 1; return realAbort(...args); };
    const completing = completeUpload(id).then((r) => r);
    await g.entered;
    expect(await stateOf(id)).toBe("completing");
    const cancel = await cancelUpload(id);
    expect(cancel.status).toBe(409);
    expect(cancel.body.error).toBe("This upload already finished — use Remove file.");
    expect(aborts).toBe(0);
    g.open();
    const done = await completing;
    expect(done.status).toBe(201);
    expect(await stateOf(id)).toBe("completed");
    expect(await prisma.bidFile.count()).toBe(1);
    expect(storage.objects.size).toBe(1);
  });

  it("cancel wins: complete is refused with 409 and never touches storage; nothing is stored", async () => {
    const id = await fullyReceived();
    const g = gate();
    const realAbort = storage.abortMultipartUpload.bind(storage);
    const realComplete = storage.completeMultipartUpload.bind(storage);
    let completes = 0;
    storage.abortMultipartUpload = async (...args) => { g.enter(); await g.opened; return realAbort(...args); };
    storage.completeMultipartUpload = async (...args) => { completes += 1; return realComplete(...args); };
    const cancelling = cancelUpload(id).then((r) => r);
    await g.entered;
    expect(await stateOf(id)).toBe("aborted");
    const complete = await completeUpload(id);
    expect(complete.status).toBe(409);
    expect(completes).toBe(0);
    g.open();
    expect((await cancelling).status).toBe(204);
    expect(await prisma.bidFile.count()).toBe(0);
    expect(storage.objects.size).toBe(0);
    expect(storage.multipart.size).toBe(0);
  });

  it("two completes at once: one wins, the other is told it is being finished, and there is one file", async () => {
    const id = await fullyReceived();
    const g = gate();
    const realComplete = storage.completeMultipartUpload.bind(storage);
    storage.completeMultipartUpload = async (...args) => { g.enter(); await g.opened; return realComplete(...args); };
    const first = completeUpload(id).then((r) => r);
    await g.entered;
    const second = await completeUpload(id);
    expect(second.status).toBe(409);
    g.open();
    expect((await first).status).toBe(201);
    expect(await prisma.bidFile.count()).toBe(1);
  });

  it("a failed complete that lost the row does NOT delete the object another attempt's file points at", async () => {
    const id = await fullyReceived();
    const upload = await prisma.comUpload.findUniqueOrThrow({ where: { id } });
    const realComplete = storage.completeMultipartUpload.bind(storage);
    storage.completeMultipartUpload = async (...args) => {
      await realComplete(...args);
      // Another attempt finishes first: its record exists and the row is completed.
      await prisma.bidFile.create({
        data: { id: upload.storageKey.split("/").pop()!, projectId, category: "OTHER", storageKey: upload.storageKey, sha256: null, bytes: upload.totalBytes, mime: upload.mime, originalName: "a.bin", uploadedBy: "Kyle" },
      });
      await prisma.comUpload.update({ where: { id }, data: { state: "completed" } });
    };
    const res = await completeUpload(id);
    expect(res.status).toBe(409);
    expect(storage.objects.has(upload.storageKey)).toBe(true); // the other attempt's file still has its bytes
    expect(await prisma.bidFile.count()).toBe(1);
  });

  it("a complete the bucket refuses gives the row back, so it can be tried again (and cancelled)", async () => {
    const id = await fullyReceived();
    const real = storage.completeMultipartUpload.bind(storage);
    storage.completeMultipartUpload = async () => { throw new Error("complete refused"); };
    expect((await completeUpload(id)).status).toBe(502);
    expect(await stateOf(id)).toBe("open");
    storage.completeMultipartUpload = real;
    expect((await completeUpload(id)).status).toBe(201);
  });
});

describe("a project archived while its file was uploading", () => {
  it("complete aborts the bucket's upload, marks the upload aborted, stores nothing and says why", async () => {
    const id = await fullyReceived();
    expect((await request(app).post(`/commercial/projects/${projectId}/archive`).set(bearer(token))).status).toBe(200);
    const res = await completeUpload(id);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("This project was archived while the file was uploading. Restore it before adding files.");
    expect(await stateOf(id)).toBe("aborted");
    expect(storage.multipart.size).toBe(0);
    expect(storage.objects.size).toBe(0);
    expect(await prisma.bidFile.count()).toBe(0);
    expect(await prisma.comJob.count()).toBe(0);
    expect(await prisma.comHistory.count({ where: { field: "files" } })).toBe(0);
  });
});

describe("a part sent again while the first is still being recorded", () => {
  it("is answered 'alreadyReceived' from the row, not refused with 409, and is counted once", async () => {
    const body = Buffer.alloc(PART * 2, 6);
    const { body: started } = await startUpload("OTHER", "twice.bin", "application/octet-stream", body.length);
    const id = started.uploadId as string;
    const real = prisma.comUpload.updateMany.bind(prisma.comUpload);
    const g = gate();
    vi.spyOn(prisma.comUpload, "updateMany").mockImplementation(((args: { data?: { nextPartNumber?: number } }) => {
      if (args?.data?.nextPartNumber) { g.enter(); return g.opened.then(() => real(args as never)); } // the "record this part" write is held
      return real(args as never);
    }) as never);
    const first = sendPart(id, 1, body.subarray(0, PART)).then((r) => r);
    await g.entered; // part 1 is stored in the bucket and waiting to be recorded
    const again = sendPart(id, 1, body.subarray(0, PART)).then((r) => r);
    await new Promise((r) => setTimeout(r, 100));
    g.open();
    const [a, b] = [await first, await again];
    expect(a.status).toBe(200);
    expect(a.body.alreadyReceived).toBeUndefined();
    expect(b.status).toBe(200);
    expect(b.body).toMatchObject({ alreadyReceived: true, receivedBytes: PART, nextPartNumber: 2 });
    vi.restoreAllMocks();
    expect((await prisma.comUpload.findUniqueOrThrow({ where: { id } })).receivedBytes).toBe(PART);
    expect((await sendPart(id, 2, body.subarray(PART))).status).toBe(200);
    expect((await completeUpload(id)).status).toBe(201);
  });

  it("a different part sent while one is in flight is still refused", async () => {
    const body = Buffer.alloc(PART * 2, 6);
    const { body: started } = await startUpload("OTHER", "busy.bin", "application/octet-stream", body.length);
    const id = started.uploadId as string;
    const real = prisma.comUpload.updateMany.bind(prisma.comUpload);
    const g = gate();
    vi.spyOn(prisma.comUpload, "updateMany").mockImplementation(((args: { data?: { nextPartNumber?: number } }) => {
      if (args?.data?.nextPartNumber) { g.enter(); return g.opened.then(() => real(args as never)); }
      return real(args as never);
    }) as never);
    const first = sendPart(id, 1, body.subarray(0, PART)).then((r) => r);
    await g.entered;
    const other = await sendPart(id, 2, body.subarray(PART));
    expect(other.status).toBe(409);
    g.open();
    expect((await first).status).toBe(200);
  });
});

describe("a storage failure inside the file check", () => {
  async function storedPdf() {
    const pdf = await makePdf(3);
    const { body: started } = await startUpload("DRAWINGS", "set.pdf", "application/pdf", pdf.length);
    for (let n = 1, at = 0; at < pdf.length; n += 1, at += PART) await sendPart(started.uploadId, n, pdf.subarray(at, at + PART));
    return (await completeUpload(started.uploadId)).body as { id: string; job: { id: string } };
  }

  it("when even the first read fails: the job fails with 'could not be read back from storage' (not 'could not be read') and an error is logged", async () => {
    const file = await storedPdf();
    storage.get = async () => { throw new Error("bucket unreachable"); };
    await queue.drain({ [QUEUE_FILE_CHECK]: async (d) => { await runFileCheck(String(d.jobId), storage, { initialBytes: 256 }); } });
    const job = await prisma.comJob.findUniqueOrThrow({ where: { id: file.job.id } });
    expect(job).toMatchObject({ state: "failed", message: STORAGE_READ_BACK_TEXT });
    expect(job.message).not.toBe("This PDF could not be read.");
    const events = await commercialEvents(1);
    expect(events.some((e) => e.level === "error" && e.source === "commercial" && /reading a stored PDF/.test(e.message) && /bucket unreachable/.test(e.detailsJson ?? ""))).toBe(true);
  });

  it("when the fingerprint cannot be read from storage (the restart fallback): the same plain failure, logged", async () => {
    const pdf = await makePdf(2);
    const { body: started } = await startUpload("DRAWINGS", "set.pdf", "application/pdf", pdf.length);
    for (let n = 1, at = 0; at < pdf.length; n += 1, at += PART) {
      await sendPart(started.uploadId, n, pdf.subarray(at, at + PART));
      forgetHeldHashesForTests();
    }
    const file = (await completeUpload(started.uploadId)).body as { id: string; job: { id: string } };
    expect((await prisma.bidFile.findUniqueOrThrow({ where: { id: file.id } })).sha256).toBeNull();
    storage.get = async () => { throw new Error("hash read refused"); };
    await runFileCheck(file.job.id, storage);
    expect(await prisma.comJob.findUniqueOrThrow({ where: { id: file.job.id } })).toMatchObject({ state: "failed", message: STORAGE_READ_BACK_TEXT });
    expect((await commercialEvents(1)).some((e) => e.level === "error" && /hash read refused/.test(e.detailsJson ?? ""))).toBe(true);
  });

  it("when looking the file up fails: the same plain failure, logged", async () => {
    const file = await storedPdf();
    storage.head = async () => { throw new Error("head refused"); };
    await runFileCheck(file.job.id, storage);
    expect(await prisma.comJob.findUniqueOrThrow({ where: { id: file.job.id } })).toMatchObject({ state: "failed", message: STORAGE_READ_BACK_TEXT });
    expect((await commercialEvents(1)).some((e) => e.level === "error" && /head refused/.test(e.detailsJson ?? ""))).toBe(true);
  });
});

describe("the sweep and an upload stuck 'completing'", () => {
  it("cleans up an upload whose complete died: aborts the bucket's upload, deletes an orphan object, marks it aborted; leaves a fresh one", async () => {
    const stale = await fullyReceived();
    const fresh = await fullyReceived();
    const staleRow = await prisma.comUpload.findUniqueOrThrow({ where: { id: stale } });
    await storage.completeMultipartUpload(staleRow.storageKey, staleRow.s3UploadId, JSON.parse(staleRow.partsJson).map((p: { n: number; etag: string }) => ({ partNumber: p.n, etag: p.etag })));
    expect(storage.objects.has(staleRow.storageKey)).toBe(true); // the dead attempt got as far as joining the parts
    await prisma.comUpload.update({ where: { id: stale }, data: { state: "completing", updatedAt: new Date(Date.now() - 2 * 60 * MIN) } });
    await prisma.comUpload.update({ where: { id: fresh }, data: { state: "completing" } });
    const summary = await sweepStaleWork(storage);
    expect(summary.uploadsAborted).toBe(1);
    expect(await stateOf(stale)).toBe("aborted");
    expect(await stateOf(fresh)).toBe("completing");
    expect(storage.objects.has(staleRow.storageKey)).toBe(false);
  });
});
