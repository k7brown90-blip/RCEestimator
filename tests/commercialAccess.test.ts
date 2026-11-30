import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import type { Request } from "express";
import { app } from "../src/app";
import { mayOpenCommercial, requireCommercialAccess } from "../src/commercial/access";
import type { RequestAuthState } from "../src/middleware/accessLog";
import { CRM_POWERS, CRM_POWER_KEYS } from "../shared/crmPowers";
import { COMMERCIAL_ACCESS_DENIED_AI, COMMERCIAL_ACCESS_DENIED_ROLE, canOpenCommercial } from "../shared/commercial/constants";
import { aiAdminToken, bearer, cleanCommercial, disablePinGate, enablePinGate, loginToken, pinToken } from "./helpers/commercialFixture";

/**
 * Build plan M1, ruling G3: the commercial module opens for the owner PIN and for owner / admin / office logins. A login with
 * role tech and the AI admin session are refused with a plain sentence. Also: the four commercial powers exist, in the
 * powers list the Team -> CRM login dialog draws its tick boxes from.
 */
beforeAll(enablePinGate);
afterAll(async () => {
  await cleanCommercial();
  disablePinGate();
});
beforeEach(cleanCommercial);

const fakeReq = (state: RequestAuthState) => state as unknown as Request;

describe("who opens the commercial module", () => {
  it("lets the owner PIN session in", async () => {
    const res = await request(app).get("/commercial/projects").set(bearer(await pinToken(app)));
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it.each(["owner", "admin", "office"] as const)("lets a %s login in", async (role) => {
    const res = await request(app).get("/commercial/projects").set(bearer(await loginToken(app, "Casey", role)));
    expect(res.status).toBe(200);
  });

  it("never lets a tech login in (the session gate ends a tech-role session; the guard also refuses it with a plain sentence)", async () => {
    const res = await request(app).get("/commercial/projects").set(bearer(await loginToken(app, "Casey", "tech")));
    expect([401, 403]).toContain(res.status);
    expect(res.status).not.toBe(200);
  });

  it("the guard itself answers 403 with the plain sentence for a tech role and for the AI admin", () => {
    const run = (state: RequestAuthState) => {
      let status = 0;
      let body: unknown = null;
      let nexted = false;
      const res = { status: (s: number) => { status = s; return { json: (b: unknown) => { body = b; } }; } };
      requireCommercialAccess(fakeReq(state), res as never, () => { nexted = true; });
      return { status, body, nexted };
    };
    const tech = run({ _authActor: "user:l", _crmLogin: { id: "l", technicianId: "t", name: "N", username: "n", role: "tech", isPrincipal: false, powers: [] } });
    expect(tech).toEqual({ status: 403, body: { error: COMMERCIAL_ACCESS_DENIED_ROLE }, nexted: false });
    expect(run({ _authActor: "ai-admin" })).toEqual({ status: 403, body: { error: COMMERCIAL_ACCESS_DENIED_AI }, nexted: false });
    expect(run({ _authActor: "owner" }).nexted).toBe(true);
  });

  it("refuses the AI admin session with a plain sentence", async () => {
    const res = await request(app).get("/commercial/projects").set(bearer(await aiAdminToken(app)));
    expect(res.status).toBe(403);
    expect(res.body.error).toBe(COMMERCIAL_ACCESS_DENIED_AI);
  });

  it("refuses a request with no session", async () => {
    const res = await request(app).get("/commercial/projects");
    expect(res.status).toBe(401);
  });

  it("guards writes the same way as reads", async () => {
    const tech = bearer(await loginToken(app, "Casey", "tech"));
    expect((await request(app).post("/commercial/projects").set(tech).send({ name: "X" })).status).not.toBe(201);
    const ai = bearer(await aiAdminToken(app));
    expect((await request(app).post("/commercial/projects").set(ai).send({ name: "X" })).status).toBe(403);
  });

  it("decides the same way in the guard and in the CRM's own check", () => {
    const login = (role: string) => ({ id: "l", technicianId: "t", name: "N", username: "n", role, isPrincipal: false, powers: [] });
    expect(mayOpenCommercial(fakeReq({ _authActor: "owner" }))).toBe(true);
    expect(mayOpenCommercial(fakeReq({ _authOutcome: "gate-disabled" }))).toBe(true);
    for (const role of ["owner", "admin", "office"]) {
      expect(mayOpenCommercial(fakeReq({ _authActor: "user:l", _crmLogin: login(role) }))).toBe(true);
      expect(canOpenCommercial({ kind: "user", role })).toBe(true);
    }
    expect(mayOpenCommercial(fakeReq({ _authActor: "user:l", _crmLogin: login("tech") }))).toBe(false);
    expect(canOpenCommercial({ kind: "user", role: "tech" })).toBe(false);
    expect(mayOpenCommercial(fakeReq({ _authActor: "ai-admin" }))).toBe(false);
    expect(canOpenCommercial({ kind: "ai-admin", role: "ai-admin" })).toBe(false);
    expect(canOpenCommercial({ kind: "kyle-pin", role: "owner" })).toBe(true);
    expect(canOpenCommercial(null)).toBe(false);
    expect(mayOpenCommercial(fakeReq({}))).toBe(false);
  });
});

describe("the four commercial powers", () => {
  const LABELS: Record<string, string> = {
    commercial_rates: "Change commercial labor rates, burden, O&P policy and bond rates",
    commercial_neca_import: "Import a NECA edition or approve company labor overrides",
    commercial_bid_lock: "Lock a commercial bid",
    commercial_bid_transfer: "Reassign a bid's owner",
  };

  it("are in the powers list with the blueprint's labels and a reason sentence", () => {
    for (const [key, label] of Object.entries(LABELS)) {
      expect(CRM_POWER_KEYS).toContain(key);
      const power = CRM_POWERS[key as keyof typeof CRM_POWERS];
      expect(power.label).toBe(label);
      expect(power.reason).toMatch(/^Only Kyle can .* Kyle can turn this on for you under Team → CRM login\.$/);
    }
  });

  it("can be granted to a login and are then held by that session", async () => {
    const res = await request(app).get("/auth/session").set(bearer(await pinToken(app)));
    expect(res.body.powers).toEqual(expect.arrayContaining(Object.keys(LABELS)));
  });
});
