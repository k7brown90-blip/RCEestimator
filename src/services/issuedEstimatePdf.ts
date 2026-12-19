/**
 * The estimate as a PDF — one generator, two audiences. (Step 4)
 *
 * Kyle, 2026-08-19:
 *
 *   *"once the estimate is emailed or signed we each should get a PDF copy"*
 *   *"The PDF for the company can save as a copy on the customers account under that job."*
 *   *"the labor units and line item pricing will have to show for the company copy… The customer
 *    only needs the final price of each option or combination of options."*
 *
 * ── NOTHING IS WRITTEN TO DISK, AND THAT IS DELIBERATE ─────────────────────────────────────────
 *
 * `pdfGenerator.ts` writes its documents into `generated/documents/` and `Document.pdfUrl` holds
 * a filesystem path. On Railway that directory does not survive a deploy, so every one of those
 * PDFs is already unreachable the moment the service restarts — `GET /documents/:id/pdf` answers
 * "PDF file not found" for anything generated before the last release. That is a pre-existing
 * defect, flagged rather than inherited.
 *
 * These are generated ON DEMAND from the frozen `IssuedEstimate` instead. It is safe precisely
 * because the estimate is immutable: the same record renders the same document every time, so
 * there is nothing a stored copy would preserve that regeneration does not. No blob storage, no
 * ephemeral directory, and no way for a saved file to drift from the record it claims to be.
 *
 * ── ONE GENERATOR ──────────────────────────────────────────────────────────────────────────────
 *
 * The audience decides which columns are emitted. It is one function rather than two so the
 * customer's copy and Kyle's copy cannot disagree about what the work is or what it costs —
 * which is the failure `companyProfile.ts` was created to fix and which happened again anyway
 * with the phone number.
 */

import PDFDocument from "pdfkit";
import type { PriceBookOption } from "@prisma/client";
import { getCompanyProfile, type CompanyProfile } from "./companyProfile";
import { signatureBuffer } from "./signatureImage";
import { acceptedViaPhrase, isOfficeAcceptance } from "../../shared/acceptance";
import { ALL_OPTIONS } from "../../shared/estimateOptions";
import { quotedRangeText, type QuoteRange } from "../../shared/quoteMoney";
import { financedBalanceLabel } from "../../shared/financingDisplay";
import { discountFor, discountLabel, programmeFor } from "./discounts";
import type { WarrantyClaim } from "./stripePayments";
import { ADJUSTMENT_LABEL, adjustmentText } from "./writeOffDisplay";
import { warrantyCompanyLine, warrantyNoticeText, warrantyRowLabel } from "./warrantyNotice";
import {
  drawFinancingOptions,
  financingLinesFor,
  type PdfFinancing,
} from "./issuedEstimatePdfFinancing";

export type PdfAudience = "customer" | "company";

export interface PdfLine {
  option: PriceBookOption;
  /** What the customer reads: the line's custom name when it has one, else the price-book name. */
  description: string;
  /**
   * The price-book name of the item, frozen at issue (2026-10-27). The COMPANY copy shows it beside
   * a custom `description` and keys the materials list by it. Null/absent on estimates issued
   * before 2026-10-27, whose `description` already is the price-book name.
   */
  catalogDescription?: string | null;
  /** The price-book item the line was issued for (the materials list's key). */
  itemId?: string;
  quantity: number;
  lineTotal: number;
  laborHours: number | null;
  /** Column F — what the customer is charged for material. */
  materialSell: number | null;
  /** Column E — what it costs Red Cedar. Tracked for spending, never shown to a customer. */
  materialCost: number | null;
}

