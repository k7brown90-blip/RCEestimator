/**
 * The financing fee and the Synchrony payment — the money path for a financed balance (Kyle,
 * 2026-10-08, one-estimating-system plan decisions 7, 8, 11 and 12; Detail B build audit items
 * G and I; Phase 6 Unit 6A, 2026-10-09).
 *
 *   7.  Fee = 50% of the plan's Synchrony rate x the balance after the 1/3 deposit; financed =
 *       balance + fee. Computed by shared/financing.ts `financingFeeCents` — NEVER a second formula.
 *   8.  SUPERSEDED 2026-11-28 (Kyle: "I want to try and get a deposit and will give a 3% discount for
 *       those who do. If they can't there is no discunt and they get full price."): financing is
 *       allowed WITH the one-third deposit (which earns a 3% discount, its own line) or with NO
 *       deposit (no discount, the fee on the whole balance). No partial release stays.
 *   12. The plan is chosen when the customer applies at Synchrony, and VERIFIED here with Synchrony's
 *       approval number (Kyle, 2026-11-28: "We need a verificaton of their financing and of deposit
 *       paid with that option chosen and what plan they picked." - "Synchrony approval number").
 *
 * ── THE CHOICE AND THE VERIFICATION (2026-11-28, tiered flow) ──────────────────────────────────
 * The customer picks "Pay 1/3 Deposit — Save 3%" or "No Deposit — Finance Full Balance" and a plan on
 * their own estimate page (POST /e/:token/finance, saveCustomerFinancingChoice below); that is stored
 * on the ROOT estimate (financingChoice* columns) and changes freely until the office verifies it.
 * "Verify financing" (verifyFinancing below) is the ONE step that applies the fee: option, plan and
 * the approval number, with who and when. With the deposit it needs the deposit paid and freezes the
 * 3% (shared/financing.ts depositDiscountCents) on the fee row (`depositDiscountCents`); with no
 * deposit it unticks "Deposit required" through the same write the CRM's terms setter makes, so the
 * job leaves "awaiting deposit" and can be scheduled, and removing the verification ticks it back.
 * The 3% is NOT a payment: it lives on the fee row and paymentSummary subtracts it from what is owed,
 * so it closes the invoice to zero and no "collected" reader ever sees it (they sum Payment rows).
 *
 * ── WHERE THE FEE LIVES ────────────────────────────────────────────────────────────────────────
 * Its own root-level record, `FinancingFee` (schema.prisma says why it cannot sit on the signed
 * document). Keyed to the ROOT invoice; OUTSIDE documentOf / billedTotalOf / depositBase
 * (services/invoiceGroup.ts), so the deposit is a third of the documents and never of the fee.
 *
 * ── WHO READS IT ───────────────────────────────────────────────────────────────────────────────
 * `paymentSummary` (stripePayments.ts) adds the live fee to the balance and carries it as
 * `financingFee`; everything that reads the summary (the CRM payment panel, the field payment-info,
 * the invoice email, the final bill, receipts, reminders, the scheduling gate) therefore agrees.
 * The list readers that roll money up themselves — GET /invoices, GET /jobs, the account summary,
 * the P&L's invoiced, job profitability, the commission basis — read `activeFinancingFeesByRoot`
 * and add the fee the same way. tests/financingFee.test.ts pins them against each other.
 *
 * ── THE CARD PATH NEVER SEES THE FEE ───────────────────────────────────────────────────────────
 * "The fee only exists on the Synchrony path." While a fee is applied AND NOT YET PAID
 * (`financingInProgress` below — the one test every closed rail reads), `chargeableAmount` refuses
 * (so /pay/:token, the Stripe checkout and the QR all stop with FINANCING_IN_PROGRESS), the CRM
 * greys its card and record-payment buttons with that reason, the deposit request is not sent, and
 * POST /financials/payments refuses any other customer method with it. The only money that closes
 * the financed balance is the Synchrony payment recorded here — or the fee is removed first, with a
 * reason, and the other rails reopen at the plain balance.
 * Once the Synchrony payment is recorded the fee is LOCKED and paid, and its job is done: whatever
 * is still owed after that (a deposit check that bounced and was voided, a change order signed
 * later) is plain invoice money, and card, cash, check and Zelle reopen for it at the balance.
 * (Review finding, 2026-10-09: with the lock closing every rail too, a voided deposit after the
 * Synchrony payment left $3,000 that could only be collected by voiding real Synchrony money.)
 *
 * ── THE EXITS (standing rule: nothing is permanent) ────────────────────────────────────────────
 * The fee is REMOVED with a reason (row kept, removedAt set) until the Synchrony payment is
 * recorded. Recording the payment LOCKS the fee: a live (not voided) Synchrony row naming it is
 * the lock, and voiding that payment (services/paymentVoid.ts, administrator only) is the exit —
 * the fee is then unlocked and can be removed or left for a second attempt.
 */

import type { Prisma, PrismaClient } from "@prisma/client";
import {
  FINANCING_CHOICE_OPTIONS,
  depositCentsOf,
  depositDiscountCents,
  dollarsToCents,
  financedForChoice,
  lenderCutCents,
  type FinancingChoiceOption,
  type FinancingPlan,
} from "../../shared/financing";
import { feeBaseDrifted, type FinancingStatus } from "../../shared/financingDisplay";
import { getActiveFinancingPlans, plansFromSnapshot } from "./financingSettings";
import { getCompanyProfile } from "./companyProfile";
import { logSystemEvent } from "./systemEvents";
import { emitHubEventSafe } from "./hubEvents";

/** The one sentence every closed card path shows while a fee is applied. */
export const FINANCING_IN_PROGRESS = "Financing in progress — balance is being paid through Synchrony";

/**
 * The one state that closes the other rails: a fee is on the invoice and NOT yet paid through
 * Synchrony. A locked fee (a live Synchrony payment names it) is paid — money still owed after
 * that is plain invoice money and every rail is open for it. Every closed-rail check, server and
 * client, reads this and never `financingFee` alone (2026-10-09).
 */
export function financingInProgress(summary: { financingFee: { locked: boolean } | null | undefined }): boolean {
  return Boolean(summary.financingFee && !summary.financingFee.locked);
}

