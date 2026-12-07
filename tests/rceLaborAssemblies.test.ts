import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { app } from "../src/app";
import { prisma } from "../src/lib/prisma";
import { InMemoryQueue, setQueueForTests } from "../src/commercial/queue";
import { MemoryStorage, setStorageForTests } from "../src/commercial/storage";
import { effectivePerUnit, overrideInEffect } from "../shared/commercial/assemblyHours";
import { chicagoToday } from "../shared/calendarDay";
import type { NecaPageText } from "../src/commercial/neca/parse";
import { SyntheticPage } from "./fixtures/neca-synthetic/pageBuilder";
import { bearer, cleanCommercial, disablePinGate, enablePinGate, pinToken } from "./helpers/commercialFixture";
import { importEdition } from "./helpers/necaFixture";

/**
 * M3 slice 2: RCE Labor Assemblies - NECA units attached with fixed quantities, hours locked to NECA, one live copy per name, edited in
 * place, voided with a reason, found by Search NECA rows beside the rows of their heading. Every name and number here is invented.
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

const get = (path: string) => request(app).get(`/commercial/neca${path}`).set(bearer(token));
const post = (path: string, body: object = {}) => request(app).post(`/commercial/neca${path}`).set(bearer(token)).send(body);
const patch = (path: string, body: object) => request(app).patch(`/commercial/neca${path}`).set(bearer(token)).send(body);
const del = (path: string) => request(app).delete(`/commercial/neca${path}`).set(bearer(token));

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function importAndApprove(options: Parameters<typeof importEdition>[4] = {}): Promise<string> {
  const result = await importEdition(app, token, storage, queue, options);
  if (result.step !== "done") throw new Error(`import stopped at ${result.step}: ${JSON.stringify(result.res.body)}`);
  const id = result.res.body.id as string;
  const units = (await get(`/editions/${id}/units?limit=500`)).body.units as Row[];
  for (const unit of units) if (unit.repeatConfirmed === false) expect((await post(`/units/${unit.id}/confirm-repeat`)).status).toBe(200);
  expect((await post(`/editions/${id}/approve`)).status).toBe(200);
  return id;
}

/** The synthetic rows by name: "e12" = Sprocket Tube 1/2-inch (each), "c34" = 3/4-inch per 100, "m1" = 1-inch per 1000, "w34" / "w1" = Whistle Cable, "g34" = Gadget Tube. */
async function rowsOf(editionId: string): Promise<Record<string, Row>> {
  const units = (await get(`/editions/${editionId}/units?limit=500`)).body.units as Row[];
  const by = (section: string, label: string) => units.find((u) => u.sectionCode === section && u.rowLabel === label && u.repeatOriginalKey === null);
  return {
    e12: by("26 05 33", "1/2-inch")!,
    c34: by("26 05 33", "3/4-inch")!,
    m1: by("26 05 33", "1-inch")!,
    w34: by("27 05 00", "3/4-inch")!,
    w1: by("27 05 00", "1-inch")!,
    g34: by("91 10 00", "3/4-inch")!,
  };
}

async function setup() {
  const editionId = await importAndApprove();
  return { editionId, rows: await rowsOf(editionId) };
}

const newAssembly = (rows: Record<string, Row>, over: Record<string, unknown> = {}) => ({
  name: "Sprocket drop kit",
  lines: [
    { necaUnitId: rows.e12.id, quantity: "3" },
    { necaUnitId: rows.c34.id, quantity: "10" },
  ],
  ...over,
});

