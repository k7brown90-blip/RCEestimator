/**
 * The two emails in the send-and-sign loop. (P027)
 *
 *   1. `sendEstimateEmail`  — OPERATOR-TRIGGERED, to the customer, carrying the tokenized link.
 *   2. `notifyOwnerSigned`  — INTERNAL, to SUMMARY_EMAIL, when a customer signs.
 *
 * ── WHY THIS IS NOT BEHIND `automationGate` ────────────────────────────────────────────────
 *
 * The 2026-08-11 manual-first deferral gates AUTOMATED customer sends: the 8 AM reminder cron,
 * booking confirmations, the web-lead auto-reply, inbound auto-replies. All four share one
 * property — they fire without a human deciding, in response to a clock or a webhook.
 *
 * Kyle's 2026-08-17 ruling orders something different: *"I can email the customer and have them
 * sign an estimate in the app."* A send that happens because Kyle tapped Send, on one estimate he
 * is looking at, after a confirm. That is not automation; it is the operator using the tool.
 *
 * So `sendEstimateEmail` is deliberately NOT a member of the `CustomerSendWorkflow` union and
 * `AUTOMATED_CUSTOMER_SENDS` is neither read nor written by this file. The gate stays exactly as
 * P013/P017 left it. What replaces the gate as the safety property is the CALLER, and the property
 * is this: **every caller is an authenticated route handler acting on a human's tap. Nothing
 * scheduled, retried or webhook-driven may call it.**
 *
 * There are TWO callers as of 2026-10-01, and the count matters enough to keep accurate here —
 * a security review (2026-10-01) caught this comment still claiming "exactly one", which is the
 * kind of invariant drift that lets a third, automated caller look permissible later:
 *   1. `POST /issued-estimates/:id/send` (src/app.ts) — the operator's Send button, behind the
 *      PIN gate, after a confirm.
 *   2. `POST /health-record/issued-estimates/:id/email` (src/routes/health-record.ts) — the
 *      technician's "Email the estimate to the customer" on the field app's post-issue screen,
 *      behind the technician bearer-token gate and refused 403 unless that visit is assigned to
 *      them. Added when Kyle ruled out share-via-text (no SMS at Red Cedar).
 * Both are human-initiated, and (Phase 4, 2026-10-08) both reach this function through the ONE
 * request-shaped entry `sendEstimateEmailFromBody` below - the same body schema, the same
 * defaults, the same refusals - so neither door can offer an option the other lacks.
 * `tests/issuedEstimate.test.ts` pins that an unauthenticated caller of
 * (1) gets a 401 rather than a sent email; `tests/fieldEstimateEmail.test.ts` pins the 403 on (2).
 *
 * ADDING A THIRD CALLER IS A SECURITY DECISION, not a wiring task: if it is not a human pressing a
 * button behind an auth gate, it belongs in `CustomerSendWorkflow` behind the automation gate
 * instead, and this comment has to be updated to say so.
 *
 * Every send is recorded on the row (sentAt / sentBy / sentTo), appended to the estimate's event
 * log, and written to SystemEvent — so a send is as visible after the fact as a suppressed one.
 *
 * NO TWILIO. Nothing in this file touches SMS. The customer gets an email; Kyle gets an email.
 */

import type { Prisma, PrismaClient } from "@prisma/client";
import fs from "node:fs";
import { sendBrandedEmail, escapeHtml, noteHtml } from "./confirmationEmail";
import { customerEmailBaseSchema, resolveRecipients, withCcText } from "./emailCc";
import { generateGeneratorReport, generateHealthReport } from "./pdfGenerator";
import { logSystemEvent } from "./systemEvents";
// The invoice send renders the customer's PDF itself rather than reading a stored file — same
// reason the filed copies are rendered on demand: nothing to drift, nothing lost to a deploy.
import { renderEstimatePdf } from "./issuedEstimatePdf";
import { loadPdfFinancing } from "./issuedEstimatePdfFinancing";
import { getCompanyProfile } from "./companyProfile";
import { buildQuoteFinancing } from "../../shared/financing";
import { quotedRangeText } from "../../shared/quoteMoney";
import { quotedRangesForIssued, type QuotedRangeRow } from "./quoteMoney";
import { getActiveFinancingPlans, plansFromSnapshot } from "./financingSettings";
import { billedTotalOf, parseWarrantyJson, paymentSummary, stripeConfigured, warrantyCoverageOf, type PaymentSummary } from "./stripePayments";
import { depositDiscountRow, discountRows, invoiceDocumentRows } from "./paymentReceipts";
import { adjustmentRowHtml, moneyPaidOf } from "./writeOffDisplay";
import { FINANCING_IN_PROGRESS, financingInProgress } from "./financingFee";
import { financedBalanceLabel } from "../../shared/financingDisplay";
import { FINAL_BILL_TERMS } from "./paymentTerms";
import { warrantyEmailLine } from "./warrantyNotice";
import { isOfficeAcceptance } from "../../shared/acceptance";
// Kyle, 2026-09-09 ("My emails are not getting to the clients"): a send that lands at a
// DIFFERENT address than the one that bounced clears the estimate's bounce flag.
import { clearBounceIfDifferentAddress } from "./bounceWatcher";
import sharp from "sharp";
import { z } from "zod";
import { PHOTO_OUTSIDE_JOB_REFUSAL, photoIdsOutsideJob } from "./estimatePhotos";

/**
 * What a send that SAVED the draft first did (Kyle, 2026-11-27, "email sends what is on screen"):
 * the estimate the email is about NOW, which is not the one the screen asked for when the save made
 * a revision. Every screen that sent re-points at `estimateId`.
 */
export interface SavedBeforeSend {
  estimateId: string;
  number: string;
  revision: number;
  /** True: updated where it was (same id, same customer link). False: a new revision, the old link is dead. */
  replacedInPlace: boolean;
}

/**
 * `estimateId` / `number` / `revision` say which estimate the email is for - always, because a save
 * before the send can make a NEW revision and the screen must follow it. `savedFirst` is present
 * (true) only when the send saved the draft first; a failure AFTER that save carries `saved`, so a
 * screen still learns the save happened and the estimate it was asking about is now another row.
 */
export type SendResult =
  | { ok: true; to: string; cc: string[]; estimateId: string; number: string; revision: number; savedFirst?: true; replacedInPlace?: boolean }
  | { ok: false; reason: string; saved?: SavedBeforeSend };

/** What the one invoice send reports: who got it, what was owed, and whether it went out as a reminder. */
export type InvoiceSendResult =
  | { ok: true; to: string; cc: string[]; amount: number; reminder: boolean }
  | { ok: false; reason: string };

/**
 * Job photos chosen by the operator to ride an estimate or invoice email (photo gallery, Kyle
 * 2026-08-28; widened to the whole account 2026-10-01, item J).
 *
 * ── THE OWNERSHIP RULE: THIS PHOTO BELONGS TO THIS CUSTOMER — enforced HERE, nowhere else ──────
 *
 * Kyle, 2026-10-01: "Having the photos linked to the job is necessary but that should not
 * eleminate them from being selected… sending the photos as evidence is our standard." The job
 * link is for ORGANISATION, not permission — so this used to require `visit.propertyId ===
 * serviceAddressId` (one address) and that guard is gone. What replaces it is NOT "no guard" —
 * it is "this photo belongs to the CUSTOMER this estimate is for":
 *
 *   - a `VisitPhoto` qualifies when its visit's `customerId` matches the estimate's
 *     `customerId` — ANY property on the account, never cross-account.
 *
 * ONE STORE, since plan A (Kyle, 2026-10-02: "Draft photos don't make sense to me"). The second
 * branch that read `DraftPhoto` by the estimate's own `draftId` is gone with the store (the
 * `DraftPhoto` table itself is DROPPED as of migration 20261002130000_drop_draft_photos): a photo
 * added while BUILDING an estimate is now a `VisitPhoto` on the consultation job it came from, so
 * it is covered by the one rule above and outlives the estimate. The scoping of the surviving
 * branch is EXACTLY as it was — security-reviewed 2026-10-01 — and
 * tests/anyPhotoOnAccountEmail.test.ts pins that it attaches across properties on the account and
 * that it refuses another customer's photo.
 *
 * A wrong id — someone else's visit photo, a stale id for a photo that moved accounts — cannot
 * leak across the boundary: it is simply refused, same as an id that was never real. Never an
 * unscoped `findMany({ where: { id: { in: ids } } })`.

 * THE TRUCK IS NARROWER THAN THE OFFICE (Kyle, 2026-10-09, ruling 2): `owner.visitIds`, when a caller
 * passes it, additionally limits the photos to those visits. The field's estimate email passes the
 * estimate's job chain (estimatePhotos.ts, jobCosting.jobChainOfVisits); the CRM passes none and keeps
 * the account-wide rule above.
 * `MAX_EMAIL_PHOTOS` and the downscale-or-refuse-on-corruption behaviour are unchanged from the
 * single-address version.
 */
const MAX_EMAIL_PHOTOS = 10;

