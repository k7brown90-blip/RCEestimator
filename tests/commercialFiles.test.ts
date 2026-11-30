import { createHash } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import PDFDocument from "pdfkit";
import { app } from "../src/app";
import { prisma } from "../src/lib/prisma";
import { setMaxUploadBytesForTests, setPartBytesForTests } from "../src/commercial/routes";
import { forgetHeldHashesForTests } from "../src/commercial/uploads";
import { createJob, markDone, markFailed, markRunning, runFileCheck, setProgress } from "../src/commercial/jobs";
import { InMemoryQueue, QUEUE_FILE_CHECK, setQueueForTests } from "../src/commercial/queue";
import { MemoryStorage, setStorageForTests } from "../src/commercial/storage";
import { MAX_UPLOAD_BYTES, STORAGE_REFUSED_TEXT } from "../shared/commercial/constants";
import { bearer, cleanCommercial, commercialEvents, disablePinGate, enablePinGate, pinToken } from "./helpers/commercialFixture";

/**
 * Build plan M1 (and its review fix 1): uploads in parts through the CRM (C0 ruling 1d) - start, PUT each part in order, complete or
 * cancel - never one long request and never held whole in memory; downloads; the file's check job and its progress; changing a
 * file's kind; removing a file. Storage is the in-memory adapter and the queue an in-memory one - no bucket, no pg-boss.
 */
let storage: MemoryStorage;
let queue: InMemoryQueue;
let token: string;
let projectId: string;

/** Tiny parts so a few-KB PDF is several of them. */
const PART = 1000;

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
  const res = await request(app).post("/commercial/projects").set(bearer(token)).send({ name: "Harbor Medical Office" });
  projectId = res.body.id;
});
afterEach(() => {
  setStorageForTests(undefined);
  setQueueForTests(undefined);
  setMaxUploadBytesForTests(undefined);
  setPartBytesForTests(undefined);
});

/** A real small PDF with `pages` pages. */
function makePdf(pages: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ autoFirstPage: false });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    for (let i = 0; i < pages; i++) {
      doc.addPage({ size: [612, 792] });
      doc.text(`Sheet E${i + 1}.01`, 72, 72);
    }
    doc.end();
  });
}

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

const startUpload = (kind: string, name: string, type: string, totalBytes: number) =>
  request(app).post(`/commercial/projects/${projectId}/uploads`).set(bearer(token)).send({ kind, name, type, totalBytes });

const sendPart = (uploadId: string, n: number, body: Buffer) =>
  request(app).put(`/commercial/uploads/${uploadId}/parts/${n}`).set(bearer(token)).set("Content-Type", "application/octet-stream").send(body);

const completeUpload = (uploadId: string) => request(app).post(`/commercial/uploads/${uploadId}/complete`).set(bearer(token));
const cancelUpload = (uploadId: string) => request(app).delete(`/commercial/uploads/${uploadId}`).set(bearer(token));

/** The whole upload in the CRM's order. Returns the first answer that is not a success, else the answer to "complete". */
async function upload(kind: string, name: string, type: string, body: Buffer) {
  const start = await startUpload(kind, name, type, body.length);
  if (start.status !== 201) return start;
  const { uploadId, partBytes } = start.body as { uploadId: string; partBytes: number };
  for (let n = 1, at = 0; at < body.length; n += 1, at += partBytes) {
    const sent = await sendPart(uploadId, n, body.subarray(at, at + partBytes));
    if (sent.status !== 200) return sent;
  }
  return completeUpload(uploadId);
}

async function runQueued(options: { initialBytes?: number } = {}): Promise<number> {
  return queue.drain({
    [QUEUE_FILE_CHECK]: async (data) => { await runFileCheck(String(data.jobId), storage, options); },
  });
}

