/**
 * Write off an invoice balance (Grok team request, Kyle-approved 2026-12-13; plan
 * .claude/plans/2026-12-13-write-off-balance.md).
 *
 *   "Invoice 2026-1125 (total $82.89): a $78.02 check came in on 10/31, and $4.87 was never
 *    collected. The only way to stop the 'balance still open' reminder emails was to record a fake
 *    $4.87 cash payment. That overstates revenue and cash collected, sends the customer a payment
 *    receipt, and makes the ledger wrong."
 *
 * What these pin:
 *   1. The write-off lowers the balance and closes the invoice, but is NOT money: collected, lifetime
 *      collected, the P&L, bank matching, the receipt, the deposit gate and the "refund by hand" list
 *      all leave it out - and the ledger / CSV carry it as its own "Write-off" row.
 *   2. NOTHING goes to the customer: no email, no SMS, no receipt, no hub "payment.received" event.
 *   3. The amount is more than $0 and no more than the balance, to the cent; refused while financing.
 *   4. Only a login holding `write_off_balances` may write one off or reverse one; the technician
 *      router has no route.
 *   5. The 6 PM reminder sweep skips the invoice after the write-off, and again after a reversal.
 *   6. A reversal is the existing void: the balance comes back, a reason is required, nothing is sent.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { prisma } from "../src/lib/prisma";
import { paymentSummary } from "../src/services/stripePayments";
import { collectedByCustomer } from "../src/services/lifetimeCollected";
import { candidatesFor, loadClassifyContext } from "../src/services/bankStatements";
import { sweepInvoiceReminders, MAX_REMINDERS } from "../src/services/invoiceReminders";
import { adoptSupersededInvoice } from "../src/services/issuedEstimateService";
import { sendInvoiceEmail } from "../src/services/issuedEstimateSend";
import { sendReceiptEmail } from "../src/services/paymentReceipts";
import { hashPin } from "../src/middleware/pinAuth";
import { saveCrmLogin, setPowers } from "../src/services/crmLogin";
import { saveAdminLogin } from "../src/services/adminLogin";
import { CRM_POWERS } from "../shared/crmPowers";
import { NON_MONEY_METHODS } from "../src/services/nonMoneyPayments";
import { cleanupCrmLoginFixtures, makePerson } from "./helpers/crmLoginFixture";

delete process.env.STRIPE_SECRET_KEY;
vi.mock("stripe", () => ({ default: class MockStripe { constructor() { throw new Error("Stripe must not be constructed in tests"); } } }));
const smsMock = vi.hoisted(() => ({ sendSms: vi.fn().mockResolvedValue({ sid: "SM_mock" }) }));
vi.mock("../src/services/twilio", () => ({
  sendSms: smsMock.sendSms,
  KYLE_PHONE: "+19706661626",
  isFromKyle: vi.fn().mockReturnValue(false),
}));
vi.mock("googleapis", () => {
  class MockOAuth2 {
    setCredentials() {}
  }
  return {
    google: {
      auth: { OAuth2: MockOAuth2 },
      calendar: () => ({
        freebusy: { query: vi.fn().mockResolvedValue({ data: { calendars: { primary: { busy: [] } } } }) },
        events: { list: vi.fn().mockResolvedValue({ data: { items: [] } }) },
      }),
    },
  };
});
const emailMock = vi.hoisted(() => ({ sendBrandedEmail: vi.fn().mockResolvedValue(true) }));
vi.mock("../src/services/confirmationEmail", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../src/services/confirmationEmail")>();
  return { ...mod, sendBrandedEmail: emailMock.sendBrandedEmail, sendKyleNotificationEmail: vi.fn().mockResolvedValue(undefined) };
});

import { app } from "../src/app";
import { healthRecordTechRouter } from "../src/routes/health-record";
import { sendPaymentReceiptEmail } from "../src/services/paymentReceipts";

const MARK = "WOF";
/** A year no other test records money in — the P&L assertions sum the whole year. */
const LEDGER_YEAR = 2018;
const PIN = "2468";
const PASS = "correct horse battery";
const AI_PASS = "another long password!";

let customerId: string;
let propertyId: string;
let draftId: string;
let technicianId: string;
let techToken: string;

const cleanup = async () => {
  const estIds = (await prisma.issuedEstimate.findMany({ where: { number: { startsWith: `0000-${MARK}` } }, select: { id: true } })).map((e) => e.id);
  await prisma.payment.deleteMany({ where: { OR: [{ estimateId: { in: estIds } }, { note: { startsWith: `${MARK} ` } }] } });
  await prisma.financingFee.deleteMany({ where: { estimateId: { in: estIds } } });
  await prisma.issuedEstimateEvent.deleteMany({ where: { estimateId: { in: estIds } } });
  await prisma.emailDelivery.deleteMany({ where: { issuedEstimateId: { in: estIds } } });
  await prisma.issuedEstimate.deleteMany({ where: { id: { in: estIds } } });
  await prisma.priceBookDraftEstimate.deleteMany({ where: { title: `${MARK} draft` } });
  await prisma.priceBookSupplier.deleteMany({ where: { id: `${MARK}-SUP` } });
  await prisma.visit.deleteMany({ where: { purpose: { startsWith: `${MARK} visit` } } });
  await prisma.property.deleteMany({ where: { name: `${MARK} property` } });
  await prisma.customer.deleteMany({ where: { name: { startsWith: `${MARK} Customer` } } });
  await prisma.technician.deleteMany({ where: { name: `${MARK} Tech` } });
  await prisma.systemEvent.deleteMany({ where: { message: { contains: `0000-${MARK}` } } });
};

/** A $425 signed invoice (trip $75 + $350 option A) — deposit ⅓ = $141.67. */
async function issue(suffix: string, over: { visitId?: string | null; signedAt?: Date; supersedesId?: string | null } = {}) {
  // A revision shares its root's number and is revision 2 (unique on number + revision).
  return prisma.issuedEstimate.create({
    data: {
      number: `0000-${MARK}${suffix}`,
      revision: over.supersedesId ? 2 : 1,
      // 64 HEX characters - the shape /e/:token insists on (getEstimateByToken).
      token: `0f0f${Buffer.from(suffix).toString("hex")}${Date.now().toString(16)}${over.supersedesId ? "b" : "a"}`.padEnd(64, "0"),
      status: "signed",
      draftId,
      customerId,
      serviceAddressId: propertyId,
      customerName: `${MARK} Customer`,
      customerEmail: "wof-customer@example.com",
      serviceAddress: "9 Write-off Lane, Hermitage, TN",
      title: "Ceiling fan install",
      scopeText: "Ceiling fan install and balance.",
      workSubtotal: 350,
      tripCharge: 75,
      total: 425,
      sentAt: new Date(),
      sentTo: "wof-customer@example.com",
      visitId: over.visitId ?? null,
      jobVisitId: over.visitId ?? null,
      supersedesId: over.supersedesId ?? null,
      signedAt: over.signedAt ?? new Date(),
      signerName: `${MARK} Customer`,
      signedChannel: "email",
      selectedOptions: ["A"],
      comboCapJson: JSON.stringify({ applied: false, reduction: 0, ceiling: 0, bandLabel: "n/a" }),
      options: { create: [{ option: "A", label: "Fan install", subtotal: 350, lineCount: 2 }] },
    },
  });
}

