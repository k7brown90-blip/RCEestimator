import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { app } from "../src/app";
import { prisma } from "../src/lib/prisma";
import { runNecaImport } from "../src/commercial/necaImport";
import { necaEditionInUse } from "../src/commercial/necaGates";
import { InMemoryQueue, QUEUE_NECA_IMPORT, setQueueForTests } from "../src/commercial/queue";
import { MemoryStorage, setStorageForTests } from "../src/commercial/storage";
import { STUCK_IMPORT_RUNNING_MESSAGE, sweepOrphanNecaObjects, sweepStaleWork } from "../src/commercial/sweep";
import { printedPageOf } from "../src/commercial/necaPrintedPage";
import type { NecaPageText, NecaTextItem } from "../src/commercial/neca/parse";
import { SyntheticPage } from "./fixtures/neca-synthetic/pageBuilder";
import { runBackup } from "../src/commercial/backup";
import { NECA_OVER_LIMIT_TEXT, NECA_READ_ONLY_TEXT } from "../shared/commercial/neca";
import { CRM_POWERS } from "../shared/crmPowers";
import { aiAdminToken, bearer, cleanCommercial, commercialEvents, disablePinGate, enablePinGate, installHistoryFailTrigger, loginToken, pinToken, removeHistoryFailTrigger } from "./helpers/commercialFixture";
import { cleanPages, fakePdf, importEdition, messyPages } from "./helpers/necaFixture";

/**
 * Build plan M2b (NECA labor units): the tables, the import job on SYNTHETIC pages (no pdf.js, no real manual), the lifecycle
 * (staged -> active -> retired, discard), the approve gate, the server refusing edits to an active edition, the exact decimal
 * round trip, overrides and company units, search, and the history written beside every change.
 */
let storage: MemoryStorage;
let queue: InMemoryQueue;
let token: string;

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
  token = await pinToken(app);
});
afterEach(() => {
  setStorageForTests(undefined);
  setQueueForTests(undefined);
});

const get = (path: string, t = token) => request(app).get(`/commercial/neca${path}`).set(bearer(t));
const post = (path: string, body: object = {}, t = token) => request(app).post(`/commercial/neca${path}`).set(bearer(t)).send(body);
const patch = (path: string, body: object, t = token) => request(app).patch(`/commercial/neca${path}`).set(bearer(t)).send(body);
const del = (path: string, t = token) => request(app).delete(`/commercial/neca${path}`).set(bearer(t));

async function imported(options: Parameters<typeof importEdition>[4] = {}) {
  const result = await importEdition(app, token, storage, queue, options);
  if (result.step !== "done") throw new Error(`import stopped at ${result.step}: ${result.res.status} ${JSON.stringify(result.res.body)}`);
  return result.res.body as { id: string; code: string; status: string; parsed: boolean; unitCount: number; unconfirmedRepeats: number; approveBlockers: string[]; job: { state: string; progress: number; message: string } };
}

const unitsOf = async (editionId: string) => (await get(`/editions/${editionId}/units?limit=500`)).body.units as Array<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Confirm every repeated key, then approve. */
async function approved(options: Parameters<typeof importEdition>[4] = {}) {
  const edition = await imported(options);
  for (const unit of await unitsOf(edition.id)) {
    if (unit.repeatConfirmed === false) expect((await post(`/units/${unit.id}/confirm-repeat`)).status).toBe(200);
  }
  const res = await post(`/editions/${edition.id}/approve`);
  expect(res.status).toBe(200);
  return edition.id;
}