// Exported so tests/anyPhotoOnAccountEmail.test.ts can pin the ownership guard directly —
// this is the security boundary the 2026-10-01 review runs against, so it is tested as a
// unit, not only indirectly through whichever send happens to call it.
export async function photoAttachments(
  prisma: PrismaClient,
  photoIds: string[],
  owner: { customerId: string; visitIds?: string[] },
): Promise<{ attachments: Array<{ filename: string; content: Buffer; contentType: string }>; refused: string[] }> {
  const ids = [...new Set(photoIds)].slice(0, MAX_EMAIL_PHOTOS);

  const visitPhotos = await prisma.visitPhoto.findMany({
    where: { id: { in: ids }, visit: { customerId: owner.customerId }, ...(owner.visitIds ? { visitId: { in: owner.visitIds } } : {}) },
    select: { id: true, data: true, caption: true },
  });

  const found = new Set(visitPhotos.map((p) => p.id));
  const refused = ids.filter((id) => !found.has(id));

  const attachments: Array<{ filename: string; content: Buffer; contentType: string }> = [];
  let n = 0;
  for (const photo of visitPhotos) {
    n++;
    try {
      const content = await sharp(Buffer.from(photo.data))
        .rotate()
        .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 80 })
        .toBuffer();
      const label = (photo.caption ?? "").trim().replace(/[^a-z0-9 _-]/gi, "").slice(0, 40);
      attachments.push({
        filename: `photo-${n}${label ? `-${label.replace(/\s+/g, "-")}` : ""}.jpg`,
        content,
        contentType: "image/jpeg",
      });
    } catch {
      refused.push(photo.id); // a corrupt image must not sink the send
    }
  }
  return { attachments, refused };
}

/** Absolute base URL for customer links. Railway sets RAILWAY_PUBLIC_DOMAIN. */
export function publicBaseUrl(): string {
  const explicit = process.env.PUBLIC_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  const domain = process.env.RAILWAY_PUBLIC_DOMAIN?.trim();
  if (domain) return `https://${domain.replace(/^https?:\/\//, "").replace(/\/+$/, "")}`;
  return "http://localhost:8080";
}

export function estimateLink(token: string): string {
  return `${publicBaseUrl()}/e/${token}`;
}

/**
 * WHERE A "Finance this project" / "Apply for financing" EMAIL BUTTON GOES (Kyle, 2026-11-28, Tier 2): the
 * customer's own estimate page at #finance - but ONLY when that page will actually render the choice panel
 * (a root estimate with frozen active plans and options; mirrors issuedEstimateRender's financingChoices).
 * Otherwise (a change order, an estimate issued before plans were frozen) it keeps Synchrony's address, so
 * the customer is never left on a page with no way to apply.
 */
export function financingButtonUrl(
  est: { token: string; changeOrderForId: string | null; financingPlansJson: string | null; options?: unknown[] },
  profile: { financingUrl: string },
): string {
  const offersChoice = !est.changeOrderForId
    && (est.options?.length ?? 0) > 0
    && (plansFromSnapshot(est.financingPlansJson)?.some((p) => p.active) ?? false);
  return offersChoice ? `${estimateLink(est.token)}#finance` : profile.financingUrl;
}

/**
 * Email one estimate to its customer. Operator action only.
 *
 * Refuses rather than guesses when there is no address — an estimate with no customer email is a
 * data problem Kyle fixes on the account, not something to paper over by sending it to himself.
 */
/**
 * The appendix printed under the invoice PDF - null for an ordinary one-document invoice.
 * The appendix prints for a multi-document invoice, or whenever a financing fee is on it
 * (plan Detail B item J: the single-document gate "must widen for a fee line to show"): the
 * balance carries the fee, so the appendix still prints on a one-document invoice. The COMPANY
 * copy names the fee as its own line; the customer's copy reads the balance as "Amount financed
 * through Synchrony" with the fee inside it - no fee line, no fee amount (Kyle, 2026-11-28, "Remove
 * from customer view"). `locked` and `drifted` ride along so the PDF knows when that wording applies.
 * The same rule as app.ts invoiceAppendixFor and estimatePage.ts.
 */
export function invoiceAppendixOf(summary: PaymentSummary) {
  return summary.documents.length > 1 || summary.financingFee
    ? {
      number: summary.number,
      documents: summary.documents.map((d) => ({ number: d.number, title: d.title, kind: d.kind, billedTotal: d.billedTotal, signedAt: d.signedAt })),
      billedTotal: summary.billedTotal,
      // MONEY paid only; a write-off rides as its own neutral "Adjustment" line (services/writeOffDisplay.ts) so the arithmetic still adds up.
      totalPaid: moneyPaidOf(summary),
      writtenOff: summary.writtenOff,
      balance: summary.balance,
      financingFee: summary.financingFee ? { planNumber: summary.financingFee.planNumber, fee: summary.financingFee.fee, depositDiscount: summary.financingFee.depositDiscount, locked: summary.financingFee.locked, drifted: summary.financingFee.drifted } : null,
    }
    : null;
}

/** An issued row with the two relations the invoice PDF reads. */
export type InvoicePdfEstimate = Prisma.IssuedEstimateGetPayload<{ include: { lines: true; options: true } }>;

/**
 * THE ONE BUILDER OF THE ITEMIZED INVOICE PDF (the customer's copy), rendered at send time from the
 * frozen estimate. sendInvoiceEmail attaches it to the invoice email and sendReceiptEmail
 * (paymentReceipts.ts, 2026-10-29) attaches it to the paid-in-full receipt - extracted from
 * sendInvoiceEmail unchanged so the two can never print different documents. `summary` is the
 * invoice GROUP's payment summary (the appendix and the financing fee line read it).
 */
export async function renderInvoicePdf(
  prisma: PrismaClient,
  est: InvoicePdfEstimate,
  summary: PaymentSummary,
): Promise<Buffer> {
  const profile = await getCompanyProfile();
  const invoiceAppendix = invoiceAppendixOf(summary);
  return renderEstimatePdf(
    {
      number: est.number,
      revision: est.revision,
      title: est.title,
      customerName: est.customerName,
      serviceAddress: est.serviceAddress,
      scopeText: est.scopeText,
      total: est.total,
      tripCharge: est.tripCharge,
      signedAt: est.signedAt,
      signedByName: est.signerName,
      signatureImage: est.signatureImage,
      // An office acceptance (2026-09-24) prints the acceptance line where the mark would go.
      signedChannel: est.signedChannel,
      acceptedVia: est.acceptedVia,
      createdAt: est.createdAt,
      invoice: invoiceAppendix,
      options: est.options,
      selectedOptions: est.selectedOptions,
      // The frozen working of the job-level material check, for the company copy (2026-08-21).
      materialCaps: est.materialCapsJson ? JSON.parse(est.materialCapsJson) : null,
      comboCap: est.comboCapJson ? JSON.parse(est.comboCapJson) : null,
      discountType: est.discountType,
      discountPercent: est.discountPercent,
      discount: est.discountJson ? JSON.parse(est.discountJson) : null,
      // Home-warranty coverage (Kyle, 2026-09-09) — the credit row and the claim notice.
      warranty: parseWarrantyJson(est.warrantyJson),
      // The Synchrony overview + terms page on the emailed invoice (Kyle, 2026-10-09). The email BODY
      // still states no credit terms; they appear only here, beside the plans' own disclosure.
      financing: await loadPdfFinancing(prisma, est.id),
      lines: est.lines.map((l) => ({
        option: l.option,
        description: l.description,
        quantity: l.quantity,
        lineTotal: l.lineTotal,
        laborHours: l.laborHours,
        materialSell: l.materialSell,
        materialCost: l.materialCost,
      })),
    },
    "customer",
    profile,
  );
}

/**
 * Email the SIGNED invoice to the customer, with the PDF attached.
 *
 * Kyle, 2026-08-21: *"The signed estimates need to be labeled invoices and they need to be
 * emailed."* And from the picker on the account page: *"I cannot email the invoice to the
 * client."*
 *
 * ── WHY THIS IS NOT sendEstimateEmail WITH A FLAG ──────────────────────────────────────────────
 *
 * That function refuses outright once an estimate is signed, and it should: it exists to send an
 * offer and ask for a signature, and re-sending that after the fact invites a customer to sign a
 * thing they already signed. This is the opposite document with the opposite guard — it refuses
 * anything NOT signed.
 *
 * ── THE PDF IS THE CUSTOMER'S COPY, RENDERED HERE ──────────────────────────────────────────────
 *
 * Rendered at send time from the frozen estimate rather than pulled from a stored file, for the
 * same reason the filed copies are: nothing to drift, nothing to lose to a deploy that wipes
 * `generated/`. Explicitly the "customer" audience — this is the one document that must never
 * carry line pricing or labour hours, and the bug that prompted this work was a hardcoded
 * "company" on the route that served it.
 *
 * It bills what they BOUGHT. renderEstimatePdf re-sums from `selectedOptions`, so a customer who
 * took one option out of three is invoiced for one.
 */
