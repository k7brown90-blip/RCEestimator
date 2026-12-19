/**
 * The customer-facing estimate page. (P027)
 *
 * THE PAGE **IS** THE ESTIMATE. There is no PDF in this flow — the prompt's "no PDF attachment
 * generation if the tokenized page covers the need" — so this render is the artifact the customer
 * reads and signs, and it is built from the frozen snapshot on the row. It reads no catalog, no
 * rate config and no customer record, which is what lets a signed estimate be reproduced
 * byte-for-byte long after those move.
 *
 * FORMAT is the house format, lifted from the issued PDFs (2026-1002 Rev C lineage, most
 * recently 2026-1007): letterhead, estimate number and date, "Prepared for", scope prose, a
 * Description table (no Qty column since Kyle's 2026-10-27 ruling), work subtotal described as flat rate, the trip line shown even
 * when it is waived at $0.00, the total, then payment terms and the acceptance block.
 *
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 * NOT ONE HOUR FIGURE APPEARS HERE, AND NONE CAN.
 *
 * Kyle, verbatim, 2026-08-17: "Never show labor hour estimate to the customer."
 *
 * This function's entire input is `IssuedEstimateWithLines`, and that model HAS NO HOURS COLUMN —
 * graduation collapsed labour dollars and material sell into one flat price and dropped the
 * hours. So the guarantee does not rest on this template being written carefully; it rests on
 * there being nothing to render. `tests/issuedEstimate.test.ts` greps the output of this function
 * for hour patterns as the second line of defence.
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 *
 * WHAT IS DELIBERATELY NOT ON THIS PAGE: the ACH account and routing numbers that the emailed
 * PDFs carry. Payment TERMS are here because the prompt asks for them and the customer needs to
 * know how to pay; the account credentials are not, because this is a long-lived URL
 * whose only protection is a token that will be forwarded around in email. Payment processing is
 * explicitly out of scope for P027, so nothing on this page needs them. Flagged for Kyle.
 */

import type { IssuedEstimateWithLines } from "./issuedEstimateService";
import { comboKey } from "./materialMarkupCap";
import { discountLabel, programmeFor } from "./discounts";
import { priceSelection } from "../../shared/quoteMoney";
import { pricingFiguresFromIssued } from "./issuedPricingFigures";
import {
  buildQuoteFinancing,
  buildQuoteFinancingChoices,
  type FinancingChoiceOption,
  type QuoteFinancing,
  type QuoteFinancingChoices,
} from "../../shared/financing";
import {
  FINANCING_CHOICE_LABEL,
  FINANCING_CHOSEN_NO_DEPOSIT,
  FINANCING_CHOSEN_WITH_DEPOSIT,
  FINANCING_SHEET_NOTE,
  breakdownRows,
  financedBalanceLabel,
  financingOffersFor,
  fromLine,
  monthlyLabel,
  planTitle,
  termLine,
  wholeDollars,
} from "../../shared/financingDisplay";
import { plansFromSnapshot } from "./financingSettings";
import { CONSENT_TEXT } from "./issuedEstimateService";
import { parseWarrantyJson } from "./stripePayments";
import { BALANCE_DUE_TERMS } from "./paymentTerms";
import { adjustmentRowHtml } from "./writeOffDisplay";
import { warrantyNoticeText, warrantyRowLabel } from "./warrantyNotice";
import { acceptedViaPhrase, isOfficeAcceptance } from "../../shared/acceptance";

const TZ = "America/Chicago";
const BUSINESS_EMAIL = "service@redcedarelectricllc.com";
const BUSINESS_PHONE = "615-625-2163";

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function money(n: number): string {
  return `$${n.toFixed(2)}`;
}

function longDate(d: Date): string {
  return d.toLocaleDateString("en-US", { timeZone: TZ, month: "long", day: "numeric", year: "numeric" });
}

function shell(title: string, inner: string): string {
  return `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="utf-8">
<title>${escapeHtml(title)} — Red Cedar Electric</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<style>
  body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;
       margin:0;padding:0 0 48px;background:#f4f5f4;color:#222;line-height:1.5;}
  .wrap{max-width:680px;margin:0 auto;background:#fff;}
  .head{background:#1a5c2e;color:#fff;padding:20px 24px;}
  .head h1{margin:0;font-size:19px;letter-spacing:.02em;}
  .head p{margin:4px 0 0;font-size:13px;opacity:.9;}
  .pad{padding:20px 24px;}
  .meta{display:flex;flex-wrap:wrap;gap:16px;font-size:13px;color:#555;
        border-bottom:1px solid #e3e3e3;padding-bottom:14px;margin-bottom:16px;}
  .meta div strong{display:block;color:#222;font-size:14px;}
  h2{font-size:16px;margin:22px 0 8px;color:#1a5c2e;}
  table{width:100%;border-collapse:collapse;font-size:14px;}
  th{text-align:left;font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:#666;
     border-bottom:2px solid #e3e3e3;padding:6px 4px;}
  th.r,td.r{text-align:right;}
  td{padding:9px 4px;border-bottom:1px solid #eee;vertical-align:top;}
  .totals{margin-top:14px;font-size:14px;}
  .saving{color:#1a5c2e;font-weight:600;}
  /* Option cards. Kyle, 2026-08-20: the customer has to be able to pick and choose. */
  .opt{border:1px solid #d9d9d9;border-radius:6px;margin:0 0 14px;overflow:hidden;}
  .opthead{display:flex;align-items:center;justify-content:space-between;gap:10px;
           background:#f4f7f4;border-bottom:1px solid #d9d9d9;padding:9px 11px;}
  .optlabel{display:flex;align-items:center;gap:9px;font-size:15px;cursor:pointer;margin:0;}
  .optlabel input{width:18px;height:18px;accent-color:#1a5c2e;cursor:pointer;flex:none;}
  .optprice{font-weight:700;font-size:15px;white-space:nowrap;}
  .opt table{margin:0;}
  .opt p{padding:0 11px;}
  .pickhint{font-size:13px;color:#1a5c2e;margin:0 0 10px;font-weight:600;}
  /* An option the customer has unticked stays readable but visibly not counted. */
  .opt.off{opacity:.5;}
  .opt.off .optprice{text-decoration:line-through;}
  /* Print: the tick boxes mean nothing on paper, and a declined option should not print at all. */
  @media print{ .optlabel input{display:none;} .opt.off{display:none;} .pickhint{display:none;} }
  .totals div{display:flex;justify-content:space-between;padding:5px 4px;}
  .totals .grand{border-top:2px solid #1a5c2e;margin-top:6px;padding-top:10px;
                 font-size:18px;font-weight:700;color:#1a5c2e;}
  .box{background:#f7f9f7;border:1px solid #e0e6e0;border-radius:6px;padding:14px 16px;
       margin-top:18px;font-size:13px;}
  .sign{border:2px solid #1a5c2e;border-radius:8px;padding:18px 16px;margin-top:24px;}
  .sign label{display:block;font-weight:600;font-size:14px;margin-bottom:6px;}
  .sign input[type=text]{width:100%;box-sizing:border-box;padding:12px;font-size:16px;
       border:1px solid #bbb;border-radius:5px;}
  .sign button{margin-top:14px;width:100%;background:#1a5c2e;color:#fff;border:0;padding:15px;
       font-size:17px;font-weight:600;border-radius:6px;cursor:pointer;}
  .consent{font-size:12px;color:#555;margin:12px 0 0;}
  .signed{background:#eaf5ec;border:2px solid #1a5c2e;border-radius:8px;padding:18px 16px;
          margin-top:24px;text-align:center;}
  /* Financing plan cards (2026-10-08). */
  .fin{margin:12px 4px 0;border:1px solid #d9d9d9;border-radius:6px;background:#f7f9f7;}
  .fin summary{cursor:pointer;padding:12px 14px;font-weight:700;font-size:15px;color:#1a5c2e;}
  .finnote{font-size:12px;color:#555;margin:0 14px 10px;}
  .fincard{border-top:1px solid #e0e6e0;padding:12px 14px;}
  .fincard h3{margin:0;font-size:15px;}
  .finterm{margin:2px 0 6px;font-size:13px;color:#555;}
  .finmonthly{display:flex;justify-content:space-between;align-items:baseline;font-size:13px;color:#555;}
  .finmonthly strong{font-size:22px;color:#222;}
  .finrow{display:flex;justify-content:space-between;gap:10px;font-size:14px;padding:2px 0;}
  .fin .findisc summary{padding:8px 0;font-size:13px;font-weight:600;}
  .findisc p{font-size:12px;color:#444;margin:6px 0;}
  .foot{font-size:12px;color:#777;padding:18px 24px;border-top:1px solid #eee;}
  .fchoice summary{cursor:pointer;font-weight:700;font-size:17px;color:#1a5c2e;}
  .fchoice h3{margin:14px 0 4px;font-size:15px;color:#1a5c2e;}
  .fchoice .fnote{font-size:13px;color:#555;margin:4px 0 8px;}
  .fchoice .fsaved{font-size:14px;margin:8px 0;padding:8px 10px;border:1px solid #cfd8cf;border-radius:6px;background:#fff;}
  .fchoice .frow{display:block;border:1px solid #d9d9d9;border-radius:6px;background:#fff;padding:10px 12px;margin:6px 0;cursor:pointer;font-size:14px;}
  .fchoice .frow input{margin-right:8px;}
  .fchoice .ffig{display:block;margin:4px 0 0 24px;color:#333;}
  .fchoice .ffig b{color:#111;}
  .fchoice button{margin-top:14px;width:100%;background:#1a5c2e;color:#fff;border:0;padding:15px;font-size:17px;font-weight:700;border-radius:6px;cursor:pointer;}
  .err{background:#fdecea;border:1px solid #f5c6c2;color:#8c1d18;border-radius:6px;
       padding:12px 14px;margin-bottom:14px;font-size:14px;}
  .printbar{padding:10px 24px;background:#f0f2f0;border-bottom:1px solid #e3e3e3;text-align:right;}
  .printbar button{background:#1a5c2e;color:#fff;border:0;padding:9px 18px;border-radius:5px;
       font-size:14px;cursor:pointer;}
  /* PRINT / SAVE AS PDF. Kyle, 2026-08-18: "I need a print option just in case this keeps
     failing." Email delivery has been unreliable; a quote he can print or save as a PDF and
     hand over is the fallback that does not depend on it. Screen-only furniture is dropped so
     the sheet prints as the estimate and nothing else. */
  @media print {
    body{background:#fff;}
    .wrap{max-width:none;}
    .printbar,.sign,.fin,.fchoice{display:none !important;}
    .head{-webkit-print-color-adjust:exact;print-color-adjust:exact;}
  }
</style></head>
<body><div class="wrap">${inner}</div>
<script>
  // Progressive enhancement only: without JS the page still reads and still prints from the
  // browser's own menu.
  document.querySelectorAll("[data-print]").forEach(function (b) {
    b.addEventListener("click", function () { window.print(); });
  });
</script>
</body></html>`;
}