export interface PdfEstimate {
  number: string;
  revision: number;
  title: string | null;
  customerName: string | null;
  serviceAddress: string | null;
  scopeText: string | null;
  total: number;
  tripCharge: number;
  signedAt: Date | null;
  signedByName: string | null;
  /** The drawn mark, as a validated PNG data URL. Null for estimates signed before 2026-08-20. */
  signatureImage?: string | null;
  /**
   * "in_person" | "email" | "office" (2026-09-24). An OFFICE acceptance has no drawn mark by
   * design — the office recorded what the customer told it — so the document prints the
   * acceptance line where the signature would go, never blank space, and never the word
   * "signed" (shared/acceptance.ts).
   */
  signedChannel?: string | null;
  /** How the customer told the office, when signedChannel is "office". */
  acceptedVia?: string | null;
  createdAt: Date;
  lines: PdfLine[];
  /**
   * The options as they were named and priced at issue (Kyle, 2026-08-20: "Show the option names
   * on the pdf, that's necessary.").
   *
   * Optional, and the loop falls back to the bare letter when it is missing — an estimate issued
   * before options were nameable has no rows here and must still print.
   *
   * `subtotal` is the frozen figure rather than a re-sum of the lines. They agree, but the frozen
   * one is what the customer was shown and what they put their name to.
   */
  options?: Array<{
    option: PriceBookOption;
    label: string | null;
    note: string | null;
    subtotal: number;
  }>;
  /** What the customer actually bought. Empty or absent means the whole estimate. */
  selectedOptions?: PriceBookOption[];
  /**
   * Set (by `quotedRangeOfIssued`) only for an UNSIGNED one-or-the-other estimate (Kyle,
   * 2026-11-18, "Price range"). `total` adds every option, so the total row prints this range
   * instead, and nothing below is worked on that sum (see the totals block).
   */
  quotedRange?: QuoteRange | null;
  /**
   * The job-level material check's working, frozen at issue (2026-08-21). Company copy only —
   * the customer sees the resulting price, never the machinery that produced it.
   */
  materialCaps?: Record<
    string,
    { uncappedSell: number; cappedSell: number; ceiling: number; bandLabel: string; reduction: number; applied: boolean }
  > | null;
  /**
   * THE THIRD GATE's result for the options actually taken, frozen at signature (2026-08-22).
   * Kyle: "the final check against the total combined options... treat them as a single job."
   * Printed on BOTH copies — the customer's because it explains their price, the company's with
   * the working. Null before the gate existed or before anything is signed.
   */
  comboCap?: { reduction: number; ceiling: number; bandLabel: string; applied: boolean } | null;
  /** The programme in force ("military"|"senior"|"custom"), its custom percent, and — once signed — the frozen amount. */
  discountType?: string | null;
  discountPercent?: number | null;
  discount?: { amount: number; base: number } | null;
  /**
   * Home-warranty coverage (Kyle, 2026-09-09: "show on the invoice sent to her that the warranty
   * is covering what ever their chosen amount is with the claim number"). Prints the credit row
   * under the discount, the claim notice above the signature, and — company copy — the claim in
   * the header. Null when no claim is on the estimate.
   */
  warranty?: WarrantyClaim | null;
  /**
   * The Synchrony financing inputs for the CUSTOMER copy (Kyle, 2026-10-09: "They should at very
   * least get an overview of what the 4 plans monthly cost would be while looking at the pdf they
   * sign."). Load with `loadPdfFinancing`. Optional and ignored by the company copy; absent or
   * null prints no financing section. The figures are worked by the shared calculator, never here.
   */
  financing?: PdfFinancing | null;
  /**
   * The INVOICE this signed document is part of (Kyle, 2026-09-20): the root estimate plus the
   * signed change orders that joined it. Printed as an appendix beneath the signature — the
   * frozen document above it does not change; this says what the whole job now comes to. Null
   * when the invoice is just this one document.
   */
  invoice?: {
    number: string;
    documents: Array<{ number: string; title: string; kind: "invoice" | "change_order"; billedTotal: number; signedAt: Date | null }>;
    billedTotal: number;
    /** MONEY paid only (services/writeOffDisplay.ts); a write-off is the neutral "Adjustment" line (2026-12-13). */
    totalPaid: number;
    /** A balance written off (2026-12-13): one neutral "Adjustment" line so total - paid = balance still adds up. */
    writtenOff?: number;
    /** What is owed — includes the financing fee below when one is applied (2026-10-09). */
    balance: number;
    /**
     * The financing fee on the invoice — the plan number and the fee in dollars only, never a rate.
     * The CUSTOMER's copy prints no fee line and no fee amount (Kyle, 2026-11-28, "Remove from
     * customer view"): its balance row reads "Amount financed through Synchrony — Plan N" while the fee
     * is applied and unpaid (`locked` = the Synchrony payment is recorded) and the balance still
     * equals what the fee was worked on (`drifted` = it no longer does: the ordinary "Balance due"
     * label then). The COMPANY copy (office surface, "Our copy (PDF)") keeps the fee as its own
     * "Financing fee — Plan N" line (2026-10-08) over an ordinary "Balance due". When set the appendix
     * prints even for a one-document invoice (plan Detail B item J).
     */
    financingFee?: { planNumber: string; fee: number; depositDiscount?: number; locked?: boolean; drifted?: boolean } | null;
  } | null;
}

// Every letter an estimate could carry (A-H, shared/estimateOptions.ts). The loop below skips an
// option with no lines, so an A/B/C estimate prints exactly as before and nobody gets eight
// headings (2026-10-08).
const OPTIONS: PriceBookOption[] = [...ALL_OPTIONS];

/** Money arithmetic to the cent — the billed total is re-summed from the options taken. */
function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function money(v: number | null | undefined): string {
  // Null-safe: a line issued before a column existed has no value for it, and a document that
  // throws mid-render is worse than one that prints an em dash.
  if (v === null || v === undefined) return "—";
  return `$${v.toFixed(2)}`;
}

