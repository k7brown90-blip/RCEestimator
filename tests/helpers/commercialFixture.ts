import request from "supertest";
import type { Express } from "express";
import { prisma } from "../../src/lib/prisma";
import { hashPin } from "../../src/middleware/pinAuth";
import { saveCrmLogin } from "../../src/services/crmLogin";
import { saveAdminLogin } from "../../src/services/adminLogin";
import { cleanupCrmLoginFixtures, makePerson } from "./crmLoginFixture";

/** Shared setup for the commercial estimating tests (build plan M1): sessions of every kind, and a clean slate. */
export const PIN = "1234";
export const PASS = "correct horse battery";
const AI_PASS = "another long password!";

export async function enablePinGate(): Promise<void> {
  process.env.PIN_HASH = await hashPin(PIN);
}

export function disablePinGate(): void {
  delete process.env.PIN_HASH;
}

export async function pinToken(app: Express): Promise<string> {
  const res = await request(app).post("/auth/pin").send({ pin: PIN });
  if (res.status !== 200) throw new Error(`PIN sign-in failed (${res.status})`);
  return res.body.token as string;
}

/** A CRM login for a new roster person with the given role; returns its session token. */
export async function loginToken(app: Express, name: string, role: "owner" | "admin" | "office" | "tech"): Promise<string> {
  const person = await makePerson(name);
  const username = `${name.toLowerCase().replace(/[^a-z]/g, "")}${role}`;
  // A tech-role login has no CRM sign-in yet (services/crmLogin.ts), so it signs in as office and the role is then changed.
  await saveCrmLogin(person.id, { username, role: role === "tech" ? "office" : role, password: PASS });
  const res = await request(app).post("/auth/login").send({ username, password: PASS });
  if (res.status !== 200) throw new Error(`login failed (${res.status})`);
  if (role === "tech") await prisma.crmLogin.updateMany({ where: { technicianId: person.id }, data: { role: "tech" } });
  return res.body.token as string;
}

export async function aiAdminToken(app: Express): Promise<string> {
  await saveAdminLogin("grok-admin", AI_PASS);
  const res = await request(app).post("/auth/login").send({ username: "grok-admin", password: AI_PASS });
  if (res.status !== 200) throw new Error(`ai admin login failed (${res.status})`);
  return res.body.token as string;
}

export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

export async function cleanCommercial(): Promise<void> {
  await prisma.rceLaborAssembly.deleteMany(); // its lines go with it; it must go before the NECA rows it points at
  await prisma.necaOverride.deleteMany();
  await prisma.necaEdition.deleteMany(); // its sections, headings and rows go with it
  await prisma.companyLaborUnit.deleteMany();
  await prisma.comHistory.deleteMany();
  await prisma.comJob.deleteMany();
  await prisma.comUpload.deleteMany();
  await prisma.bidFile.deleteMany();
  await prisma.comProject.deleteMany();
  await prisma.systemEvent.deleteMany({ where: { source: "commercial" } });
  await cleanupCrmLoginFixtures();
}

/** logSystemEvent writes in the background; wait until at least `count` events with source "commercial" exist (or give up after ~1 s). */
export async function commercialEvents(count = 1) {
  for (let i = 0; i < 40; i++) {
    const rows = await prisma.systemEvent.findMany({ where: { source: "commercial" }, orderBy: { createdAt: "asc" } });
    if (rows.length >= count) return rows;
    await new Promise((r) => setTimeout(r, 25));
  }
  return prisma.systemEvent.findMany({ where: { source: "commercial" }, orderBy: { createdAt: "asc" } });
}

/**
 * A real database failure on demand, for the "change + history are one transaction" tests: while installed, inserting a
 * ComHistory row whose old or new value contains FAIL-ME, or that belongs to a project named FAIL-ME, is refused by Postgres. Nothing in the app knows about it.
 */
export async function installHistoryFailTrigger(): Promise<void> {
  await prisma.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION com_history_fail_me() RETURNS trigger AS $$
    BEGIN
      IF NEW."newValue" LIKE '%FAIL-ME%' OR NEW."oldValue" LIKE '%FAIL-ME%'
         OR EXISTS (SELECT 1 FROM "ComProject" p WHERE p.id = NEW."entityId" AND p.name LIKE '%FAIL-ME%') THEN
        RAISE EXCEPTION 'history write refused (test)';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`);
  await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS com_history_fail_me ON "ComHistory"`);
  await prisma.$executeRawUnsafe(`CREATE TRIGGER com_history_fail_me BEFORE INSERT ON "ComHistory" FOR EACH ROW EXECUTE FUNCTION com_history_fail_me()`);
}

export async function removeHistoryFailTrigger(): Promise<void> {
  await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS com_history_fail_me ON "ComHistory"`);
  await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS com_history_fail_me()`);
}
