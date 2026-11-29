/**
 * What a financing plan card SAYS - the words and the lookups, shared by the CRM, the field app and
 * the customer's page so the three read the same (2026-10-08, one-estimating-system plan, Phase 5
 * unit B, Detail B "Where it lives").
 *
 * This file does no money arithmetic. The figures (deposit, fee, amount financed, monthly payment)
 * were worked out ON THE SERVER by the one calculator (shared/financing.ts) and ride on
 * `QuoteMoney.financing`; a screen LOOKS THE TICK UP here and prints what it finds. It imports only
 * TYPES from financing.ts, so no rate arithmetic is bundled with a screen, and the customer-safe
 * types it works on carry no Synchrony discount rate (Red Cedar's cost) at all.
 *
 * Wording, Kyle 2026-10-08 (Detail B): the monthly figure carries Synchrony's OWN labels - "Fixed
 * monthly payment" for a reduced-APR plan, "Suggested equal monthly payment" for a deferred-interest
 * plan - and each card carries that plan's Synchrony disclosure VERBATIM from Settings. There is no
 * "total payments with interest" anywhere: it cannot be reproduced without Synchrony's billing-cycle
 * dates, and a credit-cost figure that does not match the lender's is worse than none.
 *
 * Plain functions only - no TS enum, no constructor parameter properties - so the client and field
 * tsconfigs (erasableSyntaxOnly) and the server all accept this file as-is.
 */

import type {
  FinancingChoiceOption,
  FinancingOffer,
  FinancingPlanType,
  FinancingPlanView,
  QuoteFinancing,
  SelectionFinancing,
} from "./financing";
import { selectionKey } from "./quoteMoney";

/** Whole dollars, no cents - the monthly payment is always rounded up to a whole dollar. */
export function wholeDollars(n: number): string {
  return `$${Math.round(n)}`;
}

/** Dollars and cents, formatted EXACTLY as every other money figure on these screens (no thousands comma). */
export function dollarsAndCents(n: number): string {
  return `$${n.toFixed(2)}`;
}

/** Synchrony's own label for the monthly figure of a plan type. */
export function monthlyLabel(type: FinancingPlanType): string {
  return type === "reduced_apr" ? "Fixed monthly payment" : "Suggested equal monthly payment";
}

/** "11.99% APR - 86 months" for a reduced-APR plan; "18 month promotion" for deferred interest. */
export function termLine(plan: Pick<FinancingPlanView, "type" | "apr" | "months">): string {
  if (plan.type === "reduced_apr") {
    return plan.apr === null ? `${plan.months} months` : `${plan.apr}% APR · ${plan.months} months`;
  }
  return `${plan.months} month promotion`;
}

/** The card's title: "Plan 965 - 11.99% APR until paid in full". */
export function planTitle(plan: Pick<FinancingPlanView, "planNumber" | "description">): string {
  return `Plan ${plan.planNumber} — ${plan.description}`;
}

/**
 * The two labelled lines under the monthly figure on a plan card, in order: the deposit and the amount
 * financed. There is NO financing-fee line (Kyle, 2026-11-28, "Remove from customer view": no
 * "Financing fee" line on any customer surface - the customer sees the amount financed and the monthly
 * payment, never a line called a financing fee and never the fee itemized). This supersedes the
 * 2026-10-08 "the fee is its own line, never folded in" for every customer-facing surface; the office
 * keeps the fee as its own line in the CRM (Verify financing card, payment panel, P&L). The fee is
 * still inside `financed` - only what is shown changed, never the arithmetic.
 */
export function breakdownRows(offer: Pick<FinancingOffer, "deposit" | "financed">): Array<{
  /** The FinancingFigures field this row prints - the customer page repaints the right cell by it. */
  key: "deposit" | "financed";
  label: string;
  value: string;
}> {
  return [
    { key: "deposit", label: "Deposit (one third, paid up front)", value: dollarsAndCents(offer.deposit) },
    { key: "financed", label: "Amount financed", value: dollarsAndCents(offer.financed) },
  ];
}

/**
 * THE ONE DRIFT TEST (decision 7, 2026-10-09): the balance a fee was worked on (`feeBase`) against the
 * balance before the fee now (`balanceBeforeFee`). They agree to the cent until a change order joins
 * the invoice, a payment is voided or a payment lands after the fee went on. The server refuses to
 * record the Synchrony payment (services/financingFee.ts recordSynchronyPayment), the CRM greys the
 * button (SynchronyFinancing.tsx synchronyDriftReason) and the customer's "amount financed" wording
 * switches off (`financedBalanceLabel`) on THIS comparison and no other - never write a second one.
 */