describe("creating an RCE Labor Assembly", () => {
  it("saves the lines, places it under the first unit's heading and sums the hours exactly (per-unit hours are not divided again)", async () => {
    const { rows } = await setup();
    const created = await post("/rce-assemblies", { ...newAssembly(rows), notes: "  Standard kit  " });
    expect(created.status).toBe(201);
    const a = created.body;
    expect(a).toMatchObject({ name: "Sprocket drop kit", notes: "Standard kit", voided: false, createdBy: "Kyle" });
    expect(a.placement).toMatchObject({ sectionCode: "26 05 33", division: 26, headingTitle: "Sprocket Tube", headingId: rows.e12.headingId });
    expect(a.lines.map((l: Row) => [l.necaUnit.rowLabel, l.quantity, l.missing])).toEqual([["1/2-inch", "3", false], ["3/4-inch", "10", false]]);
    // 1/2-inch each: 1.00 / 1.20 / 1.40 per unit x 3; 3/4-inch per 100: 0.0125 / 0.015 / 0.0175 per unit x 10.
    expect(a.totals).toMatchObject({ normal: "3.125", difficult: "3.75", veryDifficult: "4.375", complete: true, missingLines: 0, lacking: [] });
    expect(a.lines[1]).toMatchObject({ perUnit: { normal: "0.0125" }, lineHours: { normal: "0.125", difficult: "0.15", veryDifficult: "0.175" }, overridden: false });
    const history = await prisma.comHistory.findMany({ where: { entityType: "RceLaborAssembly", entityId: a.id }, orderBy: { field: "asc" } });
    expect(history.map((h) => h.field)).toEqual(["assembly", "lines"]);
    expect(history[0]).toMatchObject({ newValue: "Sprocket drop kit", by: "Kyle" });
    expect((await get(`/rce-assemblies/${a.id}`)).body.id).toBe(a.id);
    expect((await get("/rce-assemblies")).body.map((x: Row) => x.id)).toEqual([a.id]);
  });

  it("uses an override that is in effect (a blank column falls back to NECA); one not started or already ended does nothing", async () => {
    const { rows } = await setup();
    const a = (await post("/rce-assemblies", newAssembly(rows))).body;
    const future = await post(`/units/${rows.e12.id}/overrides`, { rawNormal: "9.00", reason: "later", effectiveFrom: "2099-01-01" });
    const ended = await post(`/units/${rows.e12.id}/overrides`, { rawNormal: "8.00", reason: "earlier", effectiveFrom: "1999-01-01", effectiveTo: "2000-01-01" });
    expect([future.status, ended.status]).toEqual([201, 201]);
    expect((await get(`/rce-assemblies/${a.id}`)).body.totals).toMatchObject({ normal: "3.125" });
    const live = await post(`/units/${rows.e12.id}/overrides`, { rawNormal: "2.00", reason: "shop numbers" });
    expect(live.status).toBe(201);
    const after = (await get(`/rce-assemblies/${a.id}`)).body;
    // Normal: 2.00 x 3 + 0.125; Difficult and Very difficult stay NECA's.
    expect(after.totals).toMatchObject({ normal: "6.125", difficult: "3.75", veryDifficult: "4.375", complete: true });
    expect(after.lines[0]).toMatchObject({ overridden: true, perUnit: { normal: "2", difficult: "1.2" } });
    expect(after.lines[1].overridden).toBe(false);
  });

  it("names the row that has no hours in a column and leaves that column's total blank", async () => {
    const { editionId, rows } = await setup();
    // NECA prints no Difficult hours for this row (a blank cell, kept blank - never zero).
    await prisma.necaLaborUnit.update({ where: { id: rows.e12.id }, data: { rawDifficult: null, perUnitDifficult: null } });
    const units = (await get(`/editions/${editionId}/units?limit=500`)).body.units as Row[];
    const small = units.find((u) => u.id === rows.e12.id)!;
    const large = units.find((u) => u.id === rows.w1.id)!;
    const a = (await post("/rce-assemblies", { name: "Cog pair", lines: [{ necaUnitId: small.id, quantity: 2 }, { necaUnitId: large.id, quantity: 1 }] })).body;
    expect(a.totals).toMatchObject({ normal: "2.2", difficult: null, veryDifficult: "3.08", complete: false });
    expect(a.totals.lacking).toEqual([{ column: "difficult", lineId: a.lines[0].id, description: small.fullDescription }]);
    expect(a.lines[0].blankColumns).toEqual(["difficult"]);
  });
});

describe("one live copy per name", () => {
  it("refuses a second live assembly with the same name ignoring case and spaces, and a rename onto another's name", async () => {
    const { rows } = await setup();
    const first = (await post("/rce-assemblies", newAssembly(rows))).body;
    const dup = await post("/rce-assemblies", newAssembly(rows, { name: "  SPROCKET   drop KIT " }));
    expect(dup.status).toBe(409);
    expect(dup.body.error).toBe('An RCE Labor Assembly named "Sprocket drop kit" already exists — open it and edit it instead.');
    const other = (await post("/rce-assemblies", newAssembly(rows, { name: "Whistle run" }))).body;
    const rename = await patch(`/rce-assemblies/${other.id}`, { name: "sprocket drop kit" });
    expect(rename.status).toBe(409);
    expect(await prisma.rceLaborAssembly.count()).toBe(2);
    // Editing an assembly under its own name (any case) is not a duplicate of itself.
    expect((await patch(`/rce-assemblies/${first.id}`, { name: "SPROCKET DROP KIT" })).body.name).toBe("SPROCKET DROP KIT");
  });

  it("two saves of the same name at the same moment: one wins, the other is told", async () => {
    const { rows } = await setup();
    const results = await Promise.all([1, 2, 3].map(() => post("/rce-assemblies", newAssembly(rows))));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(await prisma.rceLaborAssembly.count()).toBe(1);
  });

  it("a voided assembly's name can be used again", async () => {
    const { rows } = await setup();
    const first = (await post("/rce-assemblies", newAssembly(rows))).body;
    expect((await post(`/rce-assemblies/${first.id}/void`, { reason: "Wrong fittings" })).status).toBe(200);
    const again = await post("/rce-assemblies", newAssembly(rows));
    expect(again.status).toBe(201);
    expect(again.body.id).not.toBe(first.id);
  });
});

