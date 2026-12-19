/**
 * Write off an invoice balance (Grok team request, Kyle-approved 2026-12-13; plan
 * .claude/plans/2026-12-13-write-off-balance.md).
 *
 *   "The only way to stop the 'balance still open' reminder emails was to record a fake $4.87 cash
 *    payment. That overstates revenue and cash collected, sends the customer a payment receipt, and
 *    makes the ledger wrong."
 *
 * THE RULES
 *   - A write-off is a Payment row, method "write_off" (shared/writeOff.ts), kind "other", payer
 *     "customer", status "paid". It lowers the HOMEOWNER balance exactly like the retired "discount"
 *     rows did and is NOT money: every money reader excludes it through nonMoneyPayments.ts. It is never
 *     a deposit (kind "other"), never the warranty company's share (payer "customer"), never refunded.
 *   - The amount is more than $0 and no more than the homeowner balance, to the cent.
 *   - Refused while a financing fee is applied and not yet paid (the balance carries the fee; only the
 *     Synchrony payment may close it). After the Synchrony payment is recorded the fee is locked and
 *     paid, and whatever plain balance remains may be written off.
 *   - NOTHING GOES TO THE CUSTOMER: no receipt email, no SMS, no hub "payment.received" event. This file
 *     imports none of them.
 *   - The 6 PM reminder sweep (services/invoiceReminders.ts) stops at paymentRemindersSent >= MAX_REMINDERS.
 *     Writing off sets the ROOT invoice's count to that maximum, so the sweep never mails it again on
 *     its own. Reversing the write-off (services/paymentVoid.ts) sets it again, so reminders do not
 *     restart until a person acts on purpose (the "Email the customer" panel).
 *   - Who may do it is the `write_off_balances` power (shared/crmPowers.ts, middleware/kylePowers.ts) -
 *     checked by the route. The technician router carries no route to it and must never get one.
 *   - Audit: the row (reason, optional note, who, when, amount), an IssuedEstimateEvent on the invoice's
 *     trail and a SystemEvent. A write-off is reversed with the existing void (reason required).
 */

import type { PrismaClient } from "@prisma/client";
import { FINANCING_IN_PROGRESS, financingInProgress } from "./financingFee";
import { quietReminders } from "./reminderQuiet";
import { invoiceRootId } from "./invoiceGroup";
import { paymentSummary } from "./stripePayments";
import { logSystemEvent } from "./systemEvents";
import { WRITE_OFF_METHOD, WRITE_OFF_NOTE_MAX, writeOffReasonText } from "../../shared/writeOff";

const round2 = (n: number) => Math.round(n * 100) / 100;

export class WriteOffError extends Error {
  constructor(message: string, public readonly statusCode: number) {
    super(message);
    this.name = "WriteOffError";
  }
}

export interface WriteOffInput {
  /** The invoice (or a change order of it - it resolves to its root). */
  estimateId: string;
  amount: number;
  reasonKey: string;
  /** Required when reasonKey is "other". */
  otherText?: string | null;
  note?: string | null;
  /** The signed-in person's display name ("Kyle"), stamped on the row. */
  actorName: string;
}

/** The sentence for "the reminders stay quiet" - one place, so the row, the event and the tests agree. */
export const WRITE_OFF_SENDS_NOTHING = "Nothing was sent to the customer and reminders are off.";

export async function writeOffBalance(prisma: PrismaClient, input: WriteOffInput) {
  const reason = writeOffReasonText(input.reasonKey, input.otherText);
  if (!reason.ok) throw new WriteOffError(reason.error, 400);
  const note = (input.note ?? "").trim();
  if (note.length > WRITE_OFF_NOTE_MAX) throw new WriteOffError(`Keep the note under ${WRITE_OFF_NOTE_MAX} characters.`, 400);
  if (!Number.isFinite(input.amount) || !(input.amount > 0)) throw new WriteOffError("The amount to write off must be more than $0.", 400);
  const amount = round2(input.amount);
  if (!(amount > 0)) throw new WriteOffError("The amount to write off must be more than $0.", 400);

  const rootId = await invoiceRootId(prisma, input.estimateId);
  const root = await prisma.issuedEstimate.findUnique({
    where: { id: rootId },
    select: { id: true, number: true, status: true, signedAt: true, voidedAt: true, customerId: true, visitId: true, jobVisitId: true },
  });
  if (!root) throw new WriteOffError("Invoice not found.", 404);
  if (!root.signedAt || root.status !== "signed" || root.voidedAt) {
    throw new WriteOffError("Only a signed, open invoice has a balance to write off.", 409);
  }

  const row = await prisma.$transaction(async (tx) => {
    // ONE WRITE-OFF AT A TIME PER INVOICE: two presses racing (a double submit, two tabs) would each
    // pass the balance check below and write off more than is owed. The root row is locked until
    // this commit, so the second press reads the balance AFTER the first.
    await tx.$queryRaw`SELECT "id" FROM "IssuedEstimate" WHERE "id" = ${root.id} FOR UPDATE`;

    const summary = await paymentSummary(prisma, root.id, "https://unused.invalid");
    if (!summary) throw new WriteOffError("Invoice not found.", 404);
    if (financingInProgress(summary)) {
      throw new WriteOffError(`${FINANCING_IN_PROGRESS} — remove the financing verification first to write off a balance.`, 409);
    }
    const balance = round2(summary.balance);
    if (!(balance > 0.009)) throw new WriteOffError("This invoice has no balance owing — there is nothing to write off.", 409);
    if (amount > balance) {
      throw new WriteOffError(`$${amount.toFixed(2)} is more than the $${balance.toFixed(2)} still owing on Invoice ${root.number}.`, 409);
    }

    const created = await tx.payment.create({
      data: {
        amount,
        method: WRITE_OFF_METHOD,
        kind: "other", // never "deposit": the scheduling gate must not read it as one
        payer: "customer", // the homeowner balance only; the warranty company's receivable is separate
        status: "paid",
        customerId: root.customerId,
        estimateId: root.id,
        visitId: root.jobVisitId ?? root.visitId ?? null,
        note: note || null,
        writeOffReason: reason.text,
        writeOffBy: input.actorName,
        paidAt: new Date(),
      },
    });
    await tx.issuedEstimateEvent.create({
      data: {
        estimateId: root.id,
        type: "balance_written_off",
        actor: input.actorName,
        detail: `Balance written off — $${amount.toFixed(2)} (${reason.text})${note ? `: ${note}` : ""}. ${WRITE_OFF_SENDS_NOTHING}`,
      },
    });
    await quietReminders(tx, root.id);
    return created;
  });

  logSystemEvent("warn", "financials", `Balance written off — $${amount.toFixed(2)} on ${root.number} (${reason.text}) by ${input.actorName}`, {
    paymentId: row.id, estimateId: root.id, amount, reason: reason.text, actor: input.actorName,
  });
  return row;
}