describe("importing an edition", () => {
  it("uploads the PDF under neca/, creates the staged edition with its history and a queued job, and the worker fills it in", async () => {
    const pdf = fakePdf();
    const start = await importEdition(app, token, storage, queue, { pdf, leaveQueued: true });
    expect(start.step).toBe("done");
    const waiting = start.res.body;
    expect(waiting).toMatchObject({ code: "SYN_TEST_1", title: "Synthetic Labor Units", status: "staged", parsed: false, unitCount: 0, importedBy: "Kyle" });
    expect(waiting.job).toMatchObject({ kind: "neca.import", state: "queued", subjectType: "NecaEdition", subjectId: waiting.id });
    expect(waiting.approveBlockers).toEqual(["This edition is still being read from the PDF."]);
    const row = await prisma.necaEdition.findUniqueOrThrow({ where: { id: waiting.id } });
    expect(row.storageKey).toBe(`neca/${waiting.id}`);
    expect(Buffer.concat((await storage.objects.get(row.storageKey))!.chunks).equals(pdf)).toBe(true);
    expect(queue.sent).toEqual([{ name: QUEUE_NECA_IMPORT, data: { jobId: waiting.job.id } }]);
    expect(await prisma.comHistory.findFirst({ where: { entityType: "NecaEdition", entityId: waiting.id, field: "edition" } })).toMatchObject({ by: "Kyle" });

    await queue.drain({ [QUEUE_NECA_IMPORT]: async (data) => { await runNecaImport(String(data.jobId), storage, { extract: async () => cleanPages() }); } });
    const done = (await get(`/editions/${waiting.id}`)).body;
    expect(done).toMatchObject({ parsed: true, unitCount: 7, pageCount: 3, parserRows: 7, independentRows: 7, countDifference: 0, unconfirmedRepeats: 1 });
    expect(done.job).toMatchObject({ state: "done", progress: 100, message: "7 rows in 3 sections" });
    expect(await prisma.comHistory.findFirst({ where: { entityType: "NecaEdition", entityId: waiting.id, field: "rows" } })).toBeTruthy();
    expect(await prisma.necaSection.count({ where: { editionId: waiting.id } })).toBe(3);
  });

  it("writes sections, headings and rows, numbering the repeated key and listing it in the report", async () => {
    const edition = await imported();
    const tree = (await get(`/editions/${edition.id}/tree`)).body;
    expect(tree.sections.map((s: { masterFormat: string; division: number; rowCount: number }) => [s.masterFormat, s.division, s.rowCount])).toEqual([
      ["26 05 33", 26, 4],
      ["27 05 00", 27, 2],
      ["91 10 00", 91, 1],
    ]);
    expect(tree.headings.map((h: { title: string }) => h.title)).toEqual(["Sprocket Tube", "Whistle Cable", "Gadget Tube"]);
    const units = await unitsOf(edition.id);
    expect(units).toHaveLength(7);
    const repeats = units.filter((u) => u.repeatOriginalKey !== null);
    expect(repeats).toHaveLength(1);
    expect(repeats[0]).toMatchObject({ stableKey: "26 05 33|sprocket tube|3/4-inch|REPEAT-2", repeatOriginalKey: "26 05 33|sprocket tube|3/4-inch", repeatConfirmed: false, page: 100 });
    expect(units.every((u) => u.headingId !== null)).toBe(true);

    const report = (await get(`/editions/${edition.id}/report`)).body.report;
    expect(report).toMatchObject({ parserRows: 7, independentRows: 7, pdfPages: 3, duplicateFinalKeys: 0, rowsPerDivision: { "26": 4, "27": 2, "91": 1 } });
    expect(report.repeatedKeys).toHaveLength(1);
    expect(report.repeatedKeys[0].rows.map((r: { page: number; confirmed: boolean | null }) => [r.page, r.confirmed])).toEqual([[100, null], [100, false]]);
    expect(report.rowsWithBlankColumn.count).toBe(0);
  });

  it("lists rows with a blank column and rows whose hours do not rise, live from the rows", async () => {
    const edition = await imported({ pages: messyPages() });
    const report = (await get(`/editions/${edition.id}/report`)).body.report;
    expect(report.rowsWithBlankColumn.count).toBe(1);
    expect(report.rowsWithBlankColumn.rows[0]).toMatchObject({ rowLabel: "small", page: 103 });
    expect(report.nonAscendingRows.count).toBe(1);
    expect(report.nonAscendingRows.rows[0]).toMatchObject({ rowLabel: "medium" });
    const small = report.rowsWithBlankColumn.rows[0];
    expect((await patch(`/units/${small.id}`, { rawDifficult: "2.25" })).status).toBe(200);
    expect((await get(`/editions/${edition.id}/report`)).body.report.rowsWithBlankColumn.count).toBe(0);
    expect((await get(`/editions/${edition.id}/units?flag=descending`)).body.total).toBe(1);
  });

  it("keeps a blank blank and works per-unit hours out exactly (1.25 per hundred is 0.0125, not 0.012500000000000001)", async () => {
    const edition = await imported({ pages: messyPages() });
    const units = await unitsOf(edition.id);
    const perHundred = units.find((u) => u.unitBasis === "C" && u.rawNormal === "1.25")!;
    expect(perHundred).toMatchObject({ divisor: 100, rawNormal: "1.25", perUnitNormal: "0.0125", perUnitDifficult: "0.015", perUnitVeryDifficult: "0.0175" });
    const perThousand = units.find((u) => u.unitBasis === "M")!;
    expect(perThousand).toMatchObject({ rawNormal: "12.00", perUnitNormal: "0.012" });
    const blank = units.find((u) => u.rowLabel === "small")!;
    expect(blank).toMatchObject({ rawNormal: "2.00", rawDifficult: null, perUnitDifficult: null });
    // And straight from the database: numeric columns, exact text, NULL for the blank.
    const raw = await prisma.$queryRaw<Array<{ n: string; p: string; d: string | null; pd: string | null }>>`
      SELECT "rawNormal"::text AS n, "perUnitNormal"::text AS p, "rawDifficult"::text AS d, "perUnitDifficult"::text AS pd FROM "NecaLaborUnit" WHERE "id" IN (${perHundred.id}, ${blank.id}) ORDER BY "rawNormal"`;
    expect(raw.find((r) => r.n.startsWith("1.25"))).toMatchObject({ n: "1.250000", p: "0.0125000000" });
    expect(raw.find((r) => r.d === null)).toMatchObject({ pd: null });
  });

  it("refuses a PDF whose fingerprint matches a staged or active edition, shows why, and removes the object it just stored", async () => {
    const pdf = fakePdf();
    const first = await imported({ pdf, code: "FIRST_ONE" });
    const objectsBefore = storage.objects.size;
    const again = await importEdition(app, token, storage, queue, { pdf, code: "SECOND_ONE" });
    expect(again.step).toBe("complete");
    expect(again.res.status).toBe(409);
    expect(again.res.body.error).toMatch(/already imported as the staged edition FIRST_ONE/);
    expect(storage.objects.size).toBe(objectsBefore);
    expect(await prisma.necaEdition.count()).toBe(1);
    // After the first is discarded, the same file imports again.
    expect((await del(`/editions/${first.id}`)).status).toBe(204);
    expect((await importEdition(app, token, storage, queue, { pdf, code: "SECOND_ONE" })).step).toBe("done");
  });

  it("refuses an edition code that is taken, before any bytes are sent", async () => {
    await imported({ code: "TAKEN_CODE" });
    const res = await importEdition(app, token, storage, queue, { code: "TAKEN_CODE" });
    expect(res.step).toBe("start");
    expect(res.res.status).toBe(409);
    const bad = await importEdition(app, token, storage, queue, { code: "no" });
    expect(bad.res.status).toBe(400);
    const notPdf = await request(app).post("/commercial/neca/uploads").set(bearer(token)).send({ code: "SOME_CODE", title: "x", name: "a.txt", type: "text/plain", totalBytes: 10 });
    expect(notPdf.status).toBe(415);
  });

  it("fails the job on screen, with a reason, when the PDF holds no labor rows or the pages cannot be read - and the edition can be discarded", async () => {
    const empty = await imported({ pages: [] });
    expect(empty).toMatchObject({ parsed: false, job: { state: "failed" } });
    expect(empty.job.message).toMatch(/No labor rows were found/);
    expect(empty.approveBlockers).toEqual(["This edition is still being read from the PDF."]);
    expect((await post(`/editions/${empty.id}/approve`)).status).toBe(409);
    expect((await del(`/editions/${empty.id}`)).status).toBe(204);
    expect(await prisma.comJob.count({ where: { subjectType: "NecaEdition" } })).toBe(0);
  });

  it("fails the job on screen when the queue is down; the stored PDF stands", async () => {
    queue.failWith = new Error("queue down");
    const res = await importEdition(app, token, storage, queue, { leaveQueued: true });
    expect(res.step).toBe("done");
    expect(res.res.body.job).toMatchObject({ state: "failed" });
    expect(res.res.body.job.message).toMatch(/worker could not be reached/);
    expect(await prisma.necaEdition.count()).toBe(1);
  });

  it("a worker that finds the edition discarded fails the job quietly and writes nothing", async () => {
    const waiting = (await importEdition(app, token, storage, queue, { leaveQueued: true })) as { res: { body: { id: string; job: { id: string } } } };
    expect((await del(`/editions/${waiting.res.body.id}`)).status).toBe(204);
    await runNecaImport(waiting.res.body.job.id, storage, { extract: async () => cleanPages() });
    expect(await prisma.necaLaborUnit.count()).toBe(0);
  });

  it("the sweep fails an import that has been running longer than its 30 minutes", async () => {
    const waiting = (await importEdition(app, token, storage, queue, { leaveQueued: true })).res.body;
    await prisma.comJob.update({ where: { id: waiting.job.id }, data: { state: "running", startedAt: new Date(Date.now() - 31 * 60_000) } });
    const summary = await sweepStaleWork(storage);
    expect(summary.runningFailed).toBe(1);
    expect((await prisma.comJob.findUniqueOrThrow({ where: { id: waiting.job.id } })).message).toBe(STUCK_IMPORT_RUNNING_MESSAGE);
  });

  it("the nightly backup copies neca/ as well as projects/", async () => {
    await imported();
    const destination = new MemoryStorage();
    const summary = await runBackup(storage, destination);
    expect(summary.copied).toBe(1);
    expect([...destination.objects.keys()].some((k) => k.startsWith("neca/"))).toBe(true);
  });

  it("streams the stored PDF back through the CRM with Range, and never through a URL token", async () => {
    const pdf = fakePdf();
    const edition = await imported({ pdf });
    const whole = await get(`/editions/${edition.id}/source`).buffer(true).parse((res, cb) => { const chunks: Buffer[] = []; res.on("data", (c: Buffer) => chunks.push(c)); res.on("end", () => cb(null, Buffer.concat(chunks))); });
    expect(whole.status).toBe(200);
    expect(whole.headers["content-type"]).toBe("application/pdf");
    expect((whole.body as Buffer).equals(pdf)).toBe(true);
    const part = await get(`/editions/${edition.id}/source`).set("Range", "bytes=0-9").buffer(true).parse((res, cb) => { const chunks: Buffer[] = []; res.on("data", (c: Buffer) => chunks.push(c)); res.on("end", () => cb(null, Buffer.concat(chunks))); });
    expect(part.status).toBe(206);
    expect((part.body as Buffer).toString()).toBe(pdf.subarray(0, 10).toString());
    expect((await request(app).get(`/commercial/neca/editions/${edition.id}/source`)).status).toBe(401);
  });
});