const summaryOf = (id: string) => paymentSummary(prisma, id, "https://unused.invalid");
/** Set while the PIN gate is armed (the "who may" block): every helper below then signs in as Kyle unless told another token. */
let defaultToken: string | undefined;
const authed = <T extends request.Test>(req: T, token?: string): T => {
  const t = token ?? defaultToken;
  return t ? (req.set("Authorization", `Bearer ${t}`) as T) : req;
};
const record = (body: Record<string, unknown>) => authed(request(app).post("/financials/payments")).send(body);
const writeOff = (body: Record<string, unknown>, token?: string) => authed(request(app).post("/financials/payments/write-off"), token).send(body);
const voidIt = (id: string, reason?: string, token?: string) =>
  authed(request(app).post(`/financials/payments/${id}/void`), token).send(reason === undefined ? {} : { reason });
const settle = () => new Promise((r) => setTimeout(r, 250)); // fire-and-forget writes land

/** The invoice-2026-1125 shape, scaled to this test's $425: a check for $420.13 leaves $4.87 open. */
async function owingFourEightySeven(suffix: string, over: { visitId?: string | null; signedAt?: Date } = {}) {
  const est = await issue(suffix, over);
  const check = await record({ amount: 420.13, method: "check", kind: "final", checkNumber: "5510", estimateId: est.id, customerId, paidAt: `${LEDGER_YEAR}-10-31T12:00:00.000Z` });
  expect(check.status).toBe(201);
  expect((await summaryOf(est.id))!.balance).toBe(4.87);
  return est;
}

beforeAll(async () => {
  await cleanup();
  const customer = await prisma.customer.create({ data: { name: `${MARK} Customer`, email: "wof-customer@example.com" } });
  customerId = customer.id;
  const property = await prisma.property.create({
    data: { customerId, name: `${MARK} property`, addressLine1: "9 Write-off Lane", city: "Hermitage", state: "TN", postalCode: "37076" },
  });
  propertyId = property.id;
  await prisma.priceBookSupplier.create({ data: { id: `${MARK}-SUP`, name: `${MARK} Supply`, quotable: "YES" } });
  const draft = await prisma.priceBookDraftEstimate.create({ data: { title: `${MARK} draft`, supplierId: `${MARK}-SUP` } });
  draftId = draft.id;
  const tech = await prisma.technician.create({ data: { name: `${MARK} Tech`, accessToken: `wof-tech-${customer.id}`, role: "admin" } });
  technicianId = tech.id;
  techToken = tech.accessToken;
});

afterAll(async () => {
  await cleanup();
  await cleanupCrmLoginFixtures();
});

beforeEach(() => {
  emailMock.sendBrandedEmail.mockClear();
  smsMock.sendSms.mockClear();
});

// ─── 1 + 2. The write-off: balance down, nothing sent, not money ─────────────

describe("writing off a balance", () => {
  it("closes the invoice as 'closed by write-off', writes the audit trail and sends the customer NOTHING", async () => {
    const est = await owingFourEightySeven("1");
    await settle();
    emailMock.sendBrandedEmail.mockClear();
    smsMock.sendSms.mockClear();
    const eventsBefore = await prisma.hubEvent.count();

    const res = await writeOff({ estimateId: est.id, amount: 4.87, reason: "small_balance", note: `${MARK} Customer paid the quoted amount by check; $4.87 never collected.` });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      amount: 4.87, method: "write_off", kind: "other", payer: "customer", status: "paid",
      estimateId: est.id, writeOffReason: "Small balance", writeOffBy: "Kyle",
    });
    expect(res.body.paidAt).toBeTruthy();
    await settle();

    // The balance fell to $0 — and it reads as closed by write-off, never as money paid.
    const s = (await summaryOf(est.id))!;
    // totalPaid is the SETTLEMENT figure (it includes the write-off, as a legacy discount row always did); writtenOff says how much of it was not money.
    expect(s).toMatchObject({ balance: 0, paidInFull: true, writtenOff: 4.87, closedByWriteOff: true, totalPaid: 425 });
    expect(s.totalPaid - s.writtenOff).toBe(420.13);
    expect(s.payments.find((p) => p.id === res.body.id)).toMatchObject({ method: "write_off", writeOffReason: "Small balance", writeOffBy: "Kyle" });

    // NOTHING reached the customer: no email, no text, no hub "payment.received".
    expect(emailMock.sendBrandedEmail).not.toHaveBeenCalled();
    expect(smsMock.sendSms).not.toHaveBeenCalled();
    expect(await prisma.emailDelivery.count({ where: { issuedEstimateId: est.id } })).toBe(0);
    expect(await prisma.hubEvent.count({ where: { payloadJson: { contains: res.body.id } } })).toBe(0);
    expect(await prisma.hubEvent.count()).toBe(eventsBefore);

    // The reminder sweep is quieted on the ROOT invoice.
    expect((await prisma.issuedEstimate.findUniqueOrThrow({ where: { id: est.id } })).paymentRemindersSent).toBe(MAX_REMINDERS);

    // Who, when, amount and reason are on the invoice's trail and in the system log.
    const trail = await prisma.issuedEstimateEvent.findMany({ where: { estimateId: est.id, type: "balance_written_off" } });
    expect(trail).toHaveLength(1);
    expect(trail[0].actor).toBe("Kyle");
    expect(trail[0].detail).toMatch(/\$4\.87.*Small balance/);
    expect(await prisma.systemEvent.count({ where: { message: { contains: `Balance written off — $4.87 on 0000-${MARK}1` } } })).toBe(1);

    // GET /invoices: closed, the written-off total, collected untouched.
    const inv = (await request(app).get("/invoices")).body.find((i: { id: string }) => i.id === est.id);
    expect(inv).toMatchObject({ balance: 0, paymentStatus: "paid", writtenOff: 4.87, closedByWriteOff: true, totalPaid: 425, collected: 420.13 });
  });

  it("the write-off is never a deposit: it does not open the scheduling gate", async () => {
    const visit = await prisma.visit.create({
      data: { customerId, propertyId, mode: "service_diagnostic", purpose: `${MARK} visit gate`, status: "scheduled" },
    });
    const est = await issue("2", { visitId: visit.id });
    expect((await summaryOf(est.id))).toMatchObject({ depositSatisfied: false, balance: 425 });
    const res = await writeOff({ estimateId: est.id, amount: 200, reason: "courtesy" });
    expect(res.status).toBe(201);
    const s = (await summaryOf(est.id))!;
    expect(s).toMatchObject({ balance: 225, depositPaid: 0, depositSatisfied: false, paidInFull: false, closedByWriteOff: false, writtenOff: 200 });
    expect(s.totalPaid - s.writtenOff).toBe(0);
    // ...and the GET /jobs gate reads it the same way: with no deposit money in, the job stays off the Jobs tab.
    const jobs = await request(app).get("/jobs");
    expect(jobs.body.find((j: { visitId: string }) => j.visitId === visit.id)).toBeUndefined();
    // Control: a real $141.67 deposit opens it, so the absence above is the gate and not a broken fixture.
    expect((await record({ amount: 141.67, method: "cash", kind: "deposit", estimateId: est.id, customerId })).status).toBe(201);
    const open = await request(app).get("/jobs");
    expect(open.body.find((j: { visitId: string }) => j.visitId === visit.id)).toBeTruthy();
  });

  it("is the homeowner's, never the warranty company's: payer 'customer', and the one shared list names both non-money methods", async () => {
    const est = await issue("3");
    const res = await writeOff({ estimateId: est.id, amount: 25, reason: "uncollectible" });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ estimateId: est.id, payer: "customer", kind: "other" });
    expect(NON_MONEY_METHODS).toEqual(expect.arrayContaining(["discount", "write_off"]));
  });
});

