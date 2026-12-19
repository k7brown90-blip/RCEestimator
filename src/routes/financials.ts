/**
 * Financials — the dedicated money tab. (Kyle, 2026-08-25: "a new tab dedicated
 * to financial tracking of each job that will produce necessary accounting
 * reports for the company, I will enter all company bills and rolling costs and
 * revenue in here.")
 *
 * Mounted behind the operator session like every other CRM surface.
 *
 * The ledger it reads is deliberately what already exists plus two new tables:
 * - REVENUE: signed invoices (IssuedEstimate, billed totals — accrual view) and
 *   Payment rows (Stripe webhook + hand-recorded cash/checks — cash view).
 *   Both are shown; they answer different questions.
 * - EXPENSES (Kyle, 2026-09-19, "the P.O. is the money" — THE CHARGE IS THE
 *   MONEY, THE RECEIPT IS PROOF): card charges (CardSpend), amounts typed on a
 *   P.O. marked not-on-card, CompanyBill rows (recurring bills expanded month
 *   by month), Stripe fees, and — since 2026-09-21 — PAYROLL: wages from the
 *   hours ledger (shift + uncovered job time × frozen rates, overtime included)
 *   plus commissions, in the month the hours were worked / the commission was
 *   earned (services/payrollLedger.ts says why), and — since 2026-09-21 — BANK
 *   LINES classified as expenses (ACH, autopay, checks and debit-card money out
 *   of Chase, from the statements Kyle uploads; services/bankStatements.ts).
 *   A bank line classified as a transfer (a set-aside, the Stripe sweep) or as
 *   already counted (payroll, a typed P.O. amount, a scheduled bill, a recorded
 *   payment) adds NOTHING — that is how the same dollar cannot land twice.
 *   Receipt.amount contributes nothing; no figure is counted twice because
 *   nothing decides between a receipt and a charge, and job profitability's
 *   per-job labour line is a view of the same hours, never added here.
 *
 * All four reports Kyle asked for: monthly P&L, expenses by category, job
 * profitability, and the tax-year CSV export.
 */

import express from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { asyncHandler, readParam } from "../lib/routeHelpers";
import { hasKylePower, requireKylePower } from "../middleware/kylePowers";
import { CRM_POWERS } from "../../shared/crmPowers";
import { fullBillOf, stripeConfigured } from "../services/stripePayments";
import { groupSignedRows, INVOICE_DOC_SELECT, invoiceRootId, LIVE_SIGNED, rollupInvoice, type InvoiceDocRow } from "../services/invoiceGroup";
import { chainChildrenByJob, getLaborRate, materialCostForJobs, mergeCostableChain } from "../services/jobCosting";
import { emptyProcessingCosts, processingCostsForJobs } from "../services/jobProcessingCosts";
import { payrollForYear, type PayrollYear } from "../services/payrollLedger";
import { billMonthKey, billMonthsInYear, cardConfirmedBillMonths, monthKeyOf } from "../services/companyBills";
import { bankExpenseRowsForYear, bankQueueSummary, type BankExpenseRow, type BankQueueSummary } from "../services/bankLedger";
import { readBalances } from "../services/cardSpend";
import { TreasuryError, executeSweep, readSweep, stripeFeeRows } from "../services/treasury";
import type { StripeFeeRow } from "../services/treasury";
import { createLedgerReplay } from "../services/inventory";
import { NOT_VOID, PaymentVoidError, VOID_REASON_MAX, voidPayment } from "../services/paymentVoid";
import { MONEY_METHOD_WHERE } from "../services/nonMoneyPayments";
import { WriteOffError, writeOffBalance } from "../services/writeOff";
import { WRITE_OFF_METHOD, WRITE_OFF_NOTE_MAX, WRITE_OFF_OTHER_MAX, WRITE_OFF_REASON_KEYS } from "../../shared/writeOff";
import { actorNameOf } from "../lib/actorName";
import { isUnlistedRefundId } from "../services/paymentRefunds";
import {
  activeFinancingFeeFor, activeFinancingFeesByRoot, clearFinancingChoice, FEE_REMOVE_REASON_MAX, feeDollarsOf, FINANCING_AUTH_MAX, FINANCING_IN_PROGRESS,
  FinancingFeeError, financingInProgress, financingOptionsFor, recordSynchronyPayment, removeFinancingFee, synchronyCutRows, verifyFinancing,
} from "../services/financingFee";
import { recordObservationsForReceipt, summarizeObservationsByMaterial } from "../services/materialPriceObservations";
import { emitHubEventSafe } from "../services/hubEvents";
import {
  EXCLUDE_TEST_ACCOUNT,
  EXCLUDE_TEST_CARD_SPEND,
  EXCLUDE_TEST_CUSTOMER,
  EXCLUDE_TEST_PAYER,
  testVisitIds,
} from "../services/accountSpine";

export const financialsRouter = express.Router();

// ── Company bills ────────────────────────────────────────────────────────────

const billSchema = z.object({
  name: z.string().trim().min(1).max(200),
  category: z.enum(["overhead", "insurance", "vehicle", "software", "marketing", "other"]).default("overhead"),
  amount: z.number().positive(),
  cadence: z.enum(["one_time", "weekly", "monthly", "quarterly", "annual"]),
  billDate: z.string().optional(),  // one_time
  startDate: z.string().optional(), // recurring
  endDate: z.string().nullable().optional(),
  notes: z.string().trim().max(1000).optional(),
});

financialsRouter.get("/bills", asyncHandler(async (_req, res) => {
  const bills = await prisma.companyBill.findMany({ orderBy: [{ cadence: "asc" }, { name: "asc" }] });
  res.json(bills);
}));

financialsRouter.post("/bills", asyncHandler(async (req, res) => {
  const body = billSchema.parse(req.body);
  if (body.cadence === "one_time" && !body.billDate) {
    res.status(400).json({ error: "A one-time bill needs its billDate." });
    return;
  }
  if (body.cadence !== "one_time" && !body.startDate) {
    res.status(400).json({ error: "A recurring bill needs a startDate." });
    return;
  }
  const bill = await prisma.companyBill.create({
    data: {
      name: body.name,
      category: body.category,
      amount: body.amount,
      cadence: body.cadence,
      billDate: body.billDate ? new Date(body.billDate) : null,
      startDate: body.startDate ? new Date(body.startDate) : null,
      endDate: body.endDate ? new Date(body.endDate) : null,
      notes: body.notes ?? null,
    },
  });
  res.status(201).json(bill);
}));

financialsRouter.patch("/bills/:id", asyncHandler(async (req, res) => {
  const body = billSchema.partial().parse(req.body);
  const bill = await prisma.companyBill.update({
    where: { id: readParam(req, "id") },
    data: {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.category !== undefined ? { category: body.category } : {}),
      ...(body.amount !== undefined ? { amount: body.amount } : {}),
      ...(body.cadence !== undefined ? { cadence: body.cadence } : {}),
      ...(body.billDate !== undefined ? { billDate: body.billDate ? new Date(body.billDate) : null } : {}),
      ...(body.startDate !== undefined ? { startDate: body.startDate ? new Date(body.startDate) : null } : {}),
      ...(body.endDate !== undefined ? { endDate: body.endDate ? new Date(body.endDate) : null } : {}),
      ...(body.notes !== undefined ? { notes: body.notes ?? null } : {}),
    },
  });
  res.json(bill);
}));

financialsRouter.delete("/bills/:id", asyncHandler(async (req, res) => {
  await prisma.companyBill.delete({ where: { id: readParam(req, "id") } });
  res.status(204).end();
}));

// ── Payments ─────────────────────────────────────────────────────────────────

financialsRouter.get("/payments", asyncHandler(async (req, res) => {
  const year = Number(req.query.year) || new Date().getFullYear();
  const payments = await prisma.payment.findMany({
    where: { createdAt: { gte: new Date(`${year}-01-01`), lt: new Date(`${year + 1}-01-01`) } },
    orderBy: { createdAt: "desc" },
    // Each Stripe refund recorded against the row (2026-10-09, ruling 7) rides along so the
    // ledger row can say "Refunded $X on <date>".
    include: { customer: { select: { id: true, name: true } }, refunds: { orderBy: { refundedAt: "asc" } } },
  });
  res.json(payments);
}));

/**
 * Hand-recorded cash/check payments. Stripe rows only ever arrive via webhook.
 *
 * Two payers (Kyle, 2026-09-10: "Patricia's warranty portion of the job is not
 * getting tracked and doesn't have a system to record its payment to that job
 * when that check comes in"). `payer: "warranty"` records the warranty
 * company's check against the covered amount on the estimate's claim — it
 * needs a claim, cannot exceed what the company still owes, stamps the claim's
 * received/deposited dates and check number with an event, and never reduces
 * the homeowner's balance. The homeowner is not emailed about it.
 */