describe("who may do what", () => {
  it("lets an office login see and review, but the power-only actions need commercial_neca_import", async () => {
    const edition = await imported();
    const office = await loginToken(app, "Casey", "office");
    expect((await get("/editions", office)).status).toBe(200);
    expect((await get(`/editions/${edition.id}/report`, office)).status).toBe(200);
    const reason = CRM_POWERS.commercial_neca_import.reason;
    const start = await request(app).post("/commercial/neca/uploads").set(bearer(office)).send({ code: "NEW_ONE", title: "t", name: "a.pdf", type: "application/pdf", totalBytes: 10 });
    expect(start).toMatchObject({ status: 403, body: { error: reason } });
    expect(await post(`/editions/${edition.id}/approve`, {}, office)).toMatchObject({ status: 403, body: { error: reason } });
    expect(await post(`/editions/${edition.id}/retire`, {}, office)).toMatchObject({ status: 403 });
    expect(await del(`/editions/${edition.id}`, office)).toMatchObject({ status: 403 });
    expect(await post(`/units/${(await unitsOf(edition.id))[0].id}/overrides`, { rawNormal: "1", reason: "x" }, office)).toMatchObject({ status: 403 });
    // Correcting a row and keeping company units are module work, not a power.
    expect((await patch(`/units/${(await unitsOf(edition.id))[0].id}`, { rawNormal: "9.00" }, office)).status).toBe(200);
    expect((await post("/company-units", { description: "Odd job", unitBasis: "E", rawNormal: "1", sourceNote: "shop log" }, office)).status).toBe(201);
    // A grant makes the same login a holder.
    await prisma.crmLogin.updateMany({ data: { powers: ["commercial_neca_import"] } });
    expect((await del(`/editions/${edition.id}`, office)).status).toBe(204);
  });

  it("refuses the AI admin and a tech login on every NECA route", async () => {
    for (const t of [await aiAdminToken(app), await loginToken(app, "Tina", "tech")]) {
      expect([401, 403]).toContain((await get("/editions", t)).status);
      expect([401, 403]).toContain((await get("/search?q=x", t)).status);
      expect([401, 403]).toContain((await post("/company-units", {}, t)).status);
    }
  });

  it("holds a NECA upload's parts, completion and cancellation to the same power", async () => {
    const started = await request(app).post("/commercial/neca/uploads").set(bearer(token)).send({ code: "UP_TEST", title: "t", name: "a.pdf", type: "application/pdf", totalBytes: 10 });
    expect(started.status).toBe(201);
    const office = await loginToken(app, "Casey", "office");
    const id = started.body.uploadId as string;
    expect((await request(app).put(`/commercial/uploads/${id}/parts/1`).set(bearer(office)).set("Content-Type", "application/octet-stream").send(Buffer.alloc(10))).status).toBe(403);
    expect((await request(app).post(`/commercial/uploads/${id}/complete`).set(bearer(office))).status).toBe(403);
    expect((await request(app).delete(`/commercial/uploads/${id}`).set(bearer(office))).status).toBe(403);
    expect((await request(app).delete(`/commercial/uploads/${id}`).set(bearer(token))).status).toBe(204);
  });
});