// ─── 3. The amount and the reason ────────────────────────────────────────────

describe("the amount and the reason are checked", () => {
  it("never more than the balance, to the cent; more than $0; a partial write-off leaves the rest owing", async () => {
    const est = await owingFourEightySeven("4");
    for (const amount of [4.88, 5, 1000]) {
      const over = await writeOff({ estimateId: est.id, amount, reason: "small_balance" });
      expect(over.status, String(amount)).toBe(409);
      expect(over.body.error).toMatch(/more than the \$4\.87 still owing/);
    }
    for (const amount of [0, -1]) {
      expect((await writeOff({ estimateId: est.id, amount, reason: "small_balance" })).status, String(amount)).toBe(400);
    }
    expect((await summaryOf(est.id))!.balance).toBe(4.87); // nothing was written

    expect((await writeOff({ estimateId: est.id, amount: 1.5, reason: "courtesy" })).status).toBe(201);
    const partial = (await summaryOf(est.id))!;
    expect(partial).toMatchObject({ balance: 3.37, paidInFull: false, closedByWriteOff: false, writtenOff: 1.5 });
    // The rest, to the cent — and now there is nothing left to write off.
    expect((await writeOff({ estimateId: est.id, amount: 3.37, reason: "small_balance" })).status).toBe(201);
    expect((await summaryOf(est.id))).toMatchObject({ balance: 0, closedByWriteOff: true, writtenOff: 4.87 });
    const none = await writeOff({ estimateId: est.id, amount: 0.01, reason: "small_balance" });
    expect(none.status).toBe(409);
    expect(none.body.error).toMatch(/no balance owing/);
  });

  it("a reason from the list is required, and 'Other' needs text", async () => {
    const est = await owingFourEightySeven("5");
    expect((await writeOff({ estimateId: est.id, amount: 1 })).status).toBe(400);
    expect((await writeOff({ estimateId: est.id, amount: 1, reason: "because" })).status).toBe(400);
    const noText = await writeOff({ estimateId: est.id, amount: 1, reason: "other", otherText: "   " });
    expect(noText.status).toBe(400);
    expect(noText.body.error).toMatch(/Other/);
    const ok = await writeOff({ estimateId: est.id, amount: 1, reason: "other", otherText: "Estate closed" });
    expect(ok.status).toBe(201);
    expect(ok.body.writeOffReason).toBe("Other — Estate closed");
    expect((await prisma.payment.count({ where: { estimateId: est.id, method: "write_off" } }))).toBe(1);
  });

  it("an unsigned, void or unknown invoice has nothing to write off", async () => {
    expect((await writeOff({ estimateId: "no-such-invoice", amount: 1, reason: "courtesy" })).status).toBe(404);
    const est = await issue("6");
    await prisma.issuedEstimate.update({ where: { id: est.id }, data: { status: "void", voidedAt: new Date() } });
    expect((await writeOff({ estimateId: est.id, amount: 1, reason: "courtesy" })).status).toBe(409);
  });

  it("is refused while a financing fee is applied and not yet paid", async () => {
    const est = await issue("7");
    await prisma.financingFee.create({
      data: {
        estimateId: est.id, planNumber: "964", planDescription: "10.99% APR until paid in full",
        discountRatePct: 7.25, feeBaseCents: 42500, feeCents: 1000, appliedBy: "test",
        option: "no_deposit", approvalNumber: "APR-1", verifiedBy: "test", verifiedAt: new Date(),
      },
    });
    const res = await writeOff({ estimateId: est.id, amount: 10, reason: "courtesy" });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/financing/i);
    expect(await prisma.payment.count({ where: { estimateId: est.id } })).toBe(0);
  });
});

// ─── 1 (cont). Not money, anywhere - and it is in the ledger ─────────────────

