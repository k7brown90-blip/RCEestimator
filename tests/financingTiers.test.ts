/**
 * Financing with or without a deposit - the tiered flow (Kyle, 2026-11-28).
 *
 * Kyle: "I want to try and get a deposit and will give a 3% discount for those who do. If they can't
 * there is no discunt and they get full price." / "I think it should be a tiered flow, they get the
 * estimate which already has the finance links. If they want to finance they click 'finance this
 * project' which then gives them the deposit or no deposit options. That way it stays separate from
 * the normal non-financing work flow and does not imply a 3% savings with a deposit we require for
 * non financing jobs." / "We need a verification of their financing and of deposit paid with that
 * option chosen and what plan they picked" - "Synchrony approval number".
 *
 * What these pin, through the real services on the test database:
 *   1. THE CALCULATOR: the 3% is its own pure function in shared/financing.ts; the deposit path's fee
 *      is byte-identical to calculateFinancing's; no-deposit works the fee on the whole balance.
 *   2. THE CUSTOMER'S PAGE: "Finance this project" shows both options with figures equal to the
 *      calculator, and NO rate, no fee, no 50% split; the normal flow around it carries no 3% and no
 *      financing-deposit sentence.
 *   3. POST /e/:token/finance: saves option + plan on the root; refuses a bad / void / lost / change-
 *      order / verified estimate; is rate-limited.
 *   4. THE SIGNED PAGE and the deposit-request email follow the choice.
 *   5. VERIFY FINANCING: with deposit needs the deposit and an approval number and applies the fee AND
 *      the 3% (financed matches the page); no deposit puts the fee on the whole balance, unticks
 *      "Deposit required", and the job leaves awaiting-deposit; removing the verification restores
 *      both; the deposit voided takes the 3% off; the invoice closes to zero; the 3% is never collected.
 *   6. THE OFFICE SEES IT: the awaiting-deposit row, payment-info and the field screen carry the status.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { randomBytes } from "node:crypto";
import { prisma } from "../src/lib/prisma";
import { paymentSummary } from "../src/services/stripePayments";
import { getActiveFinancingPlans, snapshotActiveFinancingPlansJson } from "../src/services/financingSettings";
import { DEFAULT_FINANCING_PLANS } from "../src/services/financingPlanDefaults";
import {
  FINANCING_DEPOSIT_FIRST,
  FINANCING_IN_PROGRESS,
  FinancingFeeError,
  recordSynchronyPayment,
  removeFinancingFee,
  verifyFinancing,
} from "../src/services/financingFee";
import {
  buildQuoteFinancingChoices,
  calculateFinancing,
  calculateFinancingChoice,
  depositCentsOf,
  depositDiscountCents,
  dollarsToCents,
  financingChoiceFigures,
  type FinancingPlan,
} from "../shared/financing";
import {
  FINANCING_CHOICE_LABEL,
  FINANCING_CHOSEN_NO_DEPOSIT,
  FINANCING_CHOSEN_WITH_DEPOSIT,
  financingSheetNote,
  financingStatusLine,
} from "../shared/financingDisplay";
import { escapeHtml, renderEstimatePage } from "../src/services/issuedEstimateRender";
import type { IssuedEstimateWithLines } from "../src/services/issuedEstimateService";
import { getCompanyProfile } from "../src/services/companyProfile";
import { signedDepositState } from "../src/services/awaitingDeposit";

delete process.env.STRIPE_SECRET_KEY;
vi.mock("stripe", () => ({ default: class MockStripe { constructor() { throw new Error("Stripe must not be constructed in tests"); } } }));
vi.mock("../src/services/twilio", () => ({
  sendSms: vi.fn().mockResolvedValue({ sid: "SM_mock" }),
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
import { sendDepositRequestEmail } from "../src/services/paymentReceipts";
import { sendFinancingEmail } from "../src/services/financingEmail";
import { financingButtonUrl } from "../src/services/issuedEstimateSend";
import { financingOptionsFor } from "../src/services/financingFee";

const MARK = "FTIER";
const ORIGIN = "https://unused.invalid";
const round2 = (n: number) => Math.round(n * 100) / 100;
const lastEmail = () => emailMock.sendBrandedEmail.mock.calls.at(-1)![0] as { subject: string; bodyHtml: string };

let customerId: string;
let propertyId: string;
let draftId: string;
let techToken: string;
let technicianId: string;
let plans: FinancingPlan[];
let seq = 0;

const cleanup = async () => {
  const estIds = (await prisma.issuedEstimate.findMany({ where: { number: { startsWith: `0000-${MARK}` } }, select: { id: true } })).map((e) => e.id);
  await prisma.payment.deleteMany({ where: { OR: [{ estimateId: { in: estIds } }, { note: { startsWith: `${MARK} ` } }] } });
  await prisma.financingFee.deleteMany({ where: { estimateId: { in: estIds } } });
  await prisma.issuedEstimateEvent.deleteMany({ where: { estimateId: { in: estIds } } });
  await prisma.issuedEstimate.updateMany({ where: { id: { in: estIds } }, data: { changeOrderForId: null } });
  await prisma.issuedEstimate.deleteMany({ where: { id: { in: estIds } } });
  await prisma.priceBookDraftEstimate.deleteMany({ where: { title: `${MARK} draft` } });
  await prisma.priceBookSupplier.deleteMany({ where: { id: `${MARK}-SUP` } });
  await prisma.visitAssignment.deleteMany({ where: { visit: { purpose: { startsWith: `${MARK} ` } } } });
  await prisma.visit.deleteMany({ where: { purpose: { startsWith: `${MARK} ` } } });
  await prisma.property.deleteMany({ where: { name: `${MARK} property` } });
  await prisma.customer.deleteMany({ where: { name: { startsWith: `${MARK} Customer` } } });
  await prisma.technician.deleteMany({ where: { name: `${MARK} Tech` } });
  await prisma.systemEvent.deleteMany({ where: { message: { contains: `0000-${MARK}` } } });
};

/** A contracted job (the awaiting-deposit list's kind of row). */
const makeJob = () => {
  seq += 1;
  return prisma.visit.create({
    data: { customerId, propertyId, mode: "service_diagnostic", purpose: `${MARK} job ${seq}`, status: "contracted", jobType: "Panel swap" },
  });
};

/**
 * A $425 estimate (trip $75 + $350 option A) carrying the frozen plans - deposit a third = $141.67,
 * balance after it $283.33. Signed by default; `status: "sent"` + `signedAt: null` is the unsigned offer.
 */
async function issue(opts: {
  visitId?: string | null;
  signed?: boolean;
  status?: string;
  depositRequired?: boolean;
  changeOrderForId?: string | null;
  plansJson?: string | null;
} = {}) {
  seq += 1;
  const signed = opts.signed ?? true;
  return prisma.issuedEstimate.create({
    data: {
      number: `0000-${MARK}${seq}`,
      token: randomBytes(32).toString("hex"),
      status: opts.status ?? (signed ? "signed" : "sent"),
      draftId,
      customerId,
      serviceAddressId: propertyId,
      customerName: `${MARK} Customer`,
      customerEmail: "ftier-customer@example.com",
      serviceAddress: "7 Tier Lane, Hermitage, TN",
      title: "Panel upgrade",
      scopeText: "Panel upgrade.",
      workSubtotal: 350,
      tripCharge: 75,
      total: 425,
      sentAt: new Date(),
      sentTo: "ftier-customer@example.com",
      visitId: opts.visitId ?? null,
      jobVisitId: opts.visitId ?? null,
      signedAt: signed ? new Date() : null,
      signerName: signed ? `${MARK} Customer` : null,
      signedChannel: signed ? "email" : null,
      depositRequired: opts.depositRequired ?? true,
      selectedOptions: signed ? ["A"] : [],
      comboCapJson: JSON.stringify({ applied: false, reduction: 0, ceiling: 0, bandLabel: "n/a" }),
      financingPlansJson: opts.plansJson === undefined ? await snapshotActiveFinancingPlansJson() : opts.plansJson,
      ...(opts.changeOrderForId ? { changeOrderForId: opts.changeOrderForId } : {}),
      options: { create: [{ option: "A", label: "Panel", subtotal: 350, lineCount: 2 }] },
    },
  });
}

const post = (token: string, body: Record<string, unknown>) => request(app).post(`/e/${token}/finance`).type("form").send(body);
const record = (body: Record<string, unknown>) => request(app).post("/financials/payments").send(body);
const depositOn = (estimateId: string, amount = 141.67) =>
  record({ amount, method: "cash", kind: "deposit", estimateId, customerId, paidAt: "2019-05-01T12:00:00.000Z" });
