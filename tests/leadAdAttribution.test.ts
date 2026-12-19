import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";

vi.mock("../src/services/twilio");
vi.mock("googleapis");

import { app } from "../src/app";
import { prisma } from "../src/lib/prisma";

/**
 * Google Ads tracking gate (2026-12-07): POST /leads stores utm_source / utm_medium / utm_campaign /
 * gclid, and a lead that carries a click id or utm_source=google with NO platform sent is tagged
 * platform "google" so the drawer reads "web · google" instead of "web · unknown".
 */

// Read per request (app.ts POST /leads), so setting it here is enough; same pattern as smsConsent.test.ts.
process.env.WEBHOOK_SECRET = process.env.WEBHOOK_SECRET ?? "test-webhook-secret";

const TAG = "ADATTR";

async function wipe() {
  await prisma.lead.deleteMany({ where: { name: { startsWith: TAG } } });
}
beforeEach(wipe);
afterAll(wipe);

const post = (body: Record<string, unknown>) =>
  request(app)
    .post("/leads")
    .set("webhook_secret", process.env.WEBHOOK_SECRET!)
    .send({ name: `${TAG} Lead`, source: "web", ...body });

describe("POST /leads: ad attribution fields", () => {
  it("stores utmSource, utmMedium, utmCampaign and gclid, and the stored row has them", async () => {
    const res = await post({ utmSource: "google", utmMedium: "cpc", utmCampaign: "panel-upgrades", gclid: "Cj0KCQiA-abc_123" }).expect(201);
    expect(res.body).toMatchObject({ utmSource: "google", utmMedium: "cpc", utmCampaign: "panel-upgrades", gclid: "Cj0KCQiA-abc_123" });
    const row = await prisma.lead.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(row.utmSource).toBe("google");
    expect(row.utmMedium).toBe("cpc");
    expect(row.utmCampaign).toBe("panel-upgrades");
    expect(row.gclid).toBe("Cj0KCQiA-abc_123");
  });

  it("the single-lead read the drawer uses (GET /leads/:id) returns the four fields", async () => {
    const created = await post({ utmSource: "google", utmMedium: "cpc", utmCampaign: "panel", gclid: "G-1" }).expect(201);
    const res = await request(app).get(`/leads/${created.body.id}`).expect(200);
    expect(res.body).toMatchObject({ utmSource: "google", utmMedium: "cpc", utmCampaign: "panel", gclid: "G-1", platform: "google" });
  });

  it("trims, turns blanks into null, and slices (never refuses) over-long values", async () => {
    const res = await post({
      utmSource: "  google  ",
      utmMedium: "   ",
      utmCampaign: "c".repeat(250),
      gclid: ` ${"g".repeat(600)} `,
    }).expect(201);
    expect(res.body.utmSource).toBe("google");
    expect(res.body.utmMedium).toBeNull();
    expect(res.body.utmCampaign).toBe("c".repeat(200));
    expect(res.body.gclid).toBe("g".repeat(512));
  });

  it("a body without the fields leaves all four null, and a non-string value is ignored, not an error", async () => {
    const plain = await post({}).expect(201);
    expect(plain.body.utmSource).toBeNull();
    expect(plain.body.utmMedium).toBeNull();
    expect(plain.body.utmCampaign).toBeNull();
    expect(plain.body.gclid).toBeNull();
    expect(plain.body.platform).toBeNull();

    const odd = await post({ utmSource: 42, gclid: { x: 1 }, utmCampaign: ["a"] }).expect(201);
    expect(odd.body.utmSource).toBeNull();
    expect(odd.body.gclid).toBeNull();
    expect(odd.body.utmCampaign).toBeNull();
  });
});

describe("POST /leads: platform falls back to google from the ad attribution", () => {
  it("a click id alone, with no platform sent, makes the lead a Google lead", async () => {
    const res = await post({ gclid: "Cj0KCQiA-only" }).expect(201);
    expect(res.body.platform).toBe("google");
  });

  it("utm_source=google (any case) with no platform sent makes the lead a Google lead", async () => {
    expect((await post({ utmSource: "Google" }).expect(201)).body.platform).toBe("google");
    expect((await post({ utmSource: " GOOGLE " }).expect(201)).body.platform).toBe("google");
  });

  it("a blank platform counts as not sent", async () => {
    const res = await post({ platform: "  ", gclid: "Cj0KCQiA-blank" }).expect(201);
    expect(res.body.platform).toBe("google");
  });

  it("a platform that WAS sent is never overridden, even with a click id", async () => {
    const res = await post({ platform: "yelp", gclid: "Cj0KCQiA-yelp", utmSource: "google" }).expect(201);
    expect(res.body.platform).toBe("yelp");
    expect(res.body.gclid).toBe("Cj0KCQiA-yelp");
  });

  it("a sent but unrecognised platform stays unknown (null); the click id does not rescue it", async () => {
    const res = await post({ platform: "carrier-pigeon", gclid: "Cj0KCQiA-odd" }).expect(201);
    expect(res.body.platform).toBeNull();
    expect(res.body.gclid).toBe("Cj0KCQiA-odd");
  });

  it("no click id and a non-google utm_source leaves the platform unknown", async () => {
    const res = await post({ utmSource: "newsletter", utmMedium: "email" }).expect(201);
    expect(res.body.platform).toBeNull();
    expect(res.body.utmSource).toBe("newsletter");
  });

  it("a plain lead with nothing sent is unchanged: platform null, source as sent", async () => {
    const res = await post({}).expect(201);
    expect(res.body.platform).toBeNull();
    expect(res.body.source).toBe("web");
  });
});

// X profile work order (2026-12-13): a lead from an X post (utm_source=x, no gclid) reads "web · x".
describe("POST /leads: platform falls back to x from the ad attribution", () => {
  it("utm_source=x with no gclid and no platform sent makes the lead an X lead, keeping all three UTMs", async () => {
    const res = await post({ utmSource: "x", utmMedium: "social", utmCampaign: "pinned_post" }).expect(201);
    expect(res.body).toMatchObject({ platform: "x", utmSource: "x", utmMedium: "social", utmCampaign: "pinned_post", gclid: null });
  });

  it("utm_source=Twitter (any case) is X too", async () => {
    const res = await post({ utmSource: "Twitter", utmMedium: "social" }).expect(201);
    expect(res.body.platform).toBe("x");
  });

  it("a gclid still wins: utm_source=x WITH a Google click id is a Google lead", async () => {
    const res = await post({ utmSource: "x", gclid: "Cj0KCQiA-both" }).expect(201);
    expect(res.body.platform).toBe("google");
  });

  it("a platform that WAS sent is never overridden by utm_source=x", async () => {
    const res = await post({ platform: "nextdoor", utmSource: "x" }).expect(201);
    expect(res.body.platform).toBe("nextdoor");
  });

  it("a source merely starting with x is not X", async () => {
    const res = await post({ utmSource: "xfinity" }).expect(201);
    expect(res.body.platform).toBeNull();
    const sent = await post({ platform: "xfinity" }).expect(201);
    expect(sent.body.platform).toBeNull();
  });
});