describe("a write-off is not money, and it is in the ledger", () => {
  it("collected, lifetime collected, the P&L, bank matching, the receipt and the refund list leave it out; the ledger and CSV carry it as 'Write-off'", async () => {
    const est = await owingFourEightySeven("8");
    const res = await writeOff({ estimateId: est.id, amount: 4.87, reason: "small_balance", note: `${MARK} never collected` });
    expect(res.status).toBe(201);
    // Date it in the test year so the year ledger sees it (the route stamps "now").
    await prisma.payment.update({ where: { id: res.body.id }, data: { paidAt: new Date(`${LEDGER_YEAR}-11-20T12:00:00.000Z`) } });

    // MONEY on this account, summed straight off the rows: every row but the write-offs (earlier tests leave checks on it too).
    const money = async (inYear?: number) => Math.round(((await prisma.payment.aggregate({
      where: {
        customerId, status: "paid", voidedAt: null, method: { not: "write_off" },
        ...(inYear ? { paidAt: { gte: new Date(`${inYear}-01-01`), lt: new Date(`${inYear + 1}-01-01`) } } : {}),
      },
      _sum: { amount: true },
    }))._sum.amount ?? 0) * 100) / 100;
    expect(await money()).toBeGreaterThanOrEqual(420.13);

    // Lifetime collected: the checks only - the write-off is not in it.
    const lifetime = (await collectedByCustomer(prisma, [customerId])).get(customerId)!;
    expect(lifetime.collected).toBe(await money());

    // The P&L: collected is the checks; the write-off has its own figures.
    const pl = (await request(app).get(`/financials/summary?year=${LEDGER_YEAR}`)).body;
    expect(pl.totals.collected).toBe(await money(LEDGER_YEAR));
    expect(pl.writtenOff).toMatchObject({ thisYear: 4.87 });
    expect(pl.months[10].writtenOff).toBe(4.87);
    expect(pl.months[10].collected).toBe(0);

    // The tax-year CSV: a "Write-off" row with who, amount and reason — and no income row for it.
    const csv = (await request(app).get(`/financials/export?year=${LEDGER_YEAR}`)).text.split("\n");
    const wo = csv.filter((l) => l.includes(",Write-off,"));
    expect(wo).toHaveLength(1);
    expect(wo[0]).toMatch(/^2018-11-20,Write-off,/);
    expect(wo[0]).toContain("Small balance");
    expect(wo[0]).toContain("Kyle");
    expect(wo[0]).toContain("0000-WOF8");
    expect(wo[0].endsWith(",4.87")).toBe(true);
    const income = csv.filter((l) => l.includes(",income,collected,"));
    expect(income.length).toBeGreaterThan(0);
    for (const line of income) expect(line).toContain("(check");
    expect(csv.some((l) => l.includes(",income,") && l.includes("Write-off"))).toBe(false);

    // Bank matching: a $4.87 deposit never finds the write-off; the check is still a candidate.
    const ctx = await loadClassifyContext(prisma, [LEDGER_YEAR]);
    const line = (amount: number) => ({ accountId: "acct", postedAt: new Date(`${LEDGER_YEAR}-11-21T12:00:00.000Z`), amount, description: "DEPOSIT", bankType: null, payeeKey: "deposit" });
    expect(candidatesFor(line(4.87), ctx).payments.find((p) => p.id === res.body.id)).toBeUndefined();
    const checkRow = await prisma.payment.findFirstOrThrow({ where: { estimateId: est.id, method: "check" } });
    expect(candidatesFor({ ...line(420.13), postedAt: new Date(`${LEDGER_YEAR}-11-01T12:00:00.000Z`) }, ctx).payments.find((p) => p.id === checkRow.id)).toBeTruthy();

    // No receipt for a write-off, however it is asked for.
    emailMock.sendBrandedEmail.mockClear();
    await sendPaymentReceiptEmail(prisma, res.body.id);
    expect(emailMock.sendBrandedEmail).not.toHaveBeenCalled();

    // The ledger list still shows the row, as its own method.
    const rows = (await request(app).get(`/financials/payments?year=${new Date().getFullYear()}`)).body; // listed by the year it was RECORDED (createdAt)
    expect(rows.find((p: { id: string }) => p.id === res.body.id)).toMatchObject({ method: "write_off", writeOffReason: "Small balance", writeOffBy: "Kyle" });
  });

  it("voiding the estimate does not list a write-off among the payments Kyle must refund by hand", async () => {
    const est = await owingFourEightySeven("9");
    expect((await writeOff({ estimateId: est.id, amount: 4.87, reason: "small_balance" })).status).toBe(201);
    const res = await request(app).post(`/issued-estimates/${est.id}/void`).send({ reason: "Cancelled" });
    expect(res.status).toBe(200);
    expect(res.body.payments.map((p: { method: string }) => p.method)).toEqual(["check"]);
    expect(res.body.paymentsTotal).toBe(420.13);
  });
});

// ─── 4. Who may ──────────────────────────────────────────────────────────────