const verify = (estimateId: string, body: Record<string, unknown>) => request(app).post("/financials/financing-fees").send({ estimateId, ...body });
const removeVerification = (id: string, reason: string) => request(app).post(`/financials/financing-fees/${id}/remove`).send({ reason });
const voidIt = (id: string, reason: string) => request(app).post(`/financials/payments/${id}/void`).send({ reason });
const summaryOf = (id: string) => paymentSummary(prisma, id, ORIGIN);
const rootOf = (id: string) => prisma.issuedEstimate.findUniqueOrThrow({ where: { id } });
const awaiting = async () => (await request(app).get("/jobs/awaiting-deposit")).body as Array<{ visitId: string; financing: { option: string; planNumber: string; verified: boolean; approvalNumber: string | null } | null }>;

beforeAll(async () => {
  await cleanup();
  const customer = await prisma.customer.create({ data: { name: `${MARK} Customer`, email: "ftier-customer@example.com" } });
  customerId = customer.id;
  const property = await prisma.property.create({
    data: { customerId, name: `${MARK} property`, addressLine1: "7 Tier Lane", city: "Hermitage", state: "TN", postalCode: "37076" },
  });
  propertyId = property.id;
  await prisma.priceBookSupplier.create({ data: { id: `${MARK}-SUP`, name: `${MARK} Supply`, quotable: "YES" } });
  const draft = await prisma.priceBookDraftEstimate.create({ data: { title: `${MARK} draft`, supplierId: `${MARK}-SUP` } });
  draftId = draft.id;
  const tech = await prisma.technician.create({ data: { name: `${MARK} Tech`, accessToken: `ftier-tech-${customer.id}`, role: "technician" } });
  technicianId = tech.id;
  techToken = tech.accessToken;
  plans = (await getActiveFinancingPlans()).filter((p) => p.active);
  expect(plans.length).toBeGreaterThan(0);
});

afterAll(cleanup);

// ─── 1. The calculator ───────────────────────────────────────────────────────────────────────

describe("shared/financing.ts - the two options, one calculator", () => {
  const plan = DEFAULT_FINANCING_PLANS.find((p) => p.planNumber === "965") as FinancingPlan;

  it("the 3% is 3% of the whole job total to the cent, half up", () => {
    expect(depositDiscountCents(42500)).toBe(1275); // $425.00 -> $12.75
    expect(depositDiscountCents(10001)).toBe(300); // $100.01 -> $3.0003 -> $3.00
    expect(depositDiscountCents(10050)).toBe(302); // $100.50 -> $3.015 -> $3.02 (half up)
    expect(depositDiscountCents(0)).toBe(0);
  });

  it("WITH the deposit: the fee is byte-identical to the existing deposit path; financed = balance + fee - the 3% of the TOTAL", () => {
    const total = 425_00;
    const old = calculateFinancing(plan, total);
    const a = calculateFinancingChoice(plan, total, "with_deposit");
    expect(a.depositCents).toBe(depositCentsOf(total));
    expect(a.balanceCents).toBe(old.balanceCents);
    expect(a.feeCents).toBe(old.feeCents); // Decision 7, untouched
    expect(a.discountCents).toBe(depositDiscountCents(total));
    expect(a.financedCents).toBe(old.balanceCents + old.feeCents - depositDiscountCents(total));
  });

  it("NO deposit: no deposit, no discount, the fee on the WHOLE balance", () => {
    const total = 425_00;
    const b = calculateFinancingChoice(plan, total, "no_deposit");
    expect(b.depositCents).toBe(0);
    expect(b.discountCents).toBe(0);
    expect(b.balanceCents).toBe(total);
    // Half the plan rate x the whole balance - the same Decision 7 formula, on a bigger balance.
    expect(b.feeCents).toBe(Math.round((total * plan.discountRatePct * 100) / 2 / 10_000));
    expect(b.financedCents).toBe(total + b.feeCents);
  });

  it("the customer-safe figures carry the deposit, the 3% and the monthly - no rate, no fee, no split", () => {
    const fig = financingChoiceFigures(plan, 425_00);
    expect(fig.withDeposit.deposit).toBe(141.67);
    expect(fig.withDeposit.discount).toBe(12.75);
    expect(fig.noDeposit.financed).toBeGreaterThan(425);
    const json = JSON.stringify(buildQuoteFinancingChoices(DEFAULT_FINANCING_PLANS, { A: 425 }));
    expect(json).not.toMatch(/discountRatePct|paymentFactorPct|"fee"|feeCents|split/i);
  });
});

// ─── 2. The customer's page ──────────────────────────────────────────────────────────────────

/** Distinct, never-otherwise-appearing rates, so a leak cannot hide behind a coincidence. */
const SECRET_RATES = [7.7771, 7.7772, 7.7773, 7.7774];
const secretPlans = (): FinancingPlan[] =>
  (JSON.parse(JSON.stringify(DEFAULT_FINANCING_PLANS)) as FinancingPlan[]).map((p, i) => ({ ...p, discountRatePct: SECRET_RATES[i] }));
const snapshot = (list: FinancingPlan[]) => JSON.stringify({ plans: list });

function pageEstimate(over: Partial<Record<string, unknown>> = {}): IssuedEstimateWithLines {
  return {
    id: "e1", number: "2026-1021", revision: 1, status: "sent", token: "t".repeat(64),
    customerName: "Pat Homeowner", customerEmail: null, customerPhone: null,
    serviceAddress: "2 Ingram Blvd, La Vergne, TN, 37086", title: "Panel work", scopeText: null, includedText: null,
    validDays: 30, workSubtotal: 1610.69, tripCharge: 0, tripWaived: true, total: 1610.69,
    createdAt: new Date("2026-08-20T21:47:00Z"), signedAt: null, signerName: null, signatureImage: null,
    selectedOptions: [], supersededBy: null, changeOrderForId: null,
    financingChoiceOption: null, financingChoicePlan: null,
    lines: [
      { id: "A-1", estimateId: "e1", itemId: "A1", description: "Diagnostic", quantity: 1, unitPrice: 467.83, lineTotal: 467.83, sortOrder: 0, option: "A", laborHours: 2, materialSell: 200, materialCost: 100, flatPriced: false, inMaterialCap: true },
      { id: "B-1", estimateId: "e1", itemId: "B1", description: "Pathway light", quantity: 1, unitPrice: 792.14, lineTotal: 792.14, sortOrder: 0, option: "B", laborHours: 2, materialSell: 300, materialCost: 150, flatPriced: false, inMaterialCap: true },
      { id: "C-1", estimateId: "e1", itemId: "C1", description: "Flood light", quantity: 1, unitPrice: 350.72, lineTotal: 350.72, sortOrder: 0, option: "C", laborHours: 2, materialSell: 150, materialCost: 75, flatPriced: false, inMaterialCap: true },
    ],
    options: [
      { id: "o-A", estimateId: "e1", option: "A", label: "Diagnostic", note: null, subtotal: 467.83, lineCount: 1 },
      { id: "o-B", estimateId: "e1", option: "B", label: "Pathway lights", note: null, subtotal: 792.14, lineCount: 1 },
      { id: "o-C", estimateId: "e1", option: "C", label: null, note: null, subtotal: 350.72, lineCount: 1 },
    ],
    financingPlansJson: snapshot(secretPlans()),
    ...over,
  } as unknown as IssuedEstimateWithLines;
}

/** The finance panel's own markup (the "Finance this project" block), and everything around it. */
function splitPanel(html: string): { panel: string; outside: string } {
  const m = /<details class="box fchoice" id="finance"[\s\S]*?<\/form>\s*<\/details>|<div class="box fchoice" id="finance"[\s\S]*?<\/div>/.exec(html);
  if (!m) return { panel: "", outside: html };
  return { panel: m[0], outside: html.replace(m[0], "") };
}
const embedded = <T,>(html: string, name: string): T => JSON.parse(new RegExp(`var ${name} = (.*);\\r?\\n`).exec(html)![1]) as T;