financialsRouter.post("/payments", asyncHandler(async (req, res) => {
  const body = z.object({
    amount: z.number().positive(),
    // Methods the system can't detect (Kyle, 2026-08-25: "when they write a
    // check or do another form of payment that the system can't detect like
    // cash or zelle"). Stripe rows only ever arrive via the webhook. "ach" is
    // how a warranty company pays when it does not mail a check. "synchrony"
    // (2026-10-09, Phase 6 Unit 6A) is the financed balance — it needs the
    // financing fee on the invoice and Synchrony's authorization number, and is
    // written by services/financingFee.ts recordSynchronyPayment, below.
    method: z.enum(["cash", "check", "zelle", "ach", "other", "synchrony"]),
    /** Synchrony only: the plan the fee was added for (checked against the fee) and the authorization number. */
    planNumber: z.string().trim().max(12).optional(),
    authNumber: z.string().trim().max(FINANCING_AUTH_MAX).optional(),
    // deposit satisfies the scheduling gate (Kyle, 2026-08-25).
    kind: z.enum(["deposit", "final", "other"]).default("other"),
    // Whose money (Kyle, 2026-09-10): the homeowner's, or the warranty company's.
    payer: z.enum(["customer", "warranty"]).default("customer"),
    checkNumber: z.string().trim().max(40).nullable().optional(),
    customerId: z.string().optional(),
    estimateId: z.string().optional(),
    visitId: z.string().optional(),
    note: z.string().trim().max(500).optional(),
    paidAt: z.string().optional(),
  }).parse(req.body);

  if (body.method === "synchrony") {
    if (body.payer === "warranty") {
      res.status(400).json({ error: "A warranty company does not pay through Synchrony — record its check or ACH instead." });
      return;
    }
    if (!body.estimateId) {
      res.status(400).json({ error: "A Synchrony payment is recorded against the invoice that was financed." });
      return;
    }
    try {
      const payment = await recordSynchronyPayment(prisma, {
        estimateId: body.estimateId,
        amount: body.amount,
        planNumber: body.planNumber,
        authNumber: body.authNumber ?? "",
        paidAt: body.paidAt ? new Date(body.paidAt) : undefined,
        note: body.note ?? null,
        customerId: body.customerId ?? null,
        visitId: body.visitId ?? null,
      });
      // The customer's receipt — the same document every other payment sends (Kyle, 2026-08-25).
      const { sendPaymentReceiptEmail } = await import("../services/paymentReceipts");
      sendPaymentReceiptEmail(prisma, payment.id).catch((err) =>
        console.error("[financials] receipt email failed:", err));
      res.status(201).json(payment);
    } catch (err) {
      if (err instanceof FinancingFeeError) { res.status(err.statusCode).json({ error: err.message }); return; }
      throw err;
    }
    return;
  }

  if (body.payer === "warranty") {
    if (!body.estimateId) {
      res.status(400).json({ error: "A warranty payment must be recorded against an estimate with a warranty claim." });
      return;
    }
    const { paymentSummary, parseWarrantyJson } = await import("../services/stripePayments");
    const est = await prisma.issuedEstimate.findUnique({
      where: { id: body.estimateId },
      select: { id: true, number: true, customerId: true, jobVisitId: true, visitId: true, warrantyJson: true },
    });
    if (!est) { res.status(404).json({ error: "Estimate not found." }); return; }
    const claim = parseWarrantyJson(est.warrantyJson);
    if (!claim) {
      res.status(400).json({ error: `No warranty claim is recorded on ${est.number} — set the coverage before recording the warranty company's payment.` });
      return;
    }
    const before = (await paymentSummary(prisma, est.id, "https://unused.invalid"))!;
    const owed = before.warranty?.balance ?? 0;
    if (body.amount > owed + 0.01) {
      res.status(409).json({
        error: `$${body.amount.toFixed(2)} is more than ${claim.company} still owes on ${est.number} ($${owed.toFixed(2)} of $${(before.warranty?.covered ?? 0).toFixed(2)} covered).`,
      });
      return;
    }
    const paidAt = body.paidAt ? new Date(body.paidAt) : new Date();
    const checkNumber = body.checkNumber?.trim() || null;
    // The claim's own record: received + deposited stamp to the paid date, the
    // check number lands on the claim, and the trail says so.
    const next = {
      ...claim,
      receivedAt: claim.receivedAt ?? paidAt.toISOString(),
      depositedAt: paidAt.toISOString(),
      checkNumber: checkNumber ?? claim.checkNumber,
      events: [
        ...claim.events,
        {
          at: new Date().toISOString(),
          actor: "human:crm-session",
          kind: "payment",
          detail: `$${body.amount.toFixed(2)} ${body.method}${checkNumber ? ` #${checkNumber}` : ""} received ${paidAt.toISOString().slice(0, 10)}`,
          ...(body.note ? { reason: body.note } : {}),
        },
      ],
    };
    const payment = await prisma.$transaction(async (tx) => {
      const row = await tx.payment.create({
        data: {
          amount: body.amount,
          method: body.method,
          kind: body.kind === "deposit" ? "final" : body.kind, // the ⅓ deposit is the homeowner's concept
          payer: "warranty",
          checkNumber,
          status: "paid",
          customerId: body.customerId ?? est.customerId,
          estimateId: est.id,
          visitId: body.visitId ?? est.jobVisitId ?? est.visitId ?? null,
          note: body.note ?? null,
          paidAt,
        },
      });
      await tx.issuedEstimate.update({ where: { id: est.id }, data: { warrantyJson: JSON.stringify(next) } });
      await tx.issuedEstimateEvent.create({
        data: {
          estimateId: est.id,
          type: "warranty_payment",
          actor: "human:crm-session",
          detail: `${claim.company} paid $${body.amount.toFixed(2)} by ${body.method}${checkNumber ? ` #${checkNumber}` : ""} on claim ${claim.claimNumber}`,
        },
      });
      return row;
    });
    // The agents hear of a recorded payment (work order agent-team, BA6): the warranty company's check too.
    void emitHubEventSafe({ type: "payment.received", paymentId: payment.id });
    const after = (await paymentSummary(prisma, est.id, "https://unused.invalid"))!;
    const { logSystemEvent } = await import("../services/systemEvents");
    logSystemEvent(
      "info",
      "financials",
      `Warranty payment received — $${body.amount.toFixed(2)} from ${claim.company} on ${est.number} (claim ${claim.claimNumber}); ` +
        `warranty balance $${(after.warranty?.balance ?? 0).toFixed(2)}, homeowner balance $${after.balance.toFixed(2)}` +
        `${after.fullyPaid ? " — invoice fully paid" : ""}`,
      { paymentId: payment.id, estimateId: est.id },
    );
    // Nothing goes to the homeowner about the warranty share — unless this check closed the
    // whole invoice and the homeowner's own balance is already zero, in which case the existing
    // paid-in-full receipt is the one document that says "everything on this job is settled".
    if (after.fullyPaid && after.balance <= 0.01) {
      const { sendPaymentReceiptEmail } = await import("../services/paymentReceipts");
      sendPaymentReceiptEmail(prisma, payment.id).catch((err) =>
        console.error("[financials] receipt email failed:", err));
    }
    res.status(201).json(payment);
    return;
  }

  // ONE INVOICE, ONE PAYMENT (Kyle, 2026-09-20): money named against a change order is
  // recorded on the ROOT invoice it joined, so a later void of that change order never carries
  // the invoice's money away with it.
  const rootEstimateId = body.estimateId ? await invoiceRootId(prisma, body.estimateId) : null;
  // THE FEE ONLY EXISTS ON THE SYNCHRONY PATH (Kyle, 2026-10-08; services/financingFee.ts): while
  // a financing fee is applied AND NOT YET PAID, the balance carries it and no other rail may close
  // the invoice — a check for the plain balance would leave the fee owing. The panel greys these
  // with the same reason; this is the server's half of that rule. Remove the fee first, with a
  // reason. Once the Synchrony payment is recorded the fee is locked and PAID — whatever is still
  // owed after that (a deposit check that bounced and was voided) is plain invoice money, and this
  // rail is open for it (review finding, 2026-10-09: the lock used to close every rail too, and the
  // only way to collect a voided deposit was to void real Synchrony money).
  if (rootEstimateId) {
    const fee = await activeFinancingFeeFor(prisma, [rootEstimateId]);
    if (fee && financingInProgress({ financingFee: fee })) {
      res.status(409).json({ error: `${FINANCING_IN_PROGRESS} — remove the financing verification first to record a ${body.method} payment.` });
      return;
    }
  }
  const payment = await prisma.payment.create({
    data: {
      amount: body.amount,
      method: body.method,
      kind: body.kind,
      payer: "customer",
      checkNumber: body.checkNumber?.trim() || null,
      status: "paid",
      customerId: body.customerId ?? null,
      estimateId: rootEstimateId,
      visitId: body.visitId ?? null,
      note: body.note ?? null,
      paidAt: body.paidAt ? new Date(body.paidAt) : new Date(),
    },
  });
  // The agents hear of a recorded payment (work order agent-team, BA6). Fire-and-forget.
  void emitHubEventSafe({ type: "payment.received", paymentId: payment.id });
  // A recorded cash/check tied to an invoice emails the customer their receipt
  // too (Kyle, 2026-08-25) — same document either way the money arrived.
  if (payment.estimateId) {
    const { sendPaymentReceiptEmail } = await import("../services/paymentReceipts");
    sendPaymentReceiptEmail(prisma, payment.id).catch((err) =>
      console.error("[financials] receipt email failed:", err));
  }
  res.status(201).json(payment);
}));