describe("only a login holding write_off_balances may write a balance off or reverse one", () => {
  const REASON = CRM_POWERS.write_off_balances.reason;

  const login = async (username: string, password = PASS) => {
    const res = await request(app).post("/auth/login").send({ username, password });
    expect(res.status).toBe(200);
    return res.body.token as string;
  };
  const pinToken = async () => (await request(app).post("/auth/pin").send({ pin: PIN })).body.token as string;

  beforeAll(async () => {
    process.env.PIN_HASH = await hashPin(PIN);
    defaultToken = await pinToken(); // setup calls (recording the check) are Kyle's; the tests below pass other tokens on purpose
  });
  afterAll(() => {
    delete process.env.PIN_HASH;
    defaultToken = undefined;
  });

  it("the PIN session (Kyle) may; an owner-ROLE login without the grant gets 403; the grant opens it; the AI admin never passes", async () => {
    const est = await owingFourEightySeven("10");
    const person = await makePerson(`${MARK} Michael`);
    const michaelRow = await saveCrmLogin(person.id, { username: "wofmichael", role: "owner", password: PASS });
    const michael = await login("wofmichael");

    const denied = await writeOff({ estimateId: est.id, amount: 1, reason: "courtesy" }, michael);
    expect(denied.status).toBe(403);
    expect(denied.body).toEqual({ error: REASON });
    expect(await prisma.payment.count({ where: { estimateId: est.id, method: "write_off" } })).toBe(0);

    await saveAdminLogin("grok-admin", AI_PASS);
    const aiToken = (await request(app).post("/auth/login").send({ username: "grok-admin", password: AI_PASS })).body.token as string;
    expect((await writeOff({ estimateId: est.id, amount: 1, reason: "courtesy" }, aiToken)).status).toBe(403);

    await setPowers(michaelRow.id, ["write_off_balances"]);
    const granted = await writeOff({ estimateId: est.id, amount: 1, reason: "courtesy" }, michael);
    expect(granted.status).toBe(201);
    expect(granted.body.writeOffBy).toBe(`${MARK} Michael`);

    const pin = await writeOff({ estimateId: est.id, amount: 1, reason: "courtesy" }, await pinToken());
    expect(pin.status).toBe(201);
    expect(pin.body.writeOffBy).toBe("Kyle");
    await cleanupCrmLoginFixtures();
  });

  it("reversing a write-off needs the same power; reversing an ordinary payment does not", async () => {
    const est = await owingFourEightySeven("11");
    const person = await makePerson(`${MARK} Pat`);
    const patRow = await saveCrmLogin(person.id, { username: "wofpat", role: "admin", password: PASS });
    const pat = await login("wofpat");
    const pin = await pinToken();

    const wo = await writeOff({ estimateId: est.id, amount: 4.87, reason: "small_balance" }, pin);
    expect(wo.status).toBe(201);
    const refused = await voidIt(wo.body.id, "Reversing it", pat);
    expect(refused.status).toBe(403);
    expect(refused.body).toEqual({ error: REASON });
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: wo.body.id } })).voidedAt).toBeNull();

    // An ordinary payment keeps its current behaviour for a login without the power.
    const cash = await record({ amount: 5, method: "cash", estimateId: est.id, customerId });
    expect(cash.status).toBe(201);
    expect((await voidIt(cash.body.id, "Keyed twice", pat)).status).toBe(200);

    await setPowers(patRow.id, ["write_off_balances"]);
    expect((await voidIt(wo.body.id, "Customer is paying after all", pat)).status).toBe(200);
    await cleanupCrmLoginFixtures();
  });

  it("the technician router has no write-off route, and a technician's token gets nothing", async () => {
    const router = healthRecordTechRouter as unknown as { stack: Array<{ route?: { path: string | string[] } }> };
    const paths = router.stack.filter((l) => l.route).flatMap((l) => (Array.isArray(l.route!.path) ? l.route!.path : [l.route!.path]));
    expect(paths.length).toBeGreaterThan(20);
    expect(paths.filter((p) => /write-?off/i.test(p))).toEqual([]);

    const est = await owingFourEightySeven("12");
    for (const path of ["/health-record/payments/write-off", "/health-record/financials/payments/write-off"]) {
      const res = await request(app).post(path).set("Authorization", `Bearer ${techToken}`).send({ estimateId: est.id, amount: 1, reason: "courtesy" });
      expect(res.status, path).toBe(404);
    }
    // The CRM route does not answer to a technician's bearer token either.
    const crm = await writeOff({ estimateId: est.id, amount: 1, reason: "courtesy" }, techToken);
    expect(crm.status).toBe(401);
    expect(await prisma.payment.count({ where: { estimateId: est.id, method: "write_off" } })).toBe(0);
    expect(technicianId).toBeTruthy();
  });
});

// ─── 5 + 6. Reminders stay quiet; a reversal is the existing void ────────────

describe("reminders, and reversing a write-off", () => {
  const runSweep = async () => {
    process.env.AUTOMATED_CUSTOMER_SENDS_INVOICE_REMINDERS = "on";
    try {
      emailMock.sendBrandedEmail.mockClear();
      await sweepInvoiceReminders(prisma);
    } finally {
      delete process.env.AUTOMATED_CUSTOMER_SENDS_INVOICE_REMINDERS;
    }
    return emailMock.sendBrandedEmail.mock.calls.filter((c) => (c[0] as { issuedEstimateId?: string }).issuedEstimateId).map((c) => (c[0] as { issuedEstimateId: string }).issuedEstimateId);
  };

  it("the sweep reminds an open balance, skips it after the write-off, and still skips it after the reversal; the reversal restores the balance and sends nothing", async () => {
    const visit = await prisma.visit.create({
      data: {
        customerId, propertyId, mode: "service_diagnostic", purpose: `${MARK} visit sweep`, status: "completed",
        completedAt: new Date(Date.now() - 40 * 24 * 3600 * 1000),
      },
    });
    const signedAt = new Date(Date.now() - 45 * 24 * 3600 * 1000);
    const est = await owingFourEightySeven("13", { visitId: visit.id, signedAt });

    // The control: the same open balance, NOT yet written off, IS reminded - so the skips below mean something.
    expect(await runSweep()).toContain(est.id);
    await prisma.issuedEstimate.update({ where: { id: est.id }, data: { paymentRemindersSent: 0, lastPaymentReminderAt: null } });

    const wo = await writeOff({ estimateId: est.id, amount: 4.87, reason: "small_balance" });
    expect(wo.status).toBe(201);
    // The write-off ages out of the quiet window too, so the skip below is the count, not the clock.
    await prisma.payment.update({ where: { id: wo.body.id }, data: { paidAt: new Date(Date.now() - 30 * 24 * 3600 * 1000) } });
    expect(await runSweep()).not.toContain(est.id);
    expect((await prisma.issuedEstimate.findUniqueOrThrow({ where: { id: est.id } })).paymentRemindersSent).toBe(MAX_REMINDERS);

    // Reverse it - the existing void, a reason required, nothing sent. First put the count BACK below the maximum, so the
    // assertion after the reversal proves the REVERSAL quiets the reminders (not the write-off's earlier stamp still sitting there).
    await prisma.issuedEstimate.update({ where: { id: est.id }, data: { paymentRemindersSent: 0, lastPaymentReminderAt: null } });
    emailMock.sendBrandedEmail.mockClear();
    smsMock.sendSms.mockClear();
    expect((await voidIt(wo.body.id)).status).toBe(400);
    const rev = await voidIt(wo.body.id, "Customer says he will pay it");
    expect(rev.status).toBe(200);
    expect(rev.body).toMatchObject({ ok: true, id: wo.body.id, voidReason: "Customer says he will pay it" });
    await settle();
    expect(emailMock.sendBrandedEmail).not.toHaveBeenCalled();
    expect(smsMock.sendSms).not.toHaveBeenCalled();
    expect(await prisma.emailDelivery.count({ where: { issuedEstimateId: est.id } })).toBe(0);

    const back = (await summaryOf(est.id))!;
    expect(back).toMatchObject({ balance: 4.87, paidInFull: false, closedByWriteOff: false, writtenOff: 0 });
    expect(back.payments.find((p) => p.id === wo.body.id)!.voidedAt).toBeTruthy(); // the row stays, marked

    // Reminders do not restart on their own: the REVERSAL set the count back to the maximum.
    expect((await prisma.issuedEstimate.findUniqueOrThrow({ where: { id: est.id } })).paymentRemindersSent).toBe(MAX_REMINDERS);
    expect(await runSweep()).not.toContain(est.id);
  });

  it("a reversed write-off is out of the ledger and the written-off totals", async () => {
    const est = await owingFourEightySeven("14");
    const wo = await writeOff({ estimateId: est.id, amount: 4.87, reason: "small_balance" });
    await prisma.payment.update({ where: { id: wo.body.id }, data: { paidAt: new Date(`${LEDGER_YEAR}-12-01T12:00:00.000Z`) } });
    expect((await request(app).get(`/financials/summary?year=${LEDGER_YEAR}`)).body.writtenOff.thisYear).toBeGreaterThanOrEqual(4.87);
    expect((await voidIt(wo.body.id, "Reversed")).status).toBe(200);
    const csv = (await request(app).get(`/financials/export?year=${LEDGER_YEAR}`)).text;
    expect(csv).not.toContain("0000-WOF14,Write-off");
    expect(csv.split("\n").filter((l) => l.includes(",Write-off,") && l.includes("0000-WOF14"))).toEqual([]);
  });

  it("voiding an ordinary payment (the data fix: Kyle's fake $4.87 'cash' row) sends the customer nothing and leaves the reminder count alone", async () => {
    const est = await owingFourEightySeven("16");
    const fake = await record({ amount: 4.87, method: "cash", kind: "other", estimateId: est.id, customerId, paidAt: `${LEDGER_YEAR}-11-20T12:00:00.000Z` });
    expect(fake.status).toBe(201);
    await settle(); // the hand payment's own receipt email is fire-and-forget; let it land before counting
    emailMock.sendBrandedEmail.mockClear();
    smsMock.sendSms.mockClear();
    const eventsBefore = await prisma.hubEvent.count();
    const res = await voidIt(fake.body.id, "Recorded as cash only to stop reminders; it is a write-off");
    expect(res.status).toBe(200);
    await settle();
    expect(emailMock.sendBrandedEmail).not.toHaveBeenCalled();
    expect(smsMock.sendSms).not.toHaveBeenCalled();
    expect(await prisma.hubEvent.count()).toBe(eventsBefore);
    expect(await prisma.emailDelivery.count({ where: { issuedEstimateId: est.id } })).toBe(0);
    expect((await prisma.issuedEstimate.findUniqueOrThrow({ where: { id: est.id } })).paymentRemindersSent).toBe(0); // the void alone does not touch reminders
    // ...and step 2 of the data fix: the real write-off for the same $4.87.
    const wo = await writeOff({ estimateId: est.id, amount: 4.87, reason: "small_balance", note: "Customer paid the quoted amount by check; $4.87 never collected." });
    expect(wo.status).toBe(201);
    expect((await summaryOf(est.id))).toMatchObject({ balance: 0, closedByWriteOff: true });
    expect((await prisma.issuedEstimate.findUniqueOrThrow({ where: { id: est.id } })).paymentRemindersSent).toBe(MAX_REMINDERS);
  });

  it("a Stripe row is still refused by the void; the reversal did not weaken that", async () => {
    const est = await issue("15");
    const card = await prisma.payment.create({
      data: { amount: 141.67, method: "stripe", kind: "deposit", status: "paid", stripeSessionId: `cs_test_${MARK}_${Date.now()}`, estimateId: est.id, customerId, paidAt: new Date() },
    });
    const res = await voidIt(card.id, "changed their mind");
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/refunded in Stripe/);
  });
});