describe("editing replaces in place", () => {
  it("keeps the id and the one row, replaces the whole set of lines, moves the placement and records what changed", async () => {
    const { rows } = await setup();
    const made = (await post("/rce-assemblies", newAssembly(rows))).body;
    const edited = await patch(`/rce-assemblies/${made.id}`, {
      name: "Sprocket drop kit v2",
      lines: [{ necaUnitId: rows.w1.id, quantity: "2.5" }, { necaUnitId: rows.e12.id, quantity: "1" }],
    });
    expect(edited.status).toBe(200);
    expect(edited.body.id).toBe(made.id);
    expect(edited.body.lines.map((l: Row) => [l.necaUnit.rowLabel, l.quantity])).toEqual([["1-inch", "2.5"], ["1/2-inch", "1"]]);
    // 1-inch Whistle each: 0.20 x 2.5 = 0.5; plus 1/2-inch x 1 = 1.00.
    expect(edited.body.totals.normal).toBe("1.5");
    // The old placement (Sprocket) is still one of the attached units' headings, so it stays.
    expect(edited.body.placement.headingTitle).toBe("Sprocket Tube");
    expect(await prisma.rceLaborAssembly.count()).toBe(1);
    expect(await prisma.rceLaborAssemblyLine.count()).toBe(2);
    const moved = await patch(`/rce-assemblies/${made.id}`, { headingId: rows.w1.headingId });
    expect(moved.body.placement).toMatchObject({ headingTitle: "Whistle Cable", sectionCode: "27 05 00", division: 27 });
    const fields = (await prisma.comHistory.findMany({ where: { entityType: "RceLaborAssembly", entityId: made.id } })).map((h) => h.field).sort();
    expect(fields).toEqual(["assembly", "lines", "lines", "name", "placement"]);
    // A notes-only edit leaves the lines alone.
    const noted = await patch(`/rce-assemblies/${made.id}`, { notes: "Use for new homes" });
    expect(noted.body.lines).toHaveLength(2);
    expect(noted.body.notes).toBe("Use for new homes");
    expect((await patch(`/rce-assemblies/${made.id}`, { notes: null })).body.notes).toBeNull();
  });

  it("an edit with no lines in it cannot empty the assembly, and an unknown id is a 404", async () => {
    const { rows } = await setup();
    const made = (await post("/rce-assemblies", newAssembly(rows))).body;
    const emptied = await patch(`/rce-assemblies/${made.id}`, { lines: [] });
    expect(emptied.status).toBe(400);
    expect(emptied.body.error).toBe("Attach at least one NECA unit.");
    expect((await get(`/rce-assemblies/${made.id}`)).body.lines).toHaveLength(2);
    expect((await patch("/rce-assemblies/nope", { name: "x" })).status).toBe(404);
    expect((await get("/rce-assemblies/nope")).status).toBe(404);
  });
});