/**
 * DECISION 7 holds only on the balance the fee was worked on. A change order signed after the fee
 * went on (or a payment voided) moves the balance, and "balance + fee" would then be a new balance
 * plus a fee worked on the old one. The same words grey "Record Synchrony payment" on the CRM panel
 * (SynchronyFinancing.tsx) and refuse the record here (2026-10-09).
 */
export function feeBaseDriftReason(feeBase: number, balanceBeforeFee: number): string {
  return `The balance changed since the financing was verified — the fee was worked on $${feeBase.toFixed(2)} and the balance is now $${balanceBeforeFee.toFixed(2)} (a change order joined the invoice, or a payment was voided). Remove the verification (with a reason) and verify again so the fee is worked on the current balance.`;
}

export const FEE_REMOVE_REASON_MAX = 300;
export const FINANCING_AUTH_MAX = 60;

/** Why "with deposit" cannot be verified until the deposit is in (Kyle, 2026-11-28: the way out is the other option). */
export const FINANCING_DEPOSIT_FIRST = "Collect the deposit first, or switch to no deposit.";

/** The actor every CRM write records — the PIN session is the office. */
export const FINANCING_ACTOR = "human:crm-session";

const round2 = (n: number) => Math.round(n * 100) / 100;
const toDollars = (cents: number) => cents / 100;

export class FinancingFeeError extends Error {
  constructor(message: string, public readonly statusCode: number) {
    super(message);
    this.name = "FinancingFeeError";
  }
}

type Db = PrismaClient | Prisma.TransactionClient;

/** The live fee as every reader sees it. Dollars; NO rate field — safe for the CRM and the field. */
export interface FinancingFeeView {
  id: string;
  planNumber: string;
  planDescription: string;
  /** The fee itself, dollars. */
  fee: number;
  /** The homeowner balance the fee was worked on, dollars. */
  feeBase: number;
  appliedAt: Date;
  /** A live Synchrony payment names this fee — it cannot be removed until that payment is voided. */
  locked: boolean;
  lockedByPaymentId: string | null;
  /** The option verified (2026-11-28). Null on a fee that predates the choice. */
  option: FinancingChoiceOption | null;
  /** Synchrony's approval number, trimmed. Null on a fee that predates it. */
  approvalNumber: string | null;
  verifiedAt: Date | null;
  verifiedBy: string | null;
  /**
   * The "Deposit discount (3%)", dollars - frozen at verification, 0 for no deposit (and 0 again if the
   * deposit is voided before Synchrony pays). Comes off what is owed; never counts as collected money.
   */
  depositDiscount: number;
}

interface FeeRow {
  id: string;
  estimateId: string;
  planNumber: string;
  planDescription: string;
  discountRatePct: number;
  feeBaseCents: number;
  feeCents: number;
  appliedAt: Date;
  option: string | null;
  approvalNumber: string | null;
  verifiedAt: Date | null;
  verifiedBy: string | null;
  depositDiscountCents: number;
}

const FEE_SELECT = {
  id: true, estimateId: true, planNumber: true, planDescription: true, discountRatePct: true,
  feeBaseCents: true, feeCents: true, appliedAt: true,
  option: true, approvalNumber: true, verifiedAt: true, verifiedBy: true, depositDiscountCents: true,
} as const;

const asOption = (v: string | null | undefined): FinancingChoiceOption | null =>
  (FINANCING_CHOICE_OPTIONS as readonly string[]).includes(v ?? "") ? (v as FinancingChoiceOption) : null;

/** The live Synchrony rows that lock fees, keyed by fee id. */
async function locksFor(db: Db, feeIds: string[]): Promise<Map<string, string>> {
  if (feeIds.length === 0) return new Map();
  const rows = await db.payment.findMany({
    where: { financingFeeId: { in: feeIds }, status: "paid", voidedAt: null },
    select: { id: true, financingFeeId: true },
  });
  return new Map(rows.map((r) => [r.financingFeeId!, r.id]));
}

function viewOf(row: FeeRow, lockedBy: string | null): FinancingFeeView {
  return {
    id: row.id,
    planNumber: row.planNumber,
    planDescription: row.planDescription,
    fee: toDollars(row.feeCents),
    feeBase: toDollars(row.feeBaseCents),
    appliedAt: row.appliedAt,
    locked: lockedBy !== null,
    lockedByPaymentId: lockedBy,
    option: asOption(row.option),
    approvalNumber: row.approvalNumber,
    verifiedAt: row.verifiedAt,
    verifiedBy: row.verifiedBy,
    depositDiscount: toDollars(row.depositDiscountCents),
  };
}

/**
 * The live fee on an invoice — asked with every id money may sit on (the group's `ids`), because
 * a fee is written on the root and the root can change when a signed revision takes over.
 */
export async function activeFinancingFeeFor(db: Db, estimateIds: string[]): Promise<FinancingFeeView | null> {
  if (estimateIds.length === 0) return null;
  const row = await db.financingFee.findFirst({
    where: { estimateId: { in: estimateIds }, removedAt: null },
    orderBy: { appliedAt: "desc" },
    select: FEE_SELECT,
  });
  if (!row) return null;
  const locks = await locksFor(db, [row.id]);
  return viewOf(row, locks.get(row.id) ?? null);
}

/**
 * The live fees for a LIST of root ids, one query — for /invoices, GET /jobs, the account summary,
 * the P&L and job profitability, which must not run one query per row. Absent = no fee.
 */
export async function activeFinancingFeesByRoot(db: Db, rootIds: string[]): Promise<Map<string, FinancingFeeView>> {
  const out = new Map<string, FinancingFeeView>();
  if (rootIds.length === 0) return out;
  const rows = await db.financingFee.findMany({
    where: { estimateId: { in: rootIds }, removedAt: null },
    orderBy: { appliedAt: "desc" },
    select: FEE_SELECT,
  });
  const locks = await locksFor(db, rows.map((r) => r.id));
  for (const r of rows) if (!out.has(r.estimateId)) out.set(r.estimateId, viewOf(r, locks.get(r.id) ?? null));
  return out;
}