// ─── F1. Customer-facing documents: a write-off is not a payment ─────────────
//
// Rules (services/writeOffDisplay.ts): (a) "Paid to date" and any payments list count MONEY only; (b) one neutral
// "Adjustment -$X.XX" line keeps total - paid = balance adding up; (c) never "PAID IN FULL" over a write-off.

describe("customer-facing documents never treat a write-off as a payment", () => {
  /** Every email sent about this invoice since the last mockClear. */
  const mailsFor = (estimateId: string) =>
    emailMock.sendBrandedEmail.mock.calls.map((c) => c[0] as { subject: string; headline: string; bodyHtml: string; issuedEstimateId?: string }).filter((m) => m.issuedEstimateId === estimateId);
  const plain = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&minus;/g, "-").replace(/\s+/g, " ");

  it("the invoice email: closed by a write-off reads Paid to date (money), Adjustment, a $0.00 balance, and no 'paid in full'", async () => {
    const est = await owingFourEightySeven("20");
    expect((await writeOff({ estimateId: est.id, amount: 4.87, reason: "small_balance" })).status).toBe(201);
    await settle();
    emailMock.sendBrandedEmail.mockClear();

    expect((await sendInvoiceEmail(prisma, est.id, { sentBy: "test" })).ok).toBe(true);
    const mail = mailsFor(est.id)[0];
    expect(mail).toBeTruthy(); // control: the email was really read
    const text = plain(mail.bodyHtml);
    expect(text).toContain("Invoice total $425.00");
    expect(text).toContain("Paid to date $420.13"); // money only - not 425.00
    expect(text).toContain("Adjustment -$4.87");
    expect(text).toMatch(/Balance \$0\.00/);
    expect(text).toContain("There is no balance due on this invoice");
    expect(mail.bodyHtml).not.toContain("PAID IN FULL");
    expect(text.toLowerCase()).not.toContain("paid in full");
    expect(text.toLowerCase()).not.toContain("write");
  });

  it("the invoice email on a PARTLY written-off invoice: no Paid to date when nothing was paid, the Adjustment line, the real balance due", async () => {
    const est = await issue("21");
    expect((await writeOff({ estimateId: est.id, amount: 4.87, reason: "courtesy" })).status).toBe(201);
    await settle();
    emailMock.sendBrandedEmail.mockClear();
    expect((await sendInvoiceEmail(prisma, est.id, { sentBy: "test" })).ok).toBe(true);
    const text = plain(mailsFor(est.id)[0].bodyHtml);
    expect(text).not.toContain("Paid to date");
    expect(text).toContain("Adjustment -$4.87");
    expect(text).toContain("Balance due $420.13");
  });

  it("control: an invoice paid in full the ordinary way still says PAID IN FULL and prints no Adjustment line", async () => {
    const est = await issue("22");
    expect((await record({ amount: 425, method: "check", kind: "final", estimateId: est.id, customerId })).status).toBe(201);
    await settle();
    emailMock.sendBrandedEmail.mockClear();
    expect((await sendInvoiceEmail(prisma, est.id, { sentBy: "test" })).ok).toBe(true);
    const mail = mailsFor(est.id)[0];
    expect(mail.bodyHtml).toContain("PAID IN FULL");
    expect(plain(mail.bodyHtml)).toContain("Paid to date $425.00");
    expect(mail.bodyHtml).not.toContain("Adjustment");
  });

  it("the customer's estimate page (and the pay page) say there is no balance due - never 'Paid in full'", async () => {
    const est = await owingFourEightySeven("23");
    expect((await writeOff({ estimateId: est.id, amount: 4.87, reason: "small_balance" })).status).toBe(201);
    const page = await request(app).get(`/e/${est.token}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain("Invoice 0000-WOF23"); // control: the signed page rendered
    expect(page.text).toContain("no balance due on this invoice");
    expect(page.text).not.toContain("Paid in full");
    // (the fixture's street is "9 Write-off Lane", so the word is only ruled out where it is not that address)
    expect(page.text.toLowerCase().match(/.{60}write-off(?! lane).{60}/s)?.[0]).toBeUndefined();
    expect(page.text.toLowerCase().match(/.{60}written off.{60}/s)?.[0]).toBeUndefined();
  });
});

describe("the invoice appendix (customer page and invoice PDF) carries the Adjustment line", () => {
  /** pdfkit writes text as hex strings (tests/issuedEstimatePdf.test.ts says why); read them back. */
  const pdfFlat = (buf: Buffer) => {
    const parts: string[] = [];
    for (const m of buf.toString("latin1").matchAll(/<([0-9A-Fa-f]+)>/g)) if (m[1].length % 2 === 0) parts.push(Buffer.from(m[1], "hex").toString("latin1"));
    return parts.join("");
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const binary = (r: any, cb: (err: Error | null, body: Buffer) => void) => {
    const chunks: Buffer[] = [];
    r.on("data", (c: Buffer) => chunks.push(c));
    r.on("end", () => cb(null, Buffer.concat(chunks)));
  };

  it("a write-off, then a financing verification (the appendix prints for a fee): Paid to date is money only, Adjustment -$4.87, and the page never says 'Paid in full'", async () => {
    const est = await issue("29");
    expect((await writeOff({ estimateId: est.id, amount: 4.87, reason: "small_balance" })).status).toBe(201);
    expect((await record({ amount: 100, method: "check", kind: "final", estimateId: est.id, customerId })).status).toBe(201);
    await prisma.financingFee.create({
      data: {
        estimateId: est.id, planNumber: "964", planDescription: "10.99% APR until paid in full",
        discountRatePct: 7.25, feeBaseCents: 32013, feeCents: 1000, appliedBy: "test",
        option: "no_deposit", approvalNumber: "APR-1", verifiedBy: "test", verifiedAt: new Date(),
      },
    });

    const page = await request(app).get(`/e/${est.token}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain("Paid to date"); // control: the appendix rendered
    expect(page.text).toContain("$100.00"); // money only - not $104.87
    expect(page.text).not.toContain("$104.87");
    expect(page.text).toContain("Adjustment");
    expect(page.text).toContain("&minus;$4.87");

    const pdf = await request(app).get(`/issued-estimates/${est.id}/pdf`).buffer(true).parse(binary);
    expect(pdf.status).toBe(200);
    const text = pdfFlat(pdf.body as Buffer);
    // (the extraction loses every lowercase "s" - "Adjustment" reads "Adjutment" - so the words are checked by their s-free parts)
    expect(text).toContain("Paid to date$100.00");
    expect(text).toContain("Adju");
    expect(text).toContain("tment-$4.87");
    expect(text).not.toContain("$104.87");
  });
});