describe("what is refused", () => {
  it("gives a plain sentence for a bad name, quantity, line or placement", async () => {
    const { rows } = await setup();
    const err = async (body: object) => {
      const res = await post("/rce-assemblies", body);
      expect(res.status).toBe(400);
      return res.body.error as string;
    };
    expect(await err(newAssembly(rows, { name: "   " }))).toBe("Give the RCE Labor Assembly a name.");
    expect(await err(newAssembly(rows, { name: "x".repeat(201) }))).toBe("Keep the name under 200 characters.");
    expect(await err(newAssembly(rows, { lines: [] }))).toBe("Attach at least one NECA unit.");
    expect(await err({ name: "No lines" })).toBe("Attach at least one NECA unit.");
    const one = (quantity: unknown) => newAssembly(rows, { lines: [{ necaUnitId: rows.e12.id, quantity }] });
    expect(await err(one("0"))).toMatch(/more than zero/);
    expect(await err(one("-1"))).toMatch(/type the quantity as a number/);
    expect(await err(one("abc"))).toMatch(/type the quantity as a number/);
    expect(await err(one(""))).toMatch(/type the quantity as a number/);
    expect(await err(one("100000.0001"))).toMatch(/100,000/);
    expect(await err(one("1.00001"))).toMatch(/at most 4 decimal places/);
    expect((await post("/rce-assemblies", { ...one("100000"), name: "Largest allowed" })).status).toBe(201);
    expect((await post("/rce-assemblies", { ...one("0.0001"), name: "Smallest allowed" })).status).toBe(201);
    expect(await err(newAssembly(rows, { lines: [{ necaUnitId: rows.e12.id, quantity: 1 }, { necaUnitId: rows.e12.id, quantity: 2 }] }))).toMatch(/attached twice/);
    expect(await err(newAssembly(rows, { lines: [{ necaUnitId: "no-such-unit", quantity: 1 }] }))).toMatch(/was not found/);
    // Listed under: only a heading of an attached unit.
    expect(await err(newAssembly(rows, { headingId: rows.g34.headingId }))).toMatch(/only under the heading of one of its attached NECA units/);
    expect(await err(newAssembly(rows, { headingId: "no-such-heading" }))).toMatch(/only under the heading|Pick where/);
    expect(await prisma.rceLaborAssembly.count()).toBe(2);
  });

  it("refuses a NECA row from an edition that is not active (staged or retired)", async () => {
    const { editionId, rows } = await setup();
    const staged = await importEdition(app, token, storage, queue, { code: "SYN_STAGED" });
    const stagedId = (staged.res.body as Row).id as string;
    const stagedUnit = ((await get(`/editions/${stagedId}/units?limit=500`)).body.units as Row[]).find((u) => u.rowLabel === "1/2-inch")!;
    const res = await post("/rce-assemblies", { name: "From staged", lines: [{ necaUnitId: stagedUnit.id, quantity: 1 }] });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/is not in the newest active NECA edition \(SYN_TEST_1\)/);

    const made = (await post("/rce-assemblies", newAssembly(rows))).body;
    expect((await post(`/editions/${editionId}/retire`)).status).toBe(200);
    const onRetired = await post("/rce-assemblies", newAssembly(rows, { name: "From retired" }));
    expect(onRetired.status).toBe(400);
    // With no active edition, the saved assembly's rows cannot be read: every line is flagged.
    const view = (await get(`/rce-assemblies/${made.id}`)).body;
    expect(view.totals).toMatchObject({ complete: false, normal: null, missingLines: 2 });
    expect(view.lines.every((l: Row) => l.missing)).toBe(true);
    // ...and an edit that sends those rows back is refused with the same sentence.
    expect((await patch(`/rce-assemblies/${made.id}`, { lines: [{ necaUnitId: rows.e12.id, quantity: 1 }] })).status).toBe(400);
  });
});

describe("voiding", () => {
  it("needs a reason, leaves the list and the search, shows under voided, and cannot be edited or voided again", async () => {
    const { rows } = await setup();
    const made = (await post("/rce-assemblies", newAssembly(rows))).body;
    expect((await post(`/rce-assemblies/${made.id}/void`, {})).status).toBe(400);
    expect((await post(`/rce-assemblies/${made.id}/void`, { reason: "   " })).body.error).toBe("Say why this RCE Labor Assembly is being voided.");
    expect((await get("/search?q=sprocket+drop")).body.assemblies).toHaveLength(1);
    const voided = await post(`/rce-assemblies/${made.id}/void`, { reason: "Superseded by the new kit" });
    expect(voided.status).toBe(200);
    expect(voided.body).toMatchObject({ voided: true, voidedBy: "Kyle", voidReason: "Superseded by the new kit" });
    expect(voided.body.voidedAt).toEqual(expect.any(String));
    expect((await get("/rce-assemblies")).body).toEqual([]);
    expect((await get("/rce-assemblies?voided=1")).body.map((x: Row) => x.id)).toEqual([made.id]);
    expect((await get("/search?q=sprocket+drop")).body.assemblies).toEqual([]);
    const edit = await patch(`/rce-assemblies/${made.id}`, { name: "Changed" });
    expect(edit.status).toBe(409);
    expect(edit.body.error).toMatch(/was voided on \d{4}-\d{2}-\d{2} \(Superseded by the new kit\), so it cannot be edited/);
    expect((await post(`/rce-assemblies/${made.id}/void`, { reason: "again" })).status).toBe(409);
    expect((await prisma.rceLaborAssembly.findUniqueOrThrow({ where: { id: made.id } })).name).toBe("Sprocket drop kit");
    expect(await prisma.comHistory.count({ where: { entityType: "RceLaborAssembly", entityId: made.id, field: "voided" } })).toBe(1);
  });

  it("has no hard delete", async () => {
    const { rows } = await setup();
    const made = (await post("/rce-assemblies", newAssembly(rows))).body;
    expect([404, 405]).toContain((await del(`/rce-assemblies/${made.id}`)).status);
    expect(await prisma.rceLaborAssembly.count()).toBe(1);
  });
});