describe("approving, and the edition being read-only afterwards", () => {
  it("greys approve, with the reason, while a repeated key is unconfirmed; the server refuses with the same sentence", async () => {
    const edition = await imported();
    expect(edition.approveBlockers).toEqual(["1 repeated key is still unconfirmed. Open Review and click \"Next unconfirmed repeat\" to confirm or relabel each one."]);
    const refused = await post(`/editions/${edition.id}/approve`);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe(edition.approveBlockers.join(" "));
    expect((await prisma.necaEdition.findUniqueOrThrow({ where: { id: edition.id } })).status).toBe("staged");
  });

  it("refuses to approve when the parser's count and the independent count differ by more than 1%", async () => {
    const edition = await imported({ pages: messyPages() });
    const view = (await get(`/editions/${edition.id}`)).body;
    expect(view).toMatchObject({ parserRows: 9, independentRows: 8 });
    for (const unit of await unitsOf(edition.id)) if (unit.repeatConfirmed === false) await post(`/units/${unit.id}/confirm-repeat`);
    const refused = await post(`/editions/${edition.id}/approve`);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/row count \(9\) and the independent count \(8\) differ by 12\.5%; they must agree within 1%/);
  });

  it("approves once every repeat is confirmed: Active, with who and when, and a history row", async () => {
    const id = await approved();
    const view = (await get(`/editions/${id}`)).body;
    expect(view).toMatchObject({ status: "active", approvedBy: "Kyle", approveBlockers: ["This edition is already active."] });
    expect(await prisma.comHistory.findFirst({ where: { entityType: "NecaEdition", entityId: id, field: "status", newValue: "active" } })).toMatchObject({ oldValue: "staged", by: "Kyle" });
  });

  it("an active edition is read-only on the SERVER: edits, confirmations, renames and discards are refused and nothing changes", async () => {
    const id = await approved();
    const units = await unitsOf(id);
    const before = await prisma.necaLaborUnit.findMany({ where: { editionId: id }, orderBy: { sortOrder: "asc" } });
    const repeat = units.find((u) => u.repeatOriginalKey)!;
    for (const res of [
      await patch(`/units/${units[0].id}`, { rawNormal: "9.99" }),
      await patch(`/units/${units[0].id}`, { rowLabel: "changed" }),
      await patch(`/units/${units[0].id}`, { unitBasis: "M" }),
      await post(`/units/${repeat.id}/confirm-repeat`),
      await post(`/units/${repeat.id}/rename-repeat`, { stableKey: "something else" }),
    ]) {
      expect(res.status).toBe(409);
      expect(res.body.error).toBe(NECA_READ_ONLY_TEXT);
    }
    expect((await del(`/editions/${id}`)).status).toBe(409);
    expect((await post(`/editions/${id}/approve`)).status).toBe(409);
    const after = await prisma.necaLaborUnit.findMany({ where: { editionId: id }, orderBy: { sortOrder: "asc" } });
    expect(after).toEqual(before);
  });

  it("an approval cannot interleave with an edit: the edit waits for the lock, then sees the edition active", async () => {
    const edition = await imported();
    for (const unit of await unitsOf(edition.id)) if (unit.repeatConfirmed === false) await post(`/units/${unit.id}/confirm-repeat`);
    const unit = (await unitsOf(edition.id))[0];
    const [a, b] = await Promise.all([post(`/editions/${edition.id}/approve`), patch(`/units/${unit.id}`, { rawNormal: "7.77" })]);
    // Whichever won, the final state is coherent: if the approval landed first the edit was refused, else the edit is in the approved numbers.
    expect(a.status).toBe(200);
    const row = await prisma.necaLaborUnit.findUniqueOrThrow({ where: { id: unit.id } });
    if (b.status === 200) expect(row.rawNormal?.toFixed()).toBe("7.77");
    else { expect(b.status).toBe(409); expect(row.rawNormal?.toFixed()).not.toBe("7.77"); }
  });
});

describe("correcting a row in review", () => {
  it("recomputes per-unit on the server and records each changed field", async () => {
    const edition = await imported();
    const row = (await unitsOf(edition.id)).find((u) => u.unitBasis === "C" && u.rawNormal === "1.25")!;
    const res = await patch(`/units/${row.id}`, { rawNormal: "1.50", rowLabel: "3/4-inch conduit" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ rawNormal: "1.50", perUnitNormal: "0.015", rowLabel: "3/4-inch conduit", fullDescription: "26 05 33 › Sprocket Tube › 3/4-inch conduit", stableKey: row.stableKey });
    const history = await prisma.comHistory.findMany({ where: { entityType: "NecaUnit", entityId: row.id }, orderBy: { field: "asc" } });
    expect(history.map((h) => [h.field, h.oldValue, h.newValue, h.by])).toEqual([
      ["rawNormal", "1.25", "1.50", "Kyle"],
      ["rowLabel", "3/4-inch", "3/4-inch conduit", "Kyle"],
    ]);
    // Changing the unit basis changes the divisor and every per-unit figure; a blank stays blank.
    const m = await patch(`/units/${row.id}`, { unitBasis: "M", rawVeryDifficult: "" });
    expect(m.body).toMatchObject({ unitBasis: "M", divisor: 1000, perUnitNormal: "0.0015", perUnitDifficult: "0.0015", rawVeryDifficult: null, perUnitVeryDifficult: null });
    // The history panel for the edition lists the rows' history with the row's description.
    const shown = (await get(`/editions/${edition.id}/history`)).body as Array<{ field: string; subject: string | null }>;
    expect(shown.some((h) => h.field === "rawNormal" && h.subject?.includes("3/4-inch conduit"))).toBe(true);
  });

  it("refuses what is not hours or a unit, and a patch that changes nothing writes no history", async () => {
    const edition = await imported();
    const row = (await unitsOf(edition.id))[0];
    for (const body of [{ rawNormal: "abc" }, { rawNormal: "-1" }, { rawNormal: "1.1234567" }, { rowLabel: "   " }, { unitBasis: "KG" }]) {
      expect((await patch(`/units/${row.id}`, body)).status).toBe(400);
    }
    const before = await prisma.comHistory.count({ where: { entityType: "NecaUnit" } });
    expect((await patch(`/units/${row.id}`, { rawNormal: row.rawNormal })).status).toBe(200);
    expect(await prisma.comHistory.count({ where: { entityType: "NecaUnit" } })).toBe(before);
    expect((await patch("/units/nope", { rawNormal: "1" })).status).toBe(404);
  });

  it("writes the change and its history in ONE transaction: a refused history row undoes the change", async () => {
    const edition = await imported();
    const row = (await unitsOf(edition.id))[0];
    await installHistoryFailTrigger();
    try {
      const res = await patch(`/units/${row.id}`, { rowLabel: "FAIL-ME" });
      expect(res.status).toBeGreaterThanOrEqual(500);
      expect((await prisma.necaLaborUnit.findUniqueOrThrow({ where: { id: row.id } })).rowLabel).toBe(row.rowLabel);
      const company = await post("/company-units", { description: "FAIL-ME", unitBasis: "E", rawNormal: "1", sourceNote: "n" });
      expect(company.status).toBeGreaterThanOrEqual(500);
      expect(await prisma.companyLaborUnit.count()).toBe(0);
    } finally {
      await removeHistoryFailTrigger();
    }
  });

  it("confirms a repeated key as printed, or renames it to something that tells it apart", async () => {
    const edition = await imported();
    const repeat = (await unitsOf(edition.id)).find((u) => u.repeatOriginalKey)!;
    const plain = (await unitsOf(edition.id)).find((u) => !u.repeatOriginalKey)!;
    expect((await post(`/units/${plain.id}/confirm-repeat`)).status).toBe(409);
    expect((await post(`/units/${plain.id}/rename-repeat`, { stableKey: "anything" })).status).toBe(409);
    expect((await post(`/units/${repeat.id}/rename-repeat`, { stableKey: plain.stableKey })).status).toBe(409); // another row has it
    expect((await post(`/units/${repeat.id}/rename-repeat`, { stableKey: "x|REPEAT-9" })).status).toBe(400);
    expect((await post(`/units/${repeat.id}/rename-repeat`, { stableKey: " " })).status).toBe(400);
    const renamed = await post(`/units/${repeat.id}/rename-repeat`, { stableKey: "26 05 33|sprocket tube|3/4-inch|second table" });
    expect(renamed.body).toMatchObject({ stableKey: "26 05 33|sprocket tube|3/4-inch|second table", repeatConfirmed: true, repeatConfirmedBy: "Kyle" });
    expect((await get(`/editions/${edition.id}`)).body).toMatchObject({ unconfirmedRepeats: 0, approveBlockers: [] });

    const other = await imported({ code: "OTHER_ONE" });
    const second = (await unitsOf(other.id)).find((u) => u.repeatOriginalKey)!;
    const first = await post(`/units/${second.id}/confirm-repeat`);
    expect(first.body).toMatchObject({ repeatConfirmed: true, stableKey: second.stableKey });
    expect((await post(`/units/${second.id}/confirm-repeat`)).status).toBe(200); // again: nothing new
    expect(await prisma.comHistory.count({ where: { entityId: second.id, field: "repeat" } })).toBe(1);
  });
});

