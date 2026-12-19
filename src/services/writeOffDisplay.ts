/**
 * How a write-off reads on a CUSTOMER-FACING document (review finding F1, 2026-12-13; services/writeOff.ts).
 *
 * A write-off closes a balance but is not a payment, and the customer is never told "written off". So every
 * document a person can send or print for an invoice - the invoice email, the itemized invoice PDF and the
 * customer's estimate page, the receipts, the Job Completion Report - follows the same three rules:
 *
 *   (a) "Paid to date" and any "Payments received" list count MONEY only: `moneyPaidOf` = totalPaid - writtenOff,
 *       and a write-off row never appears in a payments list (`isPaymentRow`).
 *   (b) So that "Invoice total - Paid to date = Balance" still adds up on the page, ONE neutral line,
 *       "Adjustment -$X.XX", prints when (and only when) something was written off.
 *   (c) "PAID IN FULL" / "Paid in full on <date>" never prints for an invoice closed by a write-off: the $0.00
 *       balance is shown instead (`closedByWriteOff` on the payment summary).
 *
 * Nothing here sends anything: these documents only go out when a person sends them.
 */

import { WRITE_OFF_METHOD } from "../../shared/writeOff";

const round2 = (n: number) => Math.round(n * 100) / 100;

/** The neutral word the customer sees for a balance that was written off. */
export const ADJUSTMENT_LABEL = "Adjustment";

/** What the customer actually PAID: the settlement figure `totalPaid` includes a write-off, which is never money. */
export function moneyPaidOf(s: { totalPaid: number; writtenOff?: number | null }): number {
  return round2(s.totalPaid - (s.writtenOff ?? 0));
}

/** True for a row that belongs in a "payments received" list: a write-off never does. */
export function isPaymentRow(p: { method: string }): boolean {
  return p.method !== WRITE_OFF_METHOD;
}

/** "-$4.87" for the plain-text and PDF documents (Helvetica has no true minus sign). */
export function adjustmentText(writtenOff: number): string {
  return `-$${round2(writtenOff).toFixed(2)}`;
}

/**
 * The Adjustment table row for the HTML emails and pages, or "" when nothing was written off. `pad` is the
 * surrounding table's own cell padding so the row sits like its neighbours.
 */
export function adjustmentRowHtml(writtenOff: number | null | undefined, pad = "4px 0", color = "#666"): string {
  if (!((writtenOff ?? 0) > 0.009)) return "";
  return `<tr><td style="padding:${pad};color:${color};">${ADJUSTMENT_LABEL}</td><td style="text-align:right;padding:${pad};">&minus;$${round2(writtenOff as number).toFixed(2)}</td></tr>`;
}
