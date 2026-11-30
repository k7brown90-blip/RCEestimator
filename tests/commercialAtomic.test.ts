import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { app } from "../src/app";
import { prisma } from "../src/lib/prisma";
import { setPartBytesForTests } from "../src/commercial/routes";
import { createJob } from "../src/commercial/jobs";
import { InMemoryQueue, setQueueForTests } from "../src/commercial/queue";
import { MemoryStorage, setStorageForTests } from "../src/commercial/storage";
import { STUCK_QUEUED_MESSAGE, STUCK_RUNNING_MESSAGE, sweepStaleWork } from "../src/commercial/sweep";
import {
  bearer,
  cleanCommercial,
  commercialEvents,
  disablePinGate,
  enablePinGate,
  installHistoryFailTrigger,
  pinToken,
  removeHistoryFailTrigger,
} from "./helpers/commercialFixture";

/**
 * Review fix 5: a change and its history row are ONE transaction (a history row Postgres refuses means the change is not saved
 * either). Review fix 2b: the worker's sweep fails jobs stuck running/queued and aborts uploads nobody touched for 24 hours.
 * The history failure is a real database refusal (a trigger the fixture installs), not a stub.
 */
let storage: MemoryStorage;
let token: string;

beforeAll(async () => {
  await enablePinGate();
  await installHistoryFailTrigger();
});
afterAll(async () => {
  await removeHistoryFailTrigger();
  await cleanCommercial();
  disablePinGate();
});
beforeEach(async () => {
  await cleanCommercial();
  storage = new MemoryStorage();
  setStorageForTests(storage);
  setQueueForTests(new InMemoryQueue());
  setPartBytesForTests(1000);
  token = await pinToken(app);
});
afterEach(() => {
  setStorageForTests(undefined);
  setQueueForTests(undefined);
  setPartBytesForTests(undefined);
});

const makeProject = async (name = "Harbor Medical Office") => {
  const res = await request(app).post("/commercial/projects").set(bearer(token)).send({ name });
  return res.body.id as string;
};