describe("a newer edition", () => {
  const pagesWithout34 = (): NecaPageText[] => [
    new SyntheticPage(100, { division: 26, divisionTitle: "Imaginary Power" })
      .section("26 05 33: Sprocket Raceways")
      .heading("Sprocket Tube")
      .row("1/2-inch", ["3.00", "3.20", "3.40"], "E")
      .row("1-inch", ["12.00", "15.00", "18.00"], "M")
      .build(),
  ];

  it("re-prices a line by its key from the newest edition; a line whose row is not in it is named and EVERY total goes blank (never an under-count)", async () => {
    const { rows } = await setup();
    const made = (await post("/rce-assemblies", newAssembly(rows))).body;
    expect(made.totals.normal).toBe("3.125");
    await importAndApprove({ code: "SYN_TEST_2", pages: pagesWithout34() });
    const view = (await get(`/rce-assemblies/${made.id}`)).body;
    expect(view.lines[0]).toMatchObject({ missing: false });
    expect(view.lines[0].necaUnit.id).not.toBe(rows.e12.id);
    // 1/2-inch each is now 3.00 / 3.20 / 3.40 (so 9 Normal for 3), but the 3/4-inch per-100 row is not in the new edition: no number at all.
    expect(view.lines[0].lineHours.normal).toBe("9");
    expect(view.lines[1]).toMatchObject({ missing: true, perUnit: { normal: null } });
    expect(view.totals).toMatchObject({ normal: null, difficult: null, veryDifficult: null, complete: false, missingLines: 1 });
    expect(view.totals.missing).toEqual([{ lineId: view.lines[1].id, description: rows.c34.fullDescription }]);

    // Saving from this view: the saved heading (the old edition's) is not among the new rows' headings - the server will not move it quietly.
    const lines = [{ necaUnitId: view.lines[0].necaUnit.id, quantity: "3" }];
    const quiet = await patch(`/rce-assemblies/${made.id}`, { lines });
    expect(quiet.status).toBe(400);
    expect(quiet.body.error).toMatch(/Pick where this assembly is listed/);
    const picked = await patch(`/rce-assemblies/${made.id}`, { lines, headingId: view.lines[0].necaUnit.headingId });
    expect(picked.status).toBe(200);
    expect(picked.body.totals).toMatchObject({ normal: "9", complete: true, missingLines: 0 });
  });

  it("only rows of the NEWEST active edition can be attached, even though an older edition is still active", async () => {
    const { rows } = await setup();
    await importAndApprove({ code: "SYN_TEST_2", pages: pagesWithout34() });
    const refused = await post("/rce-assemblies", newAssembly(rows, { name: "From the older edition" }));
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/is not in the newest active NECA edition \(SYN_TEST_2\)/);
    expect(await prisma.rceLaborAssembly.count()).toBe(0);
    const newest = (await get("/editions")).body.find((e: Row) => e.code === "SYN_TEST_2");
    const fresh = ((await get(`/editions/${newest.id}/units?limit=500`)).body.units as Row[]).find((u) => u.rowLabel === "1/2-inch")!;
    expect((await post("/rce-assemblies", { name: "From the newest", lines: [{ necaUnitId: fresh.id, quantity: 1 }] })).status).toBe(201);
  });
});