describe("the customer's page - \"Finance this project\" opens the choice", () => {
  it("shows both options with their words, a plan row per option, and the button that goes on to Synchrony", () => {
    const html = renderEstimatePage(pageEstimate());
    const { panel } = splitPanel(html);
    expect(panel).toContain("Finance this project");
    expect(panel).toContain(FINANCING_CHOICE_LABEL.with_deposit);
    expect(panel).toContain(FINANCING_CHOICE_LABEL.no_deposit);
    expect(FINANCING_CHOICE_LABEL.with_deposit).toBe("Pay 1/3 Deposit — Save 3%");
    expect(FINANCING_CHOICE_LABEL.no_deposit).toBe("No Deposit — Finance Full Balance");
    expect(panel).toContain("Continue to Synchrony to apply");
    expect(panel).toContain('action="/e/' + "t".repeat(64) + '/finance"');
    // One radio per option per plan: 4 plans x 2 options, each value "option|plan".
    for (const n of ["965", "964", "920", "924"]) {
      expect(panel).toContain(`value="with_deposit|${n}"`);
      expect(panel).toContain(`value="no_deposit|${n}"`);
    }
  });

  it("every figure on the panel is the calculator's, over the page's own total (the first paint: all three options ticked)", () => {
    const html = renderEstimatePage(pageEstimate());
    const { panel } = splitPanel(html);
    const total = 1610.69;
    for (const p of secretPlans()) {
      const fig = financingChoiceFigures(p, dollarsToCents(total));
      const cell = (key: string) => new RegExp(`data-ch="${key.replaceAll("|", "\\|")}">([^<]*)<`).exec(panel)?.[1];
      expect(cell(`with_deposit|${p.planNumber}|deposit`)).toBe(`$${fig.withDeposit.deposit.toFixed(2)}`);
      expect(cell(`with_deposit|${p.planNumber}|discount`)).toBe(`$${fig.withDeposit.discount.toFixed(2)}`);
      expect(cell(`with_deposit|${p.planNumber}|financed`)).toBe(`$${fig.withDeposit.financed.toFixed(2)}`);
      expect(cell(`with_deposit|${p.planNumber}|monthly`)).toBe(`$${fig.withDeposit.monthly}/mo`);
      expect(cell(`no_deposit|${p.planNumber}|financed`)).toBe(`$${fig.noDeposit.financed.toFixed(2)}`);
      expect(cell(`no_deposit|${p.planNumber}|monthly`)).toBe(`$${fig.noDeposit.monthly}/mo`);
    }
    // And the same table rides to the script that repaints on a tick: finished dollars, nothing else.
    const choices = embedded<{ bySelection: Record<string, { offers: Array<{ planNumber: string }> }> }>(html, "choices");
    expect(Object.keys(choices.bySelection).sort()).toEqual(["A", "A+B", "A+B+C", "A+C", "B", "B+C", "C"]);
  });

  it("carries NO rate, NO fee and NO 50% split - in the panel, the script or anywhere on the page", () => {
    const html = renderEstimatePage(pageEstimate());
    for (const r of SECRET_RATES) expect(html).not.toContain(String(r));
    // The plans' Synchrony disclosures print VERBATIM beneath the panel (their own words: "account activation fee"...);
    // the panel's own copy, rows and figures are what must never name a fee, a split or a rate.
    const panel = splitPanel(html).panel.replace(/<details class="findisc"[\s\S]*?<\/details>/g, "");
    expect(panel.length).toBeGreaterThan(500);
    expect(panel).not.toMatch(/\bfee\b|surcharge|50\s?%|split|discount rate|cost of/i);
    expect(html).not.toMatch(/discountRatePct|paymentFactorPct/);
  });

  it("the NORMAL flow around it carries no 3% and no financing-deposit sentence (the plan-card note is neutral again)", () => {
    const html = renderEstimatePage(pageEstimate());
    const { outside } = splitPanel(html);
    expect(outside).toContain('<p class="finnote">Estimated monthly payments. Nothing is chosen or recorded here.</p>'); // paired: the cards render
    expect(outside).not.toMatch(/Save 3%|3% off|one-third deposit|still paid up front|still due now|Paying the balance with financing/);
    // The warranty variant (the CRM / field plan sheets say "your share") is neutral too.
    expect(financingSheetNote({ yourShare: 6000 })).toBe("Estimated monthly payments on your share shown. Nothing is chosen or recorded here.");
    expect(financingSheetNote({})).toBe("Estimated monthly payments. Nothing is chosen or recorded here.");
  });

  it("remembers a choice (checked, 'you can change it'), and says it is confirmed once the office verifies", () => {
    const chosen = renderEstimatePage(pageEstimate({ financingChoiceOption: "no_deposit", financingChoicePlan: "964" }));
    const { panel } = splitPanel(chosen);
    expect(panel).toContain("Your choice so far");
    expect(panel).toContain("You can change it below until we confirm it");
    expect(panel).toMatch(/value="no_deposit\|964" required checked/);

    const verified = renderEstimatePage(
      pageEstimate({ signedAt: new Date("2026-08-21T10:00:00Z"), status: "signed", signerName: "P H", selectedOptions: ["A"], financingChoiceOption: "no_deposit", financingChoicePlan: "964" }),
      { deposit: { due: 0, required: false, satisfied: true, paidInFull: false, payUrl: "https://example.test/pay", invoice: { number: "2026-1021", documents: [], billedTotal: 467.83, totalPaid: 0, balance: 480, financingFee: { planNumber: "964", fee: 12.5, locked: false } } } },
    );
    const v = splitPanel(verified).panel;
    expect(v).toContain("Your financing is confirmed with Red Cedar Electric");
    expect(v).not.toContain("<form");
  });

  it("is not offered on a change order, a closed estimate, the in-person page, or an estimate with no frozen plans", () => {
    expect(renderEstimatePage(pageEstimate({ changeOrderForId: "root-1" }))).not.toContain('id="finance"');
    expect(renderEstimatePage(pageEstimate({ status: "lost" }))).not.toContain('id="finance"');
    expect(renderEstimatePage(pageEstimate(), { channel: "in_person" })).not.toContain('id="finance"');
    expect(renderEstimatePage(pageEstimate({ financingPlansJson: null }))).not.toContain('id="finance"');
  });

  it("a signed page still offers it (the financing-link email can be sent after signing), worked on the signed total", () => {
    const signed = renderEstimatePage(pageEstimate({ status: "signed", signedAt: new Date("2026-08-21T10:00:00Z"), signerName: "P H", selectedOptions: ["A"] }));
    const { panel } = splitPanel(signed);
    expect(panel).toContain(FINANCING_CHOICE_LABEL.with_deposit);
    const p = secretPlans().find((x) => x.planNumber === "965")!;
    const fig = financingChoiceFigures(p, dollarsToCents(467.83));
    expect(panel).toContain(`$${fig.withDeposit.financed.toFixed(2)}`);
  });
});

// ─── 3. POST /e/:token/finance ───────────────────────────────────────────────────────────────

describe("POST /e/:token/finance", () => {
  it("saves the option and plan on the root, records who and when, and sends the customer on to the Synchrony application", async () => {
    const est = await issue({ signed: false });
    const { financingUrl } = await getCompanyProfile();
    const res = await post(est.token, { choice: "with_deposit|965" });
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe(financingUrl);
    const row = await rootOf(est.id);
    expect(row).toMatchObject({ financingChoiceOption: "with_deposit", financingChoicePlan: "965", financingChosenBy: "customer" });
    expect(row.financingChosenAt).toBeInstanceOf(Date);
    const events = await prisma.issuedEstimateEvent.findMany({ where: { estimateId: est.id, type: "financing_chosen" } });
    expect(events).toHaveLength(1);
    // The token is the credential and is never written down.
    expect(JSON.stringify(events)).not.toContain(est.token);

    // They can change it until the office verifies: the plain { option, planNumber } body works too.
    const changed = await post(est.token, { option: "no_deposit", planNumber: "924" });
    expect(changed.status).toBe(303);
    expect(await rootOf(est.id)).toMatchObject({ financingChoiceOption: "no_deposit", financingChoicePlan: "924" });
  });

  it("refuses an unknown, malformed, void, lost, superseded or change-order estimate - nothing is saved", async () => {
    // The shared 404 for every dead token: no prober learns which.
    expect((await post("not-a-token", { choice: "with_deposit|965" })).status).toBe(404);
    expect((await post("0".repeat(64), { choice: "with_deposit|965" })).status).toBe(404);

    const voided = await issue({ signed: false, status: "void" });
    expect((await post(voided.token, { choice: "with_deposit|965" })).status).toBe(404);
    expect((await rootOf(voided.id)).financingChoiceOption).toBeNull();

    const lost = await issue({ signed: false, status: "lost" });
    const lostRes = await post(lost.token, { choice: "with_deposit|965" });
    expect(lostRes.status).toBe(409);
    expect(lostRes.text).toContain("closed");
    expect((await rootOf(lost.id)).financingChoiceOption).toBeNull();

    const root = await issue();
    const co = await issue({ changeOrderForId: root.id });
    const coRes = await post(co.token, { choice: "with_deposit|965" });
    expect(coRes.status).toBe(400);
    expect(coRes.text).toContain("original estimate");
    expect((await rootOf(co.id)).financingChoiceOption).toBeNull();
    expect((await rootOf(root.id)).financingChoiceOption).toBeNull();
  });

  it("refuses a plan the estimate does not offer, an option that is not one of the two, and an estimate with no frozen plans", async () => {
    const est = await issue({ signed: false });
    const badPlan = await post(est.token, { choice: "with_deposit|000" });
    expect(badPlan.status).toBe(400);
    expect(badPlan.text).toContain("Choose one of the plans shown");
    const badOption = await post(est.token, { choice: "free_money|965" });
    expect(badOption.status).toBe(400);
    expect(badOption.text).toContain("Choose one of the two financing options");
    const none = await issue({ signed: false, plansJson: null });
    expect((await post(none.token, { choice: "with_deposit|965" })).status).toBe(400);
    expect((await rootOf(est.id)).financingChoiceOption).toBeNull();
    expect((await rootOf(none.id)).financingChoiceOption).toBeNull();
  });

  it("stores ONLY the option and the plan - extra fields in the body go nowhere", async () => {
    const est = await issue({ signed: false });
    await post(est.token, { choice: "no_deposit|965", approvalNumber: "HACK-1", depositRequired: "false", total: "1", signerName: "X" });
    const row = await rootOf(est.id);
    expect(row).toMatchObject({ financingChoiceOption: "no_deposit", financingChoicePlan: "965", depositRequired: true, total: 425, signerName: null });
    expect(await prisma.financingFee.count({ where: { estimateId: est.id } })).toBe(0);
  });

  it("is refused once the office has verified the financing (the page says to call), and not offered on a paid invoice", async () => {
    const visit = await makeJob();
    const est = await issue({ visitId: visit.id });
    expect((await post(est.token, { choice: "no_deposit|965" })).status).toBe(303);
    expect((await verify(est.id, { planNumber: "965", option: "no_deposit", approvalNumber: "SYN-LOCK" })).status).toBe(201);
    const refused = await post(est.token, { choice: "with_deposit|965" });
    expect(refused.status).toBe(409);
    expect(refused.text).toContain("already been confirmed");
    expect((await rootOf(est.id)).financingChoiceOption).toBe("no_deposit");
  });
});