describe("retiring and discarding", () => {
  it("retires an active edition, asking necaEditionInUse first (not in use until M3 fills it in)", async () => {
    expect(await necaEditionInUse("anything")).toEqual({ inUse: false, reason: null });
    const id = await approved();
    expect((await get(`/editions/${id}`)).body.retireBlocker).toBeNull();
    const res = await post(`/editions/${id}/retire`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "retired", retiredBy: "Kyle" });
    expect(await prisma.comHistory.findFirst({ where: { entityType: "NecaEdition", entityId: id, field: "status", newValue: "retired" } })).toMatchObject({ oldValue: "active" });
    expect((await post(`/editions/${id}/retire`)).status).toBe(409);
    expect((await patch(`/units/${(await unitsOf(id))[0].id}`, { rawNormal: "1" })).status).toBe(409); // still read-only
    expect((await del(`/editions/${id}`)).status).toBe(409);
  });

  it("will not retire a staged edition, and will not discard an active one", async () => {
    const staged = await imported();
    expect((await post(`/editions/${staged.id}/retire`)).status).toBe(409);
    const id = await approved({ code: "ACT_ONE" });
    expect((await del(`/editions/${id}`)).body.error).toMatch(/Retire it instead/);
  });

  it("discards a staged edition: its rows, headings, sections, job and stored PDF all go, and the discard is on the record", async () => {
    const edition = await imported();
    const key = `neca/${edition.id}`;
    expect(storage.objects.has(key)).toBe(true);
    expect((await del(`/editions/${edition.id}`)).status).toBe(204);
    expect(storage.objects.has(key)).toBe(false);
    expect(await prisma.necaEdition.count()).toBe(0);
    expect(await prisma.necaSection.count()).toBe(0);
    expect(await prisma.necaHeading.count()).toBe(0);
    expect(await prisma.necaLaborUnit.count()).toBe(0);
    expect(await prisma.comJob.count({ where: { subjectType: "NecaEdition" } })).toBe(0);
    expect(await prisma.comHistory.findFirst({ where: { entityType: "NecaEdition", entityId: edition.id, newValue: null } })).toMatchObject({ field: "edition" });
    expect((await del(`/editions/${edition.id}`)).status).toBe(404);
  });
});

describe("searching the active edition", () => {
  it("opens on Divisions 26 and 27; All divisions widens it; every word must match; matching is plain text", async () => {
    await approved();
    const byDefault = (await get("/search?q=3/4")).body;
    expect(byDefault.divisions).toEqual([26, 27]);
    expect(byDefault.units.map((u: { fullDescription: string }) => u.fullDescription)).toEqual([
      "26 05 33 › Sprocket Tube › 3/4-inch",
      "26 05 33 › Sprocket Tube › 3/4-inch",
      "27 05 00 › Whistle Cable › 3/4-inch",
    ]);
    const all = (await get("/search?q=3/4&divisions=all")).body;
    expect(all.total).toBe(4);
    expect(all.units.map((u: { fullDescription: string }) => u.fullDescription)).toContain("91 10 00 › Gadget Tube › 3/4-inch");
    expect((await get("/search?q=sprocket 3/4")).body.total).toBe(2);
    expect((await get("/search?q=SPROCKET%203/4")).body.total).toBe(2);
    expect((await get("/search?q=sprocket whistle")).body.total).toBe(0);
    expect((await get("/search?q=%25")).body.total).toBe(0); // "%" is just a character
    expect((await get("/search?q=_")).body.total).toBe(0);
    expect((await get("/search?q=3/4&divisions=27")).body.total).toBe(1);
    expect((await get("/search?q=")).body).toMatchObject({ total: 0, units: [] });
  });

  it("reads the newest active edition unless one is picked, and never a staged or retired one", async () => {
    const first = await approved({ code: "OLD_ONE" });
    const second = await approved({ code: "NEW_ONE" });
    expect((await get("/search?q=sprocket")).body).toMatchObject({ editionId: second, editionCode: "NEW_ONE" });
    expect((await get(`/search?q=sprocket&editionId=${first}`)).body).toMatchObject({ editionId: first });
    const staged = await imported({ code: "STAGED_ONE" });
    expect((await get(`/search?q=sprocket&editionId=${staged.id}`)).status).toBe(404);
    await post(`/editions/${second}/retire`);
    expect((await get("/search?q=sprocket")).body).toMatchObject({ editionId: first });
  });

  it("says nothing was found when no edition is active", async () => {
    await imported();
    expect((await get("/search?q=sprocket")).body).toMatchObject({ editionId: null, units: [], total: 0 });
  });
});