describe("override dates are calendar days, inclusive at both ends (Chicago today)", () => {
  const at = (iso: string) => new Date(iso);
  const day = (d: string) => `${d}T00:00:00.000Z`;

  it("from = to is in effect that one day; the last day counts; a start tomorrow does not", () => {
    // 2026-12-10 18:00 Chicago is already 2026-12-11 00:00 UTC; the Chicago day is still the 10th.
    const evening = at("2026-12-11T00:00:00.000Z");
    expect(chicagoToday(evening)).toBe("2026-12-10");
    expect(overrideInEffect({ effectiveFrom: day("2026-12-10"), effectiveTo: day("2026-12-10") }, evening)).toBe(true);
    expect(overrideInEffect({ effectiveFrom: day("2026-12-01"), effectiveTo: day("2026-12-10") }, evening)).toBe(true); // the last day
    expect(overrideInEffect({ effectiveFrom: day("2026-12-01"), effectiveTo: day("2026-12-09") }, evening)).toBe(false); // ended yesterday
    expect(overrideInEffect({ effectiveFrom: day("2026-12-11"), effectiveTo: null }, evening)).toBe(false); // starts tomorrow
    expect(overrideInEffect({ effectiveFrom: day("2026-12-01"), effectiveTo: null }, evening)).toBe(true); // open-ended
    // Early morning Chicago on the 10th (still the 10th in Chicago, also the 10th UTC).
    expect(overrideInEffect({ effectiveFrom: day("2026-12-10"), effectiveTo: day("2026-12-10") }, at("2026-12-10T13:00:00.000Z"))).toBe(true);
    // 2026-12-10 03:00 UTC is still the 9th in Chicago: an override starting the 10th has not begun.
    expect(overrideInEffect({ effectiveFrom: day("2026-12-10"), effectiveTo: null }, at("2026-12-10T03:00:00.000Z"))).toBe(false);
  });

  it("an override added with no 'Effective from' (stamped with the instant it was added) counts from that Chicago day, even in the evening", () => {
    const stamped = "2026-12-11T00:30:00.000Z"; // 6:30 pm Chicago on the 10th
    expect(overrideInEffect({ effectiveFrom: stamped, effectiveTo: null }, at("2026-12-11T01:00:00.000Z"))).toBe(true);
  });

  it("when two overrides are in effect the one that started last by CALENDAR DAY wins, then the one added last (a picked date is not outranked by an earlier 'now' stamp)", () => {
    const base = { perUnitDifficult: null, perUnitVeryDifficult: null, effectiveTo: null };
    // A: added 10 AM Chicago on Dec 7 with no from-date (stamped 16:00Z). B: added 2 PM with the date Dec 7 picked (stored 00:00Z).
    const a = { ...base, perUnitNormal: "5", effectiveFrom: "2026-12-07T16:00:00.000Z", createdAt: "2026-12-07T16:00:00.000Z" };
    const b = { ...base, perUnitNormal: "7", effectiveFrom: "2026-12-07T00:00:00.000Z", createdAt: "2026-12-07T20:00:00.000Z" };
    const unit = { perUnitNormal: "1", perUnitDifficult: null, perUnitVeryDifficult: null };
    const now = new Date("2026-12-07T21:00:00.000Z");
    expect(effectivePerUnit({ ...unit, overrides: [a, b] }, now).perUnit.normal).toBe("7");
    expect(effectivePerUnit({ ...unit, overrides: [b, a] }, now).perUnit.normal).toBe("7");
    // A picked date that starts LATER still beats an earlier one, whatever the timestamps say.
    const later = { ...base, perUnitNormal: "9", effectiveFrom: "2026-12-07T00:00:00.000Z", createdAt: "2026-12-01T00:00:00.000Z" };
    const earlier = { ...base, perUnitNormal: "3", effectiveFrom: "2026-12-05T23:59:00.000Z", createdAt: "2026-12-07T12:00:00.000Z" }; // Dec 5, Chicago
    expect(effectivePerUnit({ ...unit, overrides: [earlier, later] }, now).perUnit.normal).toBe("9");
  });

  it("an assembly's hours follow it: from = to today, ending today and starting tomorrow, through the real routes", async () => {
    const { rows } = await setup();
    const a = (await post("/rce-assemblies", newAssembly(rows))).body;
    const today = chicagoToday(new Date());
    const shift = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
    const normal = async () => (await get(`/rce-assemblies/${a.id}`)).body.totals.normal as string;
    const add = (over: Record<string, unknown>) => post(`/units/${rows.e12.id}/overrides`, { rawNormal: "2.00", reason: "shop numbers", ...over });
    // Starts tomorrow: not yet.
    const tomorrow = await add({ effectiveFrom: shift(1) });
    expect(tomorrow.status).toBe(201);
    expect(await normal()).toBe("3.125");
    // From = to = today: in effect today.
    const same = await add({ effectiveFrom: today, effectiveTo: today });
    expect(same.status).toBe(201);
    expect(await normal()).toBe("6.125");
    expect((await del(`/overrides/${same.body.id}`)).status).toBe(204);
    // Ended yesterday: not in effect. Last day today: in effect.
    expect((await add({ effectiveFrom: shift(-5), effectiveTo: shift(-1) })).status).toBe(201);
    expect(await normal()).toBe("3.125");
    expect((await add({ effectiveFrom: shift(-5), effectiveTo: today })).status).toBe(201);
    expect(await normal()).toBe("6.125");
  });
});