/**
 * What the financing ADDS to the invoice, in dollars, for a root: the fee less the deposit discount
 * (2026-11-28) - 0 when none. The ONE number every revenue reader adds to the documents (GET /jobs, the
 * account summary, job profitability, the P&L's invoiced), so they agree with paymentSummary.
 */
export function feeDollarsOf(fees: Map<string, FinancingFeeView>, rootId: string): number {
  const f = fees.get(rootId);
  return f ? netFeeOf(f) : 0;
}

/** The fee less the deposit discount - what financing adds to the amount owed. */
export function netFeeOf(fee: Pick<FinancingFeeView, "fee" | "depositDiscount">): number {
  return round2(fee.fee - fee.depositDiscount);
}

// ─── The plans a balance can be financed on ──────────────────────────────────────────────────

/**
 * The plans for THIS invoice: the root estimate's snapshot (frozen at issue, so a Settings edit
 * never changes a quote already sent), else the live Settings list when the estimate predates the
 * snapshot. Server-side — carries rates.
 */
async function plansForRoot(db: Db, rootId: string): Promise<FinancingPlan[]> {
  const est = await db.issuedEstimate.findUnique({ where: { id: rootId }, select: { financingPlansJson: true } });
  return plansFromSnapshot(est?.financingPlansJson) ?? await getActiveFinancingPlans();
}

export interface FinancingOption {
  planNumber: string;
  description: string;
  /** With the one-third deposit: the fee on the balance after it, the 3% off, and what would be run on Synchrony. */
  withDeposit: { fee: number; discount: number; financed: number };
  /** With no deposit: the fee on the whole balance and what would be run on Synchrony. No discount. */
  noDeposit: { fee: number; financed: number };
}

export interface FinancingOptions {
  estimateId: string;
  number: string;
  /** What remains owing before any fee — the figure the fee is worked on (the whole balance once nothing is paid). */
  balance: number;
  /** Why financing cannot be verified at all right now — null when it can. The CRM shows this on the greyed button. */
  blockedReason: string | null;
  /** Why "with deposit" cannot be verified yet (the deposit is not in) — null when it can. No deposit never waits on it. */
  withDepositBlockedReason: string | null;
  /** The fee already applied, when there is one. */
  applied: FinancingFeeView | null;
  /** The customer's choice (or the office's), prefilled into the form; the verification once there is one. */
  choice: FinancingStatusView | null;
  options: FinancingOption[];
}

/**
 * DECISION 8 AS IT STANDS (Kyle, 2026-11-28 — superseding 2026-10-08's "no no-deposit financing"): the
 * ONLY deposit refusal left is a deposit that is TICKED as required and not in. A job whose deposit
 * is not required (never ticked, or unticked by a no-deposit verification) may be financed and the
 * Synchrony payment recorded; a ticked unpaid deposit still blocks. Checked again when the Synchrony
 * payment is recorded — a deposit voided or a "Deposit required" tick put back in between must not let
 * the balance be financed anyway. The same sentence is shown on the CRM payment card's greyed
 * "Record Synchrony payment" (synchronyDepositReason) and the field payment screen.
 *
 * Whether "with deposit" may be VERIFIED (the deposit actually paid) is a different question, asked
 * of the option: withDepositReason below.
 */
export function financingDepositReason(summary: { depositRequired: boolean; depositSatisfied: boolean }): string | null {
  if (summary.depositRequired && !summary.depositSatisfied) {
    return "The 1/3 deposit has not been collected yet — financing is for the balance after the deposit.";
  }
  return null;
}

/**
 * Why "with deposit" cannot be verified yet: the one-third deposit must actually be PAID — money in,
 * not merely "Deposit required" unticked (which would earn the 3% with no deposit at all). Null when
 * a third of the billed documents has been collected.
 */
export function withDepositReason(summary: { billedTotal: number; depositDue: number; totalPaid: number; writtenOff?: number }): string | null {
  const third = depositThirdCents(summary);
  // MONEY in, not a write-off (2026-12-13): a balance Kyle gave up on is not a deposit.
  return dollarsToCents(summary.totalPaid - (summary.writtenOff ?? 0)) + 1 >= third && third > 0 ? null : FINANCING_DEPOSIT_FIRST;
}

/**
 * The deposit actually OWED, in cents: a third of the documents whose "Deposit required" is on (the
 * invoice's depositDue — a change order defaults to NOT requiring one, so it is not a third of every
 * billed document). Where no document requires a deposit (depositDue 0, e.g. a no-deposit verification
 * unticked them, or a deposit-free job) "with deposit" still means a third of the whole job in real money.
 */
function depositThirdCents(s: { billedTotal: number; depositDue: number }): number {
  return s.depositDue > 0 ? dollarsToCents(s.depositDue) : depositCentsOf(dollarsToCents(s.billedTotal));
}

/**
 * Why financing cannot be verified on this invoice right now, in the words the greyed button shows:
 * it is already verified, it is paid in full, or nothing is owed. (Deposits are the OPTION's concern —
 * withDepositReason — never a reason to block the whole card, because "no deposit" is the way out.)
 */
export function financingBlockedReason(summary: {
  paidInFull: boolean; balance: number; financingFee: unknown;
}): string | null {
  if (summary.financingFee) return "Financing is already verified on this invoice.";
  if (summary.paidInFull) return "This invoice is paid in full — there is nothing to finance.";
  if (!(summary.balance > 0)) return "Nothing is owed on this invoice.";
  return null;
}

/** The balance a WITH-deposit verification is worked on: what remains once the deposit is paid. */
function withDepositBalanceCents(summary: { billedTotal: number; depositDue: number; balanceBeforeFee: number; totalPaid: number; writtenOff?: number }): number {
  const third = depositThirdCents(summary);
  // Not yet paid: show the figures the plan WILL have once it is (the deposit owed off the total). Paid: the real balance.
  return dollarsToCents(summary.totalPaid - (summary.writtenOff ?? 0)) >= third ? dollarsToCents(summary.balanceBeforeFee) : dollarsToCents(summary.billedTotal) - third;
}