describe("upload in parts", () => {
  it("sends a file in parts, in order: stores it whole, records its sha256 and size, writes the row + history + job together, then queues the check", async () => {
    const pdf = await makePdf(3);
    expect(pdf.length).toBeGreaterThan(PART * 2); // several parts, not one

    const start = await startUpload("DRAWINGS", "E-sheets.pdf", "application/pdf", pdf.length);
    expect(start.status).toBe(201);
    expect(start.body).toMatchObject({ partBytes: PART, totalParts: Math.ceil(pdf.length / PART) });
    const uploadId = start.body.uploadId as string;
    expect((await prisma.comUpload.findUniqueOrThrow({ where: { id: uploadId } })).state).toBe("open");
    expect(storage.multipart.size).toBe(1);

    for (let n = 1, at = 0; at < pdf.length; n += 1, at += PART) {
      const slice = pdf.subarray(at, at + PART);
      const sent = await sendPart(uploadId, n, slice);
      expect(sent.status).toBe(200);
      expect(sent.body).toMatchObject({ partNumber: n, nextPartNumber: n + 1, receivedBytes: Math.min(at + PART, pdf.length) });
    }
    // Nothing is a file yet: no row, no history, no job, no queue message, no object.
    expect(await prisma.bidFile.count()).toBe(0);
    expect(await prisma.comJob.count()).toBe(0);
    expect(await prisma.comHistory.count({ where: { field: "files" } })).toBe(0);
    expect(queue.sent).toHaveLength(0);
    expect(storage.objects.size).toBe(0);

    const done = await completeUpload(uploadId);
    expect(done.status).toBe(201);
    expect(done.body).toMatchObject({ projectId, category: "DRAWINGS", originalName: "E-sheets.pdf", bytes: pdf.length, mime: "application/pdf", uploadedBy: "Kyle" });
    expect(done.body.sha256).toBeUndefined(); // the fingerprint stays in the database
    expect(done.body.job).toMatchObject({ kind: "file.check", state: "queued", subjectType: "BidFile", subjectId: done.body.id });

    const row = await prisma.bidFile.findUniqueOrThrow({ where: { id: done.body.id } });
    expect(row.sha256).toBe(sha256(pdf));
    expect(row.storageKey).toBe(`projects/${projectId}/${done.body.id}`);
    expect(Buffer.concat((await storage.objects.get(row.storageKey))!.chunks).equals(pdf)).toBe(true);
    expect(storage.multipart.size).toBe(0);
    expect((await prisma.comUpload.findUniqueOrThrow({ where: { id: uploadId } })).state).toBe("completed");
    expect(queue.sent).toEqual([{ name: QUEUE_FILE_CHECK, data: { jobId: done.body.job.id } }]);
    const history = await prisma.comHistory.findFirstOrThrow({ where: { entityId: projectId, field: "files" } });
    expect(history).toMatchObject({ oldValue: null, newValue: "E-sheets.pdf (Drawings)", by: "Kyle" });
  });

  it("asking to complete twice (the first answer was lost) hands back the same file and makes no second one", async () => {
    const first = await upload("OTHER", "a.txt", "text/plain", Buffer.from("x".repeat(2500)));
    expect(first.status).toBe(201);
    const uploadId = (await prisma.comUpload.findFirstOrThrow()).id;
    const again = await completeUpload(uploadId);
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(first.body.id);
    expect(await prisma.bidFile.count()).toBe(1);
    expect(await prisma.comJob.count()).toBe(1);
    expect(await prisma.comHistory.count({ where: { field: "files" } })).toBe(1);
  });

  it("refuses a part sent out of order, records nothing for it, and takes the right one afterwards", async () => {
    const body = Buffer.alloc(PART * 3 - 100, 5);
    const { body: started } = await startUpload("OTHER", "ordered.bin", "application/octet-stream", body.length);
    const id = started.uploadId as string;

    const early = await sendPart(id, 2, body.subarray(PART, PART * 2));
    expect(early.status).toBe(409);
    expect(early.body.error).toBe("Parts must be sent in order. Part 1 comes next.");
    expect((await prisma.comUpload.findUniqueOrThrow({ where: { id } })).receivedBytes).toBe(0);

    expect((await sendPart(id, 1, body.subarray(0, PART))).status).toBe(200);
    const skipped = await sendPart(id, 3, body.subarray(PART * 2));
    expect(skipped.status).toBe(409);
    expect(skipped.body.error).toBe("Parts must be sent in order. Part 2 comes next.");
    expect((await sendPart(id, 2, body.subarray(PART, PART * 2))).status).toBe(200);
    expect((await sendPart(id, 3, body.subarray(PART * 2))).status).toBe(200);
    const done = await completeUpload(id);
    expect(done.status).toBe(201);
    expect((await prisma.bidFile.findUniqueOrThrow({ where: { id: done.body.id } })).sha256).toBe(sha256(body));
  });

  it("will not complete until every byte has arrived", async () => {
    const body = Buffer.alloc(PART * 2, 1);
    const { body: started } = await startUpload("OTHER", "short.bin", "application/octet-stream", body.length);
    await sendPart(started.uploadId, 1, body.subarray(0, PART));
    const early = await completeUpload(started.uploadId);
    expect(early.status).toBe(409);
    expect(early.body.error).toMatch(/Only 1000 of 2000 bytes/);
    expect(await prisma.bidFile.count()).toBe(0);
  });

  it("enforces the 500 MB cap when the upload starts", async () => {
    expect(MAX_UPLOAD_BYTES).toBe(500 * 1024 * 1024);
    const tooBig = await startUpload("OTHER", "huge.bin", "application/octet-stream", MAX_UPLOAD_BYTES + 1);
    expect(tooBig.status).toBe(413);
    expect(tooBig.body.error).toBe("That file is over the 500 MB limit.");
    expect((await startUpload("OTHER", "ok.bin", "application/octet-stream", MAX_UPLOAD_BYTES)).status).toBe(201); // exactly the cap is allowed
    setMaxUploadBytesForTests(1000);
    expect((await startUpload("OTHER", "big.bin", "application/octet-stream", 1001)).status).toBe(413);
    expect(await prisma.comUpload.count()).toBe(1); // only the one that was allowed
    expect(storage.multipart.size).toBe(1);
  });

  it("enforces the cap on received bytes too: a part larger than expected, or any part once the cap has dropped, is refused and not recorded", async () => {
    const { body: started } = await startUpload("OTHER", "two.bin", "application/octet-stream", PART + 500);
    const id = started.uploadId as string;
    // Declared size bigger than the part the upload expects.
    const oversize = await sendPart(id, 1, Buffer.alloc(PART + 200, 1));
    expect(oversize.status).toBe(413);
    expect((await prisma.comUpload.findUniqueOrThrow({ where: { id } })).receivedBytes).toBe(0);
    // Too short a part is not a part.
    expect((await sendPart(id, 1, Buffer.alloc(PART - 1, 1))).status).toBe(400);
    expect((await prisma.comUpload.findUniqueOrThrow({ where: { id } })).receivedBytes).toBe(0);
    // The cap came down after the upload started (an operator lowered it): the next part is over it.
    setMaxUploadBytesForTests(PART);
    const over = await sendPart(id, 1, Buffer.alloc(PART, 1));
    expect(over.status).toBe(413);
    expect(over.body.error).toBe("That file is over the 500 MB limit.");
    expect((await prisma.comUpload.findUniqueOrThrow({ where: { id } })).receivedBytes).toBe(0);
  });

  it("stops a part that grows past what the upload expects even when no length was declared (a chunked body)", async () => {
    const { body: started } = await startUpload("OTHER", "grow.bin", "application/octet-stream", PART);
    const id = started.uploadId as string;
    const server = app.listen(0);
    try {
      const { port } = server.address() as AddressInfo;
      const status = await new Promise<number>((resolve, reject) => {
        const req = http.request({
          port, method: "PUT", path: `/commercial/uploads/${id}/parts/1`,
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream", "Transfer-Encoding": "chunked" },
        }, (res) => { res.resume(); resolve(res.statusCode ?? 0); req.destroy(); });
        req.on("error", (e) => { if ((e as NodeJS.ErrnoException).code !== "ECONNRESET") reject(e); });
        req.write(Buffer.alloc(PART * 3, 9));
      });
      expect(status).toBe(413);
    } finally {
      server.close();
    }
    expect((await prisma.comUpload.findUniqueOrThrow({ where: { id } })).receivedBytes).toBe(0);
  });

  it("lets a failed part be sent again: the retry lands, the answer is a plain sentence the first time, and the sha256 is not polluted", async () => {
    const body = Buffer.from(Array.from({ length: PART * 2 + 300 }, (_, i) => i % 251));
    const { body: started } = await startUpload("OTHER", "retry.bin", "application/octet-stream", body.length);
    const id = started.uploadId as string;
    expect((await sendPart(id, 1, body.subarray(0, PART))).status).toBe(200);

    const real = storage.uploadPart.bind(storage);
    let failures = 1;
    storage.uploadPart = async (key, uploadId, n, stream, length) => {
      if (n === 2 && failures > 0) {
        failures -= 1;
        for await (const chunk of stream) void chunk; // the bytes went through (and into the running hash) before the bucket said no
        throw new Error("bucket hiccup");
      }
      return real(key, uploadId, n, stream, length);
    };
    const failed = await sendPart(id, 2, body.subarray(PART, PART * 2));
    expect(failed.status).toBe(502);
    expect(failed.body.error).toBe(STORAGE_REFUSED_TEXT);
    expect((await prisma.comUpload.findUniqueOrThrow({ where: { id } }))).toMatchObject({ receivedBytes: PART, nextPartNumber: 2 });

    expect((await sendPart(id, 2, body.subarray(PART, PART * 2))).status).toBe(200); // the retry
    expect((await sendPart(id, 3, body.subarray(PART * 2))).status).toBe(200);
    const done = await completeUpload(id);
    expect(done.status).toBe(201);
    const row = await prisma.bidFile.findUniqueOrThrow({ where: { id: done.body.id } });
    expect(row.sha256).toBe(sha256(body));
    expect(Buffer.concat((await storage.objects.get(row.storageKey))!.chunks).equals(body)).toBe(true);
  });

  it("takes a part again when only the answer was lost (the last part sent twice), without counting it twice", async () => {
    const body = Buffer.alloc(PART * 2, 3);
    const { body: started } = await startUpload("OTHER", "twice.bin", "application/octet-stream", body.length);
    const id = started.uploadId as string;
    expect((await sendPart(id, 1, body.subarray(0, PART))).status).toBe(200);
    const again = await sendPart(id, 1, body.subarray(0, PART));
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ alreadyReceived: true, receivedBytes: PART, nextPartNumber: 2 });
    expect((await sendPart(id, 2, body.subarray(PART))).status).toBe(200);
    expect((await completeUpload(id)).status).toBe(201);
    expect((await prisma.bidFile.findFirstOrThrow()).bytes).toBe(PART * 2);
  });

  it("cancelling an upload in progress aborts it in storage and leaves nothing behind", async () => {
    const body = Buffer.alloc(PART * 2, 2);
    const { body: started } = await startUpload("OTHER", "cancel.bin", "application/octet-stream", body.length);
    const id = started.uploadId as string;
    await sendPart(id, 1, body.subarray(0, PART));
    expect(storage.multipart.size).toBe(1);

    expect((await cancelUpload(id)).status).toBe(204);
    expect(storage.multipart.size).toBe(0);
    expect(storage.objects.size).toBe(0);
    expect((await prisma.comUpload.findUniqueOrThrow({ where: { id } })).state).toBe("aborted");
    expect(await prisma.bidFile.count()).toBe(0);
    expect(await prisma.comJob.count()).toBe(0);
    expect(await prisma.comHistory.count({ where: { field: "files" } })).toBe(0);
    expect(queue.sent).toHaveLength(0);
    // A cancelled upload takes no more parts and cannot be completed; cancelling again is harmless.
    expect((await sendPart(id, 2, body.subarray(PART))).status).toBe(409);
    expect((await completeUpload(id)).status).toBe(409);
    expect((await cancelUpload(id)).status).toBe(204);
    expect((await cancelUpload("nope")).status).toBe(404);
  });

  it("will not cancel a finished upload (Remove file is that file's way out)", async () => {
    const done = await upload("OTHER", "a.txt", "text/plain", Buffer.from("hello"));
    const row = await prisma.comUpload.findFirstOrThrow();
    const res = await cancelUpload(row.id);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/Remove file/);
    expect(await prisma.bidFile.count()).toBe(1);
    expect(done.status).toBe(201);
  });

  it("answers 503 'File storage is not set up yet.' when there is no bucket, and nothing is recorded", async () => {
    setStorageForTests(null);
    const res = await startUpload("DRAWINGS", "a.pdf", "application/pdf", 100);
    expect(res.status).toBe(503);
    expect(res.body.error).toBe("File storage is not set up yet.");
    expect(await prisma.comUpload.count()).toBe(0);
    expect((await request(app).put("/commercial/uploads/x/parts/1").set(bearer(token)).set("Content-Type", "application/octet-stream").send(Buffer.from("x"))).status).toBe(503);
    expect((await completeUpload("x")).status).toBe(503);
    expect((await cancelUpload("x")).status).toBe(503);
    expect((await request(app).get("/commercial/files/x/download").set(bearer(token))).status).toBe(503);
    expect((await request(app).delete("/commercial/files/x").set(bearer(token))).status).toBe(503);
  });

  it("answers 503 when the bucket variables are absent from the environment (the real default)", async () => {
    setStorageForTests(undefined);
    const keep = Object.fromEntries(["BUCKET_ENDPOINT", "BUCKET_REGION", "BUCKET_NAME", "BUCKET_ACCESS_KEY_ID", "BUCKET_SECRET_ACCESS_KEY"].map((k) => [k, process.env[k]]));
    for (const k of Object.keys(keep)) delete process.env[k];
    try {
      const res = await startUpload("OTHER", "a.txt", "text/plain", 5);
      expect(res.status).toBe(503);
      expect(res.body.error).toBe("File storage is not set up yet.");
    } finally {
      for (const [k, v] of Object.entries(keep)) if (v !== undefined) process.env[k] = v;
    }
  });

  it("reports whether storage is set up, for the Upload files control", async () => {
    expect((await request(app).get("/commercial/storage-status").set(bearer(token))).body).toEqual({ ready: true });
    setStorageForTests(null);
    expect((await request(app).get("/commercial/storage-status").set(bearer(token))).body).toEqual({ ready: false });
    expect((await request(app).get("/commercial/storage-status")).status).toBe(401);
  });

  it("accepts a PDF for Drawings, Specs and Addendum only; a Quote takes a PDF or a picture; Other takes anything", async () => {
    const pdf = await makePdf(1);
    for (const kind of ["DRAWINGS", "SPECS", "ADDENDUM", "QUOTE"]) expect((await upload(kind, "a.pdf", "application/pdf", pdf)).status).toBe(201);
    const png = Buffer.from("89504e470d0a1a0a", "hex");
    for (const kind of ["DRAWINGS", "SPECS", "ADDENDUM"]) {
      const refused = await upload(kind, "a.png", "image/png", png);
      expect(refused.status).toBe(415);
      expect(refused.body.error).toMatch(/must be a PDF/);
    }
    expect((await upload("QUOTE", "a.png", "image/png", png)).status).toBe(201);
    expect((await upload("QUOTE", "a.csv", "text/csv", Buffer.from("a,b"))).status).toBe(415);
    expect((await upload("OTHER", "a.csv", "text/csv", Buffer.from("a,b"))).status).toBe(201);
    expect((await upload("OTHER", "a.bin", "application/octet-stream", Buffer.from("zz"))).status).toBe(201);
  });

  it("refuses an unknown kind, an empty file and an archived project", async () => {
    expect((await startUpload("MYSTERY", "a.pdf", "application/pdf", 10)).status).toBe(400);
    const empty = await startUpload("OTHER", "a.txt", "text/plain", 0);
    expect(empty.status).toBe(400);
    expect(empty.body.error).toBe("That file is empty.");
    expect(storage.multipart.size).toBe(0);

    await request(app).post(`/commercial/projects/${projectId}/archive`).set(bearer(token));
    const archived = await startUpload("OTHER", "a.txt", "text/plain", 1);
    expect(archived.status).toBe(409);
    expect(archived.body.error).toMatch(/Restore it/);
  });

  it("takes a JSON file the way the CRM always sends parts (octet-stream body, the real type given at the start)", async () => {
    const json = Buffer.from(JSON.stringify({ takeoff: "x".repeat(2_500) }));
    const res = await upload("OTHER", "big.json", "application/json", json);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ mime: "application/json", bytes: json.length });
  });

  it("refuses a part that a body parser already read (sent as JSON), rather than storing nothing", async () => {
    const { body: started } = await startUpload("OTHER", "small.json", "text/plain", 10);
    const res = await request(app)
      .put(`/commercial/uploads/${started.uploadId}/parts/1`)
      .set(bearer(token))
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ a: 1 }));
    expect(res.status).toBe(415);
    expect((await prisma.comUpload.findUniqueOrThrow({ where: { id: started.uploadId } })).receivedBytes).toBe(0);
  });

  it("strips folders from the file name", async () => {
    const res = await upload("OTHER", "C:\\Users\\Someone\\Desktop\\plan set.txt", "text/plain", Buffer.from("x"));
    expect(res.body.originalName).toBe("plan set.txt");
  });

  it("leaves sha256 empty when the web program lost its running hash mid-upload, and the worker's check fills it in from storage", async () => {
    const body = Buffer.from(Array.from({ length: PART * 2 + 50 }, (_, i) => (i * 7) % 256));
    const { body: started } = await startUpload("OTHER", "restart.bin", "application/octet-stream", body.length);
    const id = started.uploadId as string;
    await sendPart(id, 1, body.subarray(0, PART));
    forgetHeldHashesForTests(); // the web program restarted here
    await sendPart(id, 2, body.subarray(PART, PART * 2));
    await sendPart(id, 3, body.subarray(PART * 2));
    const done = await completeUpload(id);
    expect(done.status).toBe(201);
    expect((await prisma.bidFile.findUniqueOrThrow({ where: { id: done.body.id } })).sha256).toBeNull();
    await runQueued();
    expect((await prisma.bidFile.findUniqueOrThrow({ where: { id: done.body.id } })).sha256).toBe(sha256(body));
    expect((await prisma.comJob.findFirstOrThrow()).state).toBe("done");
  });
});