/**
 * The letterhead on the page a customer opens from their estimate link — and prints.
 *
 * ── NO LICENCE DESCRIPTOR HERE, DELIBERATELY (2026-08-20) ──────────────────────────────────────
 *
 * Kyle: *"The pdf should not say the word 'contractor'. Contactor should not appear in any
 * advertisement anywhere."*
 *
 * This line read "... &middot; Licensed Electrical Contractor", which is what he was looking at
 * when he flagged it — the customer estimate page is the PDF, via the browser's own print.
 *
 * In Tennessee "contractor" is a licence classification rather than a synonym for tradesman, and
 * advertising as one is regulated. So this is a compliance line, not a wording preference.
 *
 * It read "... &middot; Licensed Electrical Contractor". Kyle gave the replacement himself on
 * 2026-08-20: *"Licensed Electrician #61828 can take it's place."* — his wording and his licence
 * number, which is the only way a credential should ever get onto a customer document. It was left
 * blank in between rather than guessed at.
 *
 * Note the explanation lives out here in TypeScript and NOT in an HTML comment inside the markup
 * below. An HTML comment ships to the customer and is one "view source" from being read, so a note
 * explaining why the word was removed would have put the word straight back on the page.
 */
/** Money arithmetic, to the cent. The signed total is re-summed from the options taken. */
function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function letterhead(subtitle: string): string {
  return `<div class="head">
    <h1>RED CEDAR ELECTRIC LLC</h1>
    <p>La Vergne, Tennessee &middot; ${BUSINESS_EMAIL} &middot; Licensed Electrician #61828</p>
    <p style="margin-top:8px;font-size:15px;font-weight:600;opacity:1;">${escapeHtml(subtitle)}</p>
  </div>`;
}

/** The page a customer sees when a link is dead, wrong, or replaced. One page for every reason. */
export function renderUnavailable(): string {
  return shell(
    "Estimate unavailable",
    `${letterhead("Estimate")}
     <div class="pad">
       <h2>This estimate link is not available</h2>
       <p style="font-size:15px;">The link may have expired, or a newer version of this estimate
       may have been sent to you. Please check your email for the most recent one, or call us at
       ${BUSINESS_PHONE} and we will resend it.</p>
     </div>
     <div class="foot">Red Cedar Electric LLC &middot; Licensed &amp; Insured &middot; Serving Middle Tennessee</div>`
  );
}

/**
 * The estimate itself.
 *
 * `error` renders a refusal (a failed signature attempt) above the signing block without losing
 * the page — the customer must never be dropped onto a bare error and made to find the link again.
 */
export interface RenderOpts {
  error?: string | null;
  /** A refusal of the financing choice (POST /e/:token/finance), shown inside that panel, not above the signing block. */
  financeError?: string | null;
  /**
   * Which door this render is being served through. (P028)
   *
   * The ESTIMATE is byte-identical either way — same letterhead, same lines, same flat prices,
   * same totals, same payment block, same absence of hours. That is the whole point of there
   * being one render function: the no-hours grep covers both paths by covering this one.
   *
   * All that changes is the sign affordance, and it changes because the two channels carry
   * different credentials and cannot share a submit:
   *   "email"     — a plain HTML form POSTing to the public /e/:token/sign route.
   *   "in_person" — no form. The operator's React app is holding a signing-scoped session token
   *                 that an HTML form cannot attach, so it renders the signature panel itself
   *                 and calls the API. The document below it is this same document.
   */
  channel?: "email" | "in_person";
  /**
   * The option the customer chose on the office's Present screen, for the in-person render only
   * (Kyle, 2026-11-18: a one-or-the-other estimate paints ONE option's price, never the sum). The
   * CRM signing iframe runs no script, so the server paint is all the customer sees. Read only for
   * an unsigned one-or-the-other estimate; an option the estimate does not hold is ignored and
   * Option A stands. Email-link renders omit it - the page's script follows the radio.
   */
  selectedOptions?: readonly string[];
  /**
   * The deposit ask on the signed page (Kyle, 2026-08-25: ⅓ deposit required
   * before scheduling). Null/absent = not signed yet, or nothing due. The page
   * a customer revisits after signing is the natural place the deposit lives.
   */
  deposit?: {
    due: number;
    /** False = no deposit on this invoice (Kyle, 2026-09-20); nothing gates the schedule. */
    required?: boolean;
    satisfied: boolean;
    paidInFull: boolean;
    /** Paid up BECAUSE of a write-off (2026-12-13): the page never says "Paid in full" then. */
    closedByWriteOff?: boolean;
    payUrl: string;
    /** The whole invoice when signed change orders have joined it (2026-09-20). */
    invoice?: {
      number: string;
      documents: { number: string; title: string; kind: "invoice" | "change_order"; billedTotal: number }[];
      billedTotal: number;
      /** MONEY paid only (services/writeOffDisplay.ts); a write-off is the neutral "Adjustment" line below. */
      totalPaid: number;
      /** A balance written off (2026-12-13): printed as one neutral "Adjustment" line so total - paid = balance still adds up. */
      writtenOff?: number;
      /** What is owed — includes the financing fee below when one is applied (2026-10-09). */
      balance: number;
      /**
       * The financing fee on the invoice — dollars and the plan number only. It is NOT printed as a
       * line on this page (Kyle, 2026-11-28, "Remove from customer view"; it was its own line,
       * 2026-10-08): the balance row reads "Amount financed through Synchrony" with the fee inside
       * it. `locked` = the Synchrony payment is recorded (the fee is paid); until then the financing is
       * IN PROGRESS and every card path on this page is closed (2026-10-09). `drifted` = the balance
       * no longer equals what the fee was verified on (feeBaseDrifted), so the "amount financed" label
       * is off and the row keeps its ordinary "Balance".
       */
      financingFee?: { planNumber: string; fee: number; locked?: boolean; depositDiscount?: number; drifted?: boolean } | null;
    } | null;
  } | null;
}

/** A fee is on the invoice and NOT yet paid through Synchrony — the pay links are closed (services/financingFee.ts financingInProgress). */
function financingInProgressOn(deposit: RenderOpts["deposit"]): boolean {
  const fee = deposit?.invoice?.financingFee;
  return Boolean(fee && !fee.locked);
}

/**
 * What the invoice now includes (Kyle, 2026-09-20): the frozen document above stays as signed;
 * this block, on a signed page, lists every signed document on the invoice and the updated
 * total, paid-to-date and balance. Empty when the invoice is one document.
 */