/** What "Verify financing" shows: the balance, the customer's choice, and each plan's figures for each option. */
export async function financingOptionsFor(prisma: PrismaClient, estimateId: string): Promise<FinancingOptions> {
  const { paymentSummary } = await import("./stripePayments");
  const summary = await paymentSummary(prisma, estimateId, "https://unused.invalid");
  if (!summary) throw new FinancingFeeError("Estimate not found.", 404);
  const blockedReason = financingBlockedReason(summary);
  const billedCents = dollarsToCents(summary.billedTotal);
  const wholeCents = dollarsToCents(summary.balanceBeforeFee);
  const afterDepositCents = withDepositBalanceCents(summary);
  const plans = await plansForRoot(prisma, summary.estimateId);
  return {
    estimateId: summary.estimateId,
    number: summary.number,
    balance: summary.balanceBeforeFee,
    blockedReason,
    withDepositBlockedReason: withDepositReason(summary),
    applied: summary.financingFee,
    choice: summary.financingStatus,
    options: plans.filter((p) => p.active).map((p) => {
      const a = financedForChoice(p, "with_deposit", billedCents, afterDepositCents);
      const b = financedForChoice(p, "no_deposit", billedCents, wholeCents);
      return {
        planNumber: p.planNumber,
        description: p.description,
        withDeposit: { fee: toDollars(a.feeCents), discount: toDollars(a.discountCents), financed: toDollars(a.financedCents) },
        noDeposit: { fee: toDollars(b.feeCents), financed: toDollars(b.financedCents) },
      };
    }),
  };
}

// ─── Where the financing stands: the customer's choice, then the verification ─────────────────

/** The status the office's screens print (shared/financingDisplay.ts financingStatusLine): dates, no money. */
export type FinancingStatusView = FinancingStatus;

/**
 * The customer's choice (the ROOT estimate's financingChoice* columns) and the live verification, as
 * one view — null when nothing was chosen and nothing is verified. The verification wins: a fee row is
 * what the office confirmed, so the option and plan it names are the truth even where the customer
 * chose differently (the office set them from a phone call, or changed them). `fee` may be handed in
 * to save the query paymentSummary already ran.
 */
export async function financingStatusFor(
  db: Db,
  rootId: string,
  fee?: FinancingFeeView | null,
): Promise<FinancingStatusView | null> {
  const live = fee === undefined ? await activeFinancingFeeFor(db, [rootId]) : fee;
  const row = await db.issuedEstimate.findUnique({
    where: { id: rootId },
    select: { financingChoiceOption: true, financingChoicePlan: true, financingChosenAt: true, financingChosenBy: true },
  });
  const chosenOption = asOption(row?.financingChoiceOption);
  if (live) {
    return {
      option: live.option ?? chosenOption,
      planNumber: live.planNumber,
      chosenAt: row?.financingChosenAt ?? null,
      chosenBy: row?.financingChosenBy ?? null,
      verified: true,
      approvalNumber: live.approvalNumber,
      verifiedAt: live.verifiedAt,
      verifiedBy: live.verifiedBy,
    };
  }
  if (!row || !chosenOption || !row.financingChoicePlan) return null;
  return {
    option: chosenOption,
    planNumber: row.financingChoicePlan,
    chosenAt: row.financingChosenAt,
    chosenBy: row.financingChosenBy,
    verified: false,
    approvalNumber: null,
    verifiedAt: null,
    verifiedBy: null,
  };
}

export type SaveChoiceResult =
  | { ok: true; financingUrl: string }
  | { ok: false; status: 400 | 404 | 409; reason: string };

/**
 * THE CUSTOMER'S CHOICE (Kyle, 2026-11-28, Tier 2): "Pay 1/3 Deposit — Save 3%" or "No Deposit —
 * Finance Full Balance", and a plan, saved from their own estimate page (POST /e/:token/finance — the
 * token is the credential and scopes this to ONE estimate, like /e/:token/sign). Stores ONLY the
 * option, the plan, when, and that the customer chose it; nothing else is taken from the request.
 *
 * REFUSED, with the reason shown on their page: an unknown, malformed, superseded or void token (the
 * one 404 every failure shares — no prober learns which), a lost estimate, a change order (financing
 * is on the root — Tier 2), a plan the estimate does not offer, an option that is not one of the two,
 * and an estimate whose financing the office has already verified or that is paid in full. They may
 * change it as often as they like until then. The token is never written to a log or an event.
 */
export async function saveCustomerFinancingChoice(
  prisma: PrismaClient,
  token: string,
  input: { option: string; planNumber: string },
): Promise<SaveChoiceResult> {
  // The same shape gate as getEstimateByToken: a junk path segment never becomes a database lookup.
  if (!token || token.length !== 64 || !/^[0-9a-f]+$/.test(token)) return { ok: false, status: 404, reason: "not found" };
  const est = await prisma.issuedEstimate.findUnique({
    where: { token },
    select: {
      id: true, number: true, status: true, voidedAt: true, changeOrderForId: true, financingPlansJson: true,
      signedAt: true, supersededBy: { select: { id: true } },
      financingChoiceOption: true, financingChoicePlan: true,
    },
  });
  if (!est || est.supersededBy || est.status === "void" || est.voidedAt) return { ok: false, status: 404, reason: "not found" };
  if (est.status === "lost") {
    return { ok: false, status: 409, reason: "This estimate has been closed. Call Red Cedar Electric if you would like to move forward." };
  }
  if (est.changeOrderForId) {
    return { ok: false, status: 400, reason: "Financing is arranged on the original estimate — open that one to choose." };
  }
  const option = asOption((input.option ?? "").trim());
  if (!option) return { ok: false, status: 400, reason: "Choose one of the two financing options." };
  const plans = plansFromSnapshot(est.financingPlansJson)?.filter((p) => p.active) ?? [];
  const wanted = (input.planNumber ?? "").trim();
  const plan = plans.find((p) => p.planNumber === wanted);
  if (!plan) return { ok: false, status: 400, reason: "Choose one of the plans shown." };
  if (est.signedAt) {
    const { paymentSummary } = await import("./stripePayments");
    const summary = await paymentSummary(prisma, est.id, "https://unused.invalid");
    if (summary?.financingFee) {
      return { ok: false, status: 409, reason: "Your financing has already been confirmed by Red Cedar Electric. Call us if you need to change it." };
    }
    if (summary?.paidInFull) return { ok: false, status: 409, reason: "This invoice is paid in full — there is nothing to finance." };
  }
  // Saving what is already saved writes nothing: a re-press cannot pad the estimate's history.
  if (est.financingChoiceOption === option && est.financingChoicePlan === plan.planNumber) {
    const { financingUrl: sameUrl } = await getCompanyProfile();
    return { ok: true, financingUrl: sameUrl };
  }
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    await tx.issuedEstimate.update({
      where: { id: est.id },
      data: { financingChoiceOption: option, financingChoicePlan: plan.planNumber, financingChosenAt: now, financingChosenBy: "customer" },
    });
    await tx.issuedEstimateEvent.create({
      data: {
        estimateId: est.id,
        type: "financing_chosen",
        actor: "customer",
        detail: `Customer chose financing — ${option === "with_deposit" ? "with the deposit" : "no deposit"} — Plan ${plan.planNumber}. Not verified yet.`,
      },
    });
  });
  logSystemEvent("info", "financials", `Financing chosen by the customer — ${option} Plan ${plan.planNumber} on ${est.number}`, { estimateId: est.id, option, planNumber: plan.planNumber });
  const { financingUrl } = await getCompanyProfile();
  return { ok: true, financingUrl };
}