/*
  ── THE ONE INVOICE EMAIL (Kyle, 2026-10-27: "A rule of thumb is there is one tool for one task.") ──

  Until today three buttons emailed the same invoice with three different contents: "Email invoice
  NNNN - $X due" (a bill with the balance and pay link and NO PDF), "Email the signed copy..." (this
  function: the itemized PDF, the group appendix, the pay link, photos) and "Send reminder" (the bill
  in a reminder voice, stamping the pacing clock). That is how a payer could be handed a bill with
  nothing itemized (Miranda Greer, 2026-10-25), and how ACAR's send had no recipient choice.

  Now there is ONE invoice email, and this is it: the itemized invoice PDF attached ALWAYS, the amount
  due and the paid-to-date, the pay link (not while a financing fee is on and unpaid - the balance reads
  as the amount financed then, the card path stays closed), "due upon receipt of this invoice", and any photos the
  operator ticked. It is sent from the one "Email the customer" panel (POST /customer-emails), by the
  field's "email the bill" door, and by the daily reminder sweep.

  THE VOICE. If this invoice was already emailed to THIS address and is still unpaid, the same email is
  reminder-worded ("Friendly reminder - $X still open ...") and stamps the pacing clock the sweep reads
  (paymentRemindersSent / lastPaymentReminderAt on the ROOT), exactly as the old "Send reminder" button
  did. Sending to an address that never received it is a first send, worded as one, and does not touch
  the clock. A balance being paid through Synchrony is never chased: no reminder wording, no stamp.
  The sweep passes `reminder: true` to force the voice (its own pacing decides WHEN).
*/
export async function sendInvoiceEmail(
  prisma: PrismaClient,
  estimateId: string,
  opts: {
    sentBy: string;
    toOverride?: string | null;
    cc?: string[];
    message?: string | null;
    photoIds?: string[];
    /**
     * Force the reminder voice - the daily sweep (services/invoiceReminders.ts) passes true. Left
     * off, the voice is decided HERE from the record: reminder-worded when this invoice was already
     * emailed to this same address and is still unpaid.
     */
    reminder?: boolean;
  }
): Promise<InvoiceSendResult> {
  const est = await prisma.issuedEstimate.findUnique({
    where: { id: estimateId },
    include: {
      lines: { orderBy: { sortOrder: "asc" } },
      options: { orderBy: { option: "asc" } },
    },
  });
  if (!est) return { ok: false, reason: "Estimate not found." };
  if (!est.signedAt) {
    return { ok: false, reason: "This estimate has not been signed yet, so there is no invoice to send." };
  }

  // THE ONE RECIPIENT RULE (services/emailCc.ts resolveRecipients) - the same check every customer send passes.
  const recipients = resolveRecipients({ toOverride: opts.toOverride, onFile: est.customerEmail, cc: opts.cc });
  if (!recipients.ok) return { ok: false, reason: recipients.reason };
  const { to, cc } = recipients;

  /*
    THE INVOICE IS THE GROUP (Kyle, 2026-09-20). The attached PDF stays this frozen document;
    the email's figures — and the appendix printed under the document — are the whole invoice:
    root plus every signed change order, one total, one paid-to-date, one balance, one pay link
    (the ROOT's, so a change order's copy pays the same invoice).
  */
  const summary = (await paymentSummary(prisma, est.id, publicBaseUrl()))!;

  // THE VOICE (see "THE ONE INVOICE EMAIL" above). A forced reminder (the sweep) needs something
  // owing and a card path that is open; otherwise it is a reminder only when this exact address
  // already got this exact document since the invoice last changed - failed, bounced and
  // complained sends did not "get" it. A newly signed change order, or the root re-sent with a new
  // total, is news to the customer, not a nag, and must not spend one of the sweep's three strikes
  // (review finding, 2026-10-27).
  const financing = financingInProgress(summary);
  if (opts.reminder) {
    if (summary.paidInFull) return { ok: false, reason: "This invoice is already paid in full." };
    if (!(summary.balance > 0)) return { ok: false, reason: "Nothing is due on this invoice." };
    if (financing) return { ok: false, reason: `${FINANCING_IN_PROGRESS} - no reminder is sent.` };
  }
  let reminder = Boolean(opts.reminder);
  if (!reminder && !summary.paidInFull && !financing) {
    const lastChange = summary.documents.reduce<Date | null>(
      (latest, d) => (d.signedAt && (!latest || d.signedAt > latest) ? d.signedAt : latest),
      null,
    );
    const already = await prisma.emailDelivery.findFirst({
      where: {
        issuedEstimateId: est.id,
        ...(lastChange ? { createdAt: { gt: lastChange } } : {}),
        // "balance" is what the retired separate bill filed itself as; those sends count as the invoice going out.
        kind: { in: ["invoice", "balance"] },
        status: { notIn: ["bounced", "complained", "failed"] },
        to: { equals: to, mode: "insensitive" },
      },
      select: { id: true },
    });
    reminder = Boolean(already);
  }

  // The itemized invoice PDF - ONE builder, shared with the paid-in-full receipt (renderInvoicePdf above).
  const invoiceAppendix = invoiceAppendixOf(summary);
  const pdf = await renderInvoicePdf(prisma, est, summary);

  // What they actually owe — the same arithmetic the PDF prints, so the email and its attachment
  // cannot quote different numbers. The third gate's frozen reduction (2026-08-22), the frozen
  // programme discount, and the home-warranty credit (Kyle, 2026-09-09) all come off through
  // billedTotalOf — one arithmetic, every surface. What is left is the homeowner share.
  const money = {
    total: est.total,
    tripCharge: est.tripCharge,
    selectedOptions: (est.selectedOptions ?? []) as string[],
    comboCapJson: est.comboCapJson,
    discountJson: est.discountJson,
    warrantyJson: est.warrantyJson,
    optionsSubtotals: est.options.map((o) => ({ option: o.option, subtotal: o.subtotal })),
  };
  const billed = billedTotalOf(money);
  const coverage = warrantyCoverageOf(money);
  const warrantyLine = coverage
    ? `<p style="font-size:14px;color:#1a5c2e;margin:0 0 4px;">${escapeHtml(warrantyEmailLine(coverage.claim, coverage.applied))}</p>`
    : "";
  const isChangeOrder = Boolean(est.changeOrderForId);
  // The statement (Kyle, 2026-10-27, one invoice email): what the invoice is made of, the total, the
  // amount financed (never a fee line, Kyle 2026-11-28), paid to date and the balance due - always, not only for a
  // multi-document invoice, because this email now stands in for the retired separate bill.
  const rolledUp = `<table style="width:100%;font-size:14px;border-collapse:collapse;margin:8px 0;">
        ${invoiceDocumentRows(summary)}
        <tr style="border-top:2px solid #1a5c2e;"><td style="padding:6px 0;font-weight:600;">${summary.warrantyCovered > 0 ? "Your total" : "Invoice total"}</td>
          <td style="text-align:right;font-weight:700;">$${summary.billedTotal.toFixed(2)}</td></tr>
        ${depositDiscountRow(summary)}
        ${discountRows(summary)}
        ${moneyPaidOf(summary) > 0 ? `<tr><td style="padding:4px 0;color:#666;">Paid to date</td><td style="text-align:right;">$${moneyPaidOf(summary).toFixed(2)}</td></tr>` : ""}
        ${adjustmentRowHtml(summary.writtenOff)}
        <tr><td style="padding:4px 0;font-weight:600;">${summary.paidInFull ? "Balance" : escapeHtml(financedBalanceLabel(summary.financingFee) ?? "Balance due")}</td><td style="text-align:right;font-weight:700;">${summary.closedByWriteOff ? "$0.00" : summary.paidInFull ? "PAID IN FULL" : `$${summary.balance.toFixed(2)}`}</td></tr>
      </table>`;

  const firstName = est.customerName.trim().split(/\s+/)[0] || est.customerName;
  const note = (opts.message ?? "").trim();
  // Pay online (Stripe, 2026-08-25): the link is OUR durable /pay route, which
  // mints a fresh Checkout session per click — a raw session URL would expire
  // in a day. Only rendered while Stripe is configured on the service. The
  // ROOT invoice's link (2026-09-20) — one pay link for the whole job. Not while
  // a financing fee is applied and not yet paid (2026-10-09, services/financingFee.ts
  // financingInProgress): the card path is closed then, and the balance reads as the amount financed
  // instead (no fee line - Kyle, 2026-11-28, "Remove from customer view"). A locked (paid) fee leaves the link open for whatever is still owed.
  // Nothing to pay on a paid-in-full invoice either (the pay page would have nothing to charge).
  const payUrl = stripeConfigured() && !financing && !summary.paidInFull ? summary.payUrl : null;
  // The "financed" sentence applies only while the balance is still what Synchrony approved - the same
  // test as the balance row (financedBalanceLabel is null for a locked or DRIFTED fee, Kyle 2026-11-28).
  // A drifted balance (a deposit voided, a change order added after verification) gets a neutral
  // sentence: no "financed" claim, no fee, and no instruction to release funds that were not approved.
  const financingNote = financing
    ? (financedBalanceLabel(summary.financingFee) !== null
      ? `<p style="font-size:14px;color:#555;">$${summary.balance.toFixed(2)} is being financed through your Synchrony plan. To pay it, release the funds with Synchrony. As soon as Synchrony confirms the release, we will send your paid-in-full receipt.</p>`
      : `<p style="font-size:14px;color:#555;">The balance on this invoice has changed since it was last reviewed with you. We will be in touch to confirm how the remaining $${summary.balance.toFixed(2)} is paid.</p>`)
    : "";
  // Due upon receipt (Kyle, 2026-10-08, services/paymentTerms.ts): this email IS the final invoice, so it says so.
  // An invoice closed by a write-off is NOT "paid in full" (2026-12-13): it says the balance is $0.00 and nothing more.
  const termsLine = summary.closedByWriteOff
    ? `<p style="font-size:14px;font-weight:600;color:#1a5c2e;">There is no balance due on this invoice. Thank you.</p>`
    : summary.paidInFull
    ? `<p style="font-size:14px;font-weight:600;color:#1a5c2e;">This invoice is paid in full. Thank you.</p>`
    : `<p style="font-size:14px;font-weight:600;color:#1a5c2e;">${FINAL_BILL_TERMS}</p>`;
  const intro = reminder
    ? `<p style="font-size:15px;">Just a friendly reminder — the balance below is still open on <strong>${escapeHtml(est.title)}</strong> (invoice ${escapeHtml(summary.number)}). If payment is already on its way, thank you — please disregard this. The invoice is attached again for your records.</p>`
    : `<p style="font-size:15px;">Thank you for approving <strong>${escapeHtml(est.title)}</strong>.
    Your ${isOfficeAcceptance(est.signedChannel) ? "" : "signed "}${isChangeOrder ? "change order" : "invoice"} is attached.</p>`;
  const bodyHtml = `
    <p style="font-size:15px;">Hi ${escapeHtml(firstName)},</p>
    ${intro}
    ${note ? `<p style="font-size:15px;">${noteHtml(note)}</p>` : ""}
    ${warrantyLine}
    <p style="font-size:15px;">${isChangeOrder
      /*
        THE HEADLINE FIGURE IS THE INVOICE'S, NOT THE DOCUMENT'S (2026-09-29). This used to lead
        with the change order's own amount, so the first number the customer read was the smaller
        one and the invoice total sat below it in the table. Now the invoice and its total lead,
        and what this change order added is stated after — which is the shape of the sentence Kyle
        wanted: the diagnostics amount plus the fix, as one figure.
      */
      ? `Invoice <strong>${escapeHtml(summary.number)}</strong> &middot; ${coverage ? "your total" : "updated total"} <strong>$${summary.billedTotal.toFixed(2)}</strong>` +
        `<br><span style="font-size:14px;color:#666;">This adds change order <strong>${escapeHtml(est.number)}</strong> (${coverage ? "your share" : ""} $${billed.toFixed(2)}) to that invoice — it is not a separate bill.</span>`
      : `Invoice <strong>${escapeHtml(est.number)}</strong>${
          est.revision > 1 ? ` (revision ${est.revision})` : ""
        } &middot; ${coverage ? "Your total" : "Total"} <strong>${`$${(invoiceAppendix ? summary.billedTotal : billed).toFixed(2)}`}</strong>`}</p>
    ${rolledUp}
    ${termsLine}
    ${financingNote}
    ${payUrl ? `
    <p style="margin:24px 0;">
      <a href="${escapeHtml(payUrl)}"
         style="background:#1a5c2e;color:#fff;text-decoration:none;padding:14px 28px;
                border-radius:6px;font-size:16px;font-weight:600;display:inline-block;">
        Pay online
      </a>
    </p>
    <p style="font-size:13px;color:#666;">Pay by card or bank transfer online, or by cash, check, or Zelle — same amount either way.</p>` : ""}
    <p style="font-size:14px;">Thank you,<br>Red Cedar Electric LLC</p>`;

  // Job photos the operator chose to include — before/after shots belong on
  // the invoice for completed work (photo gallery, Kyle 2026-08-28; any photo
  // on the account plus this estimate's draft photos, 2026-10-01 item J).
  const photos = opts.photoIds && opts.photoIds.length > 0
    ? await photoAttachments(prisma, opts.photoIds, { customerId: est.customerId })
    : { attachments: [], refused: [] };

  /*
    ── THE ENVELOPE NAMES THE INVOICE, NOT THE DOCUMENT (Kyle, 2026-09-29) ─────────────────────

    Kyle, after the Hoover job: "The invoices for Tony Hoover that were sent yesterday did not add
    into a single invoice to be sent with the total diagnostics amount plus resolutions (fix)."

    The MONEY had already added up — 2026-1093 (a diagnostic) and 2026-1097 (its resolutions
    change order) were one invoice group, one balance, one pay link, and the body and the PDF
    appendix below both printed the combined total. What did not add up was the ENVELOPE. Every
    signature door fires this email on the document just signed, and the subject, the headline and
    the attachment filename all carried THAT document's number. So two signatures on one job
    produced "Your invoice — 2026-1093" and "Your invoice — 2026-1097", and the customer (and
    Kyle, reading his sent folder) saw two invoices.

    Now:
      · the SUBJECT names the invoice — `summary.number`, the ROOT's. On an ordinary single
        document invoice that is `est.number` and nothing changes; on a change order it is the
        invoice the change order joined. Two emails on one job now read as ONE invoice, twice.
      · the HEADLINE says which of the two it is: a first bill or an updated one.
      · the ATTACHMENT is named for what it actually IS. A change order's PDF is the frozen
        change-order document, so calling it `invoice-2026-1097.pdf` was the same lie in a
        filename. It is `change-order-2026-1097.pdf`; the invoice it belongs to is in the subject
        and printed inside the PDF as "Invoice 2026-1093 — what it now includes".

    `estimateNumber` below is UNCHANGED and deliberately still this document's: it is the
    delivery-row attribution (Kyle, 2026-09-09) and the row must show the state of THIS email.
    Pointing it at the root would merge two sends into one row and lose a bounce.

    NOT CHANGED HERE: that a signature fires this email at all. Two signed documents still send
    two signed copies, which is correct — each is the customer's receipt for a signature. Whether
    a change order should auto-send is Kyle's open question, recorded in
    .claude/plans/2026-09-29-estimate-invoice-findability-audit.md.
  */
  const invoiceNumber = summary.number;
  const sent = await sendBrandedEmail({
    to,
    ...(cc.length > 0 ? { cc } : {}),
    // The reminder subject keeps the words the bounce watcher's classifySubject files under "balance".
    subject: reminder
      ? `Friendly reminder — $${summary.balance.toFixed(2)} still open on Invoice ${invoiceNumber}`
      : `Your invoice from Red Cedar Electric — ${invoiceNumber}`,
    headline: reminder ? "A friendly reminder" : isChangeOrder || invoiceAppendix ? "Your updated invoice" : "Your invoice",
    bodyHtml,
    // Delivery-row attribution (Kyle, 2026-09-09) — the invoice row shows THIS email's state.
    kind: "invoice",
    estimateNumber: est.number,
    issuedEstimateId: est.id,
    attachments: [
      {
        filename: `${isChangeOrder ? "change-order" : "invoice"}-${est.number}.pdf`,
        content: pdf,
        contentType: "application/pdf",
      },
      ...photos.attachments,
    ],
  });

  if (!sent) {
    logSystemEvent("error", "issued-estimate", `Invoice ${est.number} send FAILED to ${to}`, {
      estimateId: est.id,
      sentBy: opts.sentBy,
    });
    return { ok: false, reason: "The email could not be sent. Check the Gmail connection and try again." };
  }

  // The estimate's own sent* fields belong to the ESTIMATE send and are left alone — overwriting
  // them would erase when the offer went out. The invoice send is recorded as its own event.
  await prisma.issuedEstimateEvent.create({
    data: {
      estimateId: est.id,
      type: "invoice_sent",
      actor: opts.sentBy,
      detail: `Invoice emailed to ${withCcText(to, cc)} (rev ${est.revision}, ${`$${billed.toFixed(2)}`})`,
    },
  });

  logSystemEvent("info", "issued-estimate", `Invoice ${est.number} emailed to ${withCcText(to, cc)}`, {
    estimateId: est.id,
    sentBy: opts.sentBy,
  });
  // A resend to the SAME address leaves the flag until the poll says otherwise; a different
  // address clears it. Never lets a bookkeeping failure turn a sent email into a reported failure.
  await clearBounceIfDifferentAddress(prisma, est.id, to).catch((err) => {
    console.warn("[IssuedEstimate] bounce flag not cleared:", err);
  });
  // A reminder-voiced send restarts the sweep's quiet-days clock and counts toward its three
  // strikes - on the ROOT, because a change order's balance rides its root's reminders. This is the
  // stamp the retired "Send reminder" button wrote; it now happens wherever the reminder voice does.
  if (reminder) {
    await prisma.issuedEstimate.update({
      where: { id: summary.estimateId },
      data: { paymentRemindersSent: { increment: 1 }, lastPaymentReminderAt: new Date() },
    });
    logSystemEvent("info", "invoices", `Payment reminder emailed to ${to} — $${summary.balance.toFixed(2)} open`, {
      estimateId: summary.estimateId,
    });
  }
  return { ok: true, to, cc, amount: summary.balance, reminder };
}

