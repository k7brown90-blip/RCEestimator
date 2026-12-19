/**
 * The customer's estimate page — `/e/:token`. (P027)
 *
 * THE ONLY UNAUTHENTICATED SURFACE THIS PROMPT ADDS, and it is two routes:
 *
 *   GET  /e/:token          read the estimate (records the first view)
 *   POST /e/:token/sign     accept it
 *   POST /e/:token/finance  save the customer's financing choice (Kyle, 2026-11-28): one of two
 *                           options and one plan, on that one estimate, then on to Synchrony
 *
 * All are on the P015 allowlist with credential "URL-path token", and nothing else was added.
 *
 * THE CAPABILITY MODEL. The token is 32 random bytes (256 bits) and it scopes to exactly one
 * estimate: every read is `findUnique({ where: { token } })`, so there is no id, no list, no
 * filter, and no query parameter through which one token could reach another estimate. The
 * customer never sees an internal id — the page renders the house estimate number, which is not
 * a lookup key here.
 *
 * ENUMERATION. A wrong token, a malformed token, a superseded revision and a voided estimate all
 * render the SAME "not available" page with the same status. A prober learns nothing about which
 * of those it hit. The token's shape is validated before any query runs, so a junk path segment
 * never becomes a database lookup.
 *
 * WHY HTML AND NOT THE REACT APP. The customer is not a CRM user, has no session, and is opening
 * a link on a phone from their email. Server-rendered HTML gets there in one request with no
 * bundle, and it keeps this surface completely outside the authenticated client — the React app
 * never has to learn how to render for a non-user.
 */

import express from "express";
import { rateLimit } from "express-rate-limit";
import { prisma } from "../lib/prisma";
import { asyncHandler, readParam } from "../lib/routeHelpers";
import {
  getEstimateByToken,
  recordFirstView,
  signEstimate,
} from "../services/issuedEstimateService";
import { renderEstimatePage, renderUnavailable } from "../services/issuedEstimateRender";
import { notifyOwnerSigned, publicBaseUrl } from "../services/issuedEstimateSend";
import { paymentSummary } from "../services/stripePayments";
import { moneyPaidOf } from "../services/writeOffDisplay";
import { createJobFromSignedEstimate } from "../services/accountSpine";
import { archiveCompetingEstimates } from "../services/estimateArchive";
import { saveCustomerFinancingChoice } from "../services/financingFee";

export const estimatePageRouter = express.Router();

/** The one place a client IP is derived, so the signed record and the logs agree. */
function clientIp(req: express.Request): string {
  const fwd = req.headers["x-forwarded-for"];
  const first = Array.isArray(fwd) ? fwd[0] : fwd?.split(",")[0];
  return (first ?? req.socket.remoteAddress ?? "unknown").trim();
}

estimatePageRouter.get(
  "/:token",
  asyncHandler(async (req, res) => {
    const token = readParam(req, "token");
    const found = await getEstimateByToken(prisma, token);
    if (!found.ok) {
      // 404 for every failure reason — see the enumeration note above.
      res.status(404).type("html").send(renderUnavailable());
      return;
    }

    // Recorded before the render so a customer who opens the link and closes it still counts as
    // having seen it. Failure to record must never cost the customer their estimate, so it is
    // awaited but its errors are contained.
    try {
      await recordFirstView(prisma, found.estimate.id);
    } catch (err) {
      console.error("[EstimatePage] first-view record failed:", err);
    }

    // Re-read so the rendered page reflects the view we just recorded.
    const fresh = await getEstimateByToken(prisma, token);
    const estimate = fresh.ok ? fresh.estimate : found.estimate;
    res.type("html").send(renderEstimatePage(estimate, { deposit: await depositState(estimate) }));
  })
);

/**
 * The deposit ask for a signed estimate's page (Kyle, 2026-08-25). Null when
 * unsigned — the page then carries the signing block, not a payment one.
 */