describe("streaming", () => {
  /** A storage that reports each chunk of a part the moment it is read, so a test can tell what had arrived and when. */
  class SpyStorage extends MemoryStorage {
    chunksSeen = 0;
    bytesSeen = 0;
    biggestChunk = 0;
    firstChunk!: () => void;
    firstChunkSeen = new Promise<void>((resolve) => { this.firstChunk = resolve; });
    override async uploadPart(key: string, uploadId: string, n: number, body: Readable, length: number): Promise<string> {
      const kept: Buffer[] = [];
      for await (const chunk of body) {
        const c = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        this.chunksSeen += 1;
        this.bytesSeen += c.length;
        this.biggestChunk = Math.max(this.biggestChunk, c.length);
        this.firstChunk();
        kept.push(c);
      }
      return super.uploadPart(key, uploadId, n, Readable.from(kept), length);
    }
  }

  it("hands a part's chunks to storage while the request is still arriving - the part is never collected first", async () => {
    const spy = new SpyStorage();
    setStorageForTests(spy);
    const piece = Buffer.alloc(256 * 1024, 7);
    const pieces = 12;
    const total = piece.length * pieces;
    setPartBytesForTests(total);
    const { body: started } = await startUpload("OTHER", "stream.bin", "application/octet-stream", total);
    const server = app.listen(0);
    try {
      const { port } = server.address() as AddressInfo;
      const status = await new Promise<{ code: number; bytesBeforeEnd: number }>((resolve, reject) => {
        let bytesBeforeEnd = -1;
        const req = http.request({
          port, method: "PUT", path: `/commercial/uploads/${started.uploadId}/parts/1`,
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream", "Transfer-Encoding": "chunked" },
        }, (res) => { res.resume(); res.on("end", () => resolve({ code: res.statusCode ?? 0, bytesBeforeEnd })); });
        req.on("error", reject);
        void (async () => {
          req.write(piece);
          // If the route collected the part before storing it, storage would see nothing until req.end() and this would time out.
          await Promise.race([
            spy.firstChunkSeen,
            new Promise((_, rej) => setTimeout(() => rej(new Error("storage saw no data while the request was still open")), 4000)),
          ]);
          for (let i = 1; i < pieces; i++) {
            req.write(piece);
            await new Promise((r) => setTimeout(r, 15));
          }
          bytesBeforeEnd = spy.bytesSeen;
          req.end();
        })().catch((e) => { req.destroy(); reject(e); });
      });
      expect(status.code).toBe(200);
      expect(status.bytesBeforeEnd).toBeGreaterThan(piece.length * (pieces / 2));
      expect(spy.bytesSeen).toBe(total);
      expect(spy.biggestChunk).toBeLessThanOrEqual(1024 * 1024);
      const done = await completeUpload(started.uploadId);
      expect(done.status).toBe(201);
      expect((await prisma.bidFile.findUniqueOrThrow({ where: { id: done.body.id } })).sha256).toBe(sha256(Buffer.concat(Array.from({ length: pieces }, () => piece))));
    } finally {
      server.close();
    }
  });

  it("records nothing for a part the client abandons halfway, and the upload can still be cancelled clean", async () => {
    const spy = new SpyStorage();
    setStorageForTests(spy);
    setPartBytesForTests(1024 * 1024);
    const { body: started } = await startUpload("OTHER", "half.bin", "application/octet-stream", 1024 * 1024);
    const server = app.listen(0);
    try {
      const { port } = server.address() as AddressInfo;
      await new Promise<void>((resolve) => {
        const req = http.request({
          port, method: "PUT", path: `/commercial/uploads/${started.uploadId}/parts/1`,
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream", "Transfer-Encoding": "chunked" },
        });
        req.on("error", () => resolve());
        req.write(Buffer.alloc(64 * 1024, 1));
        void spy.firstChunkSeen.then(() => { req.destroy(); resolve(); });
      });
      await new Promise((r) => setTimeout(r, 300));
      expect(await prisma.bidFile.count()).toBe(0);
      expect((await prisma.comUpload.findUniqueOrThrow({ where: { id: started.uploadId } })).receivedBytes).toBe(0);
      expect(spy.objects.size).toBe(0);
      expect((await cancelUpload(started.uploadId)).status).toBe(204);
      expect(spy.multipart.size).toBe(0);
    } finally {
      server.close();
    }
  });
});