// ─── 4. The signed page and the deposit request follow the choice ────────────────────────────

describe("the signed page's deposit box and the deposit-request email follow the choice (Tier 3)", () => {
  const signed = (over: Record<string, unknown> = {}) =>
    pageEstimate({ status: "signed", signedAt: new Date("2026-08-21T10:00:00Z"), signerName: "P H", selectedOptions: ["A"], ...over });
  const deposit = { due: 272.18, required: true, satisfied: false, paidInFull: false, payUrl: "https://example.test/pay/tok?type=deposit" };

  it("chose WITH the deposit: the sentence sits above the Pay your deposit button", () => {
    const html = renderEstimatePage(signed({ financingChoiceOption: "with_deposit", financingChoicePlan: "965" }), { deposit });
    expect(html).toContain(FINANCING_CHOSEN_WITH_DEPOSIT);
    expect(FINANCING_CHOSEN_WITH_DEPOSIT).toBe("You chose financing with the deposit. Pay the one-third deposit now to save 3%.");
    expect(html).toContain("Pay your deposit — $272.18");
  });

  it("chose NO deposit: no deposit request, and what happens next", () => {
    const html = renderEstimatePage(signed({ financingChoiceOption: "no_deposit", financingChoicePlan: "965" }), { deposit });
    expect(html).toContain(escapeHtml(FINANCING_CHOSEN_NO_DEPOSIT)); // the page escapes the apostrophe
    expect(FINANCING_CHOSEN_NO_DEPOSIT).toBe("You chose to finance the whole balance. We'll confirm your Synchrony approval before we schedule.");
    expect(html).not.toContain("Pay your deposit");
    expect(html).not.toContain("Next step — your deposit");
  });

  it("no choice: today's box, with the 2026-11-27 financing line gone", () => {
    const html = renderEstimatePage(signed(), { deposit });
    expect(html).toContain("Pay your deposit — $272.18");
    // (The "Finance this project" panel is its own, separate thing; the deposit box and the rest of the page carry no financing words.)
    const { outside } = splitPanel(html);
    expect(outside).not.toMatch(/Paying the balance with financing|This deposit is still due now|Save 3%|one-third deposit now/);
    expect(outside).not.toContain(FINANCING_CHOSEN_WITH_DEPOSIT);
    expect(outside).not.toContain(escapeHtml(FINANCING_CHOSEN_NO_DEPOSIT));
  });

  it("the deposit-request email says the same: with deposit -> the sentence; no deposit -> refused with the reason; none -> neither", async () => {
    const none = await issue();
    emailMock.sendBrandedEmail.mockClear();
    expect(await sendDepositRequestEmail(prisma, none.id, ORIGIN)).toMatchObject({ ok: true });
    expect(lastEmail().bodyHtml).toContain("Pay your deposit");
    expect(lastEmail().bodyHtml).not.toMatch(/Paying the balance with financing|Save 3%|still due now/);

    const withDeposit = await issue();
    await prisma.issuedEstimate.update({ where: { id: withDeposit.id }, data: { financingChoiceOption: "with_deposit", financingChoicePlan: "965", financingChosenAt: new Date(), financingChosenBy: "customer" } });
    emailMock.sendBrandedEmail.mockClear();
    expect(await sendDepositRequestEmail(prisma, withDeposit.id, ORIGIN)).toMatchObject({ ok: true });
    expect(lastEmail().bodyHtml).toContain(FINANCING_CHOSEN_WITH_DEPOSIT);
    expect(lastEmail().bodyHtml).toContain("Pay your deposit");

    const noDeposit = await issue();
    await prisma.issuedEstimate.update({ where: { id: noDeposit.id }, data: { financingChoiceOption: "no_deposit", financingChoicePlan: "965", financingChosenAt: new Date(), financingChosenBy: "customer" } });
    emailMock.sendBrandedEmail.mockClear();
    const refused = await sendDepositRequestEmail(prisma, noDeposit.id, ORIGIN);
    expect(refused).toMatchObject({ ok: false });
    expect((refused as { reason: string }).reason).toMatch(/no deposit/i);
    expect(emailMock.sendBrandedEmail).not.toHaveBeenCalled();
  });
});

// ─── 5. The emails: "Finance this project" goes to the choice, with no deposit wording ───────

describe("the financing-link email's button opens the customer's choice, not Synchrony", () => {
  it("links to the estimate page's #finance, carries no deposit or 3% sentence, and a change order keeps the Synchrony address", async () => {
    const root = await issue({ signed: false });
    emailMock.sendBrandedEmail.mockClear();
    expect(await sendFinancingEmail(prisma, root.id)).toMatchObject({ ok: true });
    const body = lastEmail().bodyHtml;
    expect(body).toContain(`/e/${root.token}#finance`);
    const { financingUrl } = await getCompanyProfile();
    expect(body).not.toContain(financingUrl);
    expect(body).not.toMatch(/one-third deposit|still paid|Save 3%|3%/);

    const signedRoot = await issue();
    const co = await issue({ changeOrderForId: signedRoot.id, signed: false });
    emailMock.sendBrandedEmail.mockClear();
    expect(await sendFinancingEmail(prisma, co.id)).toMatchObject({ ok: true });
    expect(lastEmail().bodyHtml).toContain(financingUrl);
    expect(lastEmail().bodyHtml).not.toContain("#finance");
  });
});

// ─── 6. Verify financing: WITH the deposit ───────────────────────────────────────────────────