async function depositState(estimate: { id: string; signedAt: Date | null; token: string }) {
  if (!estimate.signedAt) return null;
  // The INVOICE's money (2026-09-20): a change order's page reads its root's deposit, balance
  // and pay link — one invoice, one payment.
  const summary = await paymentSummary(prisma, estimate.id, publicBaseUrl());
  if (!summary) return null;
  return {
    due: Math.round((summary.depositDue - summary.depositPaid) * 100) / 100,
    // No deposit required (Kyle, 2026-09-20) — the page says so instead of "deposit received".
    required: summary.depositRequired,
    satisfied: summary.depositSatisfied,
    paidInFull: summary.paidInFull,
    closedByWriteOff: summary.closedByWriteOff,
    payUrl: summary.depositPayUrl,
    // The block renders for a multi-document invoice, or whenever a financing fee is on it
    // (2026-10-09): the balance carries the fee, so the page must say what the balance is. It reads
    // "Amount financed through Synchrony" with the fee inside it - never a fee line or the fee itemized
    // (Kyle, 2026-11-28, "Remove from customer view").
    invoice: summary.documents.length > 1 || summary.financingFee
      ? {
        number: summary.number, documents: summary.documents, billedTotal: summary.billedTotal, totalPaid: moneyPaidOf(summary), writtenOff: summary.writtenOff, balance: summary.balance,
        // `locked` (2026-10-09): once the Synchrony payment is recorded the fee is paid and the pay links reopen for anything still owed. `drifted`: the balance moved off what the fee was verified on, so the "amount financed" label is off.
        financingFee: summary.financingFee ? { planNumber: summary.financingFee.planNumber, fee: summary.financingFee.fee, locked: summary.financingFee.locked, depositDiscount: summary.financingFee.depositDiscount, drifted: summary.financingFee.drifted } : null,
      }
      : null,
  };
}

/**
 * THE FINANCING CHOICE (Kyle, 2026-11-28, Tier 2). "Finance this project" opens the customer's choice
 * on their own estimate page, and this is what its "Continue to Synchrony to apply" button posts: the
 * option ("Pay 1/3 Deposit — Save 3%" or "No Deposit — Finance Full Balance") and a plan. It is saved
 * on the ROOT estimate (services/financingFee.ts saveCustomerFinancingChoice owns every rule and
 * stores nothing else) and the customer is sent on to the Synchrony application from Settings.
 *
 * Plain HTML form post, like /sign - it survives a customer with scripts off. Refusals re-render the
 * estimate page with the reason; an unknown, malformed, superseded or void token is the same 404 page
 * every other failure on this surface gets. The token is the credential and the only scope; it is not
 * logged anywhere here. RATE LIMITED per estimate token: this is a write on an unauthenticated route. It is NOT
 * keyed on req.ip - behind Railway's proxy that is the shared edge address, so one script would lock out every
 * customer; the token is the credential and is never shared, so junk-token spam only fills junk-token buckets
 * and each estimate's history can be written at most 20 times a minute.
 */
const financeLimiter = rateLimit({
  windowMs: 60_000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  validate: { keyGeneratorIpFallback: false },
  keyGenerator: (req) => `finance:${String((req as express.Request).params.token ?? "")}`,
  // Counted in tests too: the limiter is part of the contract, and the suite posts well under the budget.
});

estimatePageRouter.post(
  "/:token/finance",
  financeLimiter,
  asyncHandler(async (req, res) => {
    const token = readParam(req, "token");
    const body = (req.body ?? {}) as { choice?: unknown; option?: unknown; planNumber?: unknown };
    // The page posts one radio group whose value is "option|plan"; a plain { option, planNumber } body is accepted too.
    let option = typeof body.option === "string" ? body.option : "";
    let planNumber = typeof body.planNumber === "string" ? body.planNumber : "";
    if (typeof body.choice === "string" && body.choice.includes("|")) {
      const [o, ...rest] = body.choice.split("|");
      option = o;
      planNumber = rest.join("|");
    }
    const result = await saveCustomerFinancingChoice(prisma, token, { option, planNumber });
    if (!result.ok) {
      if (result.status === 404) {
        res.status(404).type("html").send(renderUnavailable());
        return;
      }
      const found = await getEstimateByToken(prisma, token);
      if (!found.ok) {
        res.status(404).type("html").send(renderUnavailable());
        return;
      }
      res.status(result.status).type("html").send(
        renderEstimatePage(found.estimate, { financeError: result.reason, deposit: await depositState(found.estimate) })
      );
      return;
    }
    // On to the Synchrony application (Settings -> financingUrl, https-only validated at the source).
    // No Referer to Synchrony: this request URL carries the token, and an older browser's default policy
    // would send it whole. The header on the redirect governs the hop.
    res.setHeader("Referrer-Policy", "no-referrer");
    res.redirect(303, result.financingUrl);
  })
);