describe("company units", () => {
  const unit = { description: "Odd widget run", unitBasis: "C", rawNormal: "1.25", rawDifficult: "1.50", rawVeryDifficult: "1.75", sourceNote: "Shop log, 2026 jobs" };

  it("adds one (source note required), works per-unit out exactly, edits it and removes it - every step on the record", async () => {
    expect((await post("/company-units", { ...unit, sourceNote: "  " })).status).toBe(400);
    expect((await post("/company-units", { ...unit, sourceNote: undefined })).body.error).toMatch(/source note is required/);
    expect((await post("/company-units", { ...unit, rawNormal: null, rawDifficult: null, rawVeryDifficult: null })).status).toBe(400);
    expect((await post("/company-units", { ...unit, unitBasis: "XX" })).status).toBe(400);
    const created = await post("/company-units", { ...unit, evidence: "Invoice 1001" });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ description: "Odd widget run", unitBasis: "C", divisor: 100, rawNormal: "1.25", perUnitNormal: "0.0125", perUnitVeryDifficult: "0.0175", createdBy: "Kyle", evidence: "Invoice 1001" });
    const id = created.body.id as string;

    const edited = await patch(`/company-units/${id}`, { rawNormal: "2.00", sourceNote: "Shop log, corrected", unitBasis: "M" });
    expect(edited.body).toMatchObject({ rawNormal: "2.00", unitBasis: "M", divisor: 1000, perUnitNormal: "0.002", perUnitDifficult: "0.0015", sourceNote: "Shop log, corrected" });
    expect((await patch(`/company-units/${id}`, { sourceNote: "" })).status).toBe(400);
    expect((await patch(`/company-units/${id}`, { rawNormal: null, rawDifficult: null, rawVeryDifficult: null })).status).toBe(400);
    expect((await get("/company-units")).body).toHaveLength(1);

    expect((await del(`/company-units/${id}`)).status).toBe(204);
    expect((await get("/company-units")).body).toEqual([]);
    expect((await del(`/company-units/${id}`)).status).toBe(404);
    const history = (await get("/company-units/history")).body as Array<{ field: string; oldValue: string | null; newValue: string | null }>;
    expect(history.map((h) => h.field).sort()).toEqual(["rawNormal", "sourceNote", "unit", "unit", "unitBasis"]);
    expect(history.find((h) => h.field === "unit" && h.newValue === null)).toMatchObject({ oldValue: "Odd widget run" });
  });
});

describe("overrides of a NECA row", () => {
  it("adds, edits and removes an override on an active edition's row; the NECA row's own numbers never change", async () => {
    const id = await approved();
    const row = (await unitsOf(id)).find((u) => u.unitBasis === "C" && u.rawNormal === "1.25")!;
    const body = { rawNormal: "1.10", rawVeryDifficult: "1.60", reason: "Crew speed on our last 3 jobs" };
    expect((await post(`/units/${row.id}/overrides`, { ...body, reason: " " })).status).toBe(400);
    expect((await post(`/units/${row.id}/overrides`, { reason: "x" })).status).toBe(400);
    const created = await post(`/units/${row.id}/overrides`, body);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ rawNormal: "1.10", perUnitNormal: "0.011", rawDifficult: null, perUnitDifficult: null, perUnitVeryDifficult: "0.016", reason: "Crew speed on our last 3 jobs", approvedBy: "Kyle" });

    const after = (await unitsOf(id)).find((u) => u.id === row.id)!;
    expect(after).toMatchObject({ rawNormal: "1.25", rawDifficult: "1.50", rawVeryDifficult: "1.75", perUnitNormal: "0.0125" });
    expect(after.overrides).toHaveLength(1);
    expect((await get("/search?q=sprocket")).body.units.some((u: { overrides: unknown[] }) => u.overrides.length === 1)).toBe(true);

    const edited = await patch(`/overrides/${created.body.id}`, { rawDifficult: "1.30", reason: "Updated after 5 jobs" });
    expect(edited.body).toMatchObject({ rawNormal: "1.10", rawDifficult: "1.30", perUnitDifficult: "0.013", reason: "Updated after 5 jobs" });
    expect((await patch(`/overrides/${created.body.id}`, { rawNormal: null, rawDifficult: null, rawVeryDifficult: null })).status).toBe(400);
    expect((await del(`/overrides/${created.body.id}`)).status).toBe(204);
    expect((await unitsOf(id)).find((u) => u.id === row.id)!.overrides).toEqual([]);
    expect((await del(`/overrides/${created.body.id}`)).status).toBe(404);

    const history = await prisma.comHistory.findMany({ where: { entityType: "NecaUnit", entityId: row.id, field: "override" }, orderBy: { at: "asc" } });
    expect(history).toHaveLength(3);
    expect(history[0]).toMatchObject({ oldValue: null });
    expect(history[0].newValue).toContain("Crew speed on our last 3 jobs");
    expect(history[2]).toMatchObject({ newValue: null });
    // And the NECA row is still exactly as imported.
    expect((await unitsOf(id)).find((u) => u.id === row.id)).toMatchObject({ rawNormal: "1.25", rawDifficult: "1.50", rawVeryDifficult: "1.75" });
  });

  it("is added only to an approved edition's row", async () => {
    const edition = await imported();
    const row = (await unitsOf(edition.id))[0];
    const res = await post(`/units/${row.id}/overrides`, { rawNormal: "1", reason: "x" });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/approved \(active\) edition/);
  });
});