/**
 * The office's way out of a choice (standing rule: everything can be taken back): clears what the
 * customer chose from the invoice. Refused once financing is verified — remove that first. The office
 * CHANGES a choice by verifying a different option/plan in "Verify financing"; this only clears it.
 */
export async function clearFinancingChoice(
  prisma: PrismaClient,
  estimateId: string,
  actor: string = FINANCING_ACTOR,
): Promise<{ estimateId: string }> {
  const { invoiceRootId } = await import("./invoiceGroup");
  const rootId = await invoiceRootId(prisma, estimateId);
  const root = await prisma.issuedEstimate.findUnique({
    where: { id: rootId },
    select: { id: true, number: true, financingChoiceOption: true, financingChoicePlan: true },
  });
  if (!root) throw new FinancingFeeError("Estimate not found.", 404);
  if (await prisma.financingFee.count({ where: { estimateId: root.id, removedAt: null } })) {
    throw new FinancingFeeError("Financing is verified on this invoice — remove the verification first.", 409);
  }
  if (!root.financingChoiceOption) throw new FinancingFeeError("The customer has not chosen financing.", 409);
  await prisma.$transaction(async (tx) => {
    await tx.issuedEstimate.update({
      where: { id: root.id },
      data: { financingChoiceOption: null, financingChoicePlan: null, financingChosenAt: null, financingChosenBy: null },
    });
    await tx.issuedEstimateEvent.create({
      data: { estimateId: root.id, type: "financing_choice_cleared", actor, detail: `Financing choice cleared — it was ${root.financingChoiceOption} Plan ${root.financingChoicePlan}.` },
    });
  });
  logSystemEvent("info", "financials", `Financing choice cleared on ${root.number}`, { estimateId: root.id, actor });
  return { estimateId: root.id };
}

// ─── Verify / remove ─────────────────────────────────────────────────────────────────────────

export interface VerifyFinancingInput {
  planNumber: string;
  option: FinancingChoiceOption | string;
  /** Synchrony's approval number — REQUIRED (Kyle, 2026-11-28: "Synchrony approval number"). */
  approvalNumber: string;
}

/**
 * "Verify financing" — the ONE step (Kyle, 2026-11-28; it replaced "Add the financing fee"): the
 * option the customer chose (or told the office by phone), the plan, and Synchrony's approval
 * number, saved with who verified it and when, and the fee becomes real on the invoice.
 *
 *   WITH THE DEPOSIT   needs the one-third deposit PAID ("Collect the deposit first, or switch to no
 *                      deposit."). The fee is worked on the balance after it (Decision 7, byte-identical:
 *                      financingFeeCents on summary.balanceBeforeFee), and "Deposit discount (3%)" is
 *                      frozen on the fee row — 3% of the billed documents, after military / senior /
 *                      custom discounts and any warranty share.
 *   NO DEPOSIT         no discount; the fee is on the whole balance. A "Deposit required" tick that
 *                      is on and unpaid is switched OFF — the same write the CRM's terms setter makes
 *                      (PATCH /issued-estimates/:id/terms), with an event naming this — so the job
 *                      leaves "awaiting deposit" and can be scheduled. Removing the verification
 *                      ticks it back (removeFinancingFee).
 *
 * Refuses, with the reason on screen, an invoice that is paid, already verified, or has no balance; an
 * unknown plan; an option that is not one of the two; a missing or over-long approval number.
 */