function invoiceSummaryBlock(deposit: RenderOpts["deposit"]): string {
  const inv = deposit?.invoice;
  if (!inv) return "";
  // NO "Financing fee" ROW (Kyle, 2026-11-28, "Remove from customer view"; supersedes 2026-10-08): the
  // balance row below still carries the fee and reads "Amount financed through Synchrony" while the
  // fee is applied and unpaid - it prints whenever a fee is on, even with nothing paid yet.
  return `<div style="margin-top:14px;padding:12px 14px;border:1px solid #cfd8cf;border-radius:8px;background:#fafcfa;">
    <p style="font-size:14px;margin:0 0 6px;"><strong>Invoice ${escapeHtml(inv.number)}${inv.documents.length > 1 ? " now includes" : ""}</strong></p>
    <table style="width:100%;font-size:14px;border-collapse:collapse;">
      ${inv.documents.map((d) =>
        `<tr><td style="padding:3px 0;color:#444;">${d.kind === "change_order" ? "Change order" : "Invoice"} ${escapeHtml(d.number)} — ${escapeHtml(d.title)}</td>
         <td style="text-align:right;padding:3px 0;">$${d.billedTotal.toFixed(2)}</td></tr>`).join("")}
      <tr style="border-top:1px solid #1a5c2e;"><td style="padding:4px 0;font-weight:600;">Invoice total</td><td style="text-align:right;padding:4px 0;font-weight:600;">$${inv.billedTotal.toFixed(2)}</td></tr>
      ${inv.financingFee && (inv.financingFee.depositDiscount ?? 0) > 0 ? `<tr><td style="padding:3px 0;color:#1a5c2e;">Deposit discount (3%)</td><td style="text-align:right;padding:3px 0;color:#1a5c2e;">&minus;$${(inv.financingFee.depositDiscount ?? 0).toFixed(2)}</td></tr>` : ""}
      ${inv.totalPaid > 0 ? `<tr><td style="padding:3px 0;color:#444;">Paid to date</td><td style="text-align:right;padding:3px 0;">$${inv.totalPaid.toFixed(2)}</td></tr>` : ""}
      ${adjustmentRowHtml(inv.writtenOff, "3px 0", "#444")}
      ${inv.totalPaid > 0 || inv.financingFee || (inv.writtenOff ?? 0) > 0 ? `<tr><td style="padding:3px 0;font-weight:600;">${escapeHtml(financedBalanceLabel(inv.financingFee) ?? "Balance")}</td><td style="text-align:right;padding:3px 0;font-weight:600;">$${inv.balance.toFixed(2)}</td></tr>` : ""}
    </table>
  </div>`;
}

