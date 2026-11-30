import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { app } from "../src/app";
import { prisma } from "../src/lib/prisma";
import { bearer, cleanCommercial, disablePinGate, enablePinGate, loginToken, pinToken } from "./helpers/commercialFixture";

/** Build plan M1: projects - create, edit, archive, restore - and the history row each one writes (E10). */
beforeAll(enablePinGate);
afterAll(async () => {
  await cleanCommercial();
  disablePinGate();
});
beforeEach(cleanCommercial);

async function create(token: string, body: Record<string, unknown> = { name: "Harbor Medical Office" }) {
  return request(app).post("/commercial/projects").set(bearer(token)).send(body);
}

describe("projects", () => {
  it("creates a project with only the M1 columns and records who made it", async () => {
    const token = await pinToken(app);
    const res = await create(token, {
      name: "  Harbor Medical Office  ",
      addressLine1: "1 Example Way",
      city: "Exampleton",
      state: "TN",
      postalCode: "37000",
      workType: "REMODEL",
      ownerName: "Example Owner LLC",
      architectName: "Example Architects",
      occupancyNote: "B occupancy",
      notes: "Bid due next month",
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ name: "Harbor Medical Office", workType: "REMODEL", status: "ACTIVE", createdBy: "Kyle", city: "Exampleton" });
    // Rule 10: no pointer to a later milestone's table.
    const row = await prisma.comProject.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(Object.keys(row).sort()).toEqual([
      "addressLine1", "architectName", "city", "createdAt", "createdBy", "id", "name", "notes", "occupancyNote",
      "ownerName", "postalCode", "state", "status", "updatedAt", "workType",
    ]);
    const history = await prisma.comHistory.findMany({ where: { entityId: res.body.id } });
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ entityType: "ComProject", field: "project", oldValue: null, newValue: "Harbor Medical Office", by: "Kyle" });
  });

  it("refuses a project with no name, and says what to fix", async () => {
    const res = await create(await pinToken(app), { name: "   " });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body.details)).toContain("Give the project a name.");
  });

  it("stamps the signed-in person's name, not Kyle's, when a login makes the project", async () => {
    const res = await create(await loginToken(app, "Casey", "office"));
    expect(res.status).toBe(201);
    expect(res.body.createdBy).toBe("Casey");
    const history = await prisma.comHistory.findFirstOrThrow({ where: { entityId: res.body.id } });
    expect(history.by).toBe("Casey");
  });

  it("edits a project and writes one history row per changed field, nothing for an unchanged one", async () => {
    const token = await pinToken(app);
    const { body: made } = await create(token, { name: "Old name", city: "Exampleton" });
    const res = await request(app).patch(`/commercial/projects/${made.id}`).set(bearer(token))
      .send({ name: "New name", city: "Exampleton", notes: "Call the architect", ownerName: "" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: "New name", notes: "Call the architect", ownerName: null });

    const rows = await prisma.comHistory.findMany({ where: { entityId: made.id, field: { not: "project" } }, orderBy: { field: "asc" } });
    expect(rows.map((r) => [r.field, r.oldValue, r.newValue])).toEqual([
      ["name", "Old name", "New name"],
      ["notes", null, "Call the architect"],
    ]);

    const again = await request(app).patch(`/commercial/projects/${made.id}`).set(bearer(token)).send({ name: "New name" });
    expect(again.status).toBe(200);
    expect(await prisma.comHistory.count({ where: { entityId: made.id } })).toBe(3);
  });

  it("clears a field when it is sent empty, and leaves fields that are not sent alone", async () => {
    const token = await pinToken(app);
    const { body: made } = await create(token, { name: "P", city: "Exampleton", notes: "keep" });
    const res = await request(app).patch(`/commercial/projects/${made.id}`).set(bearer(token)).send({ city: null });
    expect(res.body).toMatchObject({ city: null, notes: "keep" });
  });

  it("archives out of the list, shows under 'Show archived', and restores", async () => {
    const token = await pinToken(app);
    const { body: made } = await create(token);

    const archived = await request(app).post(`/commercial/projects/${made.id}/archive`).set(bearer(token));
    expect(archived.status).toBe(200);
    expect(archived.body.status).toBe("ARCHIVED");
    expect((await request(app).get("/commercial/projects").set(bearer(token))).body).toEqual([]);
    const shown = await request(app).get("/commercial/projects?archived=1").set(bearer(token));
    expect(shown.body.map((p: { id: string }) => p.id)).toEqual([made.id]);

    const restored = await request(app).post(`/commercial/projects/${made.id}/restore`).set(bearer(token));
    expect(restored.body.status).toBe("ACTIVE");
    expect((await request(app).get("/commercial/projects").set(bearer(token))).body).toHaveLength(1);

    const rows = await prisma.comHistory.findMany({ where: { entityId: made.id, field: "status" }, orderBy: { at: "asc" } });
    expect(rows.map((r) => [r.oldValue, r.newValue])).toEqual([["ACTIVE", "ARCHIVED"], ["ARCHIVED", "ACTIVE"]]);
  });

  it("archiving twice writes no second history row", async () => {
    const token = await pinToken(app);
    const { body: made } = await create(token);
    await request(app).post(`/commercial/projects/${made.id}/archive`).set(bearer(token));
    await request(app).post(`/commercial/projects/${made.id}/archive`).set(bearer(token));
    expect(await prisma.comHistory.count({ where: { entityId: made.id, field: "status" } })).toBe(1);
  });

  it("serves the project's history, newest first, for the History panel", async () => {
    const token = await pinToken(app);
    const { body: made } = await create(token);
    await request(app).patch(`/commercial/projects/${made.id}`).set(bearer(token)).send({ notes: "n" });
    const res = await request(app).get(`/commercial/projects/${made.id}/history`).set(bearer(token));
    expect(res.status).toBe(200);
    expect(res.body.map((r: { field: string }) => r.field)).toEqual(["notes", "project"]);
    expect(res.body[0]).toMatchObject({ by: "Kyle", oldValue: null, newValue: "n" });
  });

  it("answers 404 for a project that does not exist", async () => {
    const token = await pinToken(app);
    expect((await request(app).get("/commercial/projects/nope").set(bearer(token))).status).toBe(404);
    expect((await request(app).patch("/commercial/projects/nope").set(bearer(token)).send({ name: "x" })).status).toBe(404);
    expect((await request(app).post("/commercial/projects/nope/archive").set(bearer(token))).status).toBe(404);
  });
});