describe("dates are saved as days: saving unchanged does not move them", () => {
  // 8 PM Central on Dec 6 is 02:00Z on Dec 7: a stamp whose UTC date is the NEXT day.
  const evening = new Date("2026-12-07T02:00:00.000Z");

  it("an override stamped in the evening keeps its stored value when its form is saved unchanged, and 'to' compares days", async () => {
    const { rows } = await setup();
    const made = await prisma.necaOverride.create({ data: { necaUnitId: rows.e12.id, rawNormal: "2", perUnitNormal: "2", reason: "r", approvedBy: "Kyle", effectiveFrom: evening } });
    // The form shows Dec 6 (its Chicago day) and sends it back as it is.
    const same = await patch(`/overrides/${made.id}`, { rawNormal: "2.00", reason: "r", effectiveFrom: "2026-12-06", effectiveTo: null });
    expect(same.status).toBe(200);
    expect((await prisma.necaOverride.findUniqueOrThrow({ where: { id: made.id } })).effectiveFrom.toISOString()).toBe(evening.toISOString());
    // "To Dec 6" is not before "from Dec 6" even though midnight Dec 6 is earlier than 02:00Z Dec 7.
    expect((await patch(`/overrides/${made.id}`, { effectiveTo: "2026-12-06" })).status).toBe(200);
    expect((await patch(`/overrides/${made.id}`, { effectiveTo: "2026-12-05" })).status).toBe(400);
    // A different day does change it.
    expect((await patch(`/overrides/${made.id}`, { effectiveFrom: "2026-12-03", effectiveTo: "2026-12-06" })).status).toBe(200);
    expect((await prisma.necaOverride.findUniqueOrThrow({ where: { id: made.id } })).effectiveFrom.toISOString()).toBe("2026-12-03T00:00:00.000Z");
  });

  it("the same for an RCE labor unit's effective dates", async () => {
    const made = await prisma.companyLaborUnit.create({ data: { description: "Odd widget run", unitBasis: "E", divisor: 1, rawNormal: "1", perUnitNormal: "1", sourceNote: "n", createdBy: "t", effectiveFrom: evening } });
    expect((await patch(`/company-units/${made.id}`, { effectiveFrom: "2026-12-06", effectiveTo: "2026-12-06" })).status).toBe(200);
    const after = await prisma.companyLaborUnit.findUniqueOrThrow({ where: { id: made.id } });
    expect(after.effectiveFrom.toISOString()).toBe(evening.toISOString());
    expect(after.effectiveTo?.toISOString()).toBe("2026-12-06T00:00:00.000Z");
    expect((await patch(`/company-units/${made.id}`, { effectiveTo: "2026-12-05" })).status).toBe(400);
  });
});

describe("history", () => {
  it("is one list for assemblies and own-hours units, with each assembly change as a row, the placement in words and the void reason", async () => {
    const { rows } = await setup();
    const made = (await post("/rce-assemblies", newAssembly(rows))).body;
    await patch(`/rce-assemblies/${made.id}`, { name: "Sprocket drop kit B", notes: "n", headingId: rows.w1.headingId, lines: [{ necaUnitId: rows.w1.id, quantity: 2 }, { necaUnitId: rows.e12.id, quantity: 1 }] });
    await post(`/rce-assemblies/${made.id}/void`, { reason: "Wrong fittings" });
    await post("/company-units", { description: "Odd widget run", unitBasis: "E", rawNormal: "1", sourceNote: "shop log" });
    const history = (await get("/company-units/history")).body as Row[];
    const mine = history.filter((h) => h.entityType === "RceLaborAssembly");
    expect(mine.map((h) => h.field).sort()).toEqual(["assembly", "lines", "lines", "name", "notes", "placement", "voided"]);
    expect(mine.every((h) => h.subject === "Sprocket drop kit B")).toBe(true);
    expect(mine.find((h) => h.field === "placement")).toMatchObject({
      oldValue: "Section 26 05 33 Sprocket Raceways · Sprocket Tube",
      newValue: "Section 27 05 00 Whistle Cabling · Whistle Cable",
    });
    expect(mine.find((h) => h.field === "voided")).toMatchObject({ oldValue: "Sprocket drop kit B", newValue: "Wrong fittings" });
    expect(history.some((h) => h.entityType === "CompanyUnit")).toBe(true);
  });
});

