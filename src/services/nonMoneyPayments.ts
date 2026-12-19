/**
 * Payment rows that CLOSE an invoice but are NOT money (ONE list, Grok team write-off request,
 * 2026-12-13).
 *
 *   - "discount": the retired 3% non-card programme (2026-08-25 -> 08-30). No writer today; the rows
 *     are kept so those invoices still close to zero.
 *   - "write_off": a balance Kyle gave up on (services/writeOff.ts). Never collected, never revenue,
 *     never a deposit, never a Stripe fee, never a bank match, never a receipt.
 *
 * Every reader that answers "how much MONEY" excludes these methods through THIS constant, not a
 * hard-coded string - adding a third non-money method here covers all of them at once. The
 * settlement readers (paymentSummary's balance, GET /invoices' balance) deliberately KEEP these rows,
 * because closing the balance is exactly what they are for.
 */

import { WRITE_OFF_METHOD } from "../../shared/writeOff";

export const NON_MONEY_METHODS: readonly string[] = ["discount", WRITE_OFF_METHOD];

/** Prisma `where` fragment: `method` is a money method. Spread into a Payment where. */
export const MONEY_METHOD_WHERE: { method: { notIn: string[] } } = { method: { notIn: [...NON_MONEY_METHODS] } };

export const isNonMoneyMethod = (method: string | null | undefined): boolean =>
  NON_MONEY_METHODS.includes(method ?? "");