describe("printed page numbers", () => {
  const item = (str: string, x: number, y: number, extra: Partial<NecaTextItem> = {}): NecaTextItem => ({ str, x, y, width: str.length * 3, fontSize: 6, fontName: "F", bold: false, italic: false, ...extra });
  const pageOf = (items: NecaTextItem[]): NecaPageText => ({ page: 1, width: 612, height: 792, items });

  it("reads the number beside the copyright line: whole, in touching pieces, on either side of the page, or none", () => {
    expect(printedPageOf(pageOf([item("©2099 Synthetic Guild", 233, 14), item("159", 544, 14)]))).toBe(159);
    expect(printedPageOf(pageOf([item("©2099 Synthetic Guild", 233, 14), item("3", 540, 14), item("37", 543.5, 14)]))).toBe(337);
    expect(printedPageOf(pageOf([item("©2099 Synthetic Guild", 233, 14), item("7", 49, 14), item("4", 52, 14)]))).toBe(74);
    expect(printedPageOf(pageOf([item("©2099 Synthetic Guild", 233, 14), item("12", 49, 14), item("40", 544, 14)]))).toBe(40);
    expect(printedPageOf(pageOf([item("©2099 Synthetic Guild", 233, 14)]))).toBeNull();
    expect(printedPageOf(pageOf([item("©2099 Synthetic Guild", 233, 14), item("55", 300, 200)]))).toBeNull(); // a number higher up is a table's
  });

  it("stores the printed page on each row beside the PDF page, null where the page prints none, and finds rows by it", async () => {
    const [p26, p27, p91] = cleanPages();
    // The PDF page and the printed page differ by one, as in the real manual: re-number the footers.
    const renumber = (page: NecaPageText, printed: string): NecaPageText => ({ ...page, items: page.items.map((i) => (i.str === String(page.page) && i.y < 30 ? { ...i, str: printed } : i)) });
    const bare = new SyntheticPage(103, { division: 26, divisionTitle: "Imaginary Power", footer: false }).section("26 05 34: Cog Boxes").heading("Cog Box").row("small", ["2.00", "2.20", "2.50"], "E").build();
    const edition = await imported({ pages: [renumber(p26, "99"), renumber(p27, "100"), p91, bare] });
    const units = await unitsOf(edition.id);
    expect(units.filter((u) => u.page === 100).every((u) => u.printedPage === 99)).toBe(true);
    expect(units.find((u) => u.page === 101)).toMatchObject({ printedPage: 100 });
    expect(units.find((u) => u.rowLabel === "small")).toMatchObject({ page: 103, printedPage: null });
    expect((await get(`/editions/${edition.id}/units?printedPage=99`)).body.total).toBe(4);
    expect((await get(`/editions/${edition.id}/tree`)).body.printedPages).toMatchObject({ "100": 99, "101": 100 });
    expect((await get(`/editions/${edition.id}/report`)).body.report.printedPages).toMatchObject({ "100": 99 });
  });
});