describe("Verify financing - with the deposit", () => {
  it("needs the deposit paid and an approval number; applies the fee AND the 3%; financed matches the page; the invoice closes to zero; the 3% is never collected", async () => {
    const plan = plans[0];
    const visit = await makeJob();
    const est = await issue({ visitId: visit.id });
    expect((await post(est.token, { choice: `with_deposit|${plan.planNumber}` })).status).toBe(303);

    // Before the deposit: refused with the way out. A missing or over-long approval number is refused first.
    const early = await verify(est.id, { planNumber: plan.planNumber, option: "with_deposit", approvalNumber: "SYN-APPR-1" });
    expect(early.status).toBe(409);
    expect(early.body.error).toBe(FINANCING_DEPOSIT_FIRST);
    expect(FINANCING_DEPOSIT_FIRST).toBe("Collect the deposit first, or switch to no deposit.");
    const noApproval = await verify(est.id, { planNumber: plan.planNumber, option: "with_deposit", approvalNumber: "  " });
    expect(noApproval.status).toBe(400);
    expect((await verify(est.id, { planNumber: plan.planNumber, option: "with_deposit", approvalNumber: "x".repeat(61) })).status).toBe(400);
    // The options the card shows: the no-deposit option is NOT blocked by the unpaid deposit.
    const opts0 = await request(app).get(`/financials/financing-fees/options?estimateId=${est.id}`);
    expect(opts0.body).toMatchObject({ blockedReason: null, withDepositBlockedReason: FINANCING_DEPOSIT_FIRST });
    expect(opts0.body.choice).toMatchObject({ option: "with_deposit", planNumber: plan.planNumber, verified: false });
    expect(JSON.stringify(opts0.body)).not.toMatch(/discountRatePct|paymentFactorPct/);

    expect((await depositOn(est.id)).status).toBe(201);
    const before = (await summaryOf(est.id))!;
    expect(before).toMatchObject({ billedTotal: 425, balance: 283.33, balanceBeforeFee: 283.33, totalPaid: 141.67 });

    // The page's figure for this plan (worked on the invoice total) is what gets financed.
    const page = calculateFinancingChoice(plan, dollarsToCents(425), "with_deposit");
    const applied = await verify(est.id, { planNumber: plan.planNumber, option: "with_deposit", approvalNumber: " SYN-APPR-1 " });
    expect(applied.status).toBe(201);
    expect(applied.body).toMatchObject({
      planNumber: plan.planNumber, option: "with_deposit", approvalNumber: "SYN-APPR-1", fee: page.feeCents / 100,
      depositDiscount: page.discountCents / 100, feeBase: 283.33, locked: false,
    });
    expect(applied.body.verifiedBy).toBeTruthy();
    expect(applied.body.verifiedAt).toBeTruthy();
    expect(JSON.stringify(applied.body)).not.toMatch(/discountRatePct/);
    // A second press cannot verify twice.
    expect((await verify(est.id, { planNumber: plan.planNumber, option: "with_deposit", approvalNumber: "SYN-APPR-2" })).status).toBe(409);

    // owed = balance after the deposit + fee - 3% of the job; this IS what the page said would be financed.
    const owed = (await summaryOf(est.id))!;
    expect(owed.balance).toBe(round2(page.financedCents / 100));
    expect(owed.billedTotal).toBe(425); // the 3% never touches the documents
    expect(owed.financingFee).toMatchObject({ depositDiscount: 12.75, fee: page.feeCents / 100 });
    expect(owed.financingStatus).toMatchObject({ option: "with_deposit", planNumber: plan.planNumber, verified: true, approvalNumber: "SYN-APPR-1" });
    expect(financingStatusLine(owed.financingStatus!)).toBe(`Financing verified — with deposit — Plan ${plan.planNumber} — approval #SYN-APPR-1`);

    // The Synchrony payment closes the invoice to ZERO at the financed figure, and the 3% is not money.
    const paid = await recordSynchronyPayment(prisma, { estimateId: est.id, authNumber: "SYN-AUTH-1" });
    expect(paid.amount).toBe(owed.balance);
    const closed = (await summaryOf(est.id))!;
    expect(closed).toMatchObject({ balance: 0, paidInFull: true });
    // Collected is Payment rows only: the deposit + the Synchrony gross - never the 3%.
    expect(closed.totalPaid).toBe(round2(141.67 + owed.balance));
    expect(await prisma.payment.count({ where: { estimateId: est.id, method: "discount" } })).toBe(0);
    const rows = await prisma.payment.findMany({ where: { estimateId: est.id, status: "paid", voidedAt: null } });
    expect(round2(rows.reduce((s, r) => s + r.amount, 0))).toBe(closed.totalPaid);
    // Synchrony's cut is worked on what was financed (the 3%-reduced gross), as for any financed amount.
    expect(paid.financingCut).toBeGreaterThan(0);
  });

  it("the invoice drawers' figures agree: GET /invoices and GET /jobs read the fee less the 3%", async () => {
    const plan = plans[0];
    const visit = await makeJob();
    const est = await issue({ visitId: visit.id });
    await depositOn(est.id);
    const applied = await verify(est.id, { planNumber: plan.planNumber, option: "with_deposit", approvalNumber: "SYN-INV" });
    const net = round2(applied.body.fee - applied.body.depositDiscount);
    const owed = round2(425 + net);
    const inv = (await request(app).get("/invoices")).body.find((i: { id: string }) => i.id === est.id);
    expect(inv).toMatchObject({ billedTotal: 425, balance: round2(owed - 141.67) });
    expect(inv.financingFee).toMatchObject({ planNumber: plan.planNumber });
    await prisma.visit.update({ where: { id: visit.id }, data: { status: "scheduled" } });
    const job = (await request(app).get("/jobs")).body.find((j: { visitId: string }) => j.visitId === visit.id);
    expect(job?.costs.revenue).toBe(owed);
  });

  it("the P&L books the fee and the 3% as two lines in the month applied: fee, then a negative discount", async () => {
    const plan = plans[0];
    const visit = await makeJob();
    const est = await issue({ visitId: visit.id });
    await depositOn(est.id);
    const applied = await verify(est.id, { planNumber: plan.planNumber, option: "with_deposit", approvalNumber: "SYN-PL" });
    await prisma.financingFee.update({ where: { id: applied.body.id }, data: { appliedAt: new Date("2018-05-02T12:00:00.000Z") } });
    const pl = await request(app).get("/financials/summary?year=2018");
    // Only this test books anything in 2018 invoiced: its fee less the 3%.
    expect(pl.body.months[4].invoiced).toBe(round2(applied.body.fee - applied.body.depositDiscount));
  });

  it("the deposit VOIDED takes the 3% off the verification (and says so on the invoice's trail)", async () => {
    const plan = plans[0];
    const visit = await makeJob();
    const est = await issue({ visitId: visit.id });
    const dep = await depositOn(est.id);
    const applied = await verify(est.id, { planNumber: plan.planNumber, option: "with_deposit", approvalNumber: "SYN-VOID" });
    expect(applied.body.depositDiscount).toBe(12.75);
    expect((await summaryOf(est.id))!.financingFee?.depositDiscount).toBe(12.75);

    expect((await voidIt(dep.body.id, "Check bounced")).status).toBe(200);
    const after = (await summaryOf(est.id))!;
    expect(after.financingFee?.depositDiscount).toBe(0);
    expect(after.balance).toBe(round2(425 + applied.body.fee)); // the whole invoice + the fee: no deposit, no discount
    const events = await prisma.issuedEstimateEvent.findMany({ where: { estimateId: est.id, type: "financing_discount_removed" } });
    expect(events).toHaveLength(1);
    // And the Synchrony payment cannot be recorded on that stale verification (the deposit is ticked and not in).
    await expect(recordSynchronyPayment(prisma, { estimateId: est.id, authNumber: "SYN-X" })).rejects.toBeInstanceOf(FinancingFeeError);
  });

  it("a deposit REFUNDED in Stripe takes the 3% off the same way a void does", async () => {
    const plan = plans[0];
    const visit = await makeJob();
    const est = await issue({ visitId: visit.id });
    await prisma.payment.create({
      data: {
        customerId, estimateId: est.id, visitId: visit.id, amount: 141.67, method: "stripe", kind: "deposit", status: "paid",
        stripeSessionId: `cs_${est.id}`, stripePaymentIntentId: `pi_${est.id}`, stripeChargeId: `ch_${est.id}`, paidAt: new Date(), note: `${MARK} card deposit`,
      },
    });
    const applied = await verify(est.id, { planNumber: plan.planNumber, option: "with_deposit", approvalNumber: "SYN-RFD" });
    expect(applied.body.depositDiscount).toBe(12.75);

    const { recordRefundsFromCharge } = await import("../src/services/paymentRefunds");
    const refund = { id: `re_${est.id}`, object: "refund", amount: 14167, currency: "usd", status: "succeeded", reason: "requested_by_customer", created: Math.floor(Date.now() / 1000), charge: `ch_${est.id}`, payment_intent: `pi_${est.id}` };
    await recordRefundsFromCharge(prisma, {
      id: `ch_${est.id}`, object: "charge", amount: 14167, amount_refunded: 14167, currency: "usd", payment_intent: `pi_${est.id}`, refunded: true,
      refunds: { object: "list", data: [refund] },
    } as never);
    const after = (await summaryOf(est.id))!;
    expect(after.financingFee?.depositDiscount).toBe(0);
    expect(after.totalPaid).toBe(0);
  });

  it("removing the verification takes the fee and the 3% off with a reason, and the record stays", async () => {
    const plan = plans[0];
    const visit = await makeJob();
    const est = await issue({ visitId: visit.id });
    await depositOn(est.id);
    const applied = await verify(est.id, { planNumber: plan.planNumber, option: "with_deposit", approvalNumber: "SYN-RM" });
    expect((await removeVerification(applied.body.id, "")).status).toBe(400); // a reason is required
    expect((await removeVerification(applied.body.id, "Customer withdrew the application")).status).toBe(200);
    const s = (await summaryOf(est.id))!;
    expect(s).toMatchObject({ balance: 283.33, financingFee: null });
    const row = await prisma.financingFee.findUniqueOrThrow({ where: { id: applied.body.id } });
    expect(row.removedAt).not.toBeNull();
    expect(row.removeReason).toBe("Customer withdrew the application");
    // The invoice is verifiable again (a fresh row, not an edit of the old one).
    expect((await verify(est.id, { planNumber: plan.planNumber, option: "with_deposit", approvalNumber: "SYN-RM-2" })).status).toBe(201);
  });
});