/**
 * WRITE OFF A BALANCE (Grok team request, Kyle-approved 2026-12-13; services/writeOff.ts holds every rule).
 * CRM only, behind the `write_off_balances` power - Kyle holds it and grants it to an owner or admin login; the
 * login's role is never consulted and the AI admin never passes. NO technician route, and none may be added.
 * It sends the customer nothing: no receipt (unlike the hand-payment routes above), no text, no hub event.
 * Body { estimateId, amount, reason, otherText?, note? }; 400 bad amount/reason, 404, 409 more than the balance
 * or financing in progress.
 */
financialsRouter.post("/payments/write-off", requireKylePower("write_off_balances"), asyncHandler(async (req, res) => {
  const body = z.object({
    estimateId: z.string().min(1),
    amount: z.number().finite(),
    reason: z.enum(WRITE_OFF_REASON_KEYS, { message: "Pick a reason for the write-off." }),
    otherText: z.string().max(WRITE_OFF_OTHER_MAX).nullish(),
    note: z.string().max(WRITE_OFF_NOTE_MAX).nullish(),
  }).parse(req.body ?? {});
  try {
    const payment = await writeOffBalance(prisma, {
      estimateId: body.estimateId,
      amount: body.amount,
      reasonKey: body.reason,
      otherText: body.otherText,
      note: body.note,
      actorName: await actorNameOf(req),
    });
    res.status(201).json(payment);
  } catch (err) {
    if (err instanceof WriteOffError) { res.status(err.statusCode).json({ error: err.message }); return; }
    throw err;
  }
}));

/**
 * Void a recorded payment (Kyle, 2026-10-08, decision 11: administrator only, reason required,
 * row kept and marked, audit trail). THE CRM SESSION IS THE ADMINISTRATOR — this router sits
 * behind pinAuthMiddleware, and there is deliberately no technician route for it
 * (services/paymentVoid.ts). A Stripe row is refused: a card payment is refunded in Stripe.
 */