describe("the file's check job", () => {
  it("counts a PDF's pages: queued, then 'Received — N pages'", async () => {
    const pdf = await makePdf(3);
    const { body: file } = await upload("DRAWINGS", "set.pdf", "application/pdf", pdf);
    let list = await request(app).get(`/commercial/projects/${projectId}/files`).set(bearer(token));
    expect(list.body[0].job).toMatchObject({ state: "queued" });

    // initialBytes 256 forces pdf.js to read the rest of this small file by byte range, as it does for a big one.
    const ranges: Array<{ start: number; end?: number } | undefined> = [];
    const realGet = storage.get.bind(storage);
    storage.get = async (key, range) => { ranges.push(range); return realGet(key, range); };
    expect(await runQueued({ initialBytes: 256 })).toBe(1);
    expect(ranges.length).toBeGreaterThan(1); // the front 256 bytes, then at least one more range - never one read of the whole file
    expect(ranges.every((r) => r !== undefined)).toBe(true);
    list = await request(app).get(`/commercial/projects/${projectId}/files`).set(bearer(token));
    expect(list.body[0].id).toBe(file.id);
    expect(list.body[0].job).toMatchObject({ state: "done", progress: 100, message: "Received — 3 pages", result: { pages: 3, bytes: pdf.length } });
  });

  it("counts a one-page PDF as '1 page', and reads whole when the front chunk is the whole file", async () => {
    await upload("SPECS", "one.pdf", "application/pdf", await makePdf(1));
    await runQueued();
    const list = await request(app).get(`/commercial/projects/${projectId}/files`).set(bearer(token));
    expect(list.body[0].job.message).toBe("Received — 1 page");
  });

  it("for a file that is not a PDF just records its size", async () => {
    await upload("OTHER", "notes.txt", "text/plain", Buffer.from("twelve bytes"));
    await runQueued();
    const list = await request(app).get(`/commercial/projects/${projectId}/files`).set(bearer(token));
    expect(list.body[0].job).toMatchObject({ state: "done", message: "Received", result: { bytes: 12 } });
  });

  it("writes the reason on the row when a PDF cannot be read", async () => {
    await upload("DRAWINGS", "broken.pdf", "application/pdf", Buffer.from("this is not a pdf at all, just text pretending"));
    await runQueued();
    const list = await request(app).get(`/commercial/projects/${projectId}/files`).set(bearer(token));
    expect(list.body[0].job.state).toBe("failed");
    expect(list.body[0].job.message).toMatch(/PDF/);
  });

  it("fails the check with a plain reason, instead of sitting at 'Checking…', when a byte range cannot be read back from storage", async () => {
    const pdf = await makePdf(3);
    await upload("DRAWINGS", "set.pdf", "application/pdf", pdf);
    const realGet = storage.get.bind(storage);
    let reads = 0;
    storage.get = async (key, range) => {
      reads += 1;
      if (reads > 1) throw new Error("bucket refused the range"); // the front of the file is read; every later range is refused
      return realGet(key, range);
    };
    const started = Date.now();
    await runQueued({ initialBytes: 256 });
    expect(Date.now() - started).toBeLessThan(8000);
    const list = await request(app).get(`/commercial/projects/${projectId}/files`).set(bearer(token));
    expect(list.body[0].job).toMatchObject({ state: "failed", message: "The file could not be read back from storage." });
    const events = await commercialEvents(1);
    expect(events.some((e) => e.level === "error" && /reading a stored PDF/.test(e.message) && /bucket refused the range/.test(e.detailsJson ?? ""))).toBe(true);
  }, 20_000);

  it("fails the job on screen when the queue is down, and the upload still stands", async () => {
    queue.failWith = new Error("queue down");
    const res = await upload("OTHER", "a.txt", "text/plain", Buffer.from("x"));
    expect(res.status).toBe(201);
    expect(res.body.job.state).toBe("failed");
    expect(res.body.job.message).toBe("The file checker could not be reached.");
    expect(await prisma.bidFile.count()).toBe(1);
  });

  it("moves a job queued -> running -> done and serves each step at GET /commercial/jobs/:id", async () => {
    const job = await createJob({ kind: "file.check", subjectType: "BidFile", subjectId: "x" });
    const read = async () => (await request(app).get(`/commercial/jobs/${job.id}`).set(bearer(token))).body;
    expect(await read()).toMatchObject({ state: "queued", progress: 0, startedAt: null, finishedAt: null });
    await markRunning(job.id);
    expect(await read()).toMatchObject({ state: "running", progress: 5 });
    expect((await read()).startedAt).not.toBeNull();
    await setProgress(job.id, 60, "Halfway");
    expect(await read()).toMatchObject({ state: "running", progress: 60, message: "Halfway" });
    await markDone(job.id, "Received — 2 pages", { pages: 2 });
    const done = await read();
    expect(done).toMatchObject({ state: "done", progress: 100, result: { pages: 2 } });
    expect(done.finishedAt).not.toBeNull();
  });

  it("can fail a job with a message, and answers 404 for a job that does not exist", async () => {
    const job = await createJob({ kind: "file.check", subjectType: "BidFile", subjectId: "x" });
    await markFailed(job.id, "Because.");
    expect((await request(app).get(`/commercial/jobs/${job.id}`).set(bearer(token))).body).toMatchObject({ state: "failed", message: "Because." });
    expect((await request(app).get("/commercial/jobs/nope").set(bearer(token))).status).toBe(404);
  });

  it("does nothing, and does not throw, for a job whose file was removed first", async () => {
    const { body: file } = await upload("OTHER", "a.txt", "text/plain", Buffer.from("x"));
    await request(app).delete(`/commercial/files/${file.id}`).set(bearer(token));
    expect(await runQueued()).toBe(1); // the queued message still runs; its job row is gone, so nothing is written
    expect(await prisma.comJob.count()).toBe(0);
  });
});