/**
 * What the owner-facing and customer emails print as an estimate's "Total": the price range of an
 * UNSIGNED one-or-the-other estimate, else the flat total (Kyle, 2026-11-18, "Price range").
 */
async function emailTotalText(
  prisma: PrismaClient,
  est: QuotedRangeRow & { total: number },
): Promise<{ text: string; ranged: boolean }> {
  const range = (await quotedRangesForIssued(prisma, [est])).get(est.id);
  return range
    ? { text: quotedRangeText(range, (n) => `$${n.toFixed(2)}`), ranged: true }
    : { text: `$${est.total.toFixed(2)}`, ranged: false };
}

/**
 * The "Finance this project" block of the estimate email (Kyle, 2026-10-10: "The estimate email is
 * sent just as it is now. At the bottom it shows the monthly payments if they choose each plan
 * after the deposit is paid and the fee applied. A 'finance this project' button is obviously
 * located in between the total cost and the financing monthly payments sections that sends them to
 * synchrony page. No terms need to be displayed on the email as when they go to synchrony it
 * already gives them the financing information to meet the law.").
 *
 * The figures are the email's own total through the ONE shared calculator (shared/financing.ts
 * buildQuoteFinancing: 1/3 deposit off, the plan's fee on the balance, whole-dollar monthly) - no
 * second formula. Plans: the snapshot frozen on the estimate at issue, else today's active
 * Settings plans - the same rule the customer PDF uses (issuedEstimatePdfFinancing.ts). Only the
 * customer-safe view and figures are read, so no Synchrony rate can reach the email, and no
 * disclosure text is printed. Each plan line is exactly "Plan <planNumber> · $X/mo" (Kyle,
 * 2026-10-10, "With plan id"): no description, no APR, no months - those appear only on the PDF. No plan offering a payment (or nothing owed) = the button alone.
 *
 * WHERE THE BUTTON GOES (Kyle, 2026-11-28, Tier 2): to the customer's OWN estimate page, #finance -
 * the financing choice ("Pay 1/3 Deposit — Save 3%" or "No Deposit — Finance Full Balance"), not
 * straight to Synchrony. The email itself carries no 3% and no deposit sentence: the normal flow stays
 * separate from financing ("does not imply a 3% savings with a deposit we require for non financing
 * jobs"). A change order has no choice (financing is on the root), so its link is still Synchrony's.
 */