describe("review fixes", () => {
  it("undoes a confirm, and undoes a rename back to the numbered key, while staged - and not once active", async () => {
    const edition = await imported();
    const repeat = (await unitsOf(edition.id)).find((u) => u.repeatOriginalKey)!;
    expect((await post(`/units/${repeat.id}/confirm-repeat`)).body.repeatConfirmed).toBe(true);
    const undone = await post(`/units/${repeat.id}/unconfirm-repeat`);
    expect(undone.body).toMatchObject({ repeatConfirmed: false, stableKey: repeat.stableKey });
    expect((await get(`/editions/${edition.id}`)).body.unconfirmedRepeats).toBe(1);
    await post(`/units/${repeat.id}/rename-repeat`, { stableKey: "26 05 33|sprocket tube|3/4-inch|second table" });
    const back = await post(`/units/${repeat.id}/unconfirm-repeat`);
    expect(back.body).toMatchObject({ repeatConfirmed: false, stableKey: "26 05 33|sprocket tube|3/4-inch|REPEAT-2" });
    const fields = (await prisma.comHistory.findMany({ where: { entityId: repeat.id }, orderBy: { at: "asc" } })).map((h) => `${h.field}:${h.newValue}`);
    expect(fields).toContain("repeat:unconfirmed (undone)");
    expect((await post(`/units/${(await unitsOf(edition.id)).find((u) => !u.repeatOriginalKey)!.id}/unconfirm-repeat`)).status).toBe(409);
    await post(`/units/${repeat.id}/confirm-repeat`);
    await post(`/editions/${edition.id}/approve`);
    const locked = await post(`/units/${repeat.id}/unconfirm-repeat`);
    expect(locked.status).toBe(409);
    expect(locked.body.error).toBe(NECA_READ_ONLY_TEXT);
  });

  it("lists unconfirmed repeats by flag", async () => {
    const edition = await imported();
    expect((await get(`/editions/${edition.id}/units?flag=unconfirmed`)).body.total).toBe(1);
  });

  it("refuses a NECA upload over its own 100 MB cap at the start", async () => {
    const res = await request(app).post("/commercial/neca/uploads").set(bearer(token)).send({ code: "BIG_ONE", title: "t", name: "a.pdf", type: "application/pdf", totalBytes: 101 * 1024 * 1024 });
    expect(res.status).toBe(413);
    expect(res.body.error).toBe(NECA_OVER_LIMIT_TEXT);
    const fine = await request(app).post("/commercial/neca/uploads").set(bearer(token)).send({ code: "OK_ONE", title: "t", name: "a.pdf", type: "application/pdf", totalBytes: 30 * 1024 * 1024 });
    expect(fine.status).toBe(201);
  });

  it("discards the database first: an approved edition keeps its PDF; a refused bucket delete still discards, and the sweep removes the orphan later", async () => {
    const id = await approved({ code: "KEEP_ONE" });
    const keptKey = `neca/${id}`;
    expect((await del(`/editions/${id}`)).status).toBe(409);
    expect(storage.objects.has(keptKey)).toBe(true);

    const staged = await imported({ code: "DROP_ONE" });
    const orphanKey = `neca/${staged.id}`;
    const realDelete = storage.delete.bind(storage);
    storage.delete = async () => { throw new Error("bucket refused"); };
    expect((await del(`/editions/${staged.id}`)).status).toBe(204);
    storage.delete = realDelete;
    expect(await prisma.necaEdition.findUnique({ where: { id: staged.id } })).toBeNull();
    expect(storage.objects.has(orphanKey)).toBe(true);
    expect((await commercialEvents()).some((e) => /removing a discarded NECA edition/.test(e.message))).toBe(true);

    // Young orphans are left alone; an old one nobody owns goes; the active edition's PDF stays.
    expect((await sweepStaleWork(storage)).orphansRemoved ?? 0).toBe(0);
    const later = new Date(Date.now() + 3 * 60 * 60_000);
    expect(await sweepOrphanNecaObjects(storage, later)).toBe(1);
    expect(storage.objects.has(orphanKey)).toBe(false);
    expect(storage.objects.has(keptKey)).toBe(true);
  });

  it("never fails an import whose edition already has its rows, and waits out the queue's own expiry before failing a queued one", async () => {
    const done = await imported();
    const job = await prisma.comJob.findFirstOrThrow({ where: { subjectId: done.id } });
    await prisma.comJob.update({ where: { id: job.id }, data: { state: "running", startedAt: new Date(Date.now() - 40 * 60_000), finishedAt: null } });
    const summary = await sweepStaleWork(storage);
    expect(summary.runningFailed).toBe(0);
    expect((await prisma.comJob.findUniqueOrThrow({ where: { id: job.id } })).state).toBe("done");

    const waiting = (await importEdition(app, token, storage, queue, { code: "WAIT_ONE", leaveQueued: true })).res.body;
    await prisma.comJob.update({ where: { id: waiting.job.id }, data: { createdAt: new Date(Date.now() - 35 * 60_000) } });
    expect((await sweepStaleWork(storage)).queuedFailed).toBe(0); // still inside import expiry + margin
    await prisma.comJob.update({ where: { id: waiting.job.id }, data: { createdAt: new Date(Date.now() - 45 * 60_000) } });
    expect((await sweepStaleWork(storage)).queuedFailed).toBe(1);
  });

  it("writes no rows under a job the sweep already failed", async () => {
    const waiting = (await importEdition(app, token, storage, queue, { leaveQueued: true })).res.body;
    await runNecaImport(waiting.job.id, storage, {
      extract: async () => {
        await prisma.comJob.update({ where: { id: waiting.job.id }, data: { state: "failed", message: "stopped" } });
        return cleanPages();
      },
    });
    expect(await prisma.necaLaborUnit.count()).toBe(0);
    expect((await prisma.necaEdition.findUniqueOrThrow({ where: { id: waiting.id } })).parsedAt).toBeNull();
  });

  it("fails an import over the page limit, and one whose hours overflow a column, with a plain message naming the page and row", async () => {
    const many = Array.from({ length: 2001 }, (_, i) => ({ page: i + 1, width: 612, height: 792, items: [] }));
    const tooMany = await imported({ pages: many, code: "MANY_ONE" });
    expect(tooMany.job).toMatchObject({ state: "failed" });
    expect(tooMany.job.message).toMatch(/2,001 pages.*limited to 2,000/);
    const big = new SyntheticPage(103, { division: 26 }).section("26 05 34: Cog Boxes").heading("Cog Box").row("huge", ["123456789.00", "123456789.50", "123456789.75"], "E").build();
    const overflow = await imported({ pages: [big], code: "OVER_ONE" });
    expect(overflow.job.state).toBe("failed");
    expect(overflow.job.message).toMatch(/"huge" on PDF page 103 prints hours of "123456789\.00"/);
    expect(await prisma.necaLaborUnit.count()).toBe(0);
  });

  it("gives a catch-all section the row's division and counts its rows, so rows-per-division adds up", async () => {
    const orphanPage = new SyntheticPage(104, { division: 27, divisionTitle: "Imaginary Signals" }).heading("Loose Table").row("a", ["1.00", "1.10", "1.20"], "E").row("b", ["2.00", "2.10", "2.20"], "E").build();
    const edition = await imported({ pages: [...cleanPages(), orphanPage], code: "LOOSE_ONE" });
    const sections = (await get(`/editions/${edition.id}/tree`)).body.sections as Array<{ title: string; division: number; rowCount: number }>;
    const loose = sections.find((s) => s.title === "(printed under no section title)")!;
    expect(loose).toMatchObject({ division: 27, rowCount: 2 });
    const report = (await get(`/editions/${edition.id}/report`)).body.report;
    expect(report.rowsPerDivision).toMatchObject({ "26": 4, "27": 4, "91": 1 });
  });

  it("answers bad input with a 400, not a 500: too many digits, out-of-range years, reversed dates, a lower-case repeat suffix", async () => {
    const id = await approved();
    const row = (await unitsOf(id)).find((u) => u.unitBasis === "C" && u.rawNormal === "1.25")!;
    const company = { description: "Odd run", unitBasis: "E", rawNormal: "1", sourceNote: "log" };
    expect((await post("/company-units", { ...company, rawNormal: "123456789" })).status).toBe(400);
    expect((await post("/company-units", { ...company, effectiveFrom: "1800-01-01" })).status).toBe(400);
    expect((await post("/company-units", { ...company, effectiveFrom: "2026-05-01", effectiveTo: "2026-04-01" })).status).toBe(400);
    const made = await post("/company-units", { ...company, effectiveFrom: "2026-05-01" });
    expect((await patch(`/company-units/${made.body.id}`, { effectiveTo: "2026-04-01" })).status).toBe(400);
    expect((await patch(`/company-units/${made.body.id}`, { effectiveFrom: "9999-01-01" })).status).toBe(400);
    const ov = await post(`/units/${row.id}/overrides`, { rawNormal: "1.10", reason: "r", effectiveFrom: "2026-05-01" });
    expect((await patch(`/overrides/${ov.body.id}`, { effectiveTo: "2026-04-01" })).status).toBe(400);
    const staged = await imported({ code: "RENAME_ONE" });
    const repeat = (await unitsOf(staged.id)).find((u) => u.repeatOriginalKey)!;
    expect((await post(`/units/${repeat.id}/rename-repeat`, { stableKey: "x|repeat-3" })).status).toBe(400);
    expect((await patch(`/units/${(await unitsOf(staged.id))[0].id}`, { rawNormal: "123456789" })).status).toBe(400);
  });

  it("an override is edited only while its edition is active, but can always be removed; a row with no unit says so plainly", async () => {
    const id = await approved();
    const row = (await unitsOf(id)).find((u) => u.unitBasis === "C" && u.rawNormal === "1.25")!;
    const ov = await post(`/units/${row.id}/overrides`, { rawNormal: "1.10", reason: "r" });
    await post(`/editions/${id}/retire`);
    const edit = await patch(`/overrides/${ov.body.id}`, { rawNormal: "1.20" });
    expect(edit.status).toBe(409);
    expect(edit.body.error).toMatch(/only while its edition is active/);
    expect((await post(`/units/${row.id}/overrides`, { rawNormal: "1", reason: "r" })).status).toBe(409);
    expect((await del(`/overrides/${ov.body.id}`)).status).toBe(204);

    const other = await approved({ code: "NOUNIT_ONE" });
    const target = (await unitsOf(other))[0];
    await prisma.necaLaborUnit.update({ where: { id: target.id }, data: { unitBasis: null, divisor: null } });
    const refused = await post(`/units/${target.id}/overrides`, { rawNormal: "1", reason: "r" });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe("NECA prints no unit for this row, so it cannot take an override.");
  });

  it("search results carry the section and division", async () => {
    await approved();
    const hit = (await get("/search?q=sprocket")).body.units[0];
    expect(hit).toMatchObject({ sectionCode: "26 05 33", sectionTitle: "Sprocket Raceways", division: 26 });
  });
});
