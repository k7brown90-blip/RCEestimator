/**
 * The unpaid-invoice reminder sweep's ceiling, and the one way to silence an invoice's reminders
 * without sending anything (Grok team write-off request, 2026-12-13).
 *
 * The 6 PM sweep (services/invoiceReminders.ts) stops at `paymentRemindersSent >= MAX_REMINDERS` -
 * "it goes quiet and stays a red row for Kyle to chase personally". A write-off, and its reversal,
 * set the ROOT invoice's count to that maximum so the sweep never mails the invoice again on its own;
 * a person emailing it from the "Email the customer" panel is the deliberate act that chases it.
 * Kept in its own small file so services/writeOff.ts and services/paymentVoid.ts reach it without
 * importing the email code the sweep itself needs.
 */

import type { PrismaClient } from "@prisma/client";

/** Reminders per invoice before the sweep goes quiet. */
export const MAX_REMINDERS = 3;

/**
 * Silence the sweep for one invoice: the ROOT's paymentRemindersSent goes to MAX_REMINDERS. Never lowers a
 * count that is already higher. Takes the client or a transaction client.
 */
export async function quietReminders(
  db: Pick<PrismaClient, "issuedEstimate">,
  rootId: string,
): Promise<void> {
  await db.issuedEstimate.updateMany({
    where: { id: rootId, paymentRemindersSent: { lt: MAX_REMINDERS } },
    data: { paymentRemindersSent: MAX_REMINDERS },
  });
}