async function financingBlockHtml(
  est: { total: number; financingPlansJson: string | null; warrantyJson: string | null },
  /** Where "Finance this project" opens: the estimate page's #finance, or Synchrony's address for a change order. */
  financingUrl: string,
  /**
   * An unsigned one-or-the-other estimate (Kyle, 2026-11-18, "Price range"): `est.total` adds every
   * option, so no monthly payment is worked on it. The button stays; the figures are on the page
   * the customer picks an option on.
   */
  ranged = false,
): Promise<string> {
  const plans = ranged
    ? []
    : est.financingPlansJson
      ? (plansFromSnapshot(est.financingPlansJson) ?? [])
      : await getActiveFinancingPlans();
  // A home-warranty claim's share is not the homeowner's to finance: pass the covered amount exactly
  // as the customer PDF and the customer page do, so the email's figures match the PDF beside it.
  const covered = parseWarrantyJson(est.warrantyJson)?.coveredAmount ?? 0;
  const built = buildQuoteFinancing(plans, { email: est.total }, covered);
  const offers = built?.bySelection.email?.offers ?? [];
  const lines = built
    ? built.plans
        .map((p) => {
          const o = offers.find((x) => x.planNumber === p.planNumber);
          return o ? `<p style="font-size:14px;margin:4px 0;">Plan ${escapeHtml(p.planNumber)} &middot; <strong>$${o.monthly.toLocaleString("en-US")}/mo</strong></p>` : "";
        })
        .join("")
    : "";
  return `
    <p style="margin:24px 0;">
      <a href="${escapeHtml(financingUrl)}"
         style="background:#1a5c2e;color:#fff;text-decoration:none;padding:14px 28px;
                border-radius:6px;font-size:16px;font-weight:600;display:inline-block;">
        Finance this project
      </a>
    </p>
    ${lines ? `<p style="font-size:15px;font-weight:600;margin:16px 0 4px;">Monthly payments with financing</p>${lines}` : ""}`;
}

export type SendEstimateEmailOptions = {
    sentBy: string;
    toOverride?: string | null;
    /** Extra visible recipients (2026-10-24). Validated, lower-cased and de-duplicated by cleanCc. */
    cc?: string[];
    message?: string | null;
    photoIds?: string[];
    /**
     * Limit the photos to these visits (the field door passes the job chain - Kyle, 2026-10-09,
     * ruling 2). Absent = the account-wide office rule, unchanged.
     */
    photoVisitIds?: string[];
    /** Support documentation (Kyle, 2026-08-29: "I should be able to add the
     * reports here for the electrical assessment, generator report, and any
     * photos") — rendered fresh from the newest assessment at the estimate's
     * address, so the attachment is never a stale file. */
    attachHealthReport?: boolean;
    attachGeneratorReport?: boolean;
    /**
     * The Synchrony financing line in the email body (Kyle, 2026-10-02: "attach relavent
     * attachements (generator sizing, health report, photos, financing link, and custom message)
     * all checked or unchecked to designate what gets sent").
     *
     * DEFAULTS TO TRUE when the caller says nothing, and that default is the point. This line has
     * ridden every estimate email since the financing URL was added, on Kyle's 2026-09-16 word
     * that he wants it sent with estimates; turning it into an opt-IN tick-box would have quietly
     * stopped it going out on every send that predates the box — including the field app's, which
     * does not pass this flag at all. So the CRM's box starts ticked and this is an opt-OUT: the
     * choice Kyle gained is the ability to LEAVE IT OFF on a particular estimate (a warranty job,
     * a landlord, a quote he does not want to read as a finance pitch), not a new thing to
     * remember on every send.
     *
     * Unlike the two above this is not an attachment — nothing is rendered. It is the "Finance this
     * project" button and the monthly-payments lines in the body; the lines read the Settings plans,
     * and getFinancingPlans catches its own errors, so this still cannot fail the send.
     */
    includeFinancingLink?: boolean;
};

/**
 * THE ONE ESTIMATE EMAIL. Sends what is ON SCREEN (Kyle, 2026-11-27): when the estimate is the live,
 * unsigned estimate of a draft that has been edited since, the draft is SAVED first - exactly what
 * "Save changes to the estimate" does (reviseEstimate: in place while nobody outside the office has
 * seen it, otherwise a new revision) - and the email is built for the estimate that save leaves.
 * Both doors reach this: the CRM's POST /customer-emails and the field's /issued-estimates/:id/email
 * (through sendEstimateEmailFromBody), so there is no second save path and no client-side pre-save.
 * The invoice email is a different function and is not touched.
 *
 * ORDER: save, THEN claim and send. The save takes the estimate's row lock itself; the claim
 * (sendSavedEstimateEmail) takes it in its own transaction and releases it before the email is built.
 * Neither is ever held while the other is taken, so they cannot deadlock.
 */
export async function sendEstimateEmail(
  prisma: PrismaClient,
  estimateId: string,
  opts: SendEstimateEmailOptions,
): Promise<SendResult> {
  const saved = await saveDraftBeforeSend(prisma, estimateId, opts);
  if ("refusal" in saved) return { ok: false, reason: saved.refusal };
  if (!saved.savedBeforeSend) return sendSavedEstimateEmail(prisma, estimateId, opts);

  const did = saved.savedBeforeSend;
  let result: SendResult;
  try {
    result = await sendSavedEstimateEmail(prisma, did.estimateId, opts);
  } catch (err) {
    // Something threw while the email was being built (a report would not render, a photo would not
    // read). The save has already happened, so the screen must hear that too, not just a 500.
    logSystemEvent("error", "issued-estimate", `Estimate ${did.number} was saved before its email, and the email then failed to build`, {
      estimateId: did.estimateId, sentBy: opts.sentBy, error: err instanceof Error ? err.message : String(err),
    });
    result = { ok: false, reason: "The email could not be built. Try again." };
  }
  if (result.ok) return { ...result, savedFirst: true, replacedInPlace: did.replacedInPlace };
  // The save stands even though the email did not go (a report that could not be produced, the mail
  // provider). Said in the refusal itself, and carried for the screen so it follows the estimate.
  return {
    ok: false,
    reason: `Your changes were saved to estimate ${did.number} (${did.replacedInPlace ? "updated where it was" : `revision ${did.revision}`}), but the email was not sent: ${result.reason}`,
    saved: did,
  };
}