// ─── 7. Verify financing: NO deposit ─────────────────────────────────────────────────────────

describe("Verify financing - no deposit", () => {
  it("works the fee on the WHOLE balance, takes no 3%, switches 'Deposit required' off so the job leaves awaiting-deposit, and removing it ticks it back", async () => {
    const plan = plans[0];
    const visit = await makeJob();
    const est = await issue({ visitId: visit.id });
    expect((await post(est.token, { choice: `no_deposit|${plan.planNumber}` })).status).toBe(303);

    // Awaiting a deposit, with what the customer chose beside it (Tier 4).
    const before = (await awaiting()).find((r) => r.visitId === visit.id);
    expect(before).toBeDefined();
    expect(before!.financing).toMatchObject({ option: "no_deposit", planNumber: plan.planNumber, verified: false, approvalNumber: null });
    expect(financingStatusLine(before!.financing as never)).toBe(`Financing chosen — no deposit — Plan ${plan.planNumber} — not verified`);
    expect((await signedDepositState(prisma, visit.id)).depositSatisfied).toBe(false);

    const expected = calculateFinancingChoice(plan, dollarsToCents(425), "no_deposit");
    const applied = await verify(est.id, { planNumber: plan.planNumber, option: "no_deposit", approvalNumber: "SYN-NODEP" });
    expect(applied.status).toBe(201);
    expect(applied.body).toMatchObject({ option: "no_deposit", fee: expected.feeCents / 100, feeBase: 425, depositDiscount: 0 });

    const s = (await summaryOf(est.id))!;
    expect(s).toMatchObject({ billedTotal: 425, depositRequired: false, depositSatisfied: true, totalPaid: 0 });
    expect(s.balance).toBe(round2(expected.financedCents / 100));
    expect((await rootOf(est.id)).depositRequired).toBe(false);
    const ticks = await prisma.issuedEstimateEvent.findMany({ where: { estimateId: est.id, type: "terms_changed" } });
    expect(ticks.map((e) => e.detail).join(" ")).toContain("deposit not required");
    expect(ticks.map((e) => e.detail).join(" ")).toContain("no deposit");

    // The job has LEFT awaiting-deposit and may be scheduled.
    expect((await awaiting()).find((r) => r.visitId === visit.id)).toBeUndefined();
    expect((await signedDepositState(prisma, visit.id)).depositSatisfied).toBe(true);

    // Synchrony pays the whole financed amount: the invoice closes to zero with no deposit ever taken.
    await recordSynchronyPayment(prisma, { estimateId: est.id, authNumber: "SYN-AUTH-ND" });
    expect((await summaryOf(est.id))).toMatchObject({ balance: 0, paidInFull: true });
  });

  it("removing the verification puts the deposit tick back and the job returns to awaiting-deposit", async () => {
    const plan = plans[0];
    const visit = await makeJob();
    const est = await issue({ visitId: visit.id });
    const applied = await verify(est.id, { planNumber: plan.planNumber, option: "no_deposit", approvalNumber: "SYN-UNDO" });
    expect((await rootOf(est.id)).depositRequired).toBe(false);
    expect((await awaiting()).find((r) => r.visitId === visit.id)).toBeUndefined();

    expect((await removeVerification(applied.body.id, "Synchrony declined her")).status).toBe(200);
    expect((await rootOf(est.id)).depositRequired).toBe(true);
    expect((await summaryOf(est.id))).toMatchObject({ depositRequired: true, depositSatisfied: false, balance: 425, financingFee: null });
    expect((await awaiting()).find((r) => r.visitId === visit.id)).toBeDefined();
    const events = await prisma.issuedEstimateEvent.findMany({ where: { estimateId: est.id, type: "terms_changed" }, orderBy: { at: "asc" } });
    expect(events.at(-1)!.detail).toContain("deposit required");
  });

  it("does NOT tick back a deposit that was already off before the verification", async () => {
    const plan = plans[0];
    const visit = await makeJob();
    const est = await issue({ visitId: visit.id, depositRequired: false });
    const applied = await verify(est.id, { planNumber: plan.planNumber, option: "no_deposit", approvalNumber: "SYN-OFF" });
    expect(await prisma.financingFee.findUniqueOrThrow({ where: { id: applied.body.id } })).toMatchObject({ depositUntickedIds: [] });
    await removeVerification(applied.body.id, "Changed plan");
    expect((await rootOf(est.id)).depositRequired).toBe(false);
  });

  it("a TICKED, unpaid deposit still blocks recording the Synchrony payment on a with-deposit verification, and an unticked one does not", async () => {
    const plan = plans[0];
    const visit = await makeJob();
    const est = await issue({ visitId: visit.id, depositRequired: false });
    // No deposit required, none paid: the fee goes on and the payment records (the old "no no-deposit financing" refusal is gone).
    await verify(est.id, { planNumber: plan.planNumber, option: "no_deposit", approvalNumber: "SYN-T1" });
    await prisma.issuedEstimate.update({ where: { id: est.id }, data: { depositRequired: true } });
    const blocked = await recordSynchronyPayment(prisma, { estimateId: est.id, authNumber: "SYN-T2" }).catch((e) => e);
    expect(blocked).toBeInstanceOf(FinancingFeeError);
    expect((blocked as FinancingFeeError).message).toMatch(/1\/3 deposit has not been collected/);
    await prisma.issuedEstimate.update({ where: { id: est.id }, data: { depositRequired: false } });
    await expect(recordSynchronyPayment(prisma, { estimateId: est.id, authNumber: "SYN-T3" })).resolves.toMatchObject({ method: "synchrony" });
  });
});

// ─── 8. Both doors, every writer ─────────────────────────────────────────────────────────────