financialsRouter.post("/payments/:id/void", asyncHandler(async (req, res) => {
  const body = z.object({ reason: z.string().max(VOID_REASON_MAX).optional() }).parse(req.body ?? {});
  const paymentId = readParam(req, "id");
  // REVERSING A WRITE-OFF IS THIS SAME VOID (2026-12-13, one tool for one task) - on a write_off row it needs the same
  // power that wrote it off. Every other row keeps exactly the behaviour it had.
  const target = await prisma.payment.findUnique({ where: { id: paymentId }, select: { method: true } });
  const reversingWriteOff = target?.method === WRITE_OFF_METHOD;
  if (reversingWriteOff && !hasKylePower(req, "write_off_balances")) {
    res.status(403).json({ error: CRM_POWERS.write_off_balances.reason });
    return;
  }
  try {
    const voided = await voidPayment(prisma, paymentId, body.reason ?? "", reversingWriteOff ? await actorNameOf(req) : undefined);
    res.json({ ok: true, ...voided });
  } catch (err) {
    if (err instanceof PaymentVoidError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    throw err;
  }
}));

// ── The financing fee (Kyle, 2026-10-08, decisions 7, 8, 12; Phase 6 Unit 6A) ────────────────
//
// CRM only, behind pinAuthMiddleware like the void route: the office applies the fee when the
// balance is going through Synchrony, and removes it with a reason until the Synchrony payment is
// recorded. services/financingFee.ts holds every rule; these are thin.

const sendFeeError = (res: express.Response, err: unknown): boolean => {
  if (err instanceof FinancingFeeError) { res.status(err.statusCode).json({ error: err.message }); return true; }
  return false;
};

/** What "Verify financing" shows: the balance, the customer's choice, each plan's figures for each option, and why it is blocked if it is. */
financialsRouter.get("/financing-fees/options", asyncHandler(async (req, res) => {
  const estimateId = typeof req.query.estimateId === "string" ? req.query.estimateId : "";
  if (!estimateId) { res.status(400).json({ error: "estimateId is required." }); return; }
  try {
    res.json(await financingOptionsFor(prisma, estimateId));
  } catch (err) {
    if (sendFeeError(res, err)) return;
    throw err;
  }
}));

/**
 * "Verify financing" (Kyle, 2026-11-28; it was "Add the financing fee") — the option, the plan and
 * Synchrony's approval number, in one step. The approval number is REQUIRED and capped like the
 * authorization number; the option is one of the two the customer is offered. services/financingFee.ts
 * verifyFinancing holds every rule (the deposit must be in for "with deposit"; "no deposit" switches
 * "Deposit required" off).
 */
financialsRouter.post("/financing-fees", asyncHandler(async (req, res) => {
  const body = z.object({
    estimateId: z.string().min(1),
    planNumber: z.string().trim().min(1).max(12),
    option: z.enum(["with_deposit", "no_deposit"]),
    approvalNumber: z.string().trim().min(1, "Type Synchrony's approval number to verify the financing.").max(FINANCING_AUTH_MAX, `Keep the approval number under ${FINANCING_AUTH_MAX} characters.`),
  }).parse(req.body ?? {});
  try {
    res.status(201).json(await verifyFinancing(prisma, body.estimateId, { planNumber: body.planNumber, option: body.option, approvalNumber: body.approvalNumber }));
  } catch (err) {
    if (sendFeeError(res, err)) return;
    throw err;
  }
}));

/** "Clear the customer's choice" — the office's way out of a choice (refused once the financing is verified). */
financialsRouter.post("/financing-choice/clear", asyncHandler(async (req, res) => {
  const body = z.object({ estimateId: z.string().min(1) }).parse(req.body ?? {});
  try {
    await clearFinancingChoice(prisma, body.estimateId);
    res.json({ ok: true });
  } catch (err) {
    if (sendFeeError(res, err)) return;
    throw err;
  }
}));

/** "Remove verification" — reason required; refused once a Synchrony payment is recorded against it. */
financialsRouter.post("/financing-fees/:id/remove", asyncHandler(async (req, res) => {
  const body = z.object({ reason: z.string().max(FEE_REMOVE_REASON_MAX).optional() }).parse(req.body ?? {});
  try {
    res.json({ ok: true, ...(await removeFinancingFee(prisma, readParam(req, "id"), body.reason ?? "")) });
  } catch (err) {
    if (sendFeeError(res, err)) return;
    throw err;
  }
}));

// ── Report machinery ─────────────────────────────────────────────────────────

/**
 * The bill schedule rule lives in services/companyBills.ts since 2026-09-21 (the bank ledger
 * needs it too); re-exported here so its old import path still resolves.
 */
export { billMonthsInYear };

interface YearLedger {
  /** Signed invoices: { month, amount, number, customer, estimateId, signedAt } */
  invoiced: { month: number; amount: number; number: string; customer: string; estimateId: string; date: Date }[];
  /**
   * Every paid row, both payers — money is money (Kyle, 2026-09-10); `payer` says whose. Plus
   * one NEGATIVE row per card refund recorded from Stripe (2026-10-09, ruling 7), `refund: true`,
   * in the month it was refunded — so collected = paid − refunded.
   */
  collected: { month: number; amount: number; method: string; payer: string; date: Date; note: string | null; refund?: true }[];
  /**
   * The scheduled bill-months that are still the money. A bill-month a CARD CHARGE paid is NOT
   * here (Kyle, 2026-09-21, "the actual charge is the source of truth" — PUNCHLIST M6): that
   * charge is already in `spendRows` at its own amount, and the scheduled figure would count
   * the same payment twice. A bill-month a BANK line confirmed stays — the line adds nothing.
   * services/companyBills.ts cardConfirmedBillMonths is the one matcher.
   */
  billRows: { month: number; amount: number; category: string; name: string }[];
  /**
   * THE MONEY (Kyle, 2026-09-19): every non-ignored card transaction, in the
   * month it occurred. Refunds are negative rows. A receipt never changes this.
   */
  spendRows: { month: number; amount: number; category: string; merchant: string; date: Date; truck: string | null }[];
  /**
   * The other money: amounts Kyle typed on a P.O. marked not-on-card (cash,
   * check, a personal card), in the month of offCardAt. Category follows the
   * P.O.'s purpose — a tool run is tools, everything else is materials.
   */
  typedRows: { month: number; amount: number; category: string; poNumber: string; supplier: string; method: string | null; date: Date }[];
  /**
   * Stripe processing fees (Kyle, 2026-09-09: shown nowhere until now — "they
   * belong in the P&L as their own expense line"). One row per charge/payment
   * balance transaction with a fee. Collected stays GROSS: ONE PRICE means the
   * customer pays the invoice amount; the fee is the company's expense.
   */
  feeRows: StripeFeeRow[];
  /** False (with feesReason) when the key cannot read balance transactions — the column is then honestly empty. */
  feesAvailable: boolean;
  feesReason: string | null;
  /**
   * SYNCHRONY'S CUT (Kyle, 2026-10-08; Phase 6 Unit 6A): what Synchrony kept from each financed
   * balance it funded, one row per live Synchrony payment in the month paid — an expense like
   * Stripe's fees. Collected stays GROSS (the fee-inclusive balance the customer authorized); the
   * cut is the company's expense. Captured at recording (services/financingFee.ts) — Synchrony
   * pays net and has no API to read it from.
   */
  synchronyCutRows: { month: number; amount: number; paymentId: string; net: number; date: Date; planNumber: string | null }[];
  /**
   * PAYROLL (Kyle, 2026-09-20): wages and commissions from the hours ledger,
   * in the month worked / earned. Counted here ONCE; job profitability's labour
   * line is the per-job view of the same hours and is never added to Expenses.
   */
  payroll: PayrollYear;
  /**
   * BANK LINES (Kyle, 2026-09-20): ONLY the lines classified `expense`, in the month
   * posted. Transfers, already-counted lines, ignored and unclassified lines are not
   * here — services/bankLedger.ts bankExpenseRowsForYear is the one door.
   */
  bankRows: BankExpenseRow[];
  /** How much sits unclassified (and so is NOT in Expenses yet) — the P&L says so rather than hiding it. */
  bankQueue: BankQueueSummary;
  /**
   * WRITE-OFFS (Grok team request, 2026-12-13): live write-off rows, in the month written off. NEVER in
   * `collected` and never revenue - a balance Kyle gave up on. Their own ledger rows ("Write-off" in the CSV)
   * and the "Written off this month / this year" figures. A reversed (voided) one is not here.
   */
  writeOffRows: { month: number; amount: number; date: Date; reason: string; by: string; note: string | null; paymentId: string; invoiceNumber: string | null }[];
}

/** CardSpend.kind → the P&L expense category. */
const SPEND_CATEGORY: Record<string, string> = {
  materials: "materials",
  fuel: "gas",
  maintenance: "maintenance",
  tool: "tools",
  // Job fees (Kyle, 2026-09-11) — they keep their own P&L lines because the
  // commission math subtracts exactly these from job profit.
  permit: "permit",
  inspection: "inspection",
  other: "overhead",
};

async function yearLedger(year: number): Promise<YearLedger> {
  const from = new Date(`${year}-01-01`);
  const to = new Date(`${year + 1}-01-01`);

  const [estimates, payments, writeOffs, bills, spend, typed, fees, payroll, bankRows, bankQueue, paidOnCard, synchronyCuts, financingFees, refunds] = await Promise.all([
    // INVOICED = signed, live. `status: "signed"` is an allow-list (2026-09-21, PUNCHLIST A9): a
    // signed row only ever moves to "void" (every writer of IssuedEstimate.status was audited),
    // and `not: "void"` would let any status nobody has thought of yet count as revenue.
    prisma.issuedEstimate.findMany({
      where: { signedAt: { gte: from, lt: to }, status: "signed", ...EXCLUDE_TEST_ACCOUNT },
      include: { options: true, account: { select: { name: true } } },
    }),
    // Collected = MONEY. Legacy "discount" rows (the retired 3% non-card
    // programme, 2026-08-25 → 08-30) close invoices but were never revenue —
    // they stay out of every collected figure. So does a VOIDED row (2026-10-09).
    // A REFUNDED row (ruling 7) stays here at its GROSS, in the month paid: the money did land,
    // and its refund is the negative row below in the month it went back. Dropping it here too
    // would subtract the same money twice.
    prisma.payment.findMany({
      // A WRITE-OFF (2026-12-13, services/writeOff.ts) is the same: it closes a balance, it is not money. It has its own query below.
      where: { status: { in: ["paid", "refunded"] }, ...MONEY_METHOD_WHERE, ...NOT_VOID, paidAt: { gte: from, lt: to }, ...EXCLUDE_TEST_PAYER },
    }),
    // WRITE-OFFS (Grok team request, 2026-12-13): live rows only - a reversed one is taken back. Never collected;
    // they ride beside it as their own ledger rows and the "Written off" figures.
    prisma.payment.findMany({
      where: { method: WRITE_OFF_METHOD, status: "paid", ...NOT_VOID, paidAt: { gte: from, lt: to }, ...EXCLUDE_TEST_PAYER },
      select: { id: true, amount: true, paidAt: true, writeOffReason: true, writeOffBy: true, note: true, estimateId: true },
      orderBy: { paidAt: "asc" },
    }),
    prisma.companyBill.findMany(),
    // THE CHARGE IS THE MONEY: every live card transaction, once, in its month.
    prisma.cardSpend.findMany({
      where: { status: { not: "ignored" }, occurredAt: { gte: from, lt: to }, ...EXCLUDE_TEST_CARD_SPEND },
      select: { amount: true, kind: true, merchantName: true, occurredAt: true, truck: { select: { name: true } } },
    }),
    // The typed not-on-card amounts, in the month they were spent. A test
    // account's P.O.s stay out (the same shape EXCLUDE_TEST_CARD_SPEND uses).
    prisma.purchaseOrder.findMany({
      where: {
        offCardAmount: { not: null }, offCardAt: { gte: from, lt: to },
        OR: [{ jobId: null }, { job: { customer: { isTestAccount: false } } }],
      },
      select: { number: true, supplier: true, purpose: true, offCardAmount: true, offCardMethod: true, offCardAt: true },
    }),
    // Stripe fees for the year — cached 30 minutes in services/treasury.ts; [] + reason when the key lacks scope.
    stripeFeeRows(year, { from, to }),
    // Payroll: the hours ledger, the same floor-and-walk the Team week runs.
    payrollForYear(year),
    // Bank lines classified as expenses — the fifth source (2026-09-21). Nothing else from the statements.
    bankExpenseRowsForYear(year),
    bankQueueSummary(),
    // Which bill-months a card charge paid — those leave billRows (the charge is the money).
    cardConfirmedBillMonths(prisma),
    // Synchrony's cut on every live Synchrony payment of the year — the expense rows. Test-account money stays out.
    synchronyCutRows(prisma, { from, to }, EXCLUDE_TEST_PAYER),
    // The live financing fees applied this year (services/financingFee.ts) — revenue in the month applied, below.
    prisma.financingFee.findMany({
      where: { removedAt: null, appliedAt: { gte: from, lt: to } },
      select: { id: true, estimateId: true, planNumber: true, feeCents: true, depositDiscountCents: true, appliedAt: true },
      orderBy: { appliedAt: "desc" },
    }).then((rows) => {
      // ONE LIVE FEE PER INVOICE — the NEWEST, exactly as activeFinancingFeeFor / activeFinancingFeesByRoot
      // read it for the balance, /invoices, /jobs and the commission basis. Should a second live row ever
      // exist on one root, this ledger must not count a fee those readers do not (review finding, 2026-10-09).
      const seen = new Set<string>();
      return rows.filter((r) => (seen.has(r.estimateId) ? false : (seen.add(r.estimateId), true)));
    }),
    // CARD REFUNDS recorded from Stripe (2026-10-09, ruling 7; services/paymentRefunds.ts): money
    // that went back, in the month Stripe refunded it — a NEGATIVE collected row below, so the
    // year's collected is paid − refunded and a refund of last year's payment lands this year.
    // Only succeeded refunds, on live rows, and never the test account's. A refund Stripe would
    // not name is the charge's unlisted stand-in row (paymentRefunds.ts) — the same row every
    // other reader sums, so this ledger cannot miss it (review finding, 2026-10-09).
    prisma.paymentRefund.findMany({
      where: {
        status: "succeeded", refundedAt: { gte: from, lt: to },
        payment: { ...NOT_VOID, ...MONEY_METHOD_WHERE, ...EXCLUDE_TEST_PAYER },
      },
      select: { id: true, amount: true, reason: true, refundedAt: true, stripeRefundId: true, payment: { select: { method: true, payer: true, amount: true, estimateId: true } } },
    }),
  ]);

  // The fee's invoice: signed and live, not the test account's — the same rows `invoiced` lists.
  // A fee on an invoice outside the year's signed rows (signed last year, financed this year)
  // still counts this year: it is revenue in the month it was applied.
  const feeRootIds = [...new Set(financingFees.map((f) => f.estimateId))];
  const feeRoots = feeRootIds.length === 0 ? [] : await prisma.issuedEstimate.findMany({
    where: { id: { in: feeRootIds }, status: "signed", voidedAt: null, ...EXCLUDE_TEST_ACCOUNT },
    select: { id: true, number: true, account: { select: { name: true } } },
  });
  const feeRootById = new Map(feeRoots.map((r) => [r.id, r]));
  // The invoice number each write-off was against, for the ledger row and the CSV.
  const woIds = [...new Set(writeOffs.map((w) => w.estimateId).filter((id): id is string => !!id))];
  const woInvoices = woIds.length === 0 ? [] : await prisma.issuedEstimate.findMany({ where: { id: { in: woIds } }, select: { id: true, number: true } });
  const woNumberById = new Map(woInvoices.map((e) => [e.id, e.number]));

  return {
    invoiced: [...estimates.map((est) => ({
      month: est.signedAt!.getMonth(),
      // The FULL bill — homeowner share + warranty share (Kyle, 2026-09-10). Collected
      // below counts both payers' money, so invoiced must too or the P&L would show
      // RELY's $370 arriving against nothing.
      amount: fullBillOf({
        total: est.total,
        tripCharge: est.tripCharge,
        selectedOptions: est.selectedOptions,
        comboCapJson: est.comboCapJson,
        discountJson: est.discountJson,
        warrantyJson: est.warrantyJson,
        optionsSubtotals: est.options.map((o) => ({ option: o.option, subtotal: o.subtotal })),
      }),
      number: est.number,
      customer: est.account.name,
      estimateId: est.id,
      date: est.signedAt!,
    })),
    // THE FINANCING FEE IS REVENUE, as its own line (Kyle, 2026-10-08, decision 10: "Financing
    // fee counts as revenue"): in the month it was applied, on the invoice it belongs to.
    ...financingFees.flatMap((f) => {
      const root = feeRootById.get(f.estimateId);
      if (!root) return [];
      return [{
        month: f.appliedAt.getMonth(),
        amount: f.feeCents / 100,
        number: `${root.number} financing fee (Plan ${f.planNumber})`,
        customer: root.account.name,
        estimateId: root.id,
        date: f.appliedAt,
      }, ...(f.depositDiscountCents > 0
        // The 3% the deposit earned (Kyle, 2026-11-28) comes off the same invoice's revenue, as its own negative line.
        ? [{
          month: f.appliedAt.getMonth(),
          amount: -f.depositDiscountCents / 100,
          number: `${root.number} deposit discount (3%)`,
          customer: root.account.name,
          estimateId: root.id,
          date: f.appliedAt,
        }]
        : [])];
    })],
    collected: [
      // Gross, in the month paid — a partly refunded row stays gross here; its refund is the
      // negative row below, in the month Stripe made it.
      ...payments.map((p) => ({
        month: p.paidAt!.getMonth(), amount: p.amount, method: p.method, payer: p.payer, date: p.paidAt!, note: p.note,
      })),
      ...refunds.map((r) => ({
        month: r.refundedAt.getMonth(), amount: -r.amount, method: `${r.payment.method} refund`, payer: r.payment.payer, date: r.refundedAt,
        note: isUnlistedRefundId(r.stripeRefundId)
          ? `Refunded in Stripe (charge ${r.stripeRefundId.split(":")[0]} — Stripe did not name the refund)`
          : `Refunded in Stripe (${r.stripeRefundId})${r.reason ? ` — ${r.reason.replaceAll("_", " ")}` : ""}`,
        refund: true as const,
      })),
    ],
    billRows: bills.flatMap((bill) =>
      billMonthsInYear(bill, year)
        .filter((hit) => !paidOnCard.has(billMonthKey(bill.id, monthKeyOf(year, hit.month))))
        .map((hit) => ({
          month: hit.month, amount: hit.amount, category: bill.category, name: bill.name,
        })),
    ),
    spendRows: spend.map((s) => ({
      month: s.occurredAt.getMonth(), amount: s.amount, category: SPEND_CATEGORY[s.kind] ?? "overhead",
      merchant: s.merchantName, date: s.occurredAt, truck: s.truck?.name ?? null,
    })),
    typedRows: typed.map((po) => ({
      month: po.offCardAt!.getMonth(), amount: po.offCardAmount!, category: po.purpose === "tool" ? "tools" : "materials",
      poNumber: po.number, supplier: po.supplier, method: po.offCardMethod, date: po.offCardAt!,
    })),
    feeRows: fees.rows,
    feesAvailable: fees.available,
    feesReason: fees.reason ?? null,
    synchronyCutRows: synchronyCuts,
    payroll,
    bankRows,
    bankQueue,
    writeOffRows: writeOffs.map((w) => ({
      month: w.paidAt!.getMonth(), amount: w.amount, date: w.paidAt!, reason: w.writeOffReason ?? "", by: w.writeOffBy ?? "",
      note: w.note, paymentId: w.id, invoiceNumber: w.estimateId ? woNumberById.get(w.estimateId) ?? null : null,
    })),
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * The Materials card (Kyle, 2026-09-09, Build 4) — the INVENTORY view, from the
 * ledger only. Three rows per month:
 *
 *   bought          — purchase_in movements (a PO landing on a truck or in the
 *                     warehouse, at the landed cost). Since 2026-09-19 receipts
 *                     add nothing here: a receipt is proof, never money, and the
 *                     money itself is on the P&L as card charges and typed P.O.
 *                     amounts.
 *   used            — consume − return off trucks, at the moving average
 *                     (corrections to either included, signed).
 *   inventoryValue  — Σ qty × avg over every location at the END of the month,
 *                     replayed from the ledger (services/inventory.ts
 *                     createLedgerReplay) so past months are what they were.
 */
export async function materialsByMonth(year: number) {
  const yearStart = new Date(year, 0, 1);
  const yearEnd = new Date(year + 1, 0, 1);
  const isTestJob = new Set(await testVisitIds(prisma));
  // Everything up to the end of the year — the replay needs history before January too.
  const movements = await prisma.stockMovement.findMany({
    where: { at: { lt: yearEnd } },
    orderBy: [{ at: "asc" }, { createdAt: "asc" }],
    select: { id: true, kind: true, itemId: true, qty: true, delta: true, unitCost: true, fromLocationKey: true, toLocationKey: true, correctsId: true, at: true, jobId: true },
  });
  const bought = Array(12).fill(0) as number[];
  const used = Array(12).fill(0) as number[];
  const inventoryValue = Array(12).fill(0) as number[];
  const byId = new Map(movements.map((m) => [m.id, m]));
  const replay = createLedgerReplay();
  let cursor = 0;
  for (let month = 0; month < 12; month++) {
    const monthEnd = new Date(year, month + 1, 1);
    while (cursor < movements.length && movements[cursor].at < monthEnd) {
      const m = movements[cursor];
      // The replay sees EVERY movement: inventory value is what is on the shelf,
      // whatever put it there. Since 2026-09-12 a test job cannot move stock at
      // all (services/inventory.ts refuses it), so this skip only ever catches
      // rows written before that rule — it is a backstop, not a live path.
      replay.apply(m);
      if (m.at >= yearStart && !(m.jobId && isTestJob.has(m.jobId))) {
        const cost = m.unitCost ?? 0;
        if (m.kind === "purchase_in") bought[month] += m.qty * cost;
        else if (m.kind === "consume") used[month] += m.qty * cost;
        else if (m.kind === "return") used[month] -= m.qty * cost;
        // supplier_return is un-buying, not consuming: the material was never used, it
        // went back to the store, so it comes off `bought`, never `used`.
        else if (m.kind === "supplier_return") bought[month] -= m.qty * cost;
        else if (m.kind === "correction" && m.correctsId) {
          const original = byId.get(m.correctsId);
          if (original?.kind === "consume") used[month] += (m.delta ?? 0) * (m.unitCost ?? original.unitCost ?? 0);
          else if (original?.kind === "return") used[month] -= (m.delta ?? 0) * (m.unitCost ?? original.unitCost ?? 0);
          else if (original?.kind === "purchase_in") bought[month] += (m.delta ?? 0) * (m.unitCost ?? original.unitCost ?? 0);
          else if (original?.kind === "supplier_return") bought[month] -= (m.delta ?? 0) * (m.unitCost ?? original.unitCost ?? 0);
        }
      }
      cursor += 1;
    }
    inventoryValue[month] = replay.value();
  }
  return {
    months: Array.from({ length: 12 }, (_, month) => ({
      month, bought: round2(bought[month]), used: round2(used[month]), inventoryValue: round2(inventoryValue[month]),
    })),
    totals: { bought: round2(bought.reduce((s, v) => s + v, 0)), used: round2(used.reduce((s, v) => s + v, 0)) },
  };
}

/** The Materials card on its own (Kyle, 2026-09-09, Build 4) — also rides /summary as `materials`. */
financialsRouter.get("/materials", asyncHandler(async (req, res) => {
  const year = Number(req.query.year) || new Date().getFullYear();
  res.json({ year, ...(await materialsByMonth(year)) });
}));

// ── Report 1+2: monthly P&L and expenses by category ────────────────────────

financialsRouter.get("/summary", asyncHandler(async (req, res) => {
  const year = Number(req.query.year) || new Date().getFullYear();
  res.json(await financialSummary(year));
}));

/** The P&L the Financials screen shows — the route above, and the read-only scripts/readSoldJobs.ts. */
export async function financialSummary(year: number) {
  const [ledger, materials] = await Promise.all([yearLedger(year), materialsByMonth(year)]);

  /*
    EXPENSES (Kyle, 2026-09-19) = card charges + typed not-on-card P.O. amounts
    + company bills (minus any bill-month a card charge paid — Kyle, 2026-09-21,
    "the actual charge is the source of truth": the charge is the expense, the
    scheduled amount would be the same money twice) + Stripe fees + PAYROLL (Kyle, 2026-09-20 — wages and
    commissions from the hours ledger, once; see services/payrollLedger.ts for
    when they count) + BANK LINES CLASSIFIED AS EXPENSES (Kyle, 2026-09-20 —
    the statements he uploads; only `expense` lines, services/bankLedger.ts).
    Nothing else: not receipts, not the signed estimate's material, not job
    profitability's per-job labour (the same hours, seen per job), and not a
    bank line that is a transfer or already counted — a Chase line paying
    Stripe, payroll, a typed P.O. amount or a scheduled bill adds nothing here,
    because the P&L already has that money by the other route. The "Est.
    materials / Projected net" columns that let the estimate act as cost retired
    with the rule — Net is the number.
  */
  const months = Array.from({ length: 12 }, (_, month) => {
    const invoiced = ledger.invoiced.filter((r) => r.month === month).reduce((s, r) => s + r.amount, 0);
    const collected = ledger.collected.filter((r) => r.month === month).reduce((s, r) => s + r.amount, 0);
    const billExp = ledger.billRows.filter((r) => r.month === month).reduce((s, r) => s + r.amount, 0);
    const spendExp = ledger.spendRows.filter((r) => r.month === month).reduce((s, r) => s + r.amount, 0);
    const typedExp = ledger.typedRows.filter((r) => r.month === month).reduce((s, r) => s + r.amount, 0);
    // Stripe processing fees — their own column AND inside Expenses (Kyle, 2026-09-09). Collected above stays gross.
    const stripeFees = ledger.feeRows.filter((r) => r.month === month).reduce((s, r) => s + r.amount, 0);
    // Synchrony's cut (2026-10-09) — its own figure AND inside Expenses, exactly like the Stripe fees.
    const synchronyCuts = ledger.synchronyCutRows.filter((r) => r.month === month).reduce((s, r) => s + r.amount, 0);
    // Payroll — its own column AND inside Expenses, the same way as the fees.
    const wages = ledger.payroll.wageRows.filter((r) => r.month === month).reduce((s, r) => s + r.amount, 0);
    const commissions = ledger.payroll.commissionRows.filter((r) => r.month === month).reduce((s, r) => s + r.amount, 0);
    const payroll = wages + commissions;
    // Bank expenses — the statements' new money out. Its own column too, so Kyle can see what the import added.
    const bank = ledger.bankRows.filter((r) => r.month === month).reduce((s, r) => s + r.amount, 0);
    const expenses = spendExp + typedExp + billExp + stripeFees + synchronyCuts + payroll + bank;
    // Written off this month (2026-12-13) - its OWN figure: never in collected, never in expenses, never in net.
    const writtenOff = ledger.writeOffRows.filter((r) => r.month === month).reduce((s, r) => s + r.amount, 0);
    return {
      month,
      invoiced: round2(invoiced),
      collected: round2(collected),
      writtenOff: round2(writtenOff),
      stripeFees: round2(stripeFees),
      synchronyCuts: round2(synchronyCuts),
      payroll: round2(payroll),
      bank: round2(bank),
      expenses: round2(expenses),
      net: round2(invoiced - expenses),
    };
  });

  // Expenses by category — charges, typed amounts and bills merged, per month + YTD.
  const categories = new Map<string, { monthly: number[]; total: number }>();
  const addExpense = (category: string, month: number, amount: number) => {
    const row = categories.get(category) ?? { monthly: Array(12).fill(0), total: 0 };
    row.monthly[month] += amount;
    row.total += amount;
    categories.set(category, row);
  };
  for (const s of ledger.spendRows) addExpense(s.category, s.month, s.amount);
  for (const t of ledger.typedRows) addExpense(t.category, t.month, t.amount);
  for (const b of ledger.billRows) addExpense(`bill:${b.category}`, b.month, b.amount);
  for (const f of ledger.feeRows) addExpense("stripe_fees", f.month, f.amount);
  // Synchrony's cut on financed balances (Kyle, 2026-10-08) — its own category, like Stripe's fees.
  for (const c of ledger.synchronyCutRows) addExpense("synchrony_cuts", c.month, c.amount);
  // Payroll, two rows so Kyle can see wages apart from commissions (Kyle, 2026-09-20).
  for (const w of ledger.payroll.wageRows) addExpense("payroll:wages", w.month, w.amount);
  for (const c of ledger.payroll.commissionRows) addExpense("payroll:commissions", c.month, c.amount);
  // Bank expenses by the category Kyle gave each line — the same words as bills and card kinds.
  for (const b of ledger.bankRows) addExpense(`bank:${b.category}`, b.month, b.amount);

  return {
    year,
    stripeConfigured: stripeConfigured(),
    // Stripe fees: false + reason when the key cannot read balance transactions (the column is then empty, not zero-by-guess).
    feesAvailable: ledger.feesAvailable,
    feesReason: ledger.feesReason,
    // Rule 6: hours with no rate on file count as $0 and the P&L says so rather than hiding it.
    payrollUnratedHours: round2(ledger.payroll.unratedMinutes.reduce((s, m) => s + m, 0) / 60),
    // The bank queue: lines nobody has classified are NOT in Expenses — say so (every year, not just this one).
    bank: {
      accounts: ledger.bankQueue.accounts,
      unclassified: ledger.bankQueue.unclassified,
      unclassifiedOut: ledger.bankQueue.unclassifiedOut,
      lastImportAt: ledger.bankQueue.lastImportAt,
    },
    months,
    // "Written off this month / this year" (Grok team request, 2026-12-13): the selected year's total, and - ONLY when that
    // year is the current one (null otherwise, review finding F6) - this calendar month's. Never part of collected.
    writtenOff: {
      thisYear: round2(months.reduce((s, m) => s + m.writtenOff, 0)),
      // null for any year but the current one: there is no "this month" in 2025, and a $0.00 tile would read as "nothing written off".
      thisMonth: year === new Date().getFullYear() ? months[new Date().getMonth()].writtenOff : null,
    },
    totals: {
      invoiced: round2(months.reduce((s, m) => s + m.invoiced, 0)),
      collected: round2(months.reduce((s, m) => s + m.collected, 0)),
      writtenOff: round2(months.reduce((s, m) => s + m.writtenOff, 0)),
      stripeFees: round2(months.reduce((s, m) => s + m.stripeFees, 0)),
      synchronyCuts: round2(months.reduce((s, m) => s + m.synchronyCuts, 0)),
      payroll: round2(months.reduce((s, m) => s + m.payroll, 0)),
      bank: round2(months.reduce((s, m) => s + m.bank, 0)),
      expenses: round2(months.reduce((s, m) => s + m.expenses, 0)),
      net: round2(months.reduce((s, m) => s + m.net, 0)),
    },
    expensesByCategory: [...categories.entries()].map(([category, row]) => ({
      category,
      monthly: row.monthly.map(round2),
      total: round2(row.total),
    })).sort((a, b) => b.total - a.total),
    // The Materials card (Build 4): bought / used / inventory value per month.
    materials,
  };
}

// ── Report 3: job profitability ─────────────────────────────────────────────

financialsRouter.get("/job-profitability", asyncHandler(async (req, res) => {
  const year = Number(req.query.year) || new Date().getFullYear();
  res.json(await jobProfitability(year));
}));

/** One row per sold job — the route above, and the read-only scripts/readSoldJobs.ts. */
export async function jobProfitability(year: number) {
  const jobInclude = {
    customer: { select: { id: true, name: true } },
    // Kyle, 2026-09-07: the Financials card drills account → address → job, so each
    // row carries its property id. Additive.
    property: { select: { id: true, addressLine1: true, city: true } },
  } as const;
  // Completed jobs for the year PLUS sold work still in flight (Kyle,
  // 2026-09-04: "Jason Daughdrill is not showing up in the financials
  // either" - he signed and paid the deposit that morning; a report that
  // waits for completion hides every job currently being worked).
  const [completed, openSold] = await Promise.all([
    prisma.visit.findMany({
      where: {
        status: "completed",
        completedAt: { gte: new Date(`${year}-01-01`), lt: new Date(`${year + 1}-01-01`) },
        customer: { isTestAccount: false },
      },
      include: jobInclude,
      orderBy: { completedAt: "desc" },
    }),
    prisma.visit.findMany({
      where: {
        status: { in: ["contracted", "scheduled", "in_progress"] },
        customer: { isTestAccount: false },
      },
      include: jobInclude,
      orderBy: { createdAt: "desc" },
    }),
  ]);
  const visits = [...openSold, ...completed];

  const visitIds = visits.map((v) => v.id);
  const estimates = await prisma.issuedEstimate.findMany({
    where: {
      ...LIVE_SIGNED,
      OR: [{ jobVisitId: { in: visitIds } }, { visitId: { in: visitIds } }],
    },
    // Newest first: groupSignedRows keeps the first root it meets per job, and a signed revision
    // that replaced an older one is the newer row (the older is void — issuedEstimateService.ts
    // adoptSupersededInvoice — but the order makes the choice explicit rather than lucky).
    orderBy: { createdAt: "desc" },
    select: INVOICE_DOC_SELECT,
  }) as InvoiceDocRow[];

  const laborRate = await getLaborRate();
  const groups = groupSignedRows(estimates);
  // The live financing fee per root (Kyle, 2026-10-08, decision 10: the fee counts as revenue) —
  // added to the full bill here exactly as GET /jobs and the account summary add it.
  const feesByRoot = await activeFinancingFeesByRoot(prisma, [...groups.values()].map((g) => g.root.id));
  const estimateByJob = new Map<string, number>();
  // The job's signed ROOT invoice — what its payments' processing costs are attributed through (ruling 6).
  const rootByJob = new Map<string, string>();
  for (const g of groups.values()) {
    // The full bill of the whole INVOICE — the root plus its signed change orders (2026-09-20),
    // both payers (Kyle, 2026-09-10) — the same revenue rung GET /jobs and the account summary use.
    const amount = round2(rollupInvoice(g.root, g.changeOrders).fullBill + feeDollarsOf(feesByRoot, g.root.id));
    for (const key of [g.root.jobVisitId, g.root.visitId]) {
      if (key && !estimateByJob.has(key)) { estimateByJob.set(key, amount); rootByJob.set(key, g.root.id); }
    }
  }
  // An open visit earns a row only when a signed estimate backs it - stray
  // contracted rows without a sale are pipeline, not financials.
  const rows = visits.filter((v) => v.status === "completed" || estimateByJob.has(v.id));
  /*
    THE MATERIAL RULE (Kyle, 2026-09-19): the money on the P.O.s tagged to the
    job — through the SAME helper GET /jobs and the account summary call, so
    this report and the job card show one number. The helper follows the
    signed estimate from the sold job back to its quote visit on its own.
  */
  const [materialByJob, chainChildren, processingByJob] = await Promise.all([
    materialCostForJobs(rows.map((v) => ({ visitId: v.id }))),
    // The consultation's hours count on the job it won (Kyle, 2026-09-21) — the same chain
    // GET /jobs and the account page merge; until this date the report dropped them.
    chainChildrenByJob(rows.map((v) => v.id)),
    // Synchrony's cut + card processing fees (Kyle, 2026-10-09, ruling 6) — the same helper GET /jobs,
    // the account summary and the commission basis call, so the four cannot disagree.
    processingCostsForJobs(rows.map((v) => ({ visitId: v.id, rootEstimateId: rootByJob.get(v.id) ?? null }))),
  ]);
  return rows.map((visit) => {
    const quoted = estimateByJob.get(visit.id) ?? null;
    const material = materialByJob.get(visit.id)!;
    const materialSpend = round2(material.materialCost);
    // Real labor now (Phase 5): the time clock rolls punches into
    // Visit.laborHours; the rate is the company labor rate. The job's own
    // hours plus its consultation's, through the one chain rule.
    const laborHours = mergeCostableChain(visit, chainChildren.get(visit.id) ?? []).laborHours ?? 0;
    const laborCost = round2(laborHours * laborRate);
    const processing = processingByJob.get(visit.id) ?? emptyProcessingCosts();
    // Processing costs come off every margin (ruling 6): "before labor" is before LABOR only.
    const processingCost = round2(processing.synchronyCut + processing.cardFees);
    return {
      visitId: visit.id,
      customer: visit.customer.name,
      customerId: visit.customer.id,
      propertyId: visit.property.id,
      address: `${visit.property.addressLine1}, ${visit.property.city}`,
      jobType: visit.jobType,
      status: visit.status,
      completedAt: visit.completedAt,
      quoted,
      materialSpend,
      materialSource: material.materialSource,
      laborHours,
      laborCost,
      // Synchrony's cut and card processing fees (Kyle, 2026-10-09, ruling 6) — each its own
      // field, inside both margins. A fee Stripe cannot give yet is listed as pending with the
      // reason, never counted as $0.
      synchronyCut: processing.synchronyCut,
      cardFees: processing.cardFees,
      cardFeesPending: processing.cardFeesPending,
      marginBeforeLabor: quoted !== null ? round2(quoted - materialSpend - processingCost) : null,
      margin: quoted !== null ? round2(quoted - materialSpend - laborCost - processingCost) : null,
    };
  });
}

// ── Receipt insights (Phase 5): "update the price book and flag most used
// items." The engine RECOMMENDS, never sets (decisions/2026-08-04): this
// reads the Vision-parsed line items off confirmed receipts and reports the
// most-purchased items and where receipt unit costs drift from the price
// book's stored supplier costs. Kyle changes the book; this shows him where.
financialsRouter.get("/receipt-insights", asyncHandler(async (req, res) => {
  const year = Number(req.query.year) || new Date().getFullYear();
  const receipts = await prisma.receipt.findMany({
    where: {
      status: "confirmed",
      lineItems: { not: null },
      receivedAt: { gte: new Date(`${year}-01-01`), lt: new Date(`${year + 1}-01-01`) },
      jobId: { notIn: await testVisitIds(prisma) },
    },
    select: { id: true, lineItems: true, vendor: true, receivedAt: true },
  });

  interface Seen { name: string; count: number; totalQty: number; unitCosts: number[]; vendors: Set<string> }
  const items = new Map<string, Seen>();
  for (const receipt of receipts) {
    let rows: { name?: string; qty?: number; unitCost?: number }[] = [];
    try { rows = JSON.parse(receipt.lineItems!); } catch { continue; }
    for (const row of rows) {
      if (!row.name) continue;
      const key = row.name.trim().toLowerCase();
      const seen = items.get(key) ?? { name: row.name.trim(), count: 0, totalQty: 0, unitCosts: [], vendors: new Set<string>() };
      seen.count += 1;
      seen.totalQty += row.qty ?? 1;
      if (typeof row.unitCost === "number" && row.unitCost > 0) seen.unitCosts.push(row.unitCost);
      if (receipt.vendor) seen.vendors.add(receipt.vendor);
      items.set(key, seen);
    }
  }

  const top = [...items.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 25);

  // ── Price-drift check (2026-09-12, barcode/materials plan Unit 4) ──────────────────────────
  //
  // Used to re-derive a bidirectional substring match between the receipt line's raw name and a
  // price-book atomic's description, per request, persisting nothing. Now: every confirmed
  // receipt in range is ingested into `MaterialPriceObservation` (services/materialPriceObservations.ts;
  // idempotent — re-ingesting a receipt replaces its own rows rather than duplicating them), which
  // matches by SKU-against-the-material's-own-supplier when the receipt line carries one, and
  // still degrades to the same bidirectional-substring name match for a material with no code yet
  // (matchMethod "name_fuzzy") — so nothing this card showed before stops showing. The drift
  // comparison then reads those observations back rather than recomputing the match here.
  await Promise.all(receipts.map((r) => recordObservationsForReceipt(prisma, r)));

  const observations = await prisma.materialPriceObservation.findMany({
    where: { receiptId: { in: receipts.map((r) => r.id) } },
    select: { materialId: true, itemId: true, supplier: true, unitCost: true, matchMethod: true, material: { select: { description: true } } },
  });
  const materialDescriptions = new Map(observations.map((o) => [o.materialId, o.material.description]));
  const summaries = summarizeObservationsByMaterial(observations);

  const itemIds = [...new Set(summaries.map((s) => s.itemId).filter((id): id is string => id !== null))];
  const [atomics, supplierPrices] = itemIds.length
    ? await Promise.all([
        prisma.priceBookAtomic.findMany({ where: { itemId: { in: itemIds } }, select: { itemId: true, description: true } }),
        prisma.priceBookSupplierPrice.findMany({
          where: { itemId: { in: itemIds }, unitCost: { not: null } },
          select: { itemId: true, unitCost: true, supplier: { select: { name: true } } },
        }),
      ])
    : [[], []];
  const descriptionByItem = new Map(atomics.map((a) => [a.itemId, a.description]));
  const priceByItem = new Map<string, { unitCost: number; supplier: string }>();
  for (const p of supplierPrices) {
    if (!priceByItem.has(p.itemId)) priceByItem.set(p.itemId, { unitCost: p.unitCost!, supplier: p.supplier.name });
  }

  const drift: {
    receiptItem: string; bookItem: string; supplier: string;
    bookCost: number; receiptAvgCost: number; driftPct: number; matchMethod: string;
  }[] = [];
  for (const summary of summaries) {
    if (!summary.itemId) continue; // no link to the price book yet — nothing to compare against
    const price = priceByItem.get(summary.itemId);
    if (!price || !(price.unitCost > 0)) continue;
    const pct = Math.round(((summary.avgUnitCost - price.unitCost) / price.unitCost) * 1000) / 10;
    if (Math.abs(pct) < 5) continue;
    drift.push({
      receiptItem: materialDescriptions.get(summary.materialId) ?? "(unnamed material)",
      bookItem: descriptionByItem.get(summary.itemId) ?? summary.itemId,
      supplier: price.supplier,
      bookCost: price.unitCost,
      receiptAvgCost: summary.avgUnitCost,
      driftPct: pct,
      matchMethod: summary.matchMethod,
    });
  }
  drift.sort((a, b) => Math.abs(b.driftPct) - Math.abs(a.driftPct));

  res.json({
    year,
    receiptsParsed: receipts.length,
    topItems: top.map((t) => ({
      name: t.name,
      receipts: t.count,
      totalQty: Math.round(t.totalQty * 100) / 100,
      avgUnitCost: t.unitCosts.length > 0
        ? Math.round((t.unitCosts.reduce((s, c) => s + c, 0) / t.unitCosts.length) * 100) / 100
        : null,
      vendors: [...t.vendors],
    })),
    priceDrift: drift,
  });
}));

// ── Go-live status (Phase 5): what stands between test dollars and real ones.
// The Dashboard steps are Kyle's to click; this reports what the server can see.
financialsRouter.get("/stripe-status", asyncHandler(async (_req, res) => {
  const key = process.env.STRIPE_SECRET_KEY ?? "";
  res.json({
    configured: Boolean(key),
    keyMode: key.startsWith("sk_live") || key.startsWith("rk_live") ? "live" : key ? "test" : "none",
    restrictedKey: key.startsWith("rk_"),
    webhookSecretSet: Boolean(process.env.STRIPE_WEBHOOK_SECRET),
  });
}));

// ── Balances (Kyle, 2026-09-09): Payments available/pending and every truck's
// financial account. Cached five minutes in services/cardSpend.ts; until the
// restricted key has Treasury read scope this answers available:false + reason.
financialsRouter.get("/balances", asyncHandler(async (_req, res) => {
  res.json(await readBalances());
}));

// ── Month-end sweep (Kyle, 2026-09-09) ──────────────────────────────────────
// "At the end of each month I will take whatever money is over that value and
// deposit it into the Chase savings accounts for taxes and owner distributions."
// Ratified: the floats live in Settings; the sweep happens ON A CLICK from the
// number this GET shows on the first of the month. NEVER automatic — there is no
// cron, no schedule, and none may be added. ?fresh=1 bypasses the 5-minute
// balance cache; the POST always reads fresh before moving money.

financialsRouter.get("/sweep", asyncHandler(async (req, res) => {
  const fresh = req.query.fresh === "1" || req.query.fresh === "true";
  res.json(await readSweep({ fresh }));
}));

/**
 * The click. Body { amount, confirm: "SWEEP" }: 400 without the word, 409
 * above the excess or when the sweep is not available (no account chosen, no
 * scope, no destination, no excess), 502 with Stripe's exact message when Stripe
 * refuses — every attempt is a TreasurySweep row either way.
 */
financialsRouter.post("/sweep", requireKylePower("treasury"), asyncHandler(async (req, res) => {
  const body = z.object({
    amount: z.number().finite().positive(),
    confirm: z.string().trim().default(""),
  }).parse(req.body ?? {});
  try {
    const { sweep, view } = await executeSweep(body);
    res.status(201).json({ sweep, excessAtClick: view.main?.excess ?? null });
  } catch (err) {
    if (err instanceof TreasuryError) {
      res.status(err.statusCode).json({ error: err.message, ...(err.stripe ? { stripe: err.stripe } : {}) });
      return;
    }
    throw err;
  }
}));

// ── Report 4: tax-year CSV export ───────────────────────────────────────────

financialsRouter.get("/export", asyncHandler(async (req, res) => {
  const year = Number(req.query.year) || new Date().getFullYear();
  const ledger = await yearLedger(year);

  const esc = (v: string) => `"${v.replaceAll('"', '""')}"`;
  const rows: string[] = ["date,type,category,description,amount"];
  for (const r of ledger.invoiced) {
    rows.push(`${r.date.toISOString().slice(0, 10)},income,invoiced,${esc(`Invoice ${r.number} — ${r.customer}`)},${r.amount.toFixed(2)}`);
  }
  for (const c of ledger.collected) {
    // A card refund recorded from Stripe (2026-10-09, ruling 7) is a negative collected row in the month it was made.
    rows.push(`${c.date.toISOString().slice(0, 10)},income,collected,${esc(`${c.refund ? "Refund" : "Payment"} (${c.method}${c.payer === "warranty" ? ", warranty company" : ""})${c.note ? ` — ${c.note}` : ""}`)},${c.amount.toFixed(2)}`);
  }
  // WRITE-OFFS (2026-12-13): their own "Write-off" type - who, what and why - and NOT in the collected rows above.
  for (const w of ledger.writeOffRows) {
    rows.push(`${w.date.toISOString().slice(0, 10)},Write-off,written off,${esc(`Write-off${w.invoiceNumber ? ` — Invoice ${w.invoiceNumber}` : ""}: ${w.reason}, by ${w.by}${w.note ? ` — ${w.note}` : ""}`)},${w.amount.toFixed(2)}`);
  }
  // THE MONEY (Kyle, 2026-09-19): every card charge once, and every typed not-on-card P.O. amount.
  for (const s of ledger.spendRows) {
    rows.push(`${s.date.toISOString().slice(0, 10)},expense,${s.category},${esc(`Card — ${s.merchant}${s.truck ? ` (${s.truck})` : ""}`)},${s.amount.toFixed(2)}`);
  }
  for (const t of ledger.typedRows) {
    rows.push(`${t.date.toISOString().slice(0, 10)},expense,${t.category},${esc(`${t.poNumber} — ${t.supplier} (${t.method ?? "not on card"})`)},${t.amount.toFixed(2)}`);
  }
  for (const b of ledger.billRows) {
    rows.push(`${year}-${String(b.month + 1).padStart(2, "0")}-01,expense,${b.category},${esc(`Bill — ${b.name}`)},${b.amount.toFixed(2)}`);
  }
  // Stripe processing fees, one per charge (Kyle, 2026-09-09). Collected rows above are gross.
  for (const f of ledger.feeRows) {
    rows.push(`${f.date.toISOString().slice(0, 10)},expense,stripe_fees,${esc(`Stripe fee — ${f.chargeId} (net ${f.net.toFixed(2)})`)},${f.amount.toFixed(2)}`);
  }
  // Synchrony's cut on financed balances (Kyle, 2026-10-08), one per Synchrony payment — the export carries what the screen shows.
  for (const c of ledger.synchronyCutRows) {
    rows.push(`${c.date.toISOString().slice(0, 10)},expense,synchrony_cuts,${esc(`Synchrony's cut — ${c.planNumber ? `Plan ${c.planNumber}, ` : ""}payment ${c.paymentId} (net ${c.net.toFixed(2)})`)},${c.amount.toFixed(2)}`);
  }
  // PAYROLL (Kyle, 2026-09-20): one wage row per technician per workweek (split
  // at a month boundary), in the month worked; one row per commission, at
  // earnedAt. The export must carry what the screen shows, or the two disagree.
  const hours = (minutes: number) => (Math.round((minutes / 60) * 100) / 100).toString();
  for (const w of ledger.payroll.wageRows) {
    const ot = w.overtimeMinutes > 0 ? `, ${hours(w.overtimeMinutes)}h overtime` : "";
    rows.push(`${w.date.toISOString().slice(0, 10)},expense,payroll:wages,${esc(`Wages — ${w.technicianName}, week of ${w.weekStart.toISOString().slice(0, 10)} (${hours(w.minutes)}h${ot})`)},${w.amount.toFixed(2)}`);
  }
  for (const c of ledger.payroll.commissionRows) {
    const basis = c.basis === "job_profit" && c.percent != null ? `${c.percent}% of job profit` : c.basis;
    rows.push(`${c.earnedAt.toISOString().slice(0, 10)},expense,payroll:commissions,${esc(`Commission — ${c.technicianName} (${basis})${c.note ? ` — ${c.note}` : ""}`)},${c.amount.toFixed(2)}`);
  }
  // BANK LINES (Kyle, 2026-09-20): every statement line classified as an expense, once, in the month posted.
  for (const b of ledger.bankRows) {
    rows.push(`${b.date.toISOString().slice(0, 10)},expense,bank:${b.category},${esc(`Bank — ${b.description} (${b.accountName})`)},${b.amount.toFixed(2)}`);
  }

  res.setHeader("Content-Type", "text/csv");
  res.setHeader("Content-Disposition", `attachment; filename="rce-financials-${year}.csv"`);
  res.send(rows.join("\n"));
}));