export async function verifyFinancing(
  prisma: PrismaClient,
  estimateId: string,
  input: VerifyFinancingInput,
  actor: string = FINANCING_ACTOR,
): Promise<FinancingFeeView> {
  const approval = (input.approvalNumber ?? "").trim();
  if (!approval) throw new FinancingFeeError("Type Synchrony's approval number to verify the financing.", 400);
  if (approval.length > FINANCING_AUTH_MAX) throw new FinancingFeeError(`Keep the approval number under ${FINANCING_AUTH_MAX} characters.`, 400);
  const option = asOption(String(input.option ?? "").trim());
  if (!option) throw new FinancingFeeError("Choose with deposit or no deposit.", 400);

  const { paymentSummary } = await import("./stripePayments");
  const summary = await paymentSummary(prisma, estimateId, "https://unused.invalid");
  if (!summary) throw new FinancingFeeError("Estimate not found.", 404);
  const blocked = financingBlockedReason(summary);
  if (blocked) throw new FinancingFeeError(blocked, 409);
  if (option === "with_deposit") {
    const needDeposit = withDepositReason(summary);
    if (needDeposit) throw new FinancingFeeError(needDeposit, 409);
  }

  const wanted = (input.planNumber ?? "").trim();
  const plan = (await plansForRoot(prisma, summary.estimateId)).find((p) => p.active && p.planNumber === wanted);
  if (!plan) throw new FinancingFeeError(`Plan ${wanted || "?"} is not one of the plans offered on this estimate.`, 400);

  // Decision 7, untouched: half the plan rate on the balance owing (after the deposit when it is in).
  const feeBaseCents = dollarsToCents(summary.balanceBeforeFee);
  const figures = financedForChoice(plan, option, dollarsToCents(summary.billedTotal), feeBaseCents);
  const feeCents = figures.feeCents;
  const discountCents = figures.discountCents;
  const now = new Date();
  const row = await prisma.$transaction(async (tx) => {
    // Re-checked inside the transaction BEHIND A ROW LOCK on the root invoice: two clicks, two
    // tabs or a retry must not make two verifications. Postgres runs READ COMMITTED, so a plain re-check
    // alone could still see nothing while the other insert was uncommitted; the lock makes the
    // second verifier wait, and its re-check then sees the first one's commit (2026-10-09).
    await tx.$queryRaw`SELECT "id" FROM "IssuedEstimate" WHERE "id" = ${summary.estimateId} FOR UPDATE`;
    const existing = await tx.financingFee.findFirst({ where: { estimateId: summary.estimateId, removedAt: null }, select: { id: true } });
    if (existing) throw new FinancingFeeError("Financing is already verified on this invoice.", 409);

    // NO DEPOSIT: take the unpaid "Deposit required" tick off EVERY live document of the invoice that has it
    // on (the root and any signed change order - the gate is any document's tick), so the job can be
    // scheduled. The ids are kept on the fee row so removing the verification puts each tick back.
    const depositUntickedIds: string[] = [];
    if (option === "no_deposit" && !summary.depositSatisfied) {
      for (const d of summary.documents.filter((x) => x.depositRequired)) {
        const live = await tx.issuedEstimate.findUnique({ where: { id: d.id }, select: { depositRequired: true } });
        if (!live?.depositRequired) continue;
        await setDepositRequiredTx(tx, d.id, false, actor, `deposit not required — the customer is financing with no deposit (Plan ${plan.planNumber}, approval #${approval})`);
        depositUntickedIds.push(d.id);
      }
    }
    const depositUnticked = depositUntickedIds.length > 0;

    const created = await tx.financingFee.create({
      data: {
        estimateId: summary.estimateId,
        planNumber: plan.planNumber,
        planDescription: plan.description,
        discountRatePct: plan.discountRatePct,
        feeBaseCents,
        feeCents,
        appliedBy: actor,
        option,
        approvalNumber: approval,
        verifiedBy: actor,
        verifiedAt: now,
        depositDiscountCents: discountCents,
        depositUntickedIds,
      },
      select: FEE_SELECT,
    });
    await tx.issuedEstimateEvent.create({
      data: {
        estimateId: summary.estimateId,
        type: "financing_fee_applied", // the same event type the fee has always written - the trail reads on one line of history
        actor,
        detail: `Financing verified — ${option === "with_deposit" ? "with the deposit" : "no deposit"}, Plan ${plan.planNumber} (${plan.description}), approval #${approval}: fee $${toDollars(feeCents).toFixed(2)} on a balance of $${toDollars(feeBaseCents).toFixed(2)}${discountCents > 0 ? `, deposit discount (3%) −$${toDollars(discountCents).toFixed(2)}` : ""}; $${toDollars(figures.financedCents).toFixed(2)} to run on Synchrony.${depositUnticked ? " \"Deposit required\" was switched off." : ""}`,
      },
    });
    return created;
  });
  logSystemEvent("info", "financials", `Financing verified — Plan ${plan.planNumber} ${option} on ${summary.number}: fee $${toDollars(feeCents).toFixed(2)}, discount $${toDollars(discountCents).toFixed(2)}`, {
    feeId: row.id, estimateId: summary.estimateId, planNumber: plan.planNumber, option, feeBase: toDollars(feeBaseCents), fee: toDollars(feeCents), depositDiscount: toDollars(discountCents), actor,
  });
  return viewOf(row, null);
}

/**
 * The CRM's "Deposit required" setter (PATCH /issued-estimates/:id/terms in app.ts), as one inside-a-
 * transaction write, for the two places that must make the SAME change with the SAME event: a
 * no-deposit verification switches it off, and removing that verification switches it back on. Same
 * column, same `terms_changed` event the terms route writes — so the Estimate's trail reads one way.
 */
async function setDepositRequiredTx(tx: Prisma.TransactionClient, estimateId: string, value: boolean, actor: string, detail: string): Promise<void> {
  await tx.issuedEstimate.update({ where: { id: estimateId }, data: { depositRequired: value } });
  await tx.issuedEstimateEvent.create({ data: { estimateId, type: "terms_changed", actor, detail } });
}

/**
 * The deposit went away after "with deposit" was verified (voided, or a refund) and BEFORE Synchrony
 * paid: the 3% was earned by that deposit, so it goes (Kyle, 2026-11-28: "The 3% goes if the
 * verification is removed or the deposit is voided"). Called after a payment is voided
 * (paymentVoid.ts) and any other time money comes off an invoice. A LOCKED fee (the Synchrony payment
 * is recorded) is final and is left alone — the discount is inside what Synchrony funded.
 * Never throws into the caller: the void it follows has already committed.
 */
export async function reconcileDepositDiscount(prisma: PrismaClient, estimateId: string): Promise<boolean> {
  try {
    const { paymentSummary } = await import("./stripePayments");
    const summary = await paymentSummary(prisma, estimateId, "https://unused.invalid");
    const fee = summary?.financingFee;
    if (!summary || !fee || fee.locked || fee.depositDiscount <= 0) return false;
    if (!withDepositReason(summary)) return false; // the deposit is still in
    const cleared = await prisma.financingFee.updateMany({ where: { id: fee.id, removedAt: null, depositDiscountCents: { gt: 0 } }, data: { depositDiscountCents: 0 } });
    if (cleared.count === 0) return false;
    await prisma.issuedEstimateEvent.create({
      data: {
        estimateId: summary.estimateId,
        type: "financing_discount_removed",
        actor: FINANCING_ACTOR,
        detail: `Deposit discount (3%) of $${fee.depositDiscount.toFixed(2)} removed — the deposit is no longer paid. Verify financing again once it is collected, or switch to no deposit.`,
      },
    });
    logSystemEvent("warn", "financials", `Deposit discount removed on ${summary.number} — the deposit is no longer in`, { estimateId: summary.estimateId, feeId: fee.id, depositDiscount: fee.depositDiscount });
    return true;
  } catch (err) {
    logSystemEvent("error", "financials", `Could not reconcile the deposit discount on ${estimateId}: ${err instanceof Error ? err.message : String(err)}`, { estimateId });
    return false;
  }
}