describe("the verification has two doors (office and field) and one set of rules", () => {
  it("every path that writes a financing fee row refuses the same things (service, CRM route, field route)", async () => {
    const plan = plans[0];
    const visit = await makeJob();
    await prisma.visitAssignment.create({ data: { visitId: visit.id, technicianId } });
    const est = await issue({ visitId: visit.id });
    const field = (path: string, body: Record<string, unknown>) =>
      request(app).post(`/health-record/visits/${visit.id}/financing/${path}`).set("Authorization", `Bearer ${techToken}`).send(body);

    // The service (the one writer): an unknown plan, a bad option, no approval number.
    await expect(verifyFinancing(prisma, est.id, { planNumber: "000", option: "no_deposit", approvalNumber: "A" })).rejects.toMatchObject({ statusCode: 400 });
    await expect(verifyFinancing(prisma, est.id, { planNumber: plan.planNumber, option: "free" as never, approvalNumber: "A" })).rejects.toMatchObject({ statusCode: 400 });
    await expect(verifyFinancing(prisma, est.id, { planNumber: plan.planNumber, option: "no_deposit", approvalNumber: "" })).rejects.toMatchObject({ statusCode: 400 });
    // The CRM route and the field route: the same refusals.
    expect((await verify(est.id, { planNumber: plan.planNumber, option: "with_deposit", approvalNumber: "A" })).body.error).toBe(FINANCING_DEPOSIT_FIRST);
    const fieldEarly = await field("verify", { planNumber: plan.planNumber, option: "with_deposit", approvalNumber: "A" });
    expect(fieldEarly.status).toBe(409);
    expect(fieldEarly.body.error.message).toBe(FINANCING_DEPOSIT_FIRST);
    expect((await field("verify", { planNumber: plan.planNumber, option: "no_deposit", approvalNumber: "" })).status).toBe(400);
    expect(await prisma.financingFee.count({ where: { estimateId: est.id } })).toBe(0);

    // A tech not assigned to the visit cannot reach it at all.
    const stranger = await prisma.technician.create({ data: { name: `${MARK} Tech`, accessToken: `ftier-stranger-${est.id}`, role: "technician" } });
    const denied = await request(app).post(`/health-record/visits/${visit.id}/financing/verify`).set("Authorization", `Bearer ${stranger.accessToken}`)
      .send({ planNumber: plan.planNumber, option: "no_deposit", approvalNumber: "A" });
    expect(denied.status).toBe(403);
    await prisma.technician.delete({ where: { id: stranger.id } });

    // The field verifies (no deposit), sees the status and the plans, and removes it with a reason.
    const info0 = await request(app).get(`/health-record/visits/${visit.id}/payment-info`).set("Authorization", `Bearer ${techToken}`);
    expect(info0.body.data.financingPlans.map((p: { planNumber: string }) => p.planNumber)).toContain(plan.planNumber);
    expect(info0.body.data.financingBlocked).toBeNull(); // the deposit no longer blocks the screen
    expect(JSON.stringify(info0.body)).not.toMatch(/discountRatePct|paymentFactorPct|feeBase/);
    const ok = await field("verify", { planNumber: plan.planNumber, option: "no_deposit", approvalNumber: "FIELD-1" });
    expect(ok.status).toBe(201);
    const info1 = await request(app).get(`/health-record/visits/${visit.id}/payment-info`).set("Authorization", `Bearer ${techToken}`);
    expect(info1.body.data.financingStatus).toMatchObject({ option: "no_deposit", verified: true, approvalNumber: "FIELD-1" });
    expect(info1.body.data.financing).toMatchObject({ planNumber: plan.planNumber });
    expect(info1.body.data.financingPlans).toEqual([]);
    expect((await field("remove", { reason: "" })).status).toBe(400);
    expect((await field("remove", { reason: "Customer changed their mind" })).status).toBe(200);
    expect((await rootOf(est.id)).depositRequired).toBe(true);
    expect((await field("remove", { reason: "again" })).status).toBe(409); // nothing left to remove
  });

  it("the field's 'Email the deposit request' tells the tech when the customer chose no deposit, instead of saying it went", async () => {
    const visit = await makeJob();
    await prisma.visitAssignment.create({ data: { visitId: visit.id, technicianId } });
    const est = await issue({ visitId: visit.id });
    await post(est.token, { choice: `no_deposit|${plans[0].planNumber}` });
    emailMock.sendBrandedEmail.mockClear();
    const res = await request(app).post(`/health-record/visits/${visit.id}/email-payment-request`).set("Authorization", `Bearer ${techToken}`).send({ kind: "deposit" });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/chose to finance the whole balance with no deposit/);
    expect(emailMock.sendBrandedEmail).not.toHaveBeenCalled();
  });

  it("the office clears a customer's choice from the card; refused once the financing is verified", async () => {
    const plan = plans[0];
    const est = await issue({ visitId: (await makeJob()).id });
    await post(est.token, { choice: `no_deposit|${plan.planNumber}` });
    expect((await request(app).post("/financials/financing-choice/clear").send({ estimateId: est.id })).status).toBe(200);
    expect(await rootOf(est.id)).toMatchObject({ financingChoiceOption: null, financingChoicePlan: null, financingChosenAt: null, financingChosenBy: null });
    expect((await request(app).post("/financials/financing-choice/clear").send({ estimateId: est.id })).status).toBe(409); // nothing to clear

    await post(est.token, { choice: `no_deposit|${plan.planNumber}` });
    await verify(est.id, { planNumber: plan.planNumber, option: "no_deposit", approvalNumber: "SYN-CLR" });
    const refused = await request(app).post("/financials/financing-choice/clear").send({ estimateId: est.id });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/remove the verification first/);
  });

  it("while verified, the card paths are closed with the usual reason (the fee only exists on the Synchrony path)", async () => {
    const plan = plans[0];
    const est = await issue({ visitId: (await makeJob()).id });
    await verify(est.id, { planNumber: plan.planNumber, option: "no_deposit", approvalNumber: "SYN-CLOSED" });
    const cash = await record({ amount: 10, method: "check", kind: "final", estimateId: est.id, customerId });
    expect(cash.status).toBe(409);
    expect(cash.body.error).toContain(FINANCING_IN_PROGRESS);
    // Remove it and the rails reopen.
    const fee = await prisma.financingFee.findFirstOrThrow({ where: { estimateId: est.id, removedAt: null } });
    await removeFinancingFee(prisma, fee.id, "test cleanup");
  });
});

// ─── Review fixes (2026-11-28) ───────────────────────────────────────────────────────────────

describe("the choice is COLLAPSED until the customer asks for it - the normal flow never advertises the 3% (Kyle, 2026-11-28)", () => {
  const openingTag = (html: string) => /<details class="box fchoice" id="finance"[^>]*>/.exec(html)?.[0] ?? "";
  const ordinary = () => renderEstimatePage(pageEstimate());
  const signedNoChoice = () =>
    renderEstimatePage(
      pageEstimate({ status: "signed", signedAt: new Date("2026-08-21T10:00:00Z"), signerName: "P H", selectedOptions: ["A"] }),
      { deposit: { due: 272.18, required: true, satisfied: false, paidInFull: false, payUrl: "https://example.test/pay/tok?type=deposit" } },
    );

  it("an ordinary unsigned estimate and a signed one with no choice: the panel is a closed <details>, and 'Save 3%' / '3% off' appear only inside it", () => {
    for (const html of [ordinary(), signedNoChoice()]) {
      const tag = openingTag(html);
      expect(tag).not.toBe("");
      expect(tag).not.toMatch(/\bopen\b/);
      // The always-visible control is just the words "Finance this project".
      expect(html).toMatch(/<details class="box fchoice" id="finance"[^>]*>\s*<summary>Finance this project<\/summary>/);
      // WHOLE PAGE, no cut-out: every 3% mention sits between the opening tag and the panel's own closing form tag.
      const start = html.indexOf(tag);
      const end = html.indexOf("</form>", start);
      const outside = html.slice(0, start) + html.slice(end);
      expect(outside).not.toMatch(/Save 3%|3% off|deposit discount/i);
      expect(html.slice(start, end)).toContain("Save 3%");
    }
  });

  it("opens by itself only for a saved choice or a refusal, and a small script opens it when the customer arrives on #finance", () => {
    expect(openingTag(renderEstimatePage(pageEstimate({ financingChoiceOption: "no_deposit", financingChoicePlan: "964" })))).toMatch(/\bopen\b/);
    expect(openingTag(renderEstimatePage(pageEstimate(), { financeError: "Choose one of the plans shown." }))).toMatch(/\bopen\b/);
    for (const html of [ordinary(), signedNoChoice()]) {
      expect(html).toContain('location.hash === "#finance"');
      expect(html).toContain("p.open = true");
    }
  });
});