/**
 * Save the draft before its estimate is emailed, when that is what "send what is on screen" needs.
 *
 * Only for the estimate that IS the live estimate of its draft, while the draft has unsaved edits
 * (getDraftLifecycle.hasUnsavedChanges - the same word the Save button is greyed or lit by), and only
 * while it is neither signed nor accepted by the office. Everything else is left to the send as it
 * always was: an older revision, a superseded or void or archived one (the send refuses them in its
 * own words), a signed or accepted one, an estimate that is current on its draft.
 *
 * `{ savedBeforeSend: null }` = nothing to save, send as it stands. `{ refusal }` = refuse the email
 * and send nothing: the save was refused (lost, ...) or the recipients are not valid - checked HERE
 * first so an email that cannot go never makes a revision behind the customer's link.
 *
 * "Nothing changed" is not a refusal. The draft reopens on ANY edit, and reviseEstimate saves
 * whatever is there (the Save button's greying for an unchanged draft is the screens', not the
 * service's), so a draft that is reopened and unchanged is saved like any other and the email goes.
 */
async function saveDraftBeforeSend(
  prisma: PrismaClient,
  estimateId: string,
  opts: SendEstimateEmailOptions,
): Promise<{ savedBeforeSend: SavedBeforeSend | null } | { refusal: string }> {
  const none = { savedBeforeSend: null };
  const row = await prisma.issuedEstimate.findUnique({
    where: { id: estimateId },
    select: {
      draftId: true, serviceAddressId: true, customerEmail: true, signedAt: true, acceptedVia: true, signedChannel: true,
      voidedAt: true, archivedAt: true, status: true, supersededBy: { select: { id: true } },
    },
  });
  if (!row) return none;
  // Signed or accepted by the office: never saved here (a signed estimate's revision is the office's
  // deliberate act - the Revise button - and a send must never mint one). Void, archived and
  // superseded are refused by the send in its own words, with nothing saved.
  if (row.signedAt || row.acceptedVia || isOfficeAcceptance(row.signedChannel)) return none;
  if (row.supersededBy || row.voidedAt || row.status === "void" || row.archivedAt) return none;

  const { getDraftLifecycle, reviseEstimate, SAVE_OR_SEND_EVENT_TYPES, ALREADY_SAVED_REASON } = await import("./issuedEstimateService");
  // What saves and sends this estimate had BEFORE we decided to save. If another request got to it
  // in between, the save below stands down (skipIfEventsExceed) and this one sends what it finds.
  const eventsSeen = await prisma.issuedEstimateEvent.count({ where: { estimateId, type: { in: SAVE_OR_SEND_EVENT_TYPES } } });
  const lifecycle = await getDraftLifecycle(prisma, row.draftId);
  if (lifecycle.issued?.estimateId !== estimateId || !lifecycle.hasUnsavedChanges) return none;

  // An email that cannot go saves nothing: a revision here would kill the customer's link for no send.
  const recipients = resolveRecipients({ toOverride: opts.toOverride, onFile: row.customerEmail, cc: opts.cc });
  if (!recipients.ok) return { refusal: recipients.reason };
  // Same for the report attachments: whether they can be produced is known before the save.
  if (opts.attachHealthReport || opts.attachGeneratorReport) {
    const inspection = await prisma.healthInspection.findFirst({
      where: { propertyId: row.serviceAddressId },
      orderBy: { inspectionDate: "desc" },
      select: { loadCalcJson: true },
    });
    const noReport = reportAttachmentRefusal(inspection, opts);
    if (noReport) return { refusal: noReport };
  }

  let saved: Awaited<ReturnType<typeof reviseEstimate>>;
  try {
    saved = await reviseEstimate(prisma, estimateId, {
      actor: opts.sentBy,
      // A customer's signature or an office acceptance that lands while the fresh row is being built
      // must never be superseded by an unsigned copy that is then emailed. reviseEstimate checks this
      // again under its own row lock, where the race is decided.
      refuseSignedWith: "This estimate was signed or accepted while your changes were being saved - nothing was saved and no email was sent.",
      skipIfEventsExceed: eventsSeen,
    });
  } catch (err) {
    // Two saves of the same draft at the very same moment both build the next revision number, and
    // the second one's insert is refused by the database (unique number + revision). That is the
    // other request winning, not a fault: nothing was saved HERE and nothing is sent.
    if ((err as { code?: string }).code === "P2002") {
      return { refusal: "This estimate is being saved or sent by someone else right now - nothing was sent. Try again in a moment." };
    }
    throw err;
  }
  // Another save or send got there first: nothing to save here, send the estimate as it now stands.
  if (!saved.ok && saved.reasons[0] === ALREADY_SAVED_REASON) return none;
  // Any save refusal refuses the email in the save's own words. The stale version is never sent.
  if (!saved.ok) return { refusal: saved.reasons.join(" ") };
  return {
    savedBeforeSend: {
      estimateId: saved.estimateId,
      number: saved.number,
      revision: saved.revision,
      replacedInPlace: saved.replacedInPlace === true,
    },
  };
}

const NO_ASSESSMENT_REFUSAL = "No electrical assessment is on file for this address — the report attachments can't be produced.";
const NO_LOAD_CALC_REFUSAL = "This address's assessment has no load calculation — the generator sizing sheet can't be produced.";

/**
 * Why the ticked report attachments cannot be produced for this address's newest assessment, or
 * null. The ONE place the two sentences live: asked before the save (an email that cannot go must
 * not make a revision behind the customer's link) and again at the send.
 */
function reportAttachmentRefusal(
  inspection: { loadCalcJson: unknown } | null,
  opts: Pick<SendEstimateEmailOptions, "attachHealthReport" | "attachGeneratorReport">,
): string | null {
  if (!opts.attachHealthReport && !opts.attachGeneratorReport) return null;
  if (!inspection) return NO_ASSESSMENT_REFUSAL;
  if (opts.attachGeneratorReport && !inspection.loadCalcJson) return NO_LOAD_CALC_REFUSAL;
  return null;
}