export function renderEstimatePage(
  est: IssuedEstimateWithLines,
  opts: RenderOpts = {}
): string {
  const issued = longDate(est.createdAt);
  const preparedFor = [
    `<strong>${escapeHtml(est.customerName)}</strong>`,
    est.customerPhone ? escapeHtml(est.customerPhone) : null,
    est.customerEmail ? escapeHtml(est.customerEmail) : null,
    est.serviceAddress ? escapeHtml(est.serviceAddress) : null,
  ]
    .filter(Boolean)
    .join("<br>");

  /*
    NO PER-LINE PRICES. Kyle, 2026-08-18:

      "the estimates are still giving line items pricing which it should not. The customers
       should get a line item quote with only the total price."

    The customer sees WHAT is included and HOW MANY — the scope, itemised — and one price for the
    job. A per-line price invites a line-by-line negotiation of a lump-sum quote, and it exposes
    the shape of the build-up on a flat-rate estimate.

    The line totals still exist on the row and still sum to the total; they are simply not
    rendered here. Nothing about the arithmetic changed.
  */
  /*
    ── THE OPTIONS, AS SOMETHING THE CUSTOMER CAN ACTUALLY CHOOSE BETWEEN ───────────────────────

    Kyle, 2026-08-20: "the options are not persisting into the pdf or allowing to pick and choose
    between them. Only adding them all together."

    This used to be one flat `est.lines` table under one ESTIMATE TOTAL. Every line already knew
    its option letter, so the grouping was always possible — it simply was not done, and the
    customer was handed a single take-it-or-leave-it number for three separate pieces of work.

    Now each option is its own card with its own price and its own tick box, and the total is the
    sum of what is ticked.

    ── WHY EVERYTHING STARTS TICKED ─────────────────────────────────────────────────────────────

    The estimate quotes the full scope, so the first thing the customer sees is the full price —
    the same number Kyle sent them and the same number he sees on his copy. Starting with nothing
    ticked would show $0.00 on open, which reads as an error.

    Unticking is the choice. What they leave ticked at the moment they sign is what gets recorded,
    so declining Option B is a positive act by the customer rather than an assumption by us.

    ── AND WHY A SINGLE-OPTION ESTIMATE HAS NO TICK BOXES ───────────────────────────────────────

    Offering a choice of one is not a choice; it is a way to accidentally sign for nothing.
  */
  const estOptions = est.options ?? [];

  /*
    ── THE THIRD GATE, ON THE PAGE THAT SELLS IT (Kyle, 2026-08-22) ────────────────────────────

    "If the customer chooses one, two, or three options the savings add up and help push the sale
     of more work simply by lowing the cost of material."

    Every combination the customer could tick is priced HERE, server-side, from the frozen lines —
    and the page is handed only the finished totals and the saving for each combination. The
    material costs that produce those numbers never leave the server: this is a customer-facing
    page, and cost is company data.

    Unsigned, the live figure comes from this table as they tick. Signed, the stored comboCapJson
    is the only authority — the bands live in code, and a signed price must not move with them.
  */
  const comboTable: Record<string, { total: number; saving: number; discount: number }> = {};
  const programme = programmeFor(est.discountType, est.discountPercent);
  if (estOptions.length > 0) {
    /*
      Priced with the schedule frozen at issue (jobBandsJson), not whatever Rate Config holds now.
      Kyle tunes these bands in his workbook; without this, retuning them would change the combo
      prices on a page a customer may already have open, after he had quoted them. The figures are
      built by pricingFiguresFromIssued - the SAME function the quote payloads use when the phone
      or the Present screen is showing this estimate as it stands.
    */
    const { figures, caps } = pricingFiguresFromIssued(est);
    /*
      ONE PRESENTATION MATH (2026-10-08, Phase 3 unit A). The arithmetic for "what does this tick
      come to" is the shared pure pricer (shared/quoteMoney.ts) — the SAME function that builds the
      CRM presentation's and the field screen's `money.selections` — run here over the frozen lines.
      The programme discount rides every combination: its percentage of what THIS selection pays,
      then the cap. The table keeps the engine's own key set (`caps`), so the page offers exactly
      the combinations it always has.
    */
    for (const [key, cap] of Object.entries(caps)) {
      const price = priceSelection(figures, key.split("+"));
      comboTable[key] = {
        total: price?.total ?? 0,
        saving: cap.reduction,
        discount: price?.discount ?? 0,
      };
    }
  }
  const signedCombo: { reduction: number } | null = est.comboCapJson
    ? (JSON.parse(est.comboCapJson) as { reduction: number })
    : null;
  // Signed, the STORED amount is the only truth — the rate and cap live in code, and a signed
  // price does not move with them.
  const signedDiscount: { amount: number } | null = est.discountJson
    ? (JSON.parse(est.discountJson) as { amount: number })
    : null;
  const liveAllKey = comboKey(estOptions.map((o) => o.option));
  const chosen = new Set((est.selectedOptions ?? []) as string[]);
  const signedOff = Boolean(est.signedAt);

  // Once signed, the document shows what was BOUGHT, not what was offered. An option the customer
  // declined has no business appearing on their agreement.
  const shownOptions = signedOff && chosen.size > 0 ? estOptions.filter((o) => chosen.has(o.option)) : estOptions;
  const selectable = !signedOff && estOptions.length > 1;
  // One-or-the-other (Kyle, 2026-08-25): radio buttons, exactly one choice,
  // Option A pre-selected so the page opens showing a real price.
  const exclusive = Boolean(est.exclusiveOptions) && selectable;
  /*
    THE FIRST PAINT SHOWS ONE OPTION (Kyle, 2026-11-18, "Price range": an estimate the customer
    picks one of never shows the sum of its options). Until now every unsigned page painted
    `liveAllKey` - every option together - and the script repainted Option A a moment later; the
    CRM's in-person iframe runs no script, so the customer there kept the sum beside the signature
    pad. The painted selection is the checked radio: the option chosen on Present (opts) when it
    is one this estimate holds, else Option A (Kyle, 2026-08-25). An ordinary additive estimate
    still opens with everything ticked.
  */
  const firstOption = shownOptions[0]?.option ?? null;
  const pickedOption = exclusive
    ? estOptions.find((o) => (opts.selectedOptions ?? []).includes(o.option))?.option ?? firstOption
    : firstOption;
  const paintKey = exclusive && pickedOption ? pickedOption : liveAllKey;
  const discountShown = signedOff ? signedDiscount?.amount ?? 0 : comboTable[paintKey]?.discount ?? 0;

  /*
    ── HOME-WARRANTY COVERAGE (Kyle, 2026-09-09) ───────────────────────────────────────────────

    "The warranty company is covering $370 of this bill. I need to get a signature from the home
     owner first to clarify they owe the remainder and be able to show on the invoice sent to her
     that the warranty is covering what ever their chosen amount is with the claim number."

    The homeowner is the customer of record and signs; the warranty company is a second payer.
    The credit is GENERATED from the claim record on the row — never typed as a discount — and
    comes off LAST: after the combination cap and the programme discount, capped at what the
    selection bills so the warranty company is never credited more than the job. What is left is
    the homeowner share, which the "YOUR TOTAL" line and the ⅓ deposit ask both read.

    Unsigned, the page recomputes it live as the customer ticks (the script below caps it against
    each selection's pre-coverage total). Signed, the frozen selection is the only authority.
  */
  const warranty = parseWarrantyJson(est.warrantyJson);
  const preCoverageTotal =
    signedOff && chosen.size > 0
      ? round2(
          shownOptions.reduce((n, o) => n + o.subtotal, 0) + est.tripCharge -
            (signedCombo?.reduction ?? 0) - (signedDiscount?.amount ?? 0),
        )
      : estOptions.length > 0
        ? comboTable[paintKey]?.total ?? est.total
        : round2(est.total - (discountShown ?? 0));
  const warrantyApplied = warranty
    ? round2(Math.max(0, Math.min(warranty.coveredAmount, preCoverageTotal)))
    : 0;
  const grandTotal = round2(Math.max(0, preCoverageTotal - warrantyApplied));

  /*
    ── SYNCHRONY FINANCING FIGURES (2026-10-08, one estimating system, Phase 5) ───────────────
    For every combination the customer could tick: the deposit, the amount
    financed and the monthly payment of each plan, worked out HERE by the one shared calculator
    (shared/financing.ts) from the plans FROZEN onto this estimate at issue - never from today's
    Settings, so a rate change cannot restate a quote already sent. The page is handed FINISHED
    dollar figures and each plan's own Synchrony disclosure text; Synchrony's discount rate (Red
    Cedar's cost) is not in this module's output and so cannot be in the page source. The monthly
    figure is on what the customer would actually finance: the ticked combination after trip,
    combination saving and programme discount, less any home-warranty coverage. An estimate with no
    frozen plans (issued before they existed, or none on offer) shows no financing.
  */
  const financing: QuoteFinancing | null = (() => {
    const plans = plansFromSnapshot(est.financingPlansJson);
    if (!plans || Object.keys(comboTable).length === 0) return null;
    const totals: Record<string, number> = {};
    for (const [key, row] of Object.entries(comboTable)) totals[key] = row.total;
    return buildQuoteFinancing(plans, totals, warranty ? warranty.coveredAmount : 0);
  })();
  // Embedded in a <script>: a "<" in Settings-typed disclosure text must never close the tag.
  // The per-offer `fee` is dropped from the page source too (Kyle, 2026-11-28, "Remove from customer view"):
  // no cell prints it any more, and the amount financed already carries it.
  const financingJson = JSON.stringify(financing, (key, value) => (key === "fee" ? undefined : value)).replace(/</g, "\\u003c");

  /*
    ── "or from $X/mo with financing" AND THE PLAN CARDS (Phase 5 unit B, 2026-10-08) ────────────
    Shown on an estimate the customer can still act on: not signed, not closed (lost). The card
    shells - plan title, term, the labelled rows and the plan's Synchrony disclosure, VERBATIM and
    in full - are written here once, in Settings' order; the NUMBERS in them are filled from the
    precomputed per-selection figures above, here for the first look (so a page with scripts off
    still shows them) and by the script below as boxes are ticked. The script only swaps text: no
    browser arithmetic, and no rate - the figures it is handed have none. The whole block is a
    <details>, so it opens without any script at all. Nothing here records a plan choice (the plan
    is picked when the balance is paid), and it does not print: the printed page is the estimate,
    and credit terms live only on screens (constants.md, "Credit terms in customer copy").
    Explanations stay in TypeScript, not in HTML comments - a comment ships to the customer.
  */
  // NOT on the in-person page (review finding, 2026-10-08): the CRM signing screen loads this render
  // in a sandboxed iframe where the script cannot run, so the block would be painted once for EVERY
  // option together and never follow the ticks - a customer signing for Option A alone would see
  // monthly figures worked on A+B+C beside the signature pad. The office showed the right plan
  // cards on "Present to the customer" (which follows the ticks) a click earlier.
  const financingShown =
    !signedOff && est.status !== "lost" && estOptions.length > 0 && financing !== null && opts.channel !== "in_person";
  // The saving row follows the painted selection. A pick-one page paints exactly one option, so the
  // multi-option saving row never shows there (Kyle, 2026-11-18, "Price range": a pick-one estimate
  // never shows a sum) - hard-hidden rather than left to that option's own reduction being nil.
  const comboSavingShown = signedOff ? signedCombo?.reduction ?? 0 : exclusive ? 0 : comboTable[paintKey]?.saving ?? 0;
  const financingFirst = financingShown ? financingOffersFor(financing, paintKey.split("+")) : null;
  const financingBlock = financingShown && financing
    ? `<details class="fin" id="finBlock"${financingFirst ? "" : ' style="display:none;"'}>
         <summary id="finFrom">${financingFirst ? escapeHtml(fromLine(financingFirst.from)) : ""}</summary>
         <p class="finnote">${escapeHtml(FINANCING_SHEET_NOTE)}</p>
         ${financing.plans
           .map((p) => {
             const fig = financingFirst?.offers.find((o) => o.planNumber === p.planNumber);
             const rows = breakdownRows(fig ?? { deposit: 0, financed: 0 });
             return `<div class="fincard" data-plan="${escapeHtml(p.planNumber)}">
           <h3>${escapeHtml(planTitle(p))}</h3>
           <p class="finterm">${escapeHtml(termLine(p))}</p>
           <div class="finmonthly"><span>${escapeHtml(monthlyLabel(p.type))}</span><strong data-fin="monthly">${fig ? escapeHtml(wholeDollars(fig.monthly)) + "/mo" : ""}</strong></div>
           ${rows
             .map((r) => `<div class="finrow"><span>${escapeHtml(r.label)}</span><span data-fin="${r.key}">${fig ? escapeHtml(r.value) : ""}</span></div>`)
             .join("")}
           <details class="findisc">
             <summary>Synchrony&#39;s terms for Plan ${escapeHtml(p.planNumber)}</summary>
             <p>${escapeHtml(p.disclosure.explanation)}</p>
             <p><strong>${escapeHtml(p.disclosure.important)}</strong></p>
             <p>${escapeHtml(p.disclosure.terms)}</p>
           </details>
         </div>`;
           })
           .join("")}
       </details>`
    : "";
  // The headline's wording lives in shared/financingDisplay.ts fromLine; the script splits it around
  // the figure so the page and the other screens can never word it differently.
  const [fromPre, fromPost] = fromLine({ fromMonthly: 0 }).split("$0");
  const financingScript = financingShown && selectable
    ? `<script>
         (function () {
           var financing = ${financingJson};
           var block = document.getElementById("finBlock");
           var from = document.getElementById("finFrom");
           if (!financing || !block || !from) return;
           var boxes = [].slice.call(document.querySelectorAll(".optpick"));
           function put(card, key, text) {
             var el = card.querySelector('[data-fin="' + key + '"]');
             if (el) el.textContent = text;
           }
           function paint() {
             var picked = boxes.filter(function (b) { return b.checked; })
               .map(function (b) { return b.dataset.option; }).sort().join("+");
             var sel = picked ? financing.bySelection[picked] : null;
             if (!sel) { block.style.display = "none"; return; }
             block.style.display = "";
             from.textContent = ${JSON.stringify(fromPre)} + "$" + sel.fromMonthly + ${JSON.stringify(fromPost)};
             sel.offers.forEach(function (o) {
               var card = block.querySelector('[data-plan="' + o.planNumber + '"]');
               if (!card) return;
               put(card, "monthly", "$" + o.monthly + "/mo");
               put(card, "deposit", "$" + o.deposit.toFixed(2));
               put(card, "financed", "$" + o.financed.toFixed(2));
             });
           }
           boxes.forEach(function (b) { b.addEventListener("change", paint); });
           paint();
         })();
       </script>`
    : "";

  /*
    ── "FINANCE THIS PROJECT": THE CUSTOMER'S CHOICE (Kyle, 2026-11-28, tiered flow, Tier 2) ────────

    "If they want to finance they click 'finance this project' which then gives them the deposit or no
     deposit options. That way it stays separate from the normal non-financing work flow and does not
     imply a 3% savings with a deposit we require for non financing jobs."

    The estimate email's and the financing-link email's button land HERE (the link ends #finance) -
    never straight on Synchrony. Two options, each with its finished figures per plan from the ONE
    calculator (shared/financing.ts buildQuoteFinancingChoices): Option A "Pay 1/3 Deposit — Save 3%"
    (the deposit, the 3% off, what is financed, the monthly payment) and Option B "No Deposit — Finance
    Full Balance" (what is financed, the monthly payment, the full price). The page is handed FINISHED
    dollars only: no rate, no fee, no split - Red Cedar's 50% share of the financing cost (decision 7) is
    internal and is inside "amount financed", never named. The 3% is framed as what the deposit earns.
    They pick an option + plan and press "Continue to Synchrony to apply": POST /e/:token/finance saves
    the choice, then the Synchrony application opens. They can come back and change it until the office
    verifies it; after that the panel says so. The plans' Synchrony disclosures print VERBATIM beneath.

    NOT on a change order (financing is on the root), a closed estimate, the in-person page (no script,
    and the office is standing there), or an invoice already paid in full. Unsigned, the figures follow
    the ticked options like the plan cards; signed, they are worked on the frozen invoice total.
  */
  const choiceKey = signedOff ? "signed" : paintKey;
  const financingChoices: QuoteFinancingChoices | null = (() => {
    const plans = plansFromSnapshot(est.financingPlansJson)?.filter((p) => p.active) ?? [];
    if (est.changeOrderForId || estOptions.length === 0 || plans.length === 0) return null;
    const totals: Record<string, number> = {};
    if (signedOff) totals.signed = preCoverageTotal;
    else for (const [key, row] of Object.entries(comboTable)) totals[key] = row.total;
    return buildQuoteFinancingChoices(plans, totals, warranty ? warranty.coveredAmount : 0);
  })();
  const choiceVerified = Boolean(opts.deposit?.invoice?.financingFee);
  const choiceShown =
    financingChoices !== null && est.status !== "lost" && opts.channel !== "in_person" && !opts.deposit?.paidInFull;
  const choiceJson = JSON.stringify(financingChoices).replace(/</g, "\\u003c");
  const savedChoice: FinancingChoiceOption | null =
    est.financingChoiceOption === "with_deposit" || est.financingChoiceOption === "no_deposit" ? est.financingChoiceOption : null;
  const savedChoicePlan = est.financingChoicePlan ?? null;
  const choicePanel = (() => {
    if (!choiceShown || !financingChoices) return "";
    const plans = (plansFromSnapshot(est.financingPlansJson) ?? []).filter((p) => p.active);
    const first = financingChoices.bySelection[choiceKey];
    if (choiceVerified) {
      const fee = opts.deposit?.invoice?.financingFee;
      return `<div class="box fchoice" id="finance">
        <h2 style="margin-top:0;">Finance this project</h2>
        ${opts.financeError ? `<div class="err">${escapeHtml(opts.financeError)}</div>` : ""}
        <p style="font-size:14px;margin:0;">Your financing is confirmed with Red Cedar Electric${fee ? ` — Plan ${escapeHtml(fee.planNumber)}` : ""}. Call ${BUSINESS_PHONE} if anything needs to change.</p>
      </div>`;
    }
    const money2 = (n: number) => `$${n.toFixed(2)}`;
    const rowFor = (option: FinancingChoiceOption, plan: (typeof plans)[number]) => {
      const fig = first?.offers.find((o) => o.planNumber === plan.planNumber);
      const key = `${option}|${plan.planNumber}`;
      const checked = savedChoice === option && savedChoicePlan === plan.planNumber ? " checked" : "";
      const cell = (name: string, text: string) => `<b data-ch="${escapeHtml(key)}|${name}">${fig ? escapeHtml(text) : ""}</b>`;
      const figures = option === "with_deposit"
        ? `Deposit ${cell("deposit", fig ? money2(fig.withDeposit.deposit) : "")} &middot; 3% off ${cell("discount", fig ? money2(fig.withDeposit.discount) : "")} &middot; Amount financed ${cell("financed", fig ? money2(fig.withDeposit.financed) : "")} &middot; ${cell("monthly", fig ? `$${fig.withDeposit.monthly}/mo` : "")}`
        : `Amount financed ${cell("financed", fig ? money2(fig.noDeposit.financed) : "")} &middot; ${cell("monthly", fig ? `$${fig.noDeposit.monthly}/mo` : "")}`;
      return `<label class="frow"><input type="radio" name="choice" value="${escapeHtml(key)}" required${checked}>
        <strong>${escapeHtml(planTitle(plan))}</strong>
        <span class="ffig">${monthlyLabel(plan.type)}: ${figures}</span></label>`;
    };
    const optionCard = (option: FinancingChoiceOption) =>
      `<h3>${escapeHtml(FINANCING_CHOICE_LABEL[option])}</h3>${plans.map((p) => rowFor(option, p)).join("")}`;
    // COLLAPSED UNTIL ASKED FOR (Kyle, 2026-11-28: "If they want to finance they click 'finance this project'
    // which THEN gives them the deposit or no deposit options ... does not imply a 3% savings with a deposit we
    // require for non financing jobs"). A customer who is not financing sees only the "Finance this project"
    // line; the two options, and the 3%, are inside it. It is open only when the customer already has a saved
    // choice, a refusal must be shown, or they arrived on #finance (the email buttons; the script below).
    const openIt = Boolean(opts.financeError) || Boolean(savedChoice && savedChoicePlan);
    return `<details class="box fchoice" id="finance"${openIt ? " open" : ""}${first ? "" : ' style="display:none;"'}>
      <summary>Finance this project</summary>
      ${opts.financeError ? `<div class="err">${escapeHtml(opts.financeError)}</div>` : ""}
      <form method="POST" action="/e/${escapeHtml(est.token)}/finance" id="financeForm">
        ${savedChoice && savedChoicePlan
          ? `<p class="fsaved">Your choice so far: <strong>${escapeHtml(FINANCING_CHOICE_LABEL[savedChoice])}</strong> — Plan ${escapeHtml(savedChoicePlan)}. You can change it below until we confirm it.</p>`
          : ""}
        <p class="fnote">Pick how you would like to finance and a plan, then continue to Synchrony to apply. These are estimated monthly payments; nothing is approved until Synchrony approves it.</p>
        ${optionCard("with_deposit")}
        ${optionCard("no_deposit")}
        <details class="findisc" style="margin-top:12px;">
          <summary style="cursor:pointer;font-weight:600;font-size:13px;">Synchrony&#39;s terms for each plan</summary>
          ${plans.map((p) => `<p><strong>${escapeHtml(planTitle(p))}</strong></p><p>${escapeHtml(p.disclosure.explanation)}</p><p><strong>${escapeHtml(p.disclosure.important)}</strong></p><p>${escapeHtml(p.disclosure.terms)}</p>`).join("")}
        </details>
        <button type="submit">Continue to Synchrony to apply</button>
      </form>
    </details>`;
  })();
  // The email buttons link to #finance: open the collapsed panel when the customer arrives on it (a browser does
  // not open a <details> from a fragment). Runs on the signed page too, which has no picker script.
  const choiceHashScript = choiceShown && !choiceVerified
    ? `<script>
         (function () {
           var p = document.getElementById("finance");
           function openIt() { if (p && p.tagName === "DETAILS" && location.hash === "#finance") p.open = true; }
           openIt();
           window.addEventListener("hashchange", openIt);
         })();
       </script>`
    : "";
  // A refusal where the panel itself is not offered (a change order, say) is still shown - a customer who pressed a button is told why nothing happened.
  const financeErrorBanner = !choiceShown && opts.financeError ? `<div class="err" id="finance">${escapeHtml(opts.financeError)}</div>` : "";
  // Unsigned and ticking: only text is swapped (no browser arithmetic, no rate) - the same rule as the plan cards.
  const choiceScript = choiceShown && selectable && financingChoices
    ? `<script>
         (function () {
           var choices = ${choiceJson};
           var panel = document.getElementById("finance");
           if (!choices || !panel) return;
           var boxes = [].slice.call(document.querySelectorAll(".optpick"));
           function put(key, text) {
             var el = panel.querySelector('[data-ch="' + key + '"]');
             if (el) el.textContent = text;
           }
           function paint() {
             var picked = boxes.filter(function (b) { return b.checked; })
               .map(function (b) { return b.dataset.option; }).sort().join("+");
             var sel = picked ? choices.bySelection[picked] : null;
             if (!sel) { panel.style.display = "none"; return; }
             panel.style.display = "";
             sel.offers.forEach(function (o) {
               var a = "with_deposit|" + o.planNumber, b = "no_deposit|" + o.planNumber;
               put(a + "|deposit", "$" + o.withDeposit.deposit.toFixed(2));
               put(a + "|discount", "$" + o.withDeposit.discount.toFixed(2));
               put(a + "|financed", "$" + o.withDeposit.financed.toFixed(2));
               put(a + "|monthly", "$" + o.withDeposit.monthly + "/mo");
               put(b + "|financed", "$" + o.noDeposit.financed.toFixed(2));
               put(b + "|monthly", "$" + o.noDeposit.monthly + "/mo");
             });
           }
           boxes.forEach(function (b) { b.addEventListener("change", paint); });
           paint();
         })();
       </script>`
    : "";

  const optionName = (o: { option: string; label: string | null }) =>
    o.label ? `${escapeHtml(o.label)}` : `Option ${escapeHtml(o.option)}`;

  const optionCards = shownOptions
    .map((o) => {
      const lines = est.lines
        .filter((l) => l.option === o.option)
        // NO QUANTITY on what the customer reads (Kyle, 2026-10-27: "I also want to get rid of the
        // quantity showing on the estimates and invoices"). The line shows its name - the custom
        // one when the office worded it for the job (issue froze it into `description`).
        .map((l) => `<tr><td>${escapeHtml(l.description)}</td></tr>`)
        .join("");
      const box = selectable
        ? exclusive
          ? `<input type="radio" name="optchoice" class="optpick" data-option="${escapeHtml(o.option)}"
               data-subtotal="${o.subtotal}" ${o.option === pickedOption ? "checked" : ""}
               aria-label="Choose ${optionName(o)}">`
          : `<input type="checkbox" class="optpick" data-option="${escapeHtml(o.option)}"
               data-subtotal="${o.subtotal}" checked aria-label="Include ${optionName(o)}">`
        : "";
      const note = o.note
        ? `<p style="margin:2px 0 0;font-size:13px;color:#555;">${escapeHtml(o.note)}</p>`
        : "";
      return `<section class="opt" data-optcard="${escapeHtml(o.option)}">
        <header class="opthead">
          <label class="optlabel">${box}
            <span><strong>${optionName(o)}</strong>
              ${o.label ? `<span style="color:#777;font-size:12px;"> &middot; Option ${escapeHtml(o.option)}</span>` : ""}
            </span>
          </label>
          <span class="optprice">${money(o.subtotal)}</span>
        </header>
        ${note}
        <table>
          <thead><tr><th>Description</th></tr></thead>
          <tbody>${lines}</tbody>
        </table>
      </section>`;
    })
    .join("");

  // The fallback matters: an estimate issued before options existed has no option rows, and must
  // still render as the flat list it was issued as rather than as an empty page.
  const detail =
    estOptions.length > 0
      ? optionCards
      : `<table>
         <thead><tr><th>Description</th></tr></thead>
         <tbody>${est.lines
           .map((l) => `<tr><td>${escapeHtml(l.description)}</td></tr>`)
           .join("")}</tbody>
       </table>`;

  const scope = est.scopeText
    ? `<h2>Scope of Work</h2><p style="font-size:14px;">${escapeHtml(est.scopeText)}</p>`
    : "";

  const included = est.includedText
    ? `<div class="box"><strong>Included / Not Included.</strong> ${escapeHtml(est.includedText)}</div>`
    : "";

  /*
    ── P031: the generator sizing one-pager ─────────────────────────────────────
    Renders ONLY when a human attached the recommendation at issuance
    (generatorJson set) — propose-only end to end. Plain language, two tiers,
    explicit Covered / Not covered lists, and the preliminary disclaimer on the
    page. No prices and no internal package refs here: the price book resolves
    those on the company side, and this is a customer document.
  */
  const generatorSection = (() => {
    if (!est.generatorJson) return "";
    try {
      interface StoredModel { classLabel: string; generatorModel: string }
      const stored = JSON.parse(est.generatorJson) as {
        recommendation: {
          wholeHome: Array<{
            scheme: string; title: string; necBasis: string; requiredKW: number | null;
            model: StoredModel | null; liquidCooled: boolean; shedLoads?: string[]; notes: string[];
            airCooled?: { ceilingKW: number; fits: boolean; overByKW: number };
          }>;
          airCooledCeilingKW?: number;
          partial: {
            requiredKW: number; model: StoredModel | null; liquidCooled: boolean;
            covered: Array<{ label: string; va: number }>;
            notCovered: string[];
            excludedWithReason: string[];
          } | null;
          disclaimer: string;
        };
        fuel: "NG" | "LP";
      };
      const rec = stored.recommendation;
      // ELECTRICAL SCOPE ONLY (Kyle, 2026-08-29): no fuel, no brands, no model
      // numbers on customer documents — the required output is the electrical
      // fact the customer shops with. Product detail stays internal.
      const requirementText = (s: { requiredKW: number | null }) =>
        s.requiredKW !== null
          ? `${s.requiredKW} kW continuous output`
          : "sized by the loads you select — no code minimum";
      // The air-cooled ceiling (Kyle, 2026-08-31): an option above it is stated as such and the
      // reader is pointed at load management — never at a bigger class of equipment.
      const ceiling = typeof rec.airCooledCeilingKW === "number" ? rec.airCooledCeilingKW : null;
      const wholeRows = rec.wholeHome
        .map((s) => `<tr>
            <td><strong>${escapeHtml(s.title)}</strong>
              ${s.shedLoads && s.shedLoads.length > 0
                ? `<br><span style="font-size:12px;color:#555;">Managed loads (run as generator capacity allows): ${escapeHtml(s.shedLoads.join("; "))}</span>`
                : ""}
              ${s.liquidCooled && s.requiredKW !== null
                ? `<br><span style="font-size:12px;color:#8a1c1c;">Exceeds air-cooled standby equipment${ceiling !== null ? ` (${ceiling} kW at this site)` : ""}${s.airCooled ? ` by ${s.airCooled.overByKW} kW` : ""} — ${s.scheme === "ats_load_management" ? "additional load management required" : "see the load-management option"}</span>`
                : ""}
            </td>
            <td class="r">${escapeHtml(requirementText(s))}</td>
          </tr>`)
        .join("");
      const partialBlock = rec.partial
        ? `<h3 style="margin:14px 0 4px;font-size:15px;">Essential-loads option</h3>
           <p style="font-size:13px;margin:0 0 6px;">Requires ${rec.partial.requiredKW} kW of continuous generator output.</p>
           <p style="font-size:13px;margin:0;"><strong>Covered:</strong> ${rec.partial.covered.map((c) => escapeHtml(c.label)).join("; ")}.</p>
           <p style="font-size:13px;margin:4px 0 0;"><strong>Not covered:</strong> ${rec.partial.notCovered.map(escapeHtml).join("; ")}.</p>
           ${rec.partial.excludedWithReason.length > 0
             ? `<p style="font-size:12px;color:#555;margin:4px 0 0;">${rec.partial.excludedWithReason.map(escapeHtml).join(" ")}</p>`
             : ""}`
        : "";
      return `<div class="box" style="page-break-inside:avoid;">
          <h2 style="margin-top:0;">Backup generator options for this home</h2>
          <p style="font-size:13px;margin:0 0 8px;">
            Electrical requirements from the load calculation we performed at your home. Generator
            selection and fuel supply are yours to choose with these numbers.
          </p>
          <table>
            <thead><tr><th>Connection option</th><th class="r">Required generator output</th></tr></thead>
            <tbody>${wholeRows}</tbody>
          </table>
          ${partialBlock}
        </div>`;
    } catch {
      // A malformed snapshot must not take down the estimate page — the
      // document renders without the section rather than not at all.
      return "";
    }
  })();

  // The trip line is SHOWN even at zero. Kyle's PDFs present a waived trip as an explicit $0.00
  // rather than omitting it, so the customer can see the concession was made.
  const tripLabel = est.tripWaived ? "Trip and job setup &mdash; waived" : "Trip and job setup";

  // In-person: the document ends at the totals; the React shell renders the signature panel.
  const inPerson = opts.channel === "in_person";

  // A LOST estimate (PUNCHLIST A12): the customer's own signature door already refuses this at
  // submit (applySignature, issuedEstimateService.ts) with "This estimate has been closed" — but
  // until now the page rendered the live sign form right up to that point, so a customer who
  // filled it in only learned it was closed after drawing a signature. VOID has no equivalent gap:
  // `getEstimateByToken` refuses a void row before it ever reaches this function (renderUnavailable
  // instead), so there is nothing to branch on here for void.
  const closedBlock = `<div class="sign">
         <h2 style="margin-top:0;">This estimate has been closed</h2>
         <p style="font-size:15px;">Call Red Cedar Electric at ${BUSINESS_PHONE} if you would like to
         move forward — we can reopen it for you.</p>
       </div>`;

  // An OFFICE acceptance (2026-09-24) has no drawn mark by design: the office recorded what the
  // customer told it. The page says so in those words — never "signed", never a blank where a
  // signature would be (shared/acceptance.ts; CLAUDE.md, two apps, two people, two places).
  const office = isOfficeAcceptance(est.signedChannel);

  const signBlock = inPerson && !est.signedAt
    ? ""
    : est.signedAt
    ? `<div class="signed">
         <h2 style="margin-top:0;">${office ? "Accepted" : "Accepted &amp; signed"}</h2>
         <p style="font-size:15px;margin:0;">${office ? `Accepted ${escapeHtml(acceptedViaPhrase(est.acceptedVia))} by` : "Signed by"} <strong>${escapeHtml(est.signerName ?? "")}</strong>
         on ${longDate(est.signedAt)}${office ? ", as recorded by our office. No signature was collected" : ""}.</p>
         ${
           // The mark itself. Rendered from the stored data URL, which was validated as a PNG
           // before it was ever written — see services/signatureImage.ts.
           est.signatureImage && !office
             ? `<img src="${escapeHtml(est.signatureImage)}" alt="Signature"
                     style="display:block;margin:10px 0 0;max-width:280px;height:auto;border-bottom:1px solid #999;padding-bottom:4px;">`
             : ""
         }
         ${invoiceSummaryBlock(opts.deposit)}
         ${
           opts.deposit && opts.deposit.required !== false && !opts.deposit.satisfied && financingInProgressOn(opts.deposit)
             // FINANCING IN PROGRESS with the deposit not in (it was voided after the fee went on —
             // review finding, 2026-10-09): the deposit pay link is CLOSED (chargeableAmount refuses
             // with FINANCING_IN_PROGRESS), so the page must not show a working-looking "Pay your
             // deposit" button. Closed WITH the reason, never a dead end.
             ? `<div style="margin-top:16px;padding:14px;border:2px solid #b7791f;border-radius:8px;background:#fdf8ee;">
                  <p style="font-size:15px;margin:0 0 8px;"><strong>Your deposit:</strong>
                  $${opts.deposit.due.toFixed(2)} (one third of the total) is still due.</p>
                  <p style="font-size:14px;margin:0;">Your balance is being arranged through Synchrony financing, so online payment of the
                  deposit is paused for the moment. Please call ${BUSINESS_PHONE} and we will arrange it with you.</p>
                  <p style="font-size:13px;color:#555;margin:8px 0 0;">${BALANCE_DUE_TERMS}</p>
                </div>`
             : opts.deposit && opts.deposit.required !== false && !opts.deposit.satisfied && !est.changeOrderForId && savedChoice === "no_deposit"
             // CHOSE NO DEPOSIT (Kyle, 2026-11-28, Tier 3): no deposit request - and what happens next.
             ? `<div style="margin-top:16px;padding:14px;border:2px solid #1a5c2e;border-radius:8px;background:#f4f8f4;">
                  <p style="font-size:15px;margin:0;"><strong>Your financing:</strong> ${escapeHtml(FINANCING_CHOSEN_NO_DEPOSIT)}</p>
                </div>
                <p style="font-size:13px;color:#555;margin:10px 0 0;">Questions? Call ${BUSINESS_PHONE}.</p>`
             : opts.deposit && opts.deposit.required !== false && !opts.deposit.satisfied
             ? `<div style="margin-top:16px;padding:14px;border:2px solid #1a5c2e;border-radius:8px;background:#f4f8f4;">
                  <p style="font-size:15px;margin:0 0 8px;"><strong>Next step — your deposit:</strong>
                  $${opts.deposit.due.toFixed(2)} (one third of the total) reserves your spot on the
                  schedule. We can't book the work until it's in.</p>
                  ${!est.changeOrderForId && savedChoice === "with_deposit"
                    // CHOSE THE DEPOSIT (Kyle, 2026-11-28, Tier 3).
                    ? `<p style="font-size:14px;margin:0 0 10px;">${escapeHtml(FINANCING_CHOSEN_WITH_DEPOSIT)}</p>`
                    : ""}
                  <a href="${escapeHtml(opts.deposit.payUrl)}"
                     style="display:inline-block;background:#1a5c2e;color:#fff;text-decoration:none;
                            padding:12px 24px;border-radius:6px;font-size:16px;font-weight:600;">
                    Pay your deposit — $${opts.deposit.due.toFixed(2)}
                  </a>
                  <p style="font-size:12px;color:#555;margin:8px 0 0;">Card or bank transfer online, or cash, check, or Zelle — same amount either way. Deposits are non-refundable up to $300 if the job is cancelled.</p>
                </div>
                <p style="font-size:13px;color:#555;margin:10px 0 0;">Questions? Call ${BUSINESS_PHONE}.</p>`
             : opts.deposit?.closedByWriteOff
             // Closed by a write-off (2026-12-13): never "Paid in full" — the balance is simply $0.00.
             ? `<p style="font-size:14px;color:#1a5c2e;font-weight:600;margin:10px 0 0;">✓ Thank you — there is no balance due on this invoice.</p>
                <p style="font-size:13px;color:#555;margin:6px 0 0;">Questions? Call ${BUSINESS_PHONE}.</p>`
             : opts.deposit?.paidInFull
             ? `<p style="font-size:14px;color:#1a5c2e;font-weight:600;margin:10px 0 0;">✓ Paid in full — thank you.</p>
                <p style="font-size:13px;color:#555;margin:6px 0 0;">Questions? Call ${BUSINESS_PHONE}.</p>`
             : opts.deposit && opts.deposit.required === false
             ? `<p style="font-size:14px;color:#1a5c2e;font-weight:600;margin:10px 0 0;">✓ Thank you — no deposit is needed. We'll be in touch to schedule the work.</p>
                <p style="font-size:13px;color:#555;margin:6px 0 0;">${BALANCE_DUE_TERMS}
                Questions? Call ${BUSINESS_PHONE}.</p>`
             : opts.deposit
             ? `<p style="font-size:14px;color:#1a5c2e;font-weight:600;margin:10px 0 0;">✓ Deposit received — we'll be in touch to schedule the work.</p>
                <p style="font-size:13px;color:#555;margin:6px 0 0;">${financingInProgressOn(opts.deposit)
                  // Financing in progress (2026-10-09): the balance, fee included, is what the customer
                  // releases through Synchrony. The terms STILL print — "due upon receipt applies to
                  // everyone" (Kyle, 2026-10-08; plan Structure item 4), financed or not. The Synchrony
                  // sentence sits beside them, never in their place (review finding, 2026-10-09).
                  ? `The balance is being paid through your Synchrony financing. ${BALANCE_DUE_TERMS}`
                  : BALANCE_DUE_TERMS}
                Questions? Call ${BUSINESS_PHONE}.</p>`
             : `<p style="font-size:13px;color:#555;margin:10px 0 0;">Thank you. We will be in touch to
                schedule the work. Questions? Call ${BUSINESS_PHONE}.</p>`
         }
       </div>`
    : est.status === "lost"
    ? closedBlock
    : `<div class="sign">
         <h2 style="margin-top:0;">Accept this estimate</h2>
         ${opts.error ? `<div class="err">${escapeHtml(opts.error)}</div>` : ""}
         <form method="POST" action="/e/${escapeHtml(est.token)}/sign" id="signForm">
           <!-- What they ticked, at the moment they signed. Filled by the script below and
                re-validated on the server, which is what makes it true. -->
           <input type="hidden" name="selectedOptions" id="selectedOptions"
                  value="${exclusive ? escapeHtml(pickedOption ?? "") : estOptions.map((o) => escapeHtml(o.option)).join(",")}">
           <label for="signerName">Your full name</label>
           <input id="signerName" name="signerName" type="text" required autocomplete="name"
                  placeholder="Your full name">

           <!-- The DRAWN signature (Kyle, 2026-08-20). The typed name identifies the signer; the
                drawing is the mark they actually made. Vanilla because this page is served as
                plain HTML to a customer's browser with no bundle behind it. -->
           <div style="display:flex;align-items:baseline;justify-content:space-between;margin-top:14px;">
             <label for="sigPad" style="margin:0;">Sign here</label>
             <button type="button" id="sigClear"
                     style="background:none;border:0;color:#555;text-decoration:underline;font-size:13px;cursor:pointer;padding:0;">Clear</button>
           </div>
           <canvas id="sigPad" height="160"
                   style="touch-action:none;width:100%;height:160px;border:2px dashed #bbb;border-radius:8px;background:#fff;margin-top:4px;"></canvas>
           <p style="font-size:12px;color:#666;margin:4px 0 0;" id="sigHint">Draw your signature with a finger or stylus.</p>
           <input type="hidden" name="signatureImage" id="signatureImage">

           <p class="consent">${escapeHtml(CONSENT_TEXT)}</p>
           <button type="submit">Accept &amp; Sign</button>
         </form>
         <script>
           (function () {
             var canvas = document.getElementById("sigPad");
             var field = document.getElementById("signatureImage");
             var hint = document.getElementById("sigHint");
             var form = document.getElementById("signForm");
             if (!canvas || !field || !form) return;
             var ctx = canvas.getContext("2d");
             var drawing = false, marked = false;

             // Match the backing store to the device or the stroke renders blurry on any phone.
             function size() {
               var ratio = window.devicePixelRatio || 1;
               var rect = canvas.getBoundingClientRect();
               canvas.width = Math.round(rect.width * ratio);
               canvas.height = Math.round(rect.height * ratio);
               ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
               ctx.lineWidth = 2.2; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.strokeStyle = "#111";
             }
             size();

             function at(e) {
               var r = canvas.getBoundingClientRect();
               return { x: e.clientX - r.left, y: e.clientY - r.top };
             }
             canvas.addEventListener("pointerdown", function (e) {
               e.preventDefault();
               canvas.setPointerCapture(e.pointerId);
               var p = at(e); ctx.beginPath(); ctx.moveTo(p.x, p.y); drawing = true;
             });
             canvas.addEventListener("pointermove", function (e) {
               if (!drawing) return;
               e.preventDefault();
               var p = at(e); ctx.lineTo(p.x, p.y); ctx.stroke();
               if (!marked) { marked = true; hint.textContent = "Signed above. Tap Clear to start again."; }
             });
             function end(e) {
               if (!drawing) return;
               drawing = false;
               if (canvas.releasePointerCapture) { try { canvas.releasePointerCapture(e.pointerId); } catch (err) {} }
               field.value = canvas.toDataURL("image/png");
             }
             canvas.addEventListener("pointerup", end);
             canvas.addEventListener("pointercancel", end);
             canvas.addEventListener("pointerleave", end);

             document.getElementById("sigClear").addEventListener("click", function () {
               ctx.clearRect(0, 0, canvas.width, canvas.height);
               field.value = ""; marked = false;
               hint.textContent = "Draw your signature with a finger or stylus.";
             });

             // Refuse an unsigned submit here as well as on the server. The server is what makes
             // it true; this is what stops the customer losing the page to a refused POST.
             form.addEventListener("submit", function (e) {
               if (!field.value) {
                 e.preventDefault();
                 hint.textContent = "Please draw your signature before accepting.";
                 hint.style.color = "#a00";
               }
             });
           })();
         </script>
       </div>`;

  /*
    Live total. Progressive enhancement: with JS off, every option stays ticked and the estimate
    reads exactly as it did before options existed — the full scope at the full price. The customer
    can still sign, and the hidden field still carries every option, so nothing is lost, only the
    ability to decline one on screen.
  */
  const pickerScript = selectable
    ? `<script>
         (function () {
           var boxes = [].slice.call(document.querySelectorAll(".optpick"));
           var out   = document.getElementById("selectedOptions");
           var total = document.getElementById("grandTotal");
           var savingRow = document.getElementById("comboSaving");
           var savingAmt = document.getElementById("comboSavingAmt");
           // Finished prices per combination, priced on the server. No cost figures live in this
           // page — combining options can only ever lower the number, and the table is the proof.
           var combos = ${JSON.stringify(comboTable)};
           var trip  = ${est.tripCharge};
           // Home-warranty coverage (2026-09-09): the recorded amount, capped live at what the
           // current selection bills — the warranty company is never credited more than the job.
           var warrantyCovered = ${warranty ? warranty.coveredAmount : 0};
           var warrantyRow = document.getElementById("warrantyRow");
           var warrantyAmt = document.getElementById("warrantyAmt");
           // Formats EXACTLY as the server's money() does — no thousands separator. They have to
           // agree: the server paints the first total and this repaints it on the first tick, and
           // a customer watching "$1610.69" become "$1,610.69" has been shown a glitch.
           function money(n){ return "$" + n.toFixed(2); }
           function sync() {
             var sum = 0, picked = [];
             boxes.forEach(function (b) {
               var card = document.querySelector('[data-optcard="' + b.dataset.option + '"]');
               if (b.checked) { sum += parseFloat(b.dataset.subtotal); picked.push(b.dataset.option);
                                if (card) card.classList.remove("off"); }
               else if (card) card.classList.add("off");
             });
             out.value = picked.join(",");
             var combo = combos[picked.slice().sort().join("+")];
             // The trip charge applies once, to the visit — and not at all if nothing is taken.
             // The combination table already carries the trip and the multi-option discount; the
             // summed fallback covers only a combination the server somehow did not price.
             var pre = picked.length ? (combo ? combo.total : sum + trip) : 0;
             var cov = Math.max(0, Math.min(warrantyCovered, pre));
             total.textContent = money(Math.max(0, Math.round((pre - cov) * 100) / 100));
             if (warrantyRow) {
               warrantyRow.style.display = cov > 0 ? "" : "none";
               if (warrantyAmt) warrantyAmt.innerHTML = "&minus;" + money(cov);
             }
             var saving = combo ? combo.saving : 0;
             if (savingRow) {
               savingRow.style.display = saving > 0 ? "" : "none";
               if (savingAmt) savingAmt.innerHTML = "&minus;" + money(saving);
             }
             var disc = combo ? combo.discount : 0;
             var discRow = document.getElementById("progDiscount");
             var discAmt = document.getElementById("progDiscountAmt");
             if (discRow) {
               discRow.style.display = disc > 0 ? "" : "none";
               if (discAmt) discAmt.innerHTML = "&minus;" + money(disc);
             }
           }
           boxes.forEach(function (b) { b.addEventListener("change", sync); });
           sync();
         })();
       </script>`
    : "";

  // A SIGNED job is an invoice, and the customer's own page must say so (Kyle 2026-10-27: "When
  // sending an invoice the customer sees 'estimate' instead of invoice"; the same rule the PDF
  // follows, issuedEstimatePdf.ts `isInvoice = Boolean(signedAt)`, Kyle 2026-08-21 "The signed
  // estimates need to be labeled invoices"). A third party who pays for the job (a school, a
  // property manager) can only use a document headed "Invoice". Validity means nothing once
  // signed, so "Valid N days" becomes "Signed <date>". Unsigned pages are unchanged.
  const docWord = signedOff ? "Invoice" : "Estimate";
  return shell(
    `${docWord} ${est.number}`,
    `${letterhead(signedOff ? "INVOICE" : "ESTIMATE")}
     <div class="printbar"><button type="button" data-print>Print / Save as PDF</button></div>
     <div class="pad">
       <div class="meta">
         <div><strong>${docWord} No.</strong>${escapeHtml(est.number)}${est.revision > 1 ? ` rev ${est.revision}` : ""}</div>
         <div><strong>Date</strong>${issued}</div>
         ${est.signedAt
           ? `<div><strong>Signed</strong>${longDate(est.signedAt)}</div>`
           : `<div><strong>Valid</strong>${est.validDays} days</div>`}
       </div>

       <h2 style="margin-top:0;">${escapeHtml(est.title)}</h2>
       <p style="font-size:14px;margin:0 0 4px;color:#555;">Prepared for:</p>
       <p style="font-size:14px;margin:0;">${preparedFor}</p>

       ${scope}

       <h2>${docWord} detail</h2>
       ${selectable
         ? exclusive
           ? `<p class="pickhint"><strong>Choose ONE</strong> of the options below — they are alternatives, not add-ons. The total updates as you choose.</p>`
           : `<p class="pickhint">Tick the options you want. The total updates as you choose.</p>`
         : ""}
       ${detail}

       <div class="totals">
         ${est.tripCharge > 0 || est.tripWaived
           ? `<div><span>${tripLabel}</span><span>${money(est.tripCharge)}</span></div>`
           : ""}
         <div id="comboSaving" class="saving" ${comboSavingShown > 0 ? "" : 'style="display:none;"'
         }><span>Multi-option material discount</span><span id="comboSavingAmt">&minus;${money(comboSavingShown)}</span></div>
         <div id="progDiscount" class="saving" ${discountShown > 0 ? "" : 'style="display:none;"'}>
           <span>${programme ? escapeHtml(discountLabel(programme)) : "Discount"}</span>
           <span id="progDiscountAmt">&minus;${money(discountShown)}</span>
         </div>
         ${warranty
           ? `<div id="warrantyRow" class="saving" ${warrantyApplied > 0 ? "" : 'style="display:none;"'}>
                <span>${escapeHtml(warrantyRowLabel(warranty))}</span>
                <span id="warrantyAmt">&minus;${money(warrantyApplied)}</span>
              </div>`
           : ""}
         <div class="grand"><span>${warranty ? "YOUR TOTAL" : signedOff ? "INVOICE TOTAL" : "ESTIMATE TOTAL"}</span><span id="grandTotal">${money(grandTotal)}</span></div>
       </div>
       <p style="font-size:12px;color:#777;margin:8px 4px 0;">
         Furnished and installed, flat rate. The scope above is what the price covers.
       </p>

       ${financingBlock}

       ${choicePanel}${financeErrorBanner}

       ${included}

       ${generatorSection}

       ${warranty
         ? `<div class="box" style="border-color:#1a5c2e;page-break-inside:avoid;" id="warrantyNotice">
              <strong>Home warranty coverage.</strong> ${escapeHtml(warrantyNoticeText(warranty))}
            </div>`
         : ""}

       ${signBlock}
       ${pickerScript}
       ${financingScript}
       ${choiceScript}${choiceHashScript}
     </div>
     <div class="foot">
       ${signedOff ? "" : `This estimate is valid for ${est.validDays} days. `}Work performed to the 2017 National
       Electrical Code as adopted by the Tennessee State Fire Marshal Office.<br>
       Red Cedar Electric LLC &middot; Licensed &amp; Insured &middot; Serving Middle Tennessee
       &middot; ${BUSINESS_PHONE}
     </div>`
  );
}