/**
 * "Remove verification" (it was "Remove financing fee") — with a reason, until the Synchrony payment is
 * recorded. The row is kept and marked, never deleted. A "Deposit required" tick a no-deposit
 * verification took off is put back on, with an event, so the job is gated on its deposit again.
 * (The deposit discount goes with the row: it lives on it.)
 */
export async function removeFinancingFee(
  prisma: PrismaClient,
  feeId: string,
  reason: string,
  actor: string = FINANCING_ACTOR,
): Promise<{ id: string; estimateId: string; removedAt: Date; removeReason: string }> {
  const why = (reason ?? "").trim();
  if (why.length === 0) throw new FinancingFeeError("Say why the financing fee is being removed.", 400);
  if (why.length > FEE_REMOVE_REASON_MAX) throw new FinancingFeeError(`Keep the reason under ${FEE_REMOVE_REASON_MAX} characters.`, 400);

  const fee = await prisma.financingFee.findUnique({ where: { id: feeId } });
  if (!fee) throw new FinancingFeeError("Financing fee not found.", 404);
  if (fee.removedAt) {
    throw new FinancingFeeError(`This fee was already removed on ${fee.removedAt.toISOString().slice(0, 10)}${fee.removeReason ? ` — ${fee.removeReason}` : ""}.`, 409);
  }
  const est = await prisma.issuedEstimate.findUnique({ where: { id: fee.estimateId }, select: { id: true, number: true } });
  const now = new Date();
  const label = `$${toDollars(fee.feeCents).toFixed(2)} Plan ${fee.planNumber}`;
  await prisma.$transaction(async (tx) => {
    // The lock check and the write sit together behind a row lock on the fee (2026-10-09): a
    // Synchrony payment being recorded at the same moment takes the same lock, so it either lands
    // first — and this refuses — or waits and finds the fee removed.
    await tx.$queryRaw`SELECT "id" FROM "FinancingFee" WHERE "id" = ${fee.id} FOR UPDATE`;
    const lock = (await locksFor(tx, [fee.id])).get(fee.id);
    if (lock) {
      throw new FinancingFeeError(
        "A Synchrony payment is recorded against this fee — void that payment first (administrator only); the fee unlocks when it is voided.",
        409,
      );
    }
    // Conditional write: a second remove racing this one updates nothing and is told so, instead
    // of overwriting the first remove's reason and time.
    const updated = await tx.financingFee.updateMany({
      where: { id: fee.id, removedAt: null },
      data: { removedAt: now, removedBy: actor, removeReason: why },
    });
    if (updated.count === 0) throw new FinancingFeeError("This fee was already removed.", 409);
    if (est) {
      await tx.issuedEstimateEvent.create({
        data: { estimateId: est.id, type: "financing_fee_removed", actor, detail: `Financing verification removed — ${label}${fee.approvalNumber ? `, approval #${fee.approvalNumber}` : ""}: ${why}` },
      });
      // The no-deposit verification took "Deposit required" off those documents - put each back (only
      // where it is still off and the document is still a live one).
      for (const id of fee.depositUntickedIds) {
        const doc = await tx.issuedEstimate.findUnique({ where: { id }, select: { depositRequired: true, voidedAt: true, status: true } });
        if (!doc || doc.depositRequired || doc.voidedAt || doc.status === "void") continue;
        await setDepositRequiredTx(tx, id, true, actor, "deposit required — the no-deposit financing verification was removed");
      }
    }
  });
  logSystemEvent("warn", "financials", `Financing verification removed — ${label}${est ? ` on ${est.number}` : ""}: ${why}`, {
    feeId: fee.id, estimateId: fee.estimateId, fee: toDollars(fee.feeCents), actor,
  });
  return { id: fee.id, estimateId: fee.estimateId, removedAt: now, removeReason: why };
}

// ─── The Synchrony payment ───────────────────────────────────────────────────────────────────

export interface SynchronyPaymentInput {
  estimateId: string;
  /** The gross the customer authorized — defaults to the balance with the fee (what is owed). */
  amount?: number;
  planNumber?: string;
  authNumber: string;
  paidAt?: Date;
  note?: string | null;
  customerId?: string | null;
  visitId?: string | null;
}

/**
 * "Record Synchrony payment" — closes the financed balance. Needs the fee on the invoice (that is
 * what the customer authorized, and it carries the plan and the rate the cut is worked from); the
 * plan named must be the fee's plan; the balance must still be the one the fee was worked on; the
 * amount must be exactly what is owed — balance plus fee — because Synchrony releases the whole
 * financed amount at once (decision 8: no partial releases). Writes the Payment row (method
 * "synchrony", gross = amount, cut and net captured) and the invoice's audit event.
 */
export async function recordSynchronyPayment(prisma: PrismaClient, input: SynchronyPaymentInput, actor: string = FINANCING_ACTOR) {
  const auth = (input.authNumber ?? "").trim();
  if (!auth) throw new FinancingFeeError("Type Synchrony's authorization number for this payment.", 400);
  if (auth.length > FINANCING_AUTH_MAX) throw new FinancingFeeError(`Keep the authorization number under ${FINANCING_AUTH_MAX} characters.`, 400);

  const { paymentSummary } = await import("./stripePayments");
  const summary = await paymentSummary(prisma, input.estimateId, "https://unused.invalid");
  if (!summary) throw new FinancingFeeError("Estimate not found.", 404);
  const fee = summary.financingFee;
  if (!fee) {
    throw new FinancingFeeError("Verify the financing first — \"Verify financing\" on the payment panel — so the plan and the fee are on the invoice before the payment is recorded.", 409);
  }
  if (fee.locked) throw new FinancingFeeError("A Synchrony payment is already recorded against this fee.", 409);
  // Decision 8 (as of 2026-11-28: a TICKED, unpaid deposit still blocks), enforced where the money is recorded and not only where the fee is added.
  const depositReason = financingDepositReason(summary);
  if (depositReason) throw new FinancingFeeError(depositReason, 409);
  if (input.planNumber && input.planNumber.trim() !== fee.planNumber) {
    throw new FinancingFeeError(`The verification on this invoice is for Plan ${fee.planNumber} — remove it and verify again for Plan ${input.planNumber.trim()}.`, 409);
  }
  if (feeBaseDrifted(fee.feeBase, summary.balanceBeforeFee)) {
    throw new FinancingFeeError(feeBaseDriftReason(fee.feeBase, summary.balanceBeforeFee), 409);
  }
  const owed = summary.balance;
  const amount = input.amount === undefined ? owed : round2(input.amount);
  if (!(amount > 0)) throw new FinancingFeeError("The amount must be more than $0.", 400);
  if (amount > owed + 0.01) throw new FinancingFeeError(`$${amount.toFixed(2)} is more than the $${owed.toFixed(2)} owed on ${summary.number} (balance plus the financing fee).`, 409);
  // NO PARTIAL RELEASES (Kyle, 2026-10-08, decision 8: "I will not include partial releases"). A
  // smaller amount would lock the fee with money still owed and the fee wrong for what was financed.
  if (amount < owed - 0.01) {
    throw new FinancingFeeError(
      `$${amount.toFixed(2)} is less than the $${owed.toFixed(2)} owed on ${summary.number} (balance plus the financing fee). Synchrony releases the whole financed amount at once — no partial releases. If the customer is financing a different amount, remove the verification (with a reason) and verify again on the right balance.`,
      409,
    );
  }

  const feeRow = await prisma.financingFee.findUniqueOrThrow({ where: { id: fee.id }, select: { discountRatePct: true } });
  const grossCents = dollarsToCents(amount);
  const cutCents = lenderCutCents(grossCents, feeRow.discountRatePct);
  const netCents = grossCents - cutCents;
  const paidAt = input.paidAt ?? new Date();

  const root = await prisma.issuedEstimate.findUniqueOrThrow({
    where: { id: summary.estimateId },
    select: { id: true, number: true, customerId: true, jobVisitId: true, visitId: true },
  });
  const payment = await prisma.$transaction(async (tx) => {
    // Re-checked BEHIND A ROW LOCK on the fee (2026-10-09): a double-submit, a retry or two tabs
    // must not write two Synchrony rows — the second would read as an overpayment, book Synchrony's
    // cut twice and send two receipts. removeFinancingFee takes the same lock, so a remove racing
    // this record is seen here too.
    await tx.$queryRaw`SELECT "id" FROM "FinancingFee" WHERE "id" = ${fee.id} FOR UPDATE`;
    const live = await tx.financingFee.findFirst({ where: { id: fee.id, removedAt: null }, select: { id: true } });
    if (!live) throw new FinancingFeeError("The financing fee was removed while this payment was being recorded — add it again first.", 409);
    if ((await locksFor(tx, [fee.id])).has(fee.id)) throw new FinancingFeeError("A Synchrony payment is already recorded against this fee.", 409);
    const row = await tx.payment.create({
      data: {
        amount,
        method: "synchrony",
        kind: "final",
        payer: "customer",
        status: "paid",
        customerId: input.customerId ?? root.customerId,
        estimateId: root.id,
        visitId: input.visitId ?? root.jobVisitId ?? root.visitId ?? null,
        note: input.note ?? null,
        paidAt,
        financingFeeId: fee.id,
        financingPlanNumber: fee.planNumber,
        financingAuthNumber: auth,
        financingNet: toDollars(netCents),
        financingCut: toDollars(cutCents),
      },
    });
    await tx.issuedEstimateEvent.create({
      data: {
        estimateId: root.id,
        type: "synchrony_payment",
        actor,
        detail: `Synchrony payment recorded — Plan ${fee.planNumber}, auth ${auth}: $${amount.toFixed(2)} financed; Synchrony's cut $${toDollars(cutCents).toFixed(2)}, $${toDollars(netCents).toFixed(2)} funded to Red Cedar.`,
      },
    });
    return row;
  });
  // The agents hear of the financed payment (work order agent-team, BA6), after the transaction.
  void emitHubEventSafe({ type: "payment.received", paymentId: payment.id });
  logSystemEvent("info", "financials", `Synchrony payment recorded — $${amount.toFixed(2)} Plan ${fee.planNumber} on ${root.number}; net funded $${toDollars(netCents).toFixed(2)}`, {
    paymentId: payment.id, estimateId: root.id, feeId: fee.id, planNumber: fee.planNumber, gross: amount, cut: toDollars(cutCents), net: toDollars(netCents), actor,
  });
  return payment;
}

/**
 * The year's Synchrony cuts for the P&L — one expense row per live Synchrony payment, in the month
 * it was paid, like Stripe's fee rows (treasury.ts stripeFeeRows). Collected stays GROSS.
 */
export async function synchronyCutRows(
  db: Db,
  bounds: { from: Date; to: Date },
  extraWhere: Prisma.PaymentWhereInput = {},
): Promise<{ month: number; amount: number; paymentId: string; net: number; date: Date; planNumber: string | null }[]> {
  const rows = await db.payment.findMany({
    where: { method: "synchrony", status: "paid", voidedAt: null, financingCut: { gt: 0 }, paidAt: { gte: bounds.from, lt: bounds.to }, ...extraWhere },
    select: { id: true, financingCut: true, financingNet: true, paidAt: true, financingPlanNumber: true },
  });
  return rows.map((r) => ({
    month: r.paidAt!.getMonth(), amount: r.financingCut!, paymentId: r.id, net: r.financingNet ?? 0, date: r.paidAt!, planNumber: r.financingPlanNumber,
  }));
}