/** The send itself, for the estimate that is to be emailed: claim, build, send, stamp. */
async function sendSavedEstimateEmail(
  prisma: PrismaClient,
  estimateId: string,
  opts: SendEstimateEmailOptions,
): Promise<SendResult> {
  const first = await readForSend(prisma, estimateId);
  if (!first) return { ok: false, reason: "Estimate not found." };
  const refusedFirst = sendRefusal(first);
  if (refusedFirst) return { ok: false, reason: refusedFirst };

  // THE ONE RECIPIENT RULE (services/emailCc.ts resolveRecipients) - the same check every customer send passes.
  const recipients = resolveRecipients({ toOverride: opts.toOverride, onFile: first.customerEmail, cc: opts.cc });
  if (!recipients.ok) return { ok: false, reason: recipients.reason };
  const { to, cc } = recipients;

  /*
    ── THE SEND IS CLAIMED BEFORE THE FIGURES ARE READ (one estimate, one link, 2026-11-27) ──────
    Kyle: "she got 4 emails and they show different pricing."

    A save of an estimate nobody outside the office has seen now replaces it IN PLACE, under the
    same link (reviseEstimate -> replaceInPlace). This function used to read the row, spend seconds
    rendering reports and talking to the mail provider, and only then stamp it sent - so a save in
    that gap still found it unseen, and rewrote the figures behind the link the email was already
    carrying: one total in the email, another on the page, same number and revision.

    So the send marks the estimate FIRST, under the same row lock the save takes, with a
    "send_started" event. `estimateIsUnseen` does not count that event as the office's own, so
    from this commit on every save is a revision. Then the row is read AGAIN, and the email is
    built only from that second read. Whichever of the two got the lock first, the email and the
    link agree:
      - the save first: it finished in place, and this reads the replaced figures;
      - the claim first: the save makes a revision, as every save did before this build.

    The claim is removed when nothing was handed to the mail provider (a refusal below), and when
    the send succeeded (the "sent" event and sentAt say it from then on). It STAYS when the
    provider reported a failure: a message the provider choked on may still have gone, so later
    saves are revisions - the plan's "when in doubt, it is a revision".
  */
  const claimId = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "IssuedEstimate" WHERE "id" = ${estimateId} FOR UPDATE`;
    const claim = await tx.issuedEstimateEvent.create({
      data: {
        estimateId,
        type: "send_started",
        actor: opts.sentBy,
        detail: `An email of this estimate to ${withCcText(to, cc)} was started and is not recorded as sent (it is still sending, or the mail service reported a failure). A save from here on makes a new revision.`,
      },
      select: { id: true },
    });
    return claim.id;
  });
  const claim = { id: claimId, handedToProvider: false };
  try {
    return await sendClaimedEstimateEmail(prisma, estimateId, opts, { to, cc }, claim);
  } catch (err) {
    // Something threw while the email was being built (a report would not render, a photo would
    // not read): nothing reached the provider, so the estimate is not "sent" on that account.
    if (!claim.handedToProvider) {
      await prisma.issuedEstimateEvent.deleteMany({ where: { id: claimId } }).catch(() => undefined);
    }
    throw err;
  }
}

/** The row an estimate email is built from. Read twice by sendEstimateEmail: before the claim, and after it. */
function readForSend(prisma: PrismaClient, estimateId: string) {
  return prisma.issuedEstimate.findUnique({
    where: { id: estimateId },
    include: { supersededBy: { select: { id: true } }, options: { select: { option: true, subtotal: true } } },
  });
}

/** Why this estimate cannot be emailed, or null. Asked of both reads. */
function sendRefusal(row: NonNullable<Awaited<ReturnType<typeof readForSend>>>): string | null {
  if (row.supersededBy) return "This estimate has been superseded by a newer revision. Send that one instead.";
  if (row.status === "void") return "This estimate is void.";
  // Sending IS re-opening the conversation (2026-09-20). Reopen first so the funnel reads the
  // truth — a quote out with the customer is not a lost one — and so a resend cannot quietly
  // put a lost estimate back on the Sent card with its lost record still attached.
  if (row.status === "lost") return "This estimate is marked lost. Reopen it first, then send it again.";
  // Archived (2026-10-01) is put away, not sent: unarchiving is one click on the drawer and says
  // on the trail that a person chose to keep this one in play.
  if (row.archivedAt) return "This estimate is archived. Unarchive it first, then send it again.";
  if (row.signedAt) return "This estimate is already signed.";
  return null;
}

/**
 * The rest of sendEstimateEmail, after its claim: read the estimate AGAIN and build, send and stamp
 * the email from that read only. Never called from anywhere else - the claim is what makes the
 * figures read here the figures the customer's link will keep showing.
 */
async function sendClaimedEstimateEmail(
  prisma: PrismaClient,
  estimateId: string,
  opts: SendEstimateEmailOptions,
  { to, cc }: { to: string; cc: string[] },
  claim: { id: string; handedToProvider: boolean },
): Promise<SendResult> {
  const claimId = claim.id;
  const notSent = async (reason: string): Promise<SendResult> => {
    await prisma.issuedEstimateEvent.deleteMany({ where: { id: claimId } });
    return { ok: false, reason };
  };

  const est = await readForSend(prisma, estimateId);
  if (!est) return { ok: false, reason: "Estimate not found." };
  const refusedNow = sendRefusal(est);
  if (refusedNow) return notSent(refusedNow);

  const link = estimateLink(est.token);
  const firstName = est.customerName.trim().split(/\s+/)[0] || est.customerName;
  const note = (opts.message ?? "").trim();
  // Opt-OUT, not opt-in: a caller that says nothing still gets the financing line, because the
  // field app is such a caller and this line has been on every estimate email since 2026-09-16.
  const includeFinancing = opts.includeFinancingLink !== false;
  const profile = await getCompanyProfile();
  // Flat total only - or, for a one-or-the-other estimate, its price range. The email carries no
  // line detail and — like the page — no hours.
  const totalText = await emailTotalText(prisma, est);


  const bodyHtml = `
    <p style="font-size:15px;">Hi ${escapeHtml(firstName)},</p>
    <p style="font-size:15px;">Your estimate for <strong>${escapeHtml(est.title)}</strong> is ready.
    You can review it and accept it online using the private link below.</p>
    ${note ? `<p style="font-size:15px;">${noteHtml(note)}</p>` : ""}
    <p style="margin:24px 0;">
      <a href="${escapeHtml(link)}"
         style="background:#1a5c2e;color:#fff;text-decoration:none;padding:14px 28px;
                border-radius:6px;font-size:16px;font-weight:600;display:inline-block;">
        View &amp; accept your estimate
      </a>
    </p>
    <p style="font-size:13px;color:#666;">Estimate ${escapeHtml(est.number)}${est.revision > 1 ? ` (revision ${est.revision})` : ""}
    &middot; Total ${totalText.text} &middot; Valid ${est.validDays} days.</p>
    ${includeFinancing ? await financingBlockHtml(est, financingButtonUrl(est, profile), totalText.ranged) : ""}
    <p style="font-size:13px;color:#666;">If the "View &amp; accept your estimate" button does not work, copy this link into your browser:<br>
    <span style="word-break:break-all;">${escapeHtml(link)}</span></p>
    <p style="font-size:14px;">Thank you,<br>Red Cedar Electric LLC</p>`;

  // Job photos the operator chose to include (photo gallery, Kyle 2026-08-28) —
  // assessment shots that show the customer what the estimate is talking about.
  // Any photo on the account plus this estimate's draft photos (2026-10-01, item J).
  const photos = opts.photoIds && opts.photoIds.length > 0
    ? await photoAttachments(prisma, opts.photoIds, { customerId: est.customerId, visitIds: opts.photoVisitIds })
    : { attachments: [], refused: [] };

  // Support documentation, rendered fresh at send time (2026-08-29). Refuses
  // plainly when the record to render from doesn't exist — an email that
  // silently arrived thinner than the operator ticked would be worse.
  const docAttachments: Array<{ filename: string; content: Buffer; contentType: string }> = [];
  if (opts.attachHealthReport || opts.attachGeneratorReport) {
    const inspection = await prisma.healthInspection.findFirst({
      where: { propertyId: est.serviceAddressId },
      orderBy: { inspectionDate: "desc" },
      select: { id: true, loadCalcJson: true },
    });
    // The same two refusals saveDraftBeforeSend asks BEFORE it saves (one helper, one wording).
    const noReport = reportAttachmentRefusal(inspection, opts);
    if (noReport || !inspection) return notSent(noReport ?? NO_ASSESSMENT_REFUSAL);
    if (opts.attachHealthReport) {
      const report = await generateHealthReport(inspection.id);
      docAttachments.push({
        filename: `electrical-health-record-${est.number}.pdf`,
        content: await fs.promises.readFile(report.pdfPath),
        contentType: "application/pdf",
      });
    }
    if (opts.attachGeneratorReport) {
      const report = await generateGeneratorReport(inspection.id);
      docAttachments.push({
        filename: `generator-sizing-data-sheet-${est.number}.pdf`,
        content: await fs.promises.readFile(report.pdfPath),
        contentType: "application/pdf",
      });
    }
  }

  const allAttachments = [...docAttachments, ...photos.attachments];
  claim.handedToProvider = true;
  const sent = await sendBrandedEmail({
    to,
    ...(cc.length > 0 ? { cc } : {}),
    subject: `Your estimate from Red Cedar Electric — ${est.number}`,
    headline: "Your estimate is ready",
    bodyHtml,
    // Delivery-row attribution (Kyle, 2026-09-09) — the Estimates row shows THIS email's state.
    kind: "estimate",
    estimateNumber: est.number,
    issuedEstimateId: est.id,
    ...(allAttachments.length > 0 ? { attachments: allAttachments } : {}),
  });

  if (!sent) {
    logSystemEvent("error", "issued-estimate", `Estimate ${est.number} send FAILED to ${to}`, {
      estimateId: est.id,
      sentBy: opts.sentBy,
    });
    return { ok: false, reason: "The email could not be sent. Check the Gmail connection and try again." };
  }

  await prisma.$transaction(async (tx) => {
    await tx.issuedEstimate.update({
      where: { id: est.id },
      data: {
        sentAt: new Date(),
        sentBy: opts.sentBy,
        sentTo: to,
        // A re-send of an already-viewed estimate does not rewind it to "sent".
        status: est.status === "draft" ? "sent" : est.status,
      },
    });
    await tx.issuedEstimateEvent.create({
      data: {
        estimateId: est.id,
        type: "sent",
        actor: opts.sentBy,
        detail: `Emailed to ${withCcText(to, cc)} (rev ${est.revision})`,
      },
    });
    // The claim has done its job: sentAt and the "sent" event say it from here on.
    await tx.issuedEstimateEvent.deleteMany({ where: { id: claimId } });
  });

  logSystemEvent("info", "issued-estimate", `Estimate ${est.number} emailed to ${withCcText(to, cc)}`, {
    estimateId: est.id,
    revision: est.revision,
    sentBy: opts.sentBy,
  });

  // Bounce flag (Kyle, 2026-09-09): off when this went to a different address than the one
  // that bounced; left alone on a resend to the same address — the next poll decides.
  await clearBounceIfDifferentAddress(prisma, est.id, to).catch((err) => {
    console.warn("[IssuedEstimate] bounce flag not cleared:", err);
  });

  return { ok: true, to, cc, estimateId: est.id, number: est.number, revision: est.revision };
}

/**
 * The request body both doors send for "Email the estimate" - ONE schema (Phase 4, one estimating
 * system, 2026-10-08). The CRM's POST /issued-estimates/:id/send and the field's
 * POST /health-record/issued-estimates/:id/email used to parse their own bodies: the CRM took an
 * address, a note, the two reports and the financing line, the phone took photo ids only. Kyle:
 * "the office and the truck are ONE estimating system".
 *
 * Absent `includeFinancingLink` means SENT (an opt-out; see sendEstimateEmail). `to` is the
 * address override: the account's address is used when it is blank or absent. The names match
 * shared/estimateEmail.ts, which builds this body for both apps.
 */
// To / CC / note / photos are the ONE base every customer email shares (emailCc.customerEmailBaseSchema,
// Kyle 2026-10-27): CC (2026-10-24) is optional and the field app does not send it - cleanCc re-checks
// each address, lower-cases, de-dupes and drops the To. The photo rule lives in photoAttachments
// (security-reviewed 2026-10-01): an id that is not on THIS customer's account is refused there,
// whichever door sent it; the field door adds the job-chain wall on top (sendEstimateEmailFromBody's `scope`).
export const estimateEmailBodySchema = customerEmailBaseSchema.extend({
  attachHealthReport: z.boolean().optional(),
  attachGeneratorReport: z.boolean().optional(),
  includeFinancingLink: z.boolean().optional(),
});
export type EstimateEmailBody = z.infer<typeof estimateEmailBodySchema>;

/**
 * Validate a request body and send. The ONLY thing either route does besides its own auth: parse
 * with `estimateEmailBodySchema` (a ZodError is thrown for the route's error handler, exactly as
 * before) and call `sendEstimateEmail` with `sentBy` naming who pressed the button.
 */
export async function sendEstimateEmailFromBody(
  prisma: PrismaClient,
  estimateId: string,
  rawBody: unknown,
  sentBy: string,
  /** The field door's extra wall: only photos on these visits (this job's chain). Absent for the CRM. */
  scope: { photoVisitIds?: string[] } = {},
): Promise<SendResult> {
  const body = estimateEmailBodySchema.parse(rawBody ?? {});
  // A tick from another job is REFUSED, not silently dropped: the email must not arrive thinner
  // than the technician ticked (ruling 2, Kyle 2026-10-09).
  if (scope.photoVisitIds && body.photoIds && body.photoIds.length > 0) {
    const outside = await photoIdsOutsideJob(prisma, body.photoIds, scope.photoVisitIds);
    if (outside.length > 0) return { ok: false, reason: PHOTO_OUTSIDE_JOB_REFUSAL };
  }
  return sendEstimateEmail(prisma, estimateId, {
    sentBy,
    toOverride: body.to ?? null,
    cc: body.cc,
    message: body.message ?? null,
    photoIds: body.photoIds,
    photoVisitIds: scope.photoVisitIds,
    attachHealthReport: body.attachHealthReport,
    attachGeneratorReport: body.attachGeneratorReport,
    includeFinancingLink: body.includeFinancingLink,
  });
}

/**
 * Tell Kyle an estimate was signed. INTERNAL — this is not a customer send and the manual-first
 * ruling does not reach it; it is the same lane as the daily digest.
 */
/**
 * Tell Kyle the FIRST time a customer opens their estimate (2026-08-22).
 *
 * Kyle asked whether he can know if his emails were read. The honest answer: an email-open pixel
 * lies in both directions (Apple auto-loads images; other clients block them). What cannot lie is
 * the estimate link itself — the customer either opened the page with the price on it or they did
 * not. This fires on that moment, because it is the actionable one: they are holding his number
 * RIGHT NOW, and a call within the hour beats one three days later.
 *
 * Internal only, to SUMMARY_EMAIL — same rules as the signature notification above it, and like
 * it, deliberately NOT behind automationGate: nothing here emails a customer.
 *
 * ONE CAVEAT THE EMAIL STATES OUT LOUD: corporate mail scanners prefetch links. A "view" seconds
 * after the send is probably a machine, and the email says so rather than letting Kyle sprint for
 * the phone over a bot.
 */
export async function notifyOwnerViewed(prisma: PrismaClient, estimateId: string): Promise<boolean> {
  const est = await prisma.issuedEstimate.findUnique({
    where: { id: estimateId },
    include: { options: { select: { option: true, subtotal: true } } },
  });
  if (!est || !est.firstViewedAt) return false;
  // The range for a one-or-the-other estimate - never the sum of its options (Kyle, 2026-11-18).
  const totalText = await emailTotalText(prisma, est);

  const to = (process.env.SUMMARY_EMAIL ?? process.env.GMAIL_USER ?? "").trim();
  if (!to) {
    console.warn("[IssuedEstimate] SUMMARY_EMAIL not set — view notification skipped.");
    return false;
  }

  const secondsAfterSend =
    est.sentAt ? Math.round((est.firstViewedAt.getTime() - est.sentAt.getTime()) / 1000) : null;
  const scannerNote =
    secondsAfterSend !== null && secondsAfterSend < 120
      ? `<p style="font-size:13px;color:#a15c00;">Opened ${secondsAfterSend}s after sending — this is
         often a mail scanner rather than the customer. Treat with salt.</p>`
      : "";

  const bodyHtml = `
    <p style="font-size:16px;"><strong>${escapeHtml(est.customerName)}</strong> just opened estimate
    <strong>${escapeHtml(est.number)}</strong> for the first time.</p>
    <table style="font-size:14px;border-collapse:collapse;">
      <tr><td style="padding:3px 12px 3px 0;color:#666;">Job</td><td>${escapeHtml(est.title)}</td></tr>
      <tr><td style="padding:3px 12px 3px 0;color:#666;">Total</td><td><strong>${totalText.text}</strong></td></tr>
      ${est.customerPhone ? `<tr><td style="padding:3px 12px 3px 0;color:#666;">Phone</td><td>${escapeHtml(est.customerPhone)}</td></tr>` : ""}
    </table>
    ${scannerNote}
    <p style="font-size:14px;margin-top:14px;">They are looking at your price right now — this is
    the moment a call lands best.</p>`;

  return sendBrandedEmail({
    to,
    subject: `VIEWED — ${est.number} — ${est.customerName} — ${totalText.text}`,
    headline: "Estimate opened",
    bodyHtml,
  });
}

export async function notifyOwnerSigned(
  prisma: PrismaClient,
  estimateId: string,
  /** An extra line for Kyle — e.g. that the deposit request was held for the technician's choice (2026-09-21). */
  opts: { note?: string | null } = {},
): Promise<boolean> {
  const est = await prisma.issuedEstimate.findUnique({
    where: { id: estimateId },
    include: { options: true },
  });
  if (!est) return false;
  // The SELL price (Kyle, 2026-09-02: "all options combined when I sold only
  // option A" — this email announced the whole menu). billedTotalOf returns
  // est.total when nothing was selected, so single-scope signs are unchanged.
  const { billedTotalOf } = await import("./stripePayments");
  const billed = billedTotalOf({
    total: est.total,
    tripCharge: est.tripCharge,
    selectedOptions: est.selectedOptions,
    comboCapJson: est.comboCapJson,
    discountJson: est.discountJson,
    warrantyJson: est.warrantyJson,
    optionsSubtotals: est.options.map((o) => ({ option: o.option, subtotal: o.subtotal })),
  });
  const optionRow = est.selectedOptions.length > 0
    ? `<tr><td style="padding:3px 12px 3px 0;color:#666;">Option${est.selectedOptions.length > 1 ? "s" : ""} taken</td><td>${escapeHtml(est.selectedOptions.join(", "))}</td></tr>`
    : "";

  const to = (process.env.SUMMARY_EMAIL ?? process.env.GMAIL_USER ?? "").trim();
  if (!to) {
    console.warn("[IssuedEstimate] SUMMARY_EMAIL not set — sign notification skipped.");
    return false;
  }

  const bodyHtml = `
    <p style="font-size:16px;"><strong>${escapeHtml(est.signerName ?? "The customer")}</strong>
    signed estimate <strong>${escapeHtml(est.number)}</strong>${est.revision > 1 ? ` (rev ${est.revision})` : ""}.</p>
    <table style="font-size:14px;border-collapse:collapse;">
      <tr><td style="padding:3px 12px 3px 0;color:#666;">Customer</td><td>${escapeHtml(est.customerName)}</td></tr>
      <tr><td style="padding:3px 12px 3px 0;color:#666;">Job</td><td>${escapeHtml(est.title)}</td></tr>
      ${est.serviceAddress ? `<tr><td style="padding:3px 12px 3px 0;color:#666;">Address</td><td>${escapeHtml(est.serviceAddress)}</td></tr>` : ""}
      ${optionRow}
      <tr><td style="padding:3px 12px 3px 0;color:#666;">Total</td><td><strong>$${billed.toFixed(2)}</strong></td></tr>
      <tr><td style="padding:3px 12px 3px 0;color:#666;">Signed at</td><td>${est.signedAt?.toLocaleString("en-US", { timeZone: "America/Chicago", timeZoneName: "short" }) ?? ""}</td></tr>
      <tr><td style="padding:3px 12px 3px 0;color:#666;">IP</td><td>${escapeHtml(est.signerIp ?? "unknown")}</td></tr>
    </table>
    <p style="font-size:14px;margin-top:18px;">The estimate is now locked. Any change needs a new
    revision, which voids the customer's current link.</p>
    ${opts.note ? `<p style="font-size:14px;margin-top:12px;padding:10px 12px;background:#fff7e6;border:1px solid #f0d9a8;border-radius:6px;">${noteHtml(opts.note)}</p>` : ""}`;

  return sendBrandedEmail({
    to,
    subject: `SIGNED — ${est.number} — ${est.customerName} — $${billed.toFixed(2)}`,
    headline: "Estimate signed",
    bodyHtml,
  });
}