estimatePageRouter.post(
  "/:token/sign",
  asyncHandler(async (req, res) => {
    const token = readParam(req, "token");
    const body = (req.body ?? {}) as {
      signerName?: string;
      signatureImage?: string;
      selectedOptions?: string;
    };

    /*
      The tick boxes arrive as one comma-joined field, because this is a plain HTML form post and
      that survives a customer with JavaScript disabled better than repeated checkbox names do.

      An ABSENT field and an EMPTY one mean different things and are kept apart here: absent means
      the page never offered a choice (older document, no script), and the service reads that as
      the whole estimate. Empty means the customer unticked everything, which the service refuses.
    */
    const raw = body.selectedOptions;
    const selectedOptions =
      typeof raw === "string" ? raw.split(",").map((o) => o.trim()).filter(Boolean) : null;

    const result = await signEstimate(prisma, token, {
      signerName: String(body.signerName ?? ""),
      signatureImage: typeof body.signatureImage === "string" ? body.signatureImage : null,
      selectedOptions,
      ip: clientIp(req),
      userAgent: String(req.headers["user-agent"] ?? "").slice(0, 500),
    });

    if (!result.ok) {
      // Re-render the estimate carrying the refusal, rather than dropping the customer onto a
      // bare error page they cannot get back from. If the token itself is dead there is nothing
      // to re-render, so the unavailable page is the honest answer.
      const found = await getEstimateByToken(prisma, token);
      if (!found.ok) {
        res.status(404).type("html").send(renderUnavailable());
        return;
      }
      res.status(400).type("html").send(renderEstimatePage(found.estimate, { error: result.reason }));
      return;
    }

    /*
      THE SOLD JOB EXISTS THE MOMENT THEY SIGN (Kyle, 2026-09-02: "Mabel signed
      and payed the deposit and there is no way to schedule her"). The in-person
      path has created the job since P029; the email-link path never did, so a
      customer signing from home produced a signed estimate with nothing to
      schedule. Same service, same idempotency; a failure is logged, never shown
      to the customer — their signature already stands, and the office button
      remains the manual fallback.
    */
    createJobFromSignedEstimate(prisma, result.estimateId, { actor: "customer:email-sign" })
      .then((job) => {
        if (!job.ok) console.error("[EstimatePage] job creation after email sign refused:", job.reason);
      })
      .catch((err) => console.error("[EstimatePage] job creation after email sign failed:", err));
    /*
      THE OPTIONS NOT CHOSEN ARE PUT AWAY (Kyle, 2026-10-01: "once a job is sold the other ones
      that are not chosen should be archived"). The other presented, unsigned estimates at this
      address are archived — services/estimateArchive.ts owns the rule and its exclusions. All
      three signature doors do this or none do. Never able to fail the signature: the service
      catches everything and reports its own failure.
    */
    await archiveCompetingEstimates(prisma, result.estimateId, "system:email-sign");
    /*
      NO AUTO-SEND (Kyle, 2026-10-01): "I do not want auto send, manual review and send." · "No
      auto send across the board."

      This door used to fire the invoice email (sendInvoiceEmail, sentBy "system:auto-on-sign")
      and, through holdOrSendDepositRequest, the deposit-request email the instant the signature
      landed — both fire-and-forget, both now gone. The customer gets the invoice when Kyle
      presses "Email the signed copy…" on the invoice drawer, and the deposit ask when he presses
      "Email deposit request" on the payment panel (POST /issued-estimates/:id/email-deposit-
      request, below) — both now easy to find (2026-09-29, Unit 2).

      notifyOwnerSigned is what makes a manual send possible rather than forgotten: with nothing
      going to the customer automatically, this is the ONLY thing that tells Kyle a signature
      landed and a send is waiting. It must never be able to fail the signature, which already
      stands by this point.

      holdOrSendDepositRequest (services/sameDayJob.ts) is UNCHANGED and left in place — it has no
      remaining caller as of this change; see the comment there for why it is kept rather than
      deleted (Kyle, 2026-08-11: "sequencing, not deletion").
    */
    notifyOwnerSigned(prisma, result.estimateId).catch((err) =>
      console.error("[EstimatePage] owner notification failed:", err)
    );

    const signed = await getEstimateByToken(prisma, token);
    if (!signed.ok) {
      res.status(404).type("html").send(renderUnavailable());
      return;
    }
    // The re-rendered page carries the deposit ask too, so it's on screen the
    // second after they sign — not only in their inbox.
    res.type("html").send(renderEstimatePage(signed.estimate, { deposit: await depositState(signed.estimate) }));
  })
);