describe("storage errors are reported plainly and logged", () => {
  const refusal = (what: string) => async () => { throw new Error(what); };

  it("on starting an upload: one plain sentence, an error event, no upload row", async () => {
    storage.createMultipartUpload = refusal("start refused");
    const res = await startUpload("OTHER", "a.txt", "text/plain", 5);
    expect(res.status).toBe(502);
    expect(res.body.error).toBe(STORAGE_REFUSED_TEXT);
    expect(await prisma.comUpload.count()).toBe(0);
    const [event] = await commercialEvents(1);
    expect(event).toMatchObject({ level: "error", source: "commercial" });
    expect(event.message).toBe("File storage failed while starting an upload.");
    expect(event.detailsJson).toContain("start refused");
  });

  it("on a part: the plain sentence, an error event naming the error, and the part is not recorded", async () => {
    const { body: started } = await startUpload("OTHER", "a.bin", "application/octet-stream", 10);
    storage.uploadPart = refusal("part refused");
    const res = await sendPart(started.uploadId, 1, Buffer.alloc(10, 1));
    expect(res.status).toBe(502);
    expect(res.body.error).toBe(STORAGE_REFUSED_TEXT);
    expect((await prisma.comUpload.findUniqueOrThrow({ where: { id: started.uploadId } })).receivedBytes).toBe(0);
    const events = await commercialEvents(1);
    expect(events[0]).toMatchObject({ level: "error", source: "commercial", message: "File storage failed while storing part 1 of an upload." });
    expect(events[0].detailsJson).toContain("part refused");
  });

  it("on completing: the plain sentence, an error event, nothing recorded, and the upload stays open to try again", async () => {
    const { body: started } = await startUpload("OTHER", "a.bin", "application/octet-stream", 10);
    await sendPart(started.uploadId, 1, Buffer.alloc(10, 1));
    const real = storage.completeMultipartUpload.bind(storage);
    storage.completeMultipartUpload = refusal("complete refused");
    const res = await completeUpload(started.uploadId);
    expect(res.status).toBe(502);
    expect(res.body.error).toBe(STORAGE_REFUSED_TEXT);
    expect(await prisma.bidFile.count()).toBe(0);
    expect((await prisma.comUpload.findUniqueOrThrow({ where: { id: started.uploadId } })).state).toBe("open");
    const events = await commercialEvents(1);
    expect(events[0]).toMatchObject({ level: "error", message: "File storage failed while finishing an upload." });
    storage.completeMultipartUpload = real;
    expect((await completeUpload(started.uploadId)).status).toBe(201); // the retry works
  });

  it("on download: the plain sentence and an error event (a missing file is still just a 404)", async () => {
    const { body: file } = await upload("OTHER", "a.txt", "text/plain", Buffer.from("hello"));
    const realHead = storage.head.bind(storage);
    storage.head = refusal("head refused");
    const res = await request(app).get(`/commercial/files/${file.id}/download`).set(bearer(token));
    expect(res.status).toBe(502);
    expect(res.body.error).toBe(STORAGE_REFUSED_TEXT);
    expect((await commercialEvents(1))[0]).toMatchObject({ level: "error", source: "commercial" });
    storage.head = realHead;
    storage.get = refusal("get refused");
    const second = await request(app).get(`/commercial/files/${file.id}/download`).set(bearer(token));
    expect(second.status).toBe(502);
    expect(second.body.error).toBe(STORAGE_REFUSED_TEXT);
  });

  it("on removing a file: the plain sentence, an error event, and the row stays", async () => {
    const { body: file } = await upload("OTHER", "a.txt", "text/plain", Buffer.from("x"));
    storage.delete = refusal("delete refused");
    const res = await request(app).delete(`/commercial/files/${file.id}`).set(bearer(token));
    expect(res.status).toBe(502);
    expect(res.body.error).toBe(STORAGE_REFUSED_TEXT);
    expect(await prisma.bidFile.count()).toBe(1);
    expect((await commercialEvents(1))[0]).toMatchObject({ level: "error", message: "File storage failed while removing a file." });
  });

  it("on cancelling: the plain sentence, an error event, and the upload stays open for the sweep to finish", async () => {
    const { body: started } = await startUpload("OTHER", "a.bin", "application/octet-stream", 10);
    storage.abortMultipartUpload = refusal("abort refused");
    const res = await cancelUpload(started.uploadId);
    expect(res.status).toBe(502);
    expect(res.body.error).toBe(STORAGE_REFUSED_TEXT);
    expect((await prisma.comUpload.findUniqueOrThrow({ where: { id: started.uploadId } })).state).toBe("open");
    expect((await commercialEvents(1))[0]).toMatchObject({ level: "error" });
  });

  it("never puts settings or secrets in the log", async () => {
    process.env.BUCKET_SECRET_ACCESS_KEY = "super-secret-value-123";
    try {
      storage.createMultipartUpload = refusal("start refused");
      await startUpload("OTHER", "a.txt", "text/plain", 5);
      const events = await commercialEvents(1);
      expect(JSON.stringify(events)).not.toContain("super-secret-value-123");
    } finally {
      delete process.env.BUCKET_SECRET_ACCESS_KEY;
    }
  });
});