describe("the email buttons go to #finance only where the page shows the choice panel", () => {
  const profile = { financingUrl: "https://synchrony.example/apply" };
  const base = { token: "a".repeat(64), changeOrderForId: null as string | null, options: [{ option: "A" }] };
  it("a root with frozen active plans and options -> the estimate page at #finance; anything else keeps Synchrony's address", () => {
    expect(financingButtonUrl({ ...base, financingPlansJson: snapshot(secretPlans()) }, profile)).toMatch(/\/e\/a{64}#finance$/);
    expect(financingButtonUrl({ ...base, financingPlansJson: null }, profile)).toBe(profile.financingUrl);
    expect(financingButtonUrl({ ...base, financingPlansJson: snapshot(secretPlans().map((p) => ({ ...p, active: false }))) }, profile)).toBe(profile.financingUrl);
    expect(financingButtonUrl({ ...base, options: [], financingPlansJson: snapshot(secretPlans()) }, profile)).toBe(profile.financingUrl);
    expect(financingButtonUrl({ ...base, changeOrderForId: "root-1", financingPlansJson: snapshot(secretPlans()) }, profile)).toBe(profile.financingUrl);
  });

  it("the financing-link email for an estimate issued before plans were frozen links straight to Synchrony", async () => {
    const old = await issue({ signed: false, plansJson: null });
    emailMock.sendBrandedEmail.mockClear();
    expect(await sendFinancingEmail(prisma, old.id)).toMatchObject({ ok: true });
    const { financingUrl } = await getCompanyProfile();
    expect(lastEmail().bodyHtml).toContain(financingUrl);
    expect(lastEmail().bodyHtml).not.toContain("#finance");
  });
});

describe("with deposit is measured against the deposit actually OWED, not a third of every billed document", () => {
  it("root $425 (deposit on) + a signed change order $425 (deposit off, the default): paying the owed $141.67 is enough to verify WITH deposit", async () => {
    const plan = plans[0];
    const root = await issue({ visitId: (await makeJob()).id });
    await issue({ changeOrderForId: root.id, depositRequired: false });
    const s0 = (await summaryOf(root.id))!;
    expect(s0).toMatchObject({ billedTotal: 850, depositDue: 141.67 });
    // Unpaid: refused.
    expect((await financingOptionsFor(prisma, root.id)).withDepositBlockedReason).toBe(FINANCING_DEPOSIT_FIRST);
    expect((await verify(root.id, { planNumber: plan.planNumber, option: "with_deposit", approvalNumber: "A" })).status).toBe(409);

    expect((await depositOn(root.id, 141.67)).status).toBe(201);
    expect((await summaryOf(root.id))!.depositSatisfied).toBe(true);
    expect((await financingOptionsFor(prisma, root.id)).withDepositBlockedReason).toBeNull();
    const applied = await verify(root.id, { planNumber: plan.planNumber, option: "with_deposit", approvalNumber: "SYN-CO-1" });
    expect(applied.status).toBe(201);
    expect(applied.body.depositDiscount).toBe(25.5); // 3% of the whole $850 job
  });

  it("with NO document requiring a deposit, 'with deposit' still needs a third of the job in real money", async () => {
    const plan = plans[0];
    const root = await issue({ visitId: (await makeJob()).id, depositRequired: false });
    expect((await verify(root.id, { planNumber: plan.planNumber, option: "with_deposit", approvalNumber: "A" })).body.error).toBe(FINANCING_DEPOSIT_FIRST);
    expect((await depositOn(root.id, 141.67)).status).toBe(201);
    expect((await verify(root.id, { planNumber: plan.planNumber, option: "with_deposit", approvalNumber: "A" })).status).toBe(201);
  });
});

describe("a no-deposit verification unticks EVERY document of the invoice that requires a deposit, and removing it ticks each back", () => {
  it("root AND a signed change order both ticked, nothing paid: both come off, the job leaves awaiting-deposit, and the Synchrony payment is accepted", async () => {
    const plan = plans[0];
    const visit = await makeJob();
    const root = await issue({ visitId: visit.id });
    const co = await issue({ changeOrderForId: root.id, depositRequired: true });
    expect((await summaryOf(root.id))).toMatchObject({ depositRequired: true, depositDue: 283.33 });
    const applied = await verify(root.id, { planNumber: plan.planNumber, option: "no_deposit", approvalNumber: "SYN-MULTI" });
    expect(applied.status).toBe(201);
    expect((await rootOf(root.id)).depositRequired).toBe(false);
    expect((await rootOf(co.id)).depositRequired).toBe(false);
    expect((await summaryOf(root.id))).toMatchObject({ depositRequired: false, depositSatisfied: true });
    expect((await awaiting()).find((r) => r.visitId === visit.id)).toBeUndefined();
    const fee = await prisma.financingFee.findUniqueOrThrow({ where: { id: applied.body.id } });
    expect([...fee.depositUntickedIds].sort()).toEqual([root.id, co.id].sort());
    await expect(recordSynchronyPayment(prisma, { estimateId: root.id, authNumber: "SYN-AUTH-MULTI" })).resolves.toBeTruthy();
  });

  it("removing the verification ticks both back; and with only a CHANGE ORDER ticked, just it is unticked and ticked back (the root's own off stays off)", async () => {
    const plan = plans[0];
    const root = await issue({ visitId: (await makeJob()).id });
    const co = await issue({ changeOrderForId: root.id, depositRequired: true });
    const a = await verify(root.id, { planNumber: plan.planNumber, option: "no_deposit", approvalNumber: "SYN-MULTI-2" });
    expect((await removeVerification(a.body.id, "customer changed their mind")).status).toBe(200);
    expect((await rootOf(root.id)).depositRequired).toBe(true);
    expect((await rootOf(co.id)).depositRequired).toBe(true);

    const root2 = await issue({ visitId: (await makeJob()).id, depositRequired: false });
    const co2 = await issue({ changeOrderForId: root2.id, depositRequired: true });
    const b = await verify(root2.id, { planNumber: plan.planNumber, option: "no_deposit", approvalNumber: "SYN-CO-ONLY" });
    expect(b.status).toBe(201);
    expect((await rootOf(co2.id)).depositRequired).toBe(false);
    expect((await summaryOf(root2.id))).toMatchObject({ depositRequired: false, depositSatisfied: true });
    expect((await removeVerification(b.body.id, "undo")).status).toBe(200);
    expect((await rootOf(co2.id)).depositRequired).toBe(true);
    expect((await rootOf(root2.id)).depositRequired).toBe(false); // it was off before; it stays off
  });
});

describe("the field payment screen is the SAME tool as the CRM card (one set of facts from the server)", () => {
  it("payment-info sends the with-deposit refusal and each plan's finished figures (no rate); the in-progress block carries the 3%; the choice can be cleared from the field", async () => {
    const plan = plans[0];
    const visit = await makeJob();
    await prisma.visitAssignment.create({ data: { visitId: visit.id, technicianId } });
    const est = await issue({ visitId: visit.id });
    const info = () => request(app).get(`/health-record/visits/${visit.id}/payment-info`).set("Authorization", `Bearer ${techToken}`);
    const field = (path: string, body: Record<string, unknown> = {}) =>
      request(app).post(`/health-record/visits/${visit.id}/financing/${path}`).set("Authorization", `Bearer ${techToken}`).send(body);

    // Deposit unpaid: the form can grey "with deposit" with the CRM card's own sentence, and show the figures.
    const before = (await info()).body.data;
    expect(before.financingWithDepositBlocked).toBe(FINANCING_DEPOSIT_FIRST);
    const row = before.financingPlans.find((p: { planNumber: string }) => p.planNumber === plan.planNumber);
    const crm = (await request(app).get(`/financials/financing-fees/options?estimateId=${est.id}`)).body.options.find((o: { planNumber: string }) => o.planNumber === plan.planNumber);
    expect(row).toMatchObject({ withDeposit: crm.withDeposit, noDeposit: crm.noDeposit });
    expect(JSON.stringify(before)).not.toMatch(/discountRatePct|paymentFactorPct|feeBase/);

    // Clear the customer's choice from the field.
    await post(est.token, { choice: `no_deposit|${plan.planNumber}` });
    expect((await info()).body.data.financingStatus).toMatchObject({ option: "no_deposit", verified: false });
    expect((await field("clear-choice")).status).toBe(200);
    expect((await info()).body.data.financingStatus).toBeNull();
    expect((await field("clear-choice")).status).toBe(409); // nothing left to clear

    // With the deposit in, verified from the field: the in-progress block carries the 3% line.
    expect((await depositOn(est.id)).status).toBe(201);
    expect((await info()).body.data.financingWithDepositBlocked).toBeNull();
    expect((await field("verify", { planNumber: plan.planNumber, option: "with_deposit", approvalNumber: "FIELD-3PCT" })).status).toBe(201);
    const after = (await info()).body.data;
    expect(after.financing.depositDiscount).toBe(12.75);
    expect(round2(after.financing.fee - after.financing.depositDiscount + 283.33)).toBe(after.balance);
    // Verified: clearing a choice is refused (remove the verification first).
    expect((await field("clear-choice")).status).toBe(409);
  });
});

// ─── 9. The route is rate-limited ────────────────────────────────────────────────────────────

describe("POST /e/:token/finance is rate-limited PER ESTIMATE TOKEN (not per IP)", () => {
  it("one estimate's budget runs out at 20 a minute; another estimate, and junk-token spam, are untouched (Railway's shared edge IP must not lock out customers)", async () => {
    const est = await issue({ signed: false });
    const other = await issue({ signed: false });
    const junk = "f".repeat(64);
    // Junk-token spam from the same client fills only the junk token's bucket...
    const junkStatuses: number[] = [];
    for (let i = 0; i < 25; i += 1) junkStatuses.push((await post(junk, { choice: "with_deposit|965" })).status);
    expect(junkStatuses).toContain(429);
    // ...so a real customer's press still saves the choice and goes on to Synchrony.
    expect((await post(est.token, { choice: "with_deposit|965" })).status).toBe(303);
    // The estimate's own budget: 20 a minute, then 429, and a different estimate is not caught by it.
    const statuses: number[] = [];
    for (let i = 0; i < 25; i += 1) statuses.push((await post(est.token, { choice: "with_deposit|965" })).status);
    expect(statuses).toContain(429);
    expect((await post(other.token, { choice: "with_deposit|965" })).status).toBe(303);
  });

  it("pressing the same choice again writes nothing more: one financing_chosen event for a repeated option and plan", async () => {
    const est = await issue({ signed: false });
    for (let i = 0; i < 3; i += 1) expect((await post(est.token, { choice: "with_deposit|965" })).status).toBe(303);
    expect(await prisma.issuedEstimateEvent.count({ where: { estimateId: est.id, type: "financing_chosen" } })).toBe(1);
    expect((await post(est.token, { choice: "no_deposit|965" })).status).toBe(303);
    expect(await prisma.issuedEstimateEvent.count({ where: { estimateId: est.id, type: "financing_chosen" } })).toBe(2);
  });

  it("the hop to Synchrony sends no Referer: the redirect carries Referrer-Policy no-referrer (the request URL holds the token)", async () => {
    const est = await issue({ signed: false });
    const res = await post(est.token, { choice: "with_deposit|965" });
    expect(res.status).toBe(303);
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
  });
});

// ─── 10. The token stays out of the access log ──────────────────────────────────────────────

describe("the finance route's token is redacted from the access log like every other customer link", () => {
  it("/e/<token>/finance (with or without the /api prefix) logs as /e/<token>/finance", async () => {
    const { redactPath } = await import("../src/middleware/accessLog");
    const token = randomBytes(32).toString("hex");
    expect(redactPath(`/e/${token}/finance`)).toBe("/e/<token>/finance");
    expect(redactPath(`/api/e/${token}/finance`)).toBe("/api/e/<token>/finance");
  });
});