describe("a change and its history are one transaction", () => {
  it("creating a project: history refused -> no project", async () => {
    const res = await request(app).post("/commercial/projects").set(bearer(token)).send({ name: "FAIL-ME project" });
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(await prisma.comProject.count()).toBe(0);
    expect(await prisma.comHistory.count()).toBe(0);
  });

  it("editing a project: history refused -> the edit is not saved", async () => {
    const id = await makeProject();
    const res = await request(app).patch(`/commercial/projects/${id}`).set(bearer(token)).send({ name: "FAIL-ME", city: "Exampleton" });
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(await prisma.comProject.findUniqueOrThrow({ where: { id } })).toMatchObject({ name: "Harbor Medical Office", city: null });
    expect(await prisma.comHistory.count({ where: { field: "city" } })).toBe(0);
  });

  it("archiving and restoring: history refused -> the status does not change", async () => {
    const id = await makeProject();
    await prisma.comProject.update({ where: { id }, data: { name: "FAIL-ME" } }); // behind the app's back, so only the history write fails
    const archive = await request(app).post(`/commercial/projects/${id}/archive`).set(bearer(token));
    expect(archive.status).toBeGreaterThanOrEqual(500);
    expect((await prisma.comProject.findUniqueOrThrow({ where: { id } })).status).toBe("ACTIVE");
    await prisma.comProject.update({ where: { id }, data: { status: "ARCHIVED" } });
    const restore = await request(app).post(`/commercial/projects/${id}/restore`).set(bearer(token));
    expect(restore.status).toBeGreaterThanOrEqual(500);
    expect((await prisma.comProject.findUniqueOrThrow({ where: { id } })).status).toBe("ARCHIVED");
    expect(await prisma.comHistory.count({ where: { field: "status" } })).toBe(0);
  });

  /** A stored file on an ordinary project; the project is then renamed FAIL-ME behind the app's back so only later history writes are refused. */
  async function storedFile(name: string, kind = "OTHER", type = "text/plain") {
    const projectId = await makeProject();
    const body = Buffer.from("hello");
    const start = await request(app).post(`/commercial/projects/${projectId}/uploads`).set(bearer(token)).send({ kind, name, type, totalBytes: body.length });
    await request(app).put(`/commercial/uploads/${start.body.uploadId}/parts/1`).set(bearer(token)).set("Content-Type", "application/octet-stream").send(body);
    const done = await request(app).post(`/commercial/uploads/${start.body.uploadId}/complete`).set(bearer(token));
    await prisma.comProject.update({ where: { id: projectId }, data: { name: "FAIL-ME" } });
    return { projectId, uploadId: start.body.uploadId as string, done };
  }

  it("changing a file's kind: history refused -> the kind is not changed", async () => {
    const { done } = await storedFile("plan.pdf", "SPECS", "application/pdf");
    expect(done.status).toBe(201);
    const res = await request(app).patch(`/commercial/files/${done.body.id}`).set(bearer(token)).send({ kind: "DRAWINGS" });
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect((await prisma.bidFile.findUniqueOrThrow({ where: { id: done.body.id } })).category).toBe("SPECS");
    expect(await prisma.comHistory.count({ where: { field: "fileKind" } })).toBe(0);
  });

  it("removing a file: history refused -> the row and its jobs stay", async () => {
    const { done } = await storedFile("plan.txt");
    expect(done.status).toBe(201);
    const res = await request(app).delete(`/commercial/files/${done.body.id}`).set(bearer(token));
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(await prisma.bidFile.count()).toBe(1);
    expect(await prisma.comJob.count()).toBe(1);
  });

  it("finishing an upload: history refused -> no file, no job, the upload is closed, and the stored object is taken back out", async () => {
    const projectId = await makeProject();
    const body = Buffer.from("hello");
    const start = await request(app).post(`/commercial/projects/${projectId}/uploads`).set(bearer(token)).send({ kind: "OTHER", name: "FAIL-ME.txt", type: "text/plain", totalBytes: body.length });
    await request(app).put(`/commercial/uploads/${start.body.uploadId}/parts/1`).set(bearer(token)).set("Content-Type", "application/octet-stream").send(body);
    const done = await request(app).post(`/commercial/uploads/${start.body.uploadId}/complete`).set(bearer(token));
    expect(done.status).toBeGreaterThanOrEqual(500);
    expect(await prisma.bidFile.count()).toBe(0);
    expect(await prisma.comJob.count()).toBe(0);
    expect(await prisma.comHistory.count({ where: { field: "files" } })).toBe(0);
    expect((await prisma.comUpload.findUniqueOrThrow({ where: { id: start.body.uploadId } })).state).toBe("aborted");
    expect(storage.objects.size).toBe(0);
  });

  it("when that cleanup is itself refused by the bucket, the leftover is logged as a warn (nothing is swallowed)", async () => {
    const projectId = await makeProject();
    const body = Buffer.from("hello");
    const start = await request(app).post(`/commercial/projects/${projectId}/uploads`).set(bearer(token)).send({ kind: "OTHER", name: "FAIL-ME.txt", type: "text/plain", totalBytes: body.length });
    await request(app).put(`/commercial/uploads/${start.body.uploadId}/parts/1`).set(bearer(token)).set("Content-Type", "application/octet-stream").send(body);
    storage.delete = async () => { throw new Error("delete refused"); };
    await request(app).post(`/commercial/uploads/${start.body.uploadId}/complete`).set(bearer(token));
    const events = await commercialEvents(1);
    const warn = events.find((e) => e.level === "warn");
    expect(warn).toBeDefined();
    expect(warn?.source).toBe("commercial");
    expect(warn?.message).toMatch(/Cleanup failed while removing a stored file that could not be recorded/);
    expect(warn?.detailsJson).toContain("delete refused");
  });
});