export function feeBaseDrifted(feeBase: number, balanceBeforeFee: number): boolean {
  return Math.abs(feeBase - balanceBeforeFee) > 0.01;
}

/**
 * The balance row's label while a financing fee is applied and NOT yet paid through Synchrony (Kyle,
 * 2026-11-28, "Remove from customer view"): the customer is shown the amount financed, never a fee
 * line, so the balance - which still includes the fee - reads as what Synchrony is financing. Null
 * when no fee is applied, the Synchrony payment is already recorded (`locked`), or the balance has
 * DRIFTED off the balance the fee was verified on (`drifted`, from `feeBaseDrifted`): then the balance
 * is not what Synchrony approved, so the row keeps its ordinary label ("Balance" / "Balance due" /
 * "Remaining balance" / PAID IN FULL) and claims nothing about financing.
 */
export function financedBalanceLabel(fee: { planNumber: string; locked?: boolean; drifted?: boolean } | null | undefined): string | null {
  if (!fee || fee.locked || fee.drifted) return null;
  return `Amount financed through Synchrony — Plan ${fee.planNumber}`;
}

/** "or from $175/mo with financing" - the line under a selection total that opens the plan cards. */
export function fromLine(sel: Pick<SelectionFinancing, "fromMonthly">): string {
  return `or from ${wholeDollars(sel.fromMonthly)}/mo with financing`;
}

/**
 * The sentence at the top of the plan cards: it records nothing (decision 12 - the plan is chosen when
 * the customer applies, and verified by the office).
 *
 * Back to NEUTRAL 2026-11-28 (Kyle: "does not imply a 3% savings with a depoist we require for non
 * financing jobs"). The 2026-11-27 wording ("Financing covers the balance after the one-third
 * deposit. The deposit is still paid up front, before we schedule.") is gone from the normal flow -
 * the deposit-or-no-deposit choice lives only behind "Finance this project" (FINANCING_CHOICE_LABEL).
 */
export const FINANCING_SHEET_NOTE =
  "Estimated monthly payments. Nothing is chosen or recorded here.";

/** The warranty variant: identical, but a home-warranty claim reduced what the homeowner finances, so it is "your share". */
export const FINANCING_SHEET_NOTE_WARRANTY =
  "Estimated monthly payments on your share shown. Nothing is chosen or recorded here.";

/**
 * The sheet's header tail: the total the selection is shown at, and - when a home-warranty claim
 * reduced what the homeowner finances - the coverage and "your share" the cards were worked on, so
 * the one-third deposit on each card is visibly a third of the number beside it (review finding,
 * 2026-10-08). The figures are the server's; this only words them.
 */
export function sheetTotalLine(total: number | null, sel: Pick<SelectionFinancing, "warrantyCovered" | "yourShare">): string {
  const parts: string[] = [];
  if (total !== null) parts.push(`total ${dollarsAndCents(total)}`);
  if (sel.warrantyCovered !== undefined && sel.yourShare !== undefined) {
    parts.push(`warranty covers ${dollarsAndCents(sel.warrantyCovered)}`);
    parts.push(`your share ${dollarsAndCents(sel.yourShare)}`);
  }
  return parts.length ? ` · ${parts.join(" · ")}` : "";
}

/** The sheet's opening sentence: covers the balance, or - when a warranty claim reduced what is financed - "your share". */
export function financingSheetNote(sel: Pick<SelectionFinancing, "yourShare">): string {
  return sel.yourShare === undefined
    ? FINANCING_SHEET_NOTE
    : FINANCING_SHEET_NOTE_WARRANTY;
}

/** One selection's financing, or null when nothing is ticked, nothing is owed, or no plan is on offer. */
export function selectionFinancing(
  financing: QuoteFinancing | null | undefined,
  selected: readonly string[],
): SelectionFinancing | null {
  if (!financing || selected.length === 0) return null;
  return financing.bySelection[selectionKey(selected)] ?? null;
}

/**
 * The plan cards for one selection, in the order the Settings list gives (Kyle's: 965, 964, 920,
 * 924): each plan's customer-readable descriptor joined to that selection's finished figures. Null
 * when there is nothing to show. A plan the descriptors do not know is skipped, never invented.
 */