// ─── F2. A real payment on an invoice that has a write-off IS receipted ───────

describe("receipts for real payments on an invoice that has a write-off", () => {
  const mailsFor = (estimateId: string) =>
    emailMock.sendBrandedEmail.mock.calls.map((c) => c[0] as { subject: string; headline: string; bodyHtml: string; issuedEstimateId?: string; kind?: string }).filter((m) => m.issuedEstimateId === estimateId);
  const plain = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&minus;/g, "-").replace(/\s+/g, " ");

  it("a payment after a PARTIAL write-off is receipted: money paid, the Adjustment line, the balance still owing", async () => {
    const est = await issue("24");
    expect((await writeOff({ estimateId: est.id, amount: 4.87, reason: "small_balance" })).status).toBe(201);
    await settle();
    emailMock.sendBrandedEmail.mockClear();

    expect((await record({ amount: 200, method: "check", kind: "final", estimateId: est.id, customerId })).status).toBe(201);
    await settle();
    const mails = mailsFor(est.id);
    expect(mails).toHaveLength(1); // the receipt for the $200 - and only that
    expect(mails[0].subject).toBe("Receipt — $200.00 received on Invoice 0000-WOF24");
    const text = plain(mails[0].bodyHtml);
    expect(text).toContain("Paid to date $200.00"); // not 204.87
    expect(text).toContain("Adjustment -$4.87");
    expect(text).toContain("Remaining balance $220.13");
    expect(text.toLowerCase()).not.toContain("paid in full");
  });

  it("the payment that CLOSES it is receipted too - with a $0.00 balance and no 'paid in full'", async () => {
    const est = await issue("25");
    expect((await writeOff({ estimateId: est.id, amount: 4.87, reason: "small_balance" })).status).toBe(201);
    await settle();
    emailMock.sendBrandedEmail.mockClear();
    expect((await record({ amount: 420.13, method: "check", kind: "final", estimateId: est.id, customerId })).status).toBe(201);
    await settle();
    const mails = mailsFor(est.id);
    expect(mails).toHaveLength(1);
    expect(mails[0].subject).toBe("Receipt — $420.13 received on Invoice 0000-WOF25");
    expect(mails[0].headline).toBe("Payment received");
    const text = plain(mails[0].bodyHtml);
    expect(text).toContain("Paid to date $420.13");
    expect(text).toContain("Adjustment -$4.87");
    expect(text).toMatch(/Balance \$0\.00/);
    expect(mails[0].bodyHtml).not.toContain("PAID IN FULL");
    expect(text.toLowerCase()).not.toContain("paid in full");
  });

  it("the write-off ROW itself still gets no receipt", async () => {
    const est = await owingFourEightySeven("26");
    await settle();
    const wo = await writeOff({ estimateId: est.id, amount: 4.87, reason: "small_balance" });
    emailMock.sendBrandedEmail.mockClear();
    await sendPaymentReceiptEmail(prisma, wo.body.id);
    expect(mailsFor(est.id)).toHaveLength(0);
  });

  it("the manual receipt: refused while a balance remains; once the balance is $0.00 it goes, saying what was PAID plus the Adjustment, never 'paid in full'", async () => {
    const est = await owingFourEightySeven("27");
    expect((await writeOff({ estimateId: est.id, amount: 1.87, reason: "courtesy" })).status).toBe(201);
    const refused = await sendReceiptEmail(prisma, est.id, { sentBy: "test" });
    expect(refused.ok).toBe(false);
    expect((refused as { reason: string }).reason).toMatch(/paid in full/);

    expect((await writeOff({ estimateId: est.id, amount: 3, reason: "small_balance" })).status).toBe(201);
    await settle();
    emailMock.sendBrandedEmail.mockClear();
    const sent = await sendReceiptEmail(prisma, est.id, { sentBy: "test" });
    expect(sent.ok).toBe(true);
    const mail = mailsFor(est.id)[0];
    expect(mail.subject).toBe("Receipt for Invoice 0000-WOF27");
    expect(mail.headline).toBe("Receipt — thank you");
    const text = plain(mail.bodyHtml);
    expect(text).toContain("Paid to date $420.13");
    expect(text).toContain("Adjustment -$4.87");
    expect(text).toMatch(/Balance \$0\.00/);
    expect(mail.bodyHtml).not.toContain("PAID IN FULL");
    expect(text.toLowerCase()).not.toContain("paid in full");
  });

  it("control: the manual receipt on an ordinarily paid invoice is still the paid-in-full receipt", async () => {
    const est = await issue("28");
    expect((await record({ amount: 425, method: "check", kind: "final", estimateId: est.id, customerId })).status).toBe(201);
    await settle();
    emailMock.sendBrandedEmail.mockClear();
    expect((await sendReceiptEmail(prisma, est.id, { sentBy: "test" })).ok).toBe(true);
    const mail = mailsFor(est.id)[0];
    expect(mail.subject).toBe("Paid in full — receipt for Invoice 0000-WOF28");
    expect(mail.bodyHtml).toContain("PAID IN FULL");
    expect(mail.bodyHtml).not.toContain("Adjustment");
  });
});