describe("Search NECA rows", () => {
  it("returns an assembly matched by an attached row's description or by its heading, before the first row of its heading", async () => {
    const { rows } = await setup();
    const kit = (await post("/rce-assemblies", newAssembly(rows))).body;
    const whistle = (await post("/rce-assemblies", { name: "Signal pull", lines: [{ necaUnitId: rows.w1.id, quantity: 4 }] })).body;

    // By an attached row's text ("1/2-inch" is only in the kit's first row), and also by every row of its name.
    const byRow = (await get("/search?q=1/2-inch")).body;
    expect(byRow.assemblies.map((a: Row) => a.id)).toEqual([kit.id]);
    const sprocketRows = byRow.units.filter((u: Row) => u.sectionCode === "26 05 33");
    expect(byRow.assemblies[0].beforeUnitId).toBe(sprocketRows[0].id);
    expect(byRow.assemblies[0].totals.normal).toBe("3.125");

    // By the heading title: both Sprocket rows match, and the assembly sits at the first of them.
    const byHeading = (await get("/search?q=sprocket+tube")).body;
    expect(byHeading.assemblies.map((a: Row) => a.id)).toEqual([kit.id]);
    expect(byHeading.units.length).toBeGreaterThan(0);

    // By its own name only: no NECA row matches, so it goes after the rows.
    const byName = (await get("/search?q=signal")).body;
    expect(byName.units).toEqual([]);
    expect(byName.assemblies.map((a: Row) => [a.id, a.beforeUnitId])).toEqual([[whistle.id, null]]);

    // Every word must be in it: name words and row words can be mixed; a word it lacks drops it.
    expect((await get("/search?q=signal+1-inch")).body.assemblies.map((a: Row) => a.id)).toEqual([whistle.id]);
    expect((await get("/search?q=signal+zzz")).body.assemblies).toEqual([]);
    // Same divisions as the rows: Whistle is Division 27 (default 26 and 27), Gadget would be 91.
    expect((await get("/search?q=signal&divisions=26")).body.assemblies).toEqual([]);
    expect((await get("/search?q=signal&divisions=all")).body.assemblies).toHaveLength(1);
    // The NECA rows list is unchanged by the extras.
    const plain = (await get("/search?q=sprocket")).body;
    expect(plain).toMatchObject({ total: 4, truncated: false });
    expect(plain.units).toHaveLength(4);
    expect(plain.units.map((u: Row) => u.headingTitle)).toEqual(Array(4).fill("Sprocket Tube"));
  });

  it("returns matching RCE labor units (own hours) after the rows", async () => {
    await setup();
    expect((await post("/company-units", { description: "Odd widget run", unitBasis: "E", rawNormal: "1", sourceNote: "shop log" })).status).toBe(201);
    expect((await post("/company-units", { description: "Other thing", unitBasis: "E", rawNormal: "1", sourceNote: "shop log" })).status).toBe(201);
    const found = (await get("/search?q=WIDGET+run")).body;
    expect(found.rceUnits.map((u: Row) => u.description)).toEqual(["Odd widget run"]);
    expect(found.units).toEqual([]);
    expect((await get("/search?q=widget+nothing")).body.rceUnits).toEqual([]);
    expect((await get("/search")).body).toMatchObject({ assemblies: [], rceUnits: [] });
  });

  it("caps each extra list at 50", async () => {
    await setup();
    await prisma.$transaction(
      Array.from({ length: 55 }, (_, i) =>
        prisma.companyLaborUnit.create({ data: { description: `Bulk widget ${i}`, unitBasis: "E", divisor: 1, rawNormal: "1", perUnitNormal: "1", sourceNote: "n", createdBy: "t" } }),
      ),
    );
    expect((await get("/search?q=bulk+widget")).body.rceUnits).toHaveLength(50);
  });
});

describe("words on screen", () => {
  it("calls an unknown own-hours unit an RCE labor unit", async () => {
    const res = await patch("/company-units/no-such-unit", { sourceNote: "x" });
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("That RCE labor unit was not found.");
    expect((await del("/company-units/no-such-unit")).body.error).toBe("That RCE labor unit was not found.");
  });
});