describe("download", () => {
  it("streams the whole file back with its type and name", async () => {
    const pdf = await makePdf(2);
    const { body: file } = await upload("DRAWINGS", "set.pdf", "application/pdf", pdf);
    const res = await request(app).get(`/commercial/files/${file.id}/download`).set(bearer(token)).buffer(true).parse((r, cb) => {
      const parts: Buffer[] = [];
      r.on("data", (c: Buffer) => parts.push(c));
      r.on("end", () => cb(null, Buffer.concat(parts)));
    });
    expect(res.status).toBe(200);
    expect(res.headers["accept-ranges"]).toBe("bytes");
    expect(res.headers["content-type"]).toContain("application/pdf");
    expect(res.headers["content-disposition"]).toContain('filename="set.pdf"');
    expect(res.headers["content-length"]).toBe(String(pdf.length));
    expect(res.headers.etag).toBe(`"${sha256(pdf)}"`);
    expect((res.body as Buffer).equals(pdf)).toBe(true);
  });

  it("serves a byte range with 206 and Content-Range, an open-ended range, and a suffix range", async () => {
    const data = Buffer.from("0123456789abcdefghij");
    const { body: file } = await upload("OTHER", "d.bin", "application/octet-stream", data);
    const get = (range: string) => request(app).get(`/commercial/files/${file.id}/download`).set(bearer(token)).set("Range", range)
      .buffer(true).parse((r, cb) => { const parts: Buffer[] = []; r.on("data", (c: Buffer) => parts.push(c)); r.on("end", () => cb(null, Buffer.concat(parts))); });

    const a = await get("bytes=2-5");
    expect(a.status).toBe(206);
    expect(a.headers["content-range"]).toBe("bytes 2-5/20");
    expect(a.headers["content-length"]).toBe("4");
    expect((a.body as Buffer).toString()).toBe("2345");

    const b = await get("bytes=15-");
    expect(b.status).toBe(206);
    expect((b.body as Buffer).toString()).toBe("fghij");
    expect(b.headers["content-range"]).toBe("bytes 15-19/20");

    const c = await get("bytes=-4");
    expect((c.body as Buffer).toString()).toBe("ghij");

    const past = await request(app).get(`/commercial/files/${file.id}/download`).set(bearer(token)).set("Range", "bytes=50-60");
    expect(past.status).toBe(416);
    expect(past.headers["content-range"]).toBe("bytes */20");
  });

  it("answers 404 for a file that does not exist or is no longer in storage", async () => {
    expect((await request(app).get("/commercial/files/nope/download").set(bearer(token))).status).toBe(404);
    const { body: file } = await upload("OTHER", "a.txt", "text/plain", Buffer.from("x"));
    storage.objects.clear();
    expect((await request(app).get(`/commercial/files/${file.id}/download`).set(bearer(token))).status).toBe(404);
  });
});