// ─── F3. The status: a write-off is not a deposit and not a part-payment ─────

describe("the invoice's payment status counts MONEY for deposit_paid and partial", () => {
  const statusOf = async (id: string) => ((await request(app).get("/invoices")).body.find((i: { id: string }) => i.id === id) as { paymentStatus: string });

  it("a write-off alone is 'unpaid', not 'partial'", async () => {
    const est = await issue("30");
    expect((await writeOff({ estimateId: est.id, amount: 4.87, reason: "courtesy" })).status).toBe(201);
    expect((await statusOf(est.id)).paymentStatus).toBe("unpaid");
  });

  it("a write-off bigger than the deposit is still 'unpaid' - it is not a deposit", async () => {
    const est = await issue("31");
    expect((await writeOff({ estimateId: est.id, amount: 200, reason: "customer_dispute" })).status).toBe(201); // > the $141.67 deposit
    expect((await statusOf(est.id)).paymentStatus).toBe("unpaid");
  });

  it("real money still moves it: some money is 'partial', a deposit's worth is 'deposit_paid', everything closed is 'paid'", async () => {
    const est = await issue("32");
    expect((await writeOff({ estimateId: est.id, amount: 100, reason: "courtesy" })).status).toBe(201);
    expect((await record({ amount: 50, method: "cash", kind: "other", estimateId: est.id, customerId })).status).toBe(201);
    expect((await statusOf(est.id)).paymentStatus).toBe("partial"); // $50 of money (the $100 write-off does not count toward the $141.67)
    expect((await record({ amount: 91.67, method: "cash", kind: "other", estimateId: est.id, customerId })).status).toBe(201);
    expect((await statusOf(est.id)).paymentStatus).toBe("deposit_paid"); // $141.67 of real money
    expect((await record({ amount: 183.33, method: "cash", kind: "final", estimateId: est.id, customerId })).status).toBe(201);
    const closed = await statusOf(est.id);
    expect(closed.paymentStatus).toBe("paid"); // 100 written off + 325 paid = the whole $425
  });
});

// ─── F4. A revision keeps the quiet state, even after a reversal ──────────────

describe("a signed revision of an invoice that ever had a write-off keeps its reminders quiet", () => {
  const adopt = (revId: string) => prisma.$transaction((tx) => adoptSupersededInvoice(tx, revId, "customer"));

  it("a REVERSED write-off carries the quiet state onto the revision (the reversal deliberately left reminders off)", async () => {
    const root = await owingFourEightySeven("40");
    const wo = await writeOff({ estimateId: root.id, amount: 4.87, reason: "small_balance" });
    expect((await voidIt(wo.body.id, "Customer will pay it")).status).toBe(200);
    expect((await prisma.issuedEstimate.findUniqueOrThrow({ where: { id: root.id } })).paymentRemindersSent).toBe(MAX_REMINDERS);

    const rev = await issue("40", { supersedesId: root.id });
    expect((await prisma.issuedEstimate.findUniqueOrThrow({ where: { id: rev.id } })).paymentRemindersSent).toBe(0); // control: a fresh row starts at zero
    const adopted = await adopt(rev.id);
    expect(adopted?.replaced.map((r) => r.id)).toEqual([root.id]);
    expect((await prisma.payment.count({ where: { estimateId: rev.id, method: "write_off" } }))).toBe(1); // the reversed row moved with the invoice
    expect((await prisma.issuedEstimate.findUniqueOrThrow({ where: { id: rev.id } })).paymentRemindersSent).toBe(MAX_REMINDERS);
  });

  it("a LIVE write-off carries it too; an invoice that never had one is left alone", async () => {
    const live = await owingFourEightySeven("41");
    expect((await writeOff({ estimateId: live.id, amount: 1, reason: "courtesy" })).status).toBe(201);
    const liveRev = await issue("41", { supersedesId: live.id });
    await adopt(liveRev.id);
    expect((await prisma.issuedEstimate.findUniqueOrThrow({ where: { id: liveRev.id } })).paymentRemindersSent).toBe(MAX_REMINDERS);

    const plainRoot = await owingFourEightySeven("42");
    const plainRev = await issue("42", { supersedesId: plainRoot.id });
    await adopt(plainRev.id);
    expect((await prisma.issuedEstimate.findUniqueOrThrow({ where: { id: plainRev.id } })).paymentRemindersSent).toBe(0);
  });
});