export function financingOffersFor(
  financing: QuoteFinancing | null | undefined,
  selected: readonly string[],
): { from: SelectionFinancing; offers: FinancingOffer[] } | null {
  const from = selectionFinancing(financing, selected);
  if (!financing || !from) return null;
  const offers: FinancingOffer[] = [];
  for (const fig of from.offers) {
    const plan = financing.plans.find((p) => p.planNumber === fig.planNumber);
    if (plan) offers.push({ ...plan, ...fig });
  }
  if (offers.length === 0) return null;
  return { from, offers };
}

/**
 * The lowest "from" among several selections - Estimate Intake's one-or-the-other bar, where the
 * customer will pick exactly ONE option so the honest headline is the cheapest alternative. Ties go
 * to the first key given.
 */
export function cheapestSelection(
  financing: QuoteFinancing | null | undefined,
  keys: ReadonlyArray<readonly string[]>,
): { key: string; from: SelectionFinancing } | null {
  let best: { key: string; from: SelectionFinancing } | null = null;
  for (const k of keys) {
    const from = selectionFinancing(financing, k);
    if (from && (!best || from.fromMonthly < best.from.fromMonthly)) best = { key: selectionKey(k), from };
  }
  return best;
}

// ─── The financing CHOICE words (Kyle + Gemini sync, 2026-11-28) ──────────────────────────────

/**
 * The two options' labels, exactly as Kyle worded them. Framed strictly as a deposit benefit: the
 * 3% is what the deposit EARNS. The 50% financing-cost split (Decision 7) is internal - it appears
 * in no customer screen, email or PDF, and no rate or "fee" rides on these words.
 */
export const FINANCING_CHOICE_LABEL: Record<FinancingChoiceOption, string> = {
  with_deposit: "Pay 1/3 Deposit — Save 3%",
  no_deposit: "No Deposit — Finance Full Balance",
};

/** The short words the office's status line uses. */
export const FINANCING_CHOICE_SHORT: Record<FinancingChoiceOption, string> = {
  with_deposit: "with deposit",
  no_deposit: "no deposit",
};

/** The signed page's deposit box (and the deposit-request email) for a customer who chose the deposit. */
export const FINANCING_CHOSEN_WITH_DEPOSIT = "You chose financing with the deposit. Pay the one-third deposit now to save 3%.";

/** The signed page for a customer who chose no deposit: no deposit request, and what happens next. */
export const FINANCING_CHOSEN_NO_DEPOSIT = "You chose to finance the whole balance. We'll confirm your Synchrony approval before we schedule.";

/**
 * Why a deposit request is not sent to a customer who chose to finance the whole balance with no deposit
 * (Tier 3). The server's refusal (paymentReceipts.ts) and the greyed "Deposit request" choice / field button
 * print this ONE sentence, so the control says why before it is pressed.
 */
export const FINANCING_NO_DEPOSIT_CHOSEN =
  "The customer chose to finance the whole balance with no deposit — verify their Synchrony approval on the payment card instead of asking for a deposit. To ask for one anyway, clear their financing choice first.";

/**
 * Where a job's financing stands, as every office screen reads it (Tier 4): the customer's choice
 * until the office verifies it, then the verification. `option` is null only on a legacy fee that
 * predates the choice.
 */
export interface FinancingStatus {
  option: FinancingChoiceOption | null;
  planNumber: string;
  chosenAt: string | Date | null;
  chosenBy: string | null;
  verified: boolean;
  approvalNumber: string | null;
  verifiedAt: string | Date | null;
  verifiedBy: string | null;
}

/**
 * "Financing chosen — with deposit — Plan 965 — not verified", then
 * "Financing verified — with deposit — Plan 965 — approval #A123". ONE sentence builder for the
 * Signed - awaiting deposit rows, the job drawer and the invoice drawer.
 */
export function financingStatusLine(s: Pick<FinancingStatus, "option" | "planNumber" | "verified" | "approvalNumber">): string {
  const parts = [s.verified ? "Financing verified" : "Financing chosen"];
  if (s.option) parts.push(FINANCING_CHOICE_SHORT[s.option]);
  parts.push(`Plan ${s.planNumber}`);
  if (s.verified) {
    if (s.approvalNumber) parts.push(`approval #${s.approvalNumber}`);
  } else {
    parts.push("not verified");
  }
  return parts.join(" — ");
}