/** Sum a group without inventing a value for a missing one. */
function sum(values: Array<number | null>): number {
  return values.reduce<number>((n, v) => n + (v ?? 0), 0);
}

/**
 * Render the estimate. Returns the finished PDF bytes.
 *
 * Buffered rather than streamed to the response so a failure half-way through produces an error
 * the caller can answer, instead of a truncated file the reader has no way to recognise as
 * broken.
 */
export async function renderEstimatePdf(
  estimate: PdfEstimate,
  audience: PdfAudience,
  profileOverride?: CompanyProfile,
): Promise<Buffer> {
  const profile = profileOverride ?? (await getCompanyProfile());
  /*
    COMPRESSION OFF, ON PURPOSE.

    These two documents are defined as much by what they must NOT contain as by what they do: the
    customer's copy must carry no labour hours and no line prices. With Flate compression the
    drawn text is not readable in the file, so neither a test nor a person can verify that claim
    without a PDF parser — the assertion becomes "the code that writes it looks right", which is
    exactly the kind of proof that fails quietly.

    Uncompressed, the drawn text survives in the file as hex strings — `<524345>` for "RCE" — so
    the finished document can be read back and checked against what it was supposed to contain.
    (Not plain text: pdfkit hex-encodes it either way. Compression is what would put it out of
    reach entirely.) The cost is a larger file on a one-page estimate, which is nothing next to
    being able to verify it.
  */
  const doc = new PDFDocument({ size: "LETTER", margin: 50, compress: false });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  // ── Header ──
  doc.fontSize(18).text(profile.legalName);
  doc.fontSize(9).fillColor("#555")
    .text(`${profile.phone} · ${profile.email}`)
    .text(profile.tagline);
  doc.moveDown(0.8).fillColor("#000");

  /*
    ── A SIGNED DOCUMENT IS AN INVOICE ──────────────────────────────────────────────────────────

    Kyle, 2026-08-21: *"The signed estimates need to be labeled invoices."*

    Same document, same frozen numbers, same signature — what changes is what it IS. Before it is
    signed it is an offer; after, it is what the customer owes. Calling both an "Estimate" leaves
    him sending a customer a document that reads as a quote when he means it as a bill.

    The number does not change with the name. Invoice 2026-1022 and estimate 2026-1022 are the
    same agreement, which is what makes the chain auditable.
  */
  const isInvoice = Boolean(estimate.signedAt);
  doc.fontSize(14).text(
    `${isInvoice ? "Invoice" : "Estimate"} ${estimate.number}${
      estimate.revision > 1 ? ` (revision ${estimate.revision})` : ""
    }`,
  );
  if (audience === "company") {
    doc.fontSize(9).fillColor("#a15c00").text("COMPANY COPY — not for the customer").fillColor("#000");
    // The claim, where Kyle files it (2026-09-09): "Warranty: RELY Home claim 343467219 auth
    // auth45978673 covering $370.00". The applied figure is recomputed below the same way the
    // totals are; the header states the recorded coverage so the two can be compared.
    if (estimate.warranty) {
      doc.fontSize(9).fillColor("#1a5c2e")
        .text(warrantyCompanyLine(estimate.warranty, estimate.warranty.coveredAmount))
        .fillColor("#000");
    }
  }
  doc.moveDown(0.4);

  doc.fontSize(10);
  if (estimate.title) doc.text(estimate.title);
  if (estimate.customerName) doc.text(estimate.customerName);
  if (estimate.serviceAddress) doc.text(estimate.serviceAddress);
  // Central Time explicitly (Kyle, 2026-09-05: "make sure the time stamps are
  // correct and the time zone is right") — the container runs UTC, so a bare
  // toLocaleDateString dates an evening estimate tomorrow.
  doc.fillColor("#555").text(`Prepared ${estimate.createdAt.toLocaleDateString("en-US", { timeZone: "America/Chicago" })}`).fillColor("#000");
  doc.moveDown(0.8);

  if (estimate.scopeText) {
    doc.fontSize(10).text(estimate.scopeText, { width: 500 });
    doc.moveDown(0.8);
  }

  /*
    ── Options, BY NAME ──────────────────────────────────────────────────────────────────────────

    Kyle, 2026-08-20: *"Show the option names on the pdf, that's necessary."*

    This printed "Option A", "Option B", "Option C" — which tells whoever is holding the paper
    nothing about what is in them. The name is the scope: "Exterior pathway lights" is what makes
    this document usable for ordering and for talking to the customer about what they bought.

    Once the customer has signed, the options they DECLINED are not printed at all. Their
    agreement is what they bought; an option they said no to has no place on it.
  */
  const taken = new Set((estimate.selectedOptions ?? []) as string[]);
  const declinedAreKnown = Boolean(estimate.signedAt) && taken.size > 0;

  for (const option of OPTIONS) {
    const lines = estimate.lines.filter((l) => l.option === option);
    if (lines.length === 0) continue;
    if (declinedAreKnown && !taken.has(option)) continue;

    const meta = estimate.options?.find((o) => o.option === option);
    // The frozen subtotal when there is one; otherwise re-summed, which is the only thing an
    // estimate issued before options existed can offer.
    const optionTotal = meta ? meta.subtotal : sum(lines.map((l) => l.lineTotal));
    const heading = meta?.label ? `Option ${option} — ${meta.label}` : `Option ${option}`;

    doc.moveDown(0.4);
    doc.fontSize(12).text(heading, { continued: true })
      .text(money(optionTotal), { align: "right" });
    doc.moveTo(50, doc.y + 2).lineTo(562, doc.y + 2).strokeColor("#ccc").stroke();
    doc.moveDown(0.5);

    if (meta?.note) {
      doc.fontSize(9).fillColor("#555").text(meta.note, { width: 500 });
      doc.fillColor("#000");
      doc.moveDown(0.3);
    }

    for (const line of lines) {
      /*
        THE LINE'S NAME, AND WHO SEES THE COUNT (Kyle, 2026-10-27): "I also want to get rid of the
        quantity showing on the estimates and invoices. Instead I want to be able to edit the name
        of the line item so I can customize the line item name to the specific job."
        The customer's line is its name and nothing else. The company copy keeps the count (it
        orders and schedules from it) and, when the line was renamed for the job, shows the
        price-book item beside the custom name so the office can still tell what to order.
      */
      const companyName =
        line.catalogDescription && line.catalogDescription !== line.description
          ? `${line.description}  (price book: ${line.catalogDescription})`
          : line.description;
      doc.fontSize(10).fillColor("#000")
        .text(audience === "company" ? `${companyName}  × ${line.quantity}` : line.description, { width: 380, continued: false });

      // The whole audience split, in one branch. A customer line stops at its name — no quantity,
      // no line price, no hours (Kyle, 2026-08-19; quantity 2026-10-27).
      if (audience === "company") {
        /*
          THE BREAKDOWN, IN KYLE'S OWN TERMS (2026-08-20):

            "Column E = company cost. Column F = what we charge. The labor rate * difficulty
             labor unit is labor cost... Column F + ($150*labor difficulty unit) = total price"

          So the line reads: what it COSTS us, what we CHARGE for it, the labour, and the total.
          Cost and charge are different numbers doing different jobs — the charge is the price,
          the cost is what he tracks spending against — and collapsing them into one "material"
          figure is what made this unreadable.
        */
        /*
          Labour money is DERIVED from the frozen line: total minus what the material was charged
          at. Kyle's rule is "$150 * labor difficulty unit", and multiplying the hours by a rate
          read at print time would silently restate a signed document the day the rate changes.
          The subtraction can only ever reproduce what was actually agreed.
        */
        const labourCost = line.lineTotal - (line.materialSell ?? 0);
        const bits = [
          line.materialCost === null || line.materialCost === 0
            ? null
            : `cost ${money(line.materialCost)}`,
          line.materialSell === null
            ? "material not recorded"
            : line.materialSell === 0
              ? "customer-supplied"
              : `charge ${money(line.materialSell)}`,
          line.laborHours === null
            ? `labour ${money(labourCost)} (hours not recorded)`
            : `labour ${line.laborHours.toFixed(2)} hr = ${money(labourCost)}`,
          `TOTAL ${money(line.lineTotal)}`,
        ].filter(Boolean);
        doc.fontSize(8).fillColor("#666").text(`    ${bits.join("  ·  ")}`).fillColor("#000");
      }
      doc.moveDown(0.2);
    }
  }

  // ── Totals ──
  doc.moveDown(0.8);
  doc.moveTo(50, doc.y).lineTo(562, doc.y).strokeColor("#333").stroke();
  doc.moveDown(0.4);
  if (estimate.tripCharge > 0) {
    doc.fontSize(10).text("Trip charge", { continued: true })
      .text(money(estimate.tripCharge), { align: "right" });
  }
  /*
    ── THE TOTAL IS WHAT THEY BOUGHT ────────────────────────────────────────────────────────────

    Kyle, 2026-08-21: *"if someone checks specific options rather than all that the final invoice
    produced represents their actual selection and doesn't treat it as if they signed off on all
    of the options."*

    This printed `estimate.total` — the whole quoted amount, every option included. The line list
    above already drops what the customer declined, so a customer who took Option A out of three
    would have received a document showing one option and charging for all three. Wrong in the
    worse direction: it bills for work the page does not even show.

    Re-summed from the options actually taken, plus the trip charge once. Falls back to the frozen
    total when nothing was declined, or when the estimate predates options entirely — those two
    figures are the same number and the frozen one is the one the customer saw.
  */
  /*
    The third gate's frozen reduction comes off the billed figure (2026-08-22). It was computed
    from the same frozen lines this document prints, at the moment of signing, and stored — so
    the invoice, the signed page, and the emailed copy cannot disagree about it.
  */
  const comboReduction = estimate.comboCap?.applied ? estimate.comboCap.reduction : 0;
  /*
    The programme discount (2026-08-22). Signed: the FROZEN amount only. Unsigned: computed live
    from the same base the customer page uses — full offering, capped at $250 — so the paper and
    the screen quote the same figure.
  */
  const preDiscount =
    declinedAreKnown && estimate.options
      ? round2(
          estimate.options
            .filter((o) => taken.has(o.option))
            .reduce((n, o) => n + o.subtotal, 0) + estimate.tripCharge - comboReduction,
        )
      : round2(estimate.total - comboReduction);
  const progAmount = estimate.signedAt
    ? estimate.discount?.amount ?? 0
    : discountFor(programmeFor(estimate.discountType, estimate.discountPercent), preDiscount)?.amount ?? 0;
  /*
    Home-warranty coverage (Kyle, 2026-09-09) comes off LAST — after the combination cap and the
    programme discount — capped at what the job bills, so the warranty company is never credited
    more than the bill. `billed` below is the HOMEOWNER SHARE: the figure the deposit and balance
    divide. `jobBilled` is what the work bills across both payers, which is what the company
    copy's profit line is about.
  */
  const jobBilled = round2(preDiscount - progAmount);
  // An unsigned one-or-the-other estimate prints its range, never the sum (Kyle, 2026-11-18). Each
  // end already carries the trip and the programme discount (the customer-page figure), so the
  // discount and warranty rows - worked on the all-options sum - are left off, the financing
  // overview and the company profit line (also worked on that sum) are omitted, and the page the
  // customer picks on shows the per-option credit and financing.
  const ranged = !estimate.signedAt && estimate.quotedRange ? estimate.quotedRange : null;
  const warrantyApplied = estimate.warranty
    ? round2(Math.max(0, Math.min(estimate.warranty.coveredAmount, jobBilled)))
    : 0;
  const billed = round2(Math.max(0, jobBilled - warrantyApplied));

  if (!ranged && comboReduction > 0) {
    doc.fontSize(10).fillColor("#1a5c2e")
      .text("Multi-option material discount", { continued: true })
      .text(`-${money(comboReduction)}`, { align: "right" });
    doc.fillColor("#000");
  }
  if (ranged) {
    const label = programmeFor(estimate.discountType, estimate.discountPercent);
    if (label) {
      doc.fontSize(9).fillColor("#1a5c2e").text(`${discountLabel(label)} is already taken off each price in this range.`);
      doc.fillColor("#000");
    }
  }
  if (ranged && estimate.warranty && warrantyApplied > 0) {
    // The range is before coverage; the credit row is left off because it is worked on the all-options
    // sum (Kyle, 2026-11-18, "Price range"), so say where the warranty lands.
    doc.fontSize(9).fillColor("#333").text("Warranty coverage is taken off the option you choose.");
    doc.fillColor("#000");
  }
  if (!ranged && progAmount > 0) {
    const label = programmeFor(estimate.discountType, estimate.discountPercent);
    doc.fontSize(10).fillColor("#1a5c2e")
      .text(label ? discountLabel(label) : "Discount", { continued: true })
      .text(`-${money(progAmount)}`, { align: "right" });
    doc.fillColor("#000");
  }
  if (!ranged && estimate.warranty && warrantyApplied > 0) {
    // The credit row: "Warranty coverage — RELY Home, claim 343467219, auth auth45978673 · billed
    // to RELY Home    −$370.00". Generated from the claim record, never typed.
    doc.fontSize(10).fillColor("#1a5c2e")
      .text(warrantyRowLabel(estimate.warranty), { width: 400, continued: true })
      .text(`-${money(warrantyApplied)}`, { align: "right" });
    doc.fillColor("#000");
  }
  doc.fontSize(13).text(
    !ranged && estimate.warranty && warrantyApplied > 0
      ? "YOUR TOTAL"
      : isInvoice ? "INVOICE TOTAL" : "ESTIMATE TOTAL",
    { continued: true },
  ).text(ranged ? quotedRangeText(ranged, money) : money(billed), { align: "right" });

  /*
    ── FINANCING OPTIONS (Kyle, 2026-10-09) — CUSTOMER COPY ONLY ───────────────────────────────
    "They should at very least get an overview of what the 4 plans monthly cost would be while
    looking at the pdf they sign." Figures come straight from the shared calculator, worked on
    the total printed just above. Final layout
    (Kyle, 2026-10-10): a heading, one "Plan N · APR · months · $X/mo" line per plan, and the
    Synchrony link - Synchrony's own page carries the legal terms, so there is no table, no
    deposit/fee note and no terms page here.
  */
  const financingLines =
    audience === "customer" && estimate.financing && !ranged
      ? financingLinesFor({
          financing: estimate.financing,
          billedBeforeCoverage: jobBilled,
          coveredAmount: estimate.warranty ? estimate.warranty.coveredAmount : 0,
          // Change orders joined to this invoice: financing is worked on the whole invoice.
          wholeInvoiceTotal:
            estimate.signedAt && estimate.invoice && estimate.invoice.documents.length > 1
              ? estimate.invoice.billedTotal
              : null,
        })
      : null;
  if (financingLines) drawFinancingOptions(doc, financingLines, profile.financingUrl);

  // ── The company's working sheet ──
  if (audience === "company") {
    /*
      The material check's working, printed where the numbers it changed are read (2026-08-21).
      Kyle: "We have to plan the best way for the material mark ups work against total material
      cost so it stays within a reasonable range." When the ceiling bit, the company copy says by
      how much — the customer's copy just carries the resulting price.
    */
    if (estimate.comboCap?.applied) {
      doc.moveDown(0.6);
      doc.fontSize(9).fillColor("#1a5c2e")
        .text(
          `Combined selection priced as one job: ${estimate.comboCap.ceiling}x ceiling ` +
            `(${estimate.comboCap.bandLabel}) — ${money(estimate.comboCap.reduction)} off in combination. ` +
            `Labour untouched; one supply run.`,
        )
        .fillColor("#000");
    }
    const capsApplied = Object.entries(estimate.materialCaps ?? {}).filter(([, c]) => c.applied);
    if (capsApplied.length > 0) {
      doc.moveDown(0.8);
      doc.fontSize(9).fillColor("#a15c00");
      for (const [opt, c] of capsApplied) {
        doc.text(
          `Option ${opt}: material capped at ${c.ceiling}x (${c.bandLabel}) — ` +
            `${money(c.uncappedSell)} -> ${money(c.cappedSell)}, ${money(c.reduction)} off the per-item tiers.`,
        );
      }
      doc.fillColor("#000");
    }
    doc.moveDown(1.2);
    doc.fontSize(12).text("Material to order");
    doc.fontSize(8).fillColor("#666")
      .text("Labour-only lines are omitted — a customer-supplied fixture has nothing to buy.")
      .fillColor("#000");
    doc.moveDown(0.3);

    // Keyed by the ITEM and named by the price book, never by a line's custom name (Kyle,
    // 2026-10-27): two lines renamed for the job are still the same part to order.
    const materials = new Map<string, { description: string; quantity: number }>();
    for (const line of estimate.lines) {
      // Declined options have nothing to order. Listing them would send Kyle to the supply house
      // for parts the customer did not buy.
      if (declinedAreKnown && !taken.has(line.option)) continue;
      if (!line.materialSell) continue;
      const name = line.catalogDescription || line.description;
      const key = line.itemId ?? name;
      const row = materials.get(key);
      if (row) row.quantity += line.quantity;
      else materials.set(key, { description: name, quantity: line.quantity });
    }

    if (materials.size === 0) {
      doc.fontSize(10).text("Nothing to order — all labour.");
    } else {
      for (const row of [...materials.values()].sort((a, b) => a.description.localeCompare(b.description))) {
        doc.fontSize(10).text(`${row.description}  × ${row.quantity}`);
      }
    }

    /*
      ── WHAT THE JOB COSTS AND HOW LONG IT TAKES ────────────────────────────────────────────

      Kyle, 2026-08-20: "This is how it needs to be calculated and shown on the company copy with
      the total labor hours calculated into total job length."

      So the hours are not left as a number to convert in his head — they are turned into days at
      an eight-hour day, which is the unit scheduling actually happens in.

      Material COST (column E) is totalled separately from what is charged, because that is the
      figure he tracks spending against. It is stated as a cost, never as a discount off the
      charge, and it never appears on the customer's copy.
    */
    /*
      ── THE SUMMARY DESCRIBES THE JOB HE IS ACTUALLY DOING ───────────────────────────────────

      These summed `estimate.lines` — every option, including ones the customer declined. On
      2026-1021 that reported 9.73 hr and $1459.50 of labour for a job the customer had cut down
      to Option A. This is the block Kyle schedules against and tracks spending against, so a
      figure covering work nobody bought is worse here than on the total: it books days he does
      not need and budgets money he will not spend.

      Same scope as the material list above and the billed total below — one selection, applied
      everywhere it changes an answer.
    */
    const jobLines = estimate.lines.filter((l) => !declinedAreKnown || taken.has(l.option));

    const hours = sum(jobLines.map((l) => l.laborHours));
    const anyMissingHours = jobLines.some((l) => l.laborHours === null);
    const materialSpend = sum(jobLines.map((l) => l.materialCost));
    const materialCharged = sum(jobLines.map((l) => l.materialSell));
    // Same derivation as the lines: what was charged, minus the material. Never a rate applied
    // after the fact to a document that has already been signed.
    const labourCost = sum(jobLines.map((l) => l.lineTotal - (l.materialSell ?? 0)));
    const effectiveRate = hours > 0 ? labourCost / hours : null;
    const days = hours / 8;

    doc.moveDown(0.8);
    doc.fontSize(12).text("Job summary");
    doc.moveDown(0.2);
    doc.fontSize(10);
    doc.text(`Material cost (what we spend):   ${money(materialSpend)}`);
    doc.text(`Material charged:                ${money(materialCharged)}`);
    doc.text(
      `Labour: ${hours.toFixed(2)} hr` +
        (effectiveRate === null ? "" : ` x ${money(effectiveRate)}/hr`) +
        ` = ${money(labourCost)}` +
        (anyMissingHours ? "  (some lines have no recorded hours)" : ""),
    );
    doc.text(
      `Job length: ${hours.toFixed(2)} hr = ${days.toFixed(2)} day(s) at 8 hr/day`,
    );
    /*
      Profit (Kyle, 2026-09-03: "I would like to see a profit calculation added
      here so I can gauge the success of each job") — what the job actually
      bills (taken options + trip - combo - discount, the same `billed` the
      invoice shows) minus what the material costs us. Labour is the owner's
      own earning on a one-man shop, so it lives inside the profit figure
      rather than being costed against it.
    */
    // Across BOTH payers when a warranty claim is on the job (2026-09-09): the warranty company's
    // share is still the job's money, so profit is judged on what the work bills in total.
    const jobProfit = round2(jobBilled - materialSpend);
    doc.moveDown(0.2);
    doc.text(
      ranged
        // The sum of alternatives is not a bill, so no profit is worked on it (Kyle, 2026-11-18).
        ? "Profit: worked out once the customer picks one option."
        : `Profit: ${money(jobBilled)} billed` +
          (warrantyApplied > 0 ? ` (${money(warrantyApplied)} of it to ${estimate.warranty?.company ?? "the warranty company"})` : "") +
          ` - ${money(materialSpend)} material = ${money(jobProfit)}` +
          (jobBilled > 0 ? `  (${((jobProfit / jobBilled) * 100).toFixed(0)}% of billed)` : ""),
    );
  }

  /*
    ── THE WARRANTY NOTICE, ABOVE THE SIGNATURE (Kyle, 2026-09-09) ────────────────────────────
    Printed on every copy that carries a claim — the customer's, the invoice, and the company's
    — in the ratified wording (services/warrantyNotice.ts). It is what makes the homeowner's
    signature an informed one: the covered portion is billed to the warranty company, the rest
    is theirs, and the clause B(f) points are stated before the work begins.
  */
  if (estimate.warranty && warrantyApplied > 0) {
    doc.moveDown(0.8);
    doc.fontSize(8.5).fillColor("#333").text(warrantyNoticeText(estimate.warranty), { width: 500 });
    doc.fillColor("#000");
  }

  // ── Signature ──
  if (estimate.signedAt && isOfficeAcceptance(estimate.signedChannel)) {
    /*
      THE OFFICE'S RECORD, NOT A SIGNATURE (2026-09-24). Kyle: "The customer accepted button would
      be good on the estimate drawer." There is no drawn mark and there must never be one made up
      here (CLAUDE.md: never fabricate the field artifact from the office desk). What the document
      carries instead is who accepted, how they told us, who recorded it and when — so a reader
      can never mistake this page for a signed contract.
    */
    doc.moveDown(1);
    doc.fontSize(10).fillColor("#0a5c2e")
      .text(
        `Accepted ${acceptedViaPhrase(estimate.acceptedVia)} by ${estimate.signedByName ?? "the customer"} ` +
        `on ${estimate.signedAt.toLocaleString("en-US", { timeZone: "America/Chicago", timeZoneName: "short" })}.`,
      )
      .fillColor("#000");
    doc.moveDown(0.3);
    doc.fontSize(8.5).fillColor("#333")
      .text(
        "Recorded by the Red Cedar Electric office from the customer's acceptance. No signature was " +
        "collected — this is the office's record of acceptance, not an electronic signature.",
        { width: 500 },
      )
      .fillColor("#000");
  } else if (estimate.signedAt) {
    doc.moveDown(1);
    doc.fontSize(10).fillColor("#0a5c2e")
      .text(`Accepted by ${estimate.signedByName ?? "the customer"} on ${estimate.signedAt.toLocaleString("en-US", { timeZone: "America/Chicago", timeZoneName: "short" })}`)
      .fillColor("#000");

    /*
      The drawn mark. Embedded from the stored data URL, which `signatureImage.ts` verified was a
      PNG — by its magic bytes, not by what it claimed — before it was ever written.

      Guarded anyway. A record signed before 2026-08-20 has no drawing, and a malformed one must
      produce a document without a signature rather than no document at all: the PDF IS the record
      of acceptance, and failing to render it because the picture is bad would lose the fact along
      with the mark.
    */
    if (estimate.signatureImage) {
      try {
        doc.moveDown(0.4);
        doc.image(signatureBuffer(estimate.signatureImage), { fit: [220, 80] });
        doc.moveTo(50, doc.y + 2).lineTo(270, doc.y + 2).strokeColor("#999").stroke();
      } catch {
        doc.fontSize(8).fillColor("#a15c00")
          .text("(the signature image could not be rendered)").fillColor("#000");
      }
    }
  }

  /*
    ── THE INVOICE THIS DOCUMENT JOINED (Kyle, 2026-09-20) ────────────────────────────────────
    "The change order should reopen that estimate with the existing items still frozen, add the
    change order items, get signature, then the total updates." The items above are the frozen
    document. This is the updated total: every signed document on the invoice, one line each, and
    what is paid and still due — the same figures the pay page and the bill email carry.
  */
  if (estimate.invoice && estimate.signedAt) {
    const fee = estimate.invoice.financingFee ?? null;
    doc.moveDown(1.2);
    // One document with a fee on it is not "what it now includes" — it is what is owed on it.
    doc.fontSize(11).text(`Invoice ${estimate.invoice.number} — ${estimate.invoice.documents.length > 1 ? "what it now includes" : "what is owed"}`);
    doc.moveDown(0.3);
    doc.fontSize(9);
    for (const d of estimate.invoice.documents) {
      const y = doc.y;
      doc.text(`${d.kind === "change_order" ? "Change order" : "Invoice"} ${d.number} — ${d.title}`, 50, y, { width: 380 });
      doc.text(money(d.billedTotal), 430, y, { width: 120, align: "right" });
    }
    doc.moveDown(0.3);
    const yTotal = doc.y;
    doc.font("Helvetica-Bold").text("Invoice total", 50, yTotal, { width: 380 });
    doc.text(money(estimate.invoice.billedTotal), 430, yTotal, { width: 120, align: "right" });
    doc.font("Helvetica");
    // The CUSTOMER's copy has NO "Financing fee" LINE (Kyle, 2026-11-28, "Remove from customer view"; it
    // was its own line, 2026-10-08 decision 7): its balance below still carries the fee and reads as the
    // amount financed while it is applied and unpaid. The COMPANY copy is an office surface - the fee
    // is its own line there, as before, over an ordinary "Balance due". The 3% the deposit earned
    // (Kyle, 2026-11-28) keeps its own line on both.
    if (fee && audience === "company") {
      const yFee = doc.y;
      doc.text(`Financing fee — Plan ${fee.planNumber}`, 50, yFee, { width: 380 });
      doc.text(money(fee.fee), 430, yFee, { width: 120, align: "right" });
    }
    if (fee && (fee.depositDiscount ?? 0) > 0) {
      const yDisc = doc.y;
      doc.text("Deposit discount (3%)", 50, yDisc, { width: 380 });
      doc.text(`-${money(fee.depositDiscount ?? 0)}`, 430, yDisc, { width: 120, align: "right" });
    }
    // The balance prints whenever there is a payment OR a fee — with a fee on and nothing paid,
    // the figure owed is still not the invoice total, and the document must say what it is.
    const writtenOff = estimate.invoice.writtenOff ?? 0;
    if (estimate.invoice.totalPaid > 0 || fee || writtenOff > 0.009) {
      if (estimate.invoice.totalPaid > 0) {
        const yPaid = doc.y;
        doc.text("Paid to date", 50, yPaid, { width: 380 });
        doc.text(money(estimate.invoice.totalPaid), 430, yPaid, { width: 120, align: "right" });
      }
      if (writtenOff > 0.009) {
        const yAdj = doc.y;
        doc.text(ADJUSTMENT_LABEL, 50, yAdj, { width: 380 });
        doc.text(adjustmentText(writtenOff), 430, yAdj, { width: 120, align: "right" });
      }
      const yBal = doc.y;
      doc.text((audience === "customer" ? financedBalanceLabel(fee) : null) ?? "Balance due", 50, yBal, { width: 380 });
      doc.text(money(estimate.invoice.balance), 430, yBal, { width: 120, align: "right" });
    }
  }

  doc.end();
  return done;
}