describe("change a file's kind", () => {
  it("changes the kind and writes the history row, in one go", async () => {
    const pdf = await makePdf(1);
    const { body: file } = await upload("SPECS", "E-sheets.pdf", "application/pdf", pdf);
    const res = await request(app).patch(`/commercial/files/${file.id}`).set(bearer(token)).send({ kind: "DRAWINGS" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: file.id, category: "DRAWINGS", job: { kind: "file.check" } });
    expect((await prisma.bidFile.findUniqueOrThrow({ where: { id: file.id } })).category).toBe("DRAWINGS");
    const row = await prisma.comHistory.findFirstOrThrow({ where: { entityId: projectId, field: "fileKind" } });
    expect(row).toMatchObject({ oldValue: "E-sheets.pdf: Specs", newValue: "E-sheets.pdf: Drawings", by: "Kyle" });
  });

  it("obeys the same type rules as upload: a picture cannot become Drawings, but can be a Quote or Other", async () => {
    const png = Buffer.from("89504e470d0a1a0a", "hex");
    const { body: file } = await upload("QUOTE", "photo.png", "image/png", png);
    const refused = await request(app).patch(`/commercial/files/${file.id}`).set(bearer(token)).send({ kind: "DRAWINGS" });
    expect(refused.status).toBe(415);
    expect(refused.body.error).toMatch(/Drawings must be a PDF/);
    expect((await prisma.bidFile.findUniqueOrThrow({ where: { id: file.id } })).category).toBe("QUOTE");
    expect((await request(app).patch(`/commercial/files/${file.id}`).set(bearer(token)).send({ kind: "OTHER" })).status).toBe(200);
  });

  it("writes no history when the kind is unchanged, and refuses an unknown kind or file", async () => {
    const { body: file } = await upload("OTHER", "a.txt", "text/plain", Buffer.from("x"));
    expect((await request(app).patch(`/commercial/files/${file.id}`).set(bearer(token)).send({ kind: "OTHER" })).status).toBe(200);
    expect(await prisma.comHistory.count({ where: { field: "fileKind" } })).toBe(0);
    expect((await request(app).patch(`/commercial/files/${file.id}`).set(bearer(token)).send({ kind: "MYSTERY" })).status).toBe(400);
    expect((await request(app).patch("/commercial/files/nope").set(bearer(token)).send({ kind: "OTHER" })).status).toBe(404);
  });
});

describe("remove file", () => {
  it("deletes the bucket object, the row and its jobs, and writes history", async () => {
    const { body: file } = await upload("OTHER", "a.txt", "text/plain", Buffer.from("x"));
    await runQueued();
    expect(storage.objects.size).toBe(1);

    const res = await request(app).delete(`/commercial/files/${file.id}`).set(bearer(token));
    expect(res.status).toBe(204);
    expect(storage.objects.size).toBe(0);
    expect(await prisma.bidFile.count()).toBe(0);
    expect(await prisma.comJob.count()).toBe(0);
    const rows = await prisma.comHistory.findMany({ where: { entityId: projectId, field: "files" }, orderBy: { at: "asc" } });
    expect(rows.map((r) => [r.oldValue, r.newValue])).toEqual([[null, "a.txt (Other)"], ["a.txt (Other)", null]]);
    expect((await request(app).delete(`/commercial/files/${file.id}`).set(bearer(token))).status).toBe(404);
  });
});