describe("the worker's sweep", () => {
  const ago = (ms: number) => new Date(Date.now() - ms);
  const MIN = 60_000;

  async function makeJob(state: "queued" | "running" | "done", over: { createdAt?: Date; startedAt?: Date }) {
    const job = await createJob({ kind: "file.check", subjectType: "BidFile", subjectId: `x-${Math.random()}` });
    return prisma.comJob.update({ where: { id: job.id }, data: { state, ...over } });
  }

  it("fails a check that has been running longer than its 3-minute expiry, and leaves a fresh one alone", async () => {
    const stuck = await makeJob("running", { startedAt: ago(4 * MIN) });
    const fresh = await makeJob("running", { startedAt: ago(1 * MIN) });
    const summary = await sweepStaleWork(storage);
    expect(summary).toMatchObject({ runningFailed: 1, queuedFailed: 0 });
    expect(await prisma.comJob.findUniqueOrThrow({ where: { id: stuck.id } })).toMatchObject({ state: "failed", message: STUCK_RUNNING_MESSAGE });
    expect((await prisma.comJob.findUniqueOrThrow({ where: { id: stuck.id } })).finishedAt).not.toBeNull();
    expect((await prisma.comJob.findUniqueOrThrow({ where: { id: fresh.id } })).state).toBe("running");
  });

  it("fails a check still queued after 10 minutes, and leaves a recent one and a finished one alone", async () => {
    const old = await makeJob("queued", { createdAt: ago(11 * MIN) });
    const recent = await makeJob("queued", { createdAt: ago(5 * MIN) });
    const done = await makeJob("done", { createdAt: ago(60 * MIN) });
    const summary = await sweepStaleWork(storage);
    expect(summary).toMatchObject({ queuedFailed: 1, runningFailed: 0 });
    expect(await prisma.comJob.findUniqueOrThrow({ where: { id: old.id } })).toMatchObject({ state: "failed", message: STUCK_QUEUED_MESSAGE });
    expect((await prisma.comJob.findUniqueOrThrow({ where: { id: recent.id } })).state).toBe("queued");
    expect((await prisma.comJob.findUniqueOrThrow({ where: { id: done.id } })).state).toBe("done");
  });

  async function openUpload(updatedAt: Date) {
    const projectId = await makeProject();
    const start = await request(app).post(`/commercial/projects/${projectId}/uploads`).set(bearer(token)).send({ kind: "OTHER", name: "a.bin", type: "application/octet-stream", totalBytes: 50 });
    await prisma.comUpload.update({ where: { id: start.body.uploadId }, data: { updatedAt } });
    return start.body.uploadId as string;
  }

  it("aborts an upload untouched for 24 hours (and frees it in storage), and leaves a recent one open", async () => {
    const stale = await openUpload(ago(25 * 60 * MIN));
    const recent = await openUpload(ago(2 * 60 * MIN));
    expect(storage.multipart.size).toBe(2);
    const summary = await sweepStaleWork(storage);
    expect(summary.uploadsAborted).toBe(1);
    expect((await prisma.comUpload.findUniqueOrThrow({ where: { id: stale } })).state).toBe("aborted");
    expect((await prisma.comUpload.findUniqueOrThrow({ where: { id: recent } })).state).toBe("open");
    expect(storage.multipart.size).toBe(1);
  });

  it("when the bucket refuses the abort, the upload stays open for the next sweep and a warn is logged", async () => {
    const stale = await openUpload(ago(30 * 60 * MIN));
    storage.abortMultipartUpload = async () => { throw new Error("abort refused"); };
    expect((await sweepStaleWork(storage)).uploadsAborted).toBe(0);
    expect((await prisma.comUpload.findUniqueOrThrow({ where: { id: stale } })).state).toBe("open");
    const events = await commercialEvents(1);
    expect(events.some((e) => e.level === "warn" && e.source === "commercial" && /abandoned upload/.test(e.message))).toBe(true);
  });

  it("does nothing to a clean database", async () => {
    expect(await sweepStaleWork(storage)).toEqual({ runningFailed: 0, queuedFailed: 0, uploadsAborted: 0 });
  });
});
