/**
 * FinancialsPage render smoke test (Phase A, 2026-09-20 "drawers and tab
 * purpose" plan). Financials was "the grab bag" the plan singled out — P&L,
 * invoices, payments, bills, but also purchasing, receipt review and stock
 * landing. Phase 3 (tab separation, build #5, 2026-09-20) cut those three off
 * this page for Purchasing & Stock. This test pins both halves of that: every
 * query the money-only page fires on mount renders without throwing, the
 * Purchases card and receipt review are GONE from here (and their queries are
 * not fired from this page), and the one-release pointer to the new tab is
 * where the cards used to be.
 *
 * Every `api.*` call below was found by grepping FinancialsPage.tsx and its
 * always-mounted children (BalancesSection, TrucksSection, MonthEndSweepCard,
 * JobProfitabilityCard, FinancialsAttention) for unconditional `useQuery` calls.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, within } from "@testing-library/react";
import { renderWithProviders } from "../test/renderWithProviders";
import { FinancialsPage } from "./FinancialsPage";
import { api } from "../lib/api";
import type { FinancialsSummary, ReceiptInsights } from "../lib/api";
import type { InvoiceSummary } from "../lib/types";

afterEach(() => {
  vi.restoreAllMocks();
});

const summary: FinancialsSummary = {
  year: 2026,
  stripeConfigured: true,
  feesAvailable: true,
  // Payroll (2026-09-21): its own column and inside expenses — 1800 = 1300 materials + 120 fees + 380 payroll.
  // Bank (2026-09-21): statement lines classified as expenses — its own column, inside expenses. 1800 = 1300 materials + 120 fees + 380 payroll + 0 bank.
  months: [{ month: 8, invoiced: 4200, collected: 4100, stripeFees: 120, payroll: 380, bank: 0, expenses: 1800, net: 2400 }],
  totals: { invoiced: 4200, collected: 4100, stripeFees: 120, payroll: 380, bank: 0, expenses: 1800, net: 2400 },
  bank: { accounts: 0, unclassified: 0, unclassifiedOut: 0, lastImportAt: null },
  expensesByCategory: [
    { category: "materials", monthly: Array(12).fill(0), total: 1300 },
    { category: "payroll:wages", monthly: Array(12).fill(0), total: 305 },
    { category: "payroll:commissions", monthly: Array(12).fill(0), total: 75 },
  ],
  payrollUnratedHours: 0,
};

const insights: ReceiptInsights = {
  year: 2026,
  receiptsParsed: 3,
  topItems: [],
  priceDrift: [],
};

/** A signed invoice with a balance owed — the shape /invoices rolls up server-side. */
function invoice(overrides: Partial<InvoiceSummary>): InvoiceSummary {
  return {
    id: "inv-1",
    number: "EST-2026-0007",
    revision: 1,
    title: "Panel upgrade",
    signedAt: "2026-09-01T12:00:00.000Z",
    signedChannel: "email",
    sentTo: "jane@example.com",
    remindersSent: 0,
    lastReminderAt: null,
    customer: { id: "acct-1", name: "Jane Homeowner" },
    customerPhone: null,
    customerEmail: "jane@example.com",
    propertyId: "prop-1",
    serviceAddress: "12 Main St, Smyrna",
    job: null,
    billedTotal: 4200,
    totalPaid: 0,
    balance: 4200,
    collected: 0,
    depositDue: 1400,
    paymentStatus: "unpaid",
    discountTotal: 0,
    lastPaidAt: null,
    ...overrides,
  } as InvoiceSummary;
}

function mockEverything(invoices: InvoiceSummary[] = []) {
  vi.spyOn(api, "financialsSummary").mockResolvedValue(summary);
  vi.spyOn(api, "jobProfitability").mockResolvedValue([]);
  vi.spyOn(api, "companyBills").mockResolvedValue([]);
  vi.spyOn(api, "receiptInsights").mockResolvedValue(insights);
  vi.spyOn(api, "paymentsList").mockResolvedValue([]);
  vi.spyOn(api, "invoices").mockResolvedValue(invoices);
  // Purchasing's queries — spied so the assertion below can prove this page no longer fires them.
  vi.spyOn(api, "pendingReceipts").mockResolvedValue([]);
  vi.spyOn(api, "financialsBalances").mockResolvedValue({
    payments: { available: 500, pending: 0 },
    financialAccounts: [],
    available: true,
    readAt: "2026-09-18T12:00:00.000Z",
  });
  vi.spyOn(api, "trucks").mockResolvedValue({ trucks: [], balancesAvailable: true, balancesReason: null, unassigned: null });
  vi.spyOn(api, "financialsSweep").mockResolvedValue({
    asOf: "2026-09-18T12:00:00.000Z",
    stripeAvailable: true,
    stripeReason: null,
    main: null,
    trucks: [],
    destination: null,
    canSweep: false,
    reason: "No excess to sweep.",
    recent: [],
  });
  vi.spyOn(api, "purchaseOrders").mockResolvedValue([]);
  vi.spyOn(api, "receiptsNeedingPo").mockResolvedValue([]);
  vi.spyOn(api, "jobs").mockResolvedValue([]);
  vi.spyOn(api, "accounts").mockResolvedValue([]);
  vi.spyOn(api, "warrantyReceivables").mockResolvedValue({
    rows: [],
    totals: { count: 0, open: 0, overdue: 0, covered: 0, paid: 0, balance: 0 },
  });
  // The bank statements (2026-09-21): registry, statements, the queue, confirmations — all mounted on this page.
  vi.spyOn(api, "bankAccounts").mockResolvedValue([]);
  vi.spyOn(api, "bankStatements").mockResolvedValue([]);
  vi.spyOn(api, "bankLines").mockResolvedValue([]);
  vi.spyOn(api, "bankConfirmations").mockResolvedValue({ year: 2026, coveredMonths: [], bills: [], purchaseOrders: [], unconfirmedBillMonths: 0 });
}

describe("FinancialsPage", () => {
  it("renders every always-mounted money card without throwing, with the P&L totals from the summary", async () => {
    mockEverything();

    renderWithProviders(<FinancialsPage />);

    expect(screen.getByText("Financials")).toBeInTheDocument();
    expect(screen.getByText("Monthly P&L")).toBeInTheDocument();
    // The always-mounted card row (Kyle's "money on hand", trucks, sweep).
    expect(await screen.findByRole("button", { name: /balances/i })).toBeInTheDocument();
    // Anchored: the sweep card's own summary also says "0 trucks", so a bare
    // /trucks/i would match two CollapsibleCard headers.
    expect(screen.getByRole("button", { name: /^trucks/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /month-end sweep/i })).toBeInTheDocument();

    // The P&L total row reads straight off financialsSummary.totals — with one
    // month of data the month row and the total row show the same figures, so
    // each appears twice (once per row) rather than the table being empty.
    expect(await screen.findAllByText("$4,200.00")).toHaveLength(2);
    expect(screen.getAllByText("$2,400.00")).toHaveLength(2);
  });

  it("shows payroll on the P&L: its own column, a wages and a commissions row by category, and the rule in the explainer (2026-09-21)", async () => {
    mockEverything();

    renderWithProviders(<FinancialsPage />);

    // The column, and the month + total rows reading it off the summary.
    // The header is static markup; the rows arrive with the summary query, so wait on a value.
    expect(await screen.findAllByText("$380.00")).toHaveLength(2);
    expect(screen.getByRole("columnheader", { name: "Payroll" })).toBeInTheDocument();
    // Expenses-by-category: wages and commissions are visible apart, so Kyle can see what changed.
    expect(screen.getByText("payroll — wages")).toBeInTheDocument();
    expect(screen.getByText("$305.00")).toBeInTheDocument();
    expect(screen.getByText("payroll — commissions")).toBeInTheDocument();
    expect(screen.getByText("$75.00")).toBeInTheDocument();
    // The only place the rule is written down for Kyle: worked, not paid; counted once.
    expect(screen.getByText(/in the month the hours were/)).toBeInTheDocument();
    expect(screen.getByText(/never added here twice/)).toBeInTheDocument();
    // No unrated hours, no warning.
    expect(screen.queryByText(/no hourly rate on file/)).not.toBeInTheDocument();
  });

  it("says so when payroll hours have no rate on file, rather than booking $0 silently (rule 6)", async () => {
    mockEverything();
    vi.spyOn(api, "financialsSummary").mockResolvedValue({ ...summary, payrollUnratedHours: 6.5 });

    renderWithProviders(<FinancialsPage />);

    expect(await screen.findByText(/6\.5h of payroll time in 2026 has no hourly rate on file and counts as \$0/)).toBeInTheDocument();
  });

  it("no longer hosts purchasing — the Purchases card is gone and a pointer to Purchasing & Stock stands in its place (2026-09-20)", async () => {
    mockEverything();

    renderWithProviders(<FinancialsPage />);

    await screen.findByRole("button", { name: /balances/i });
    expect(screen.queryByRole("button", { name: /^purchases/i })).not.toBeInTheDocument();
    // The review card's own title — the pointer below also says "receipts to review", in prose.
    expect(screen.queryByText("Receipts to review (all accounts)")).not.toBeInTheDocument();
    // The pointer, for one release: Kyle's thumb knows where the card was.
    const pointer = screen.getByRole("link", { name: /purchasing & stock/i });
    expect(pointer).toHaveAttribute("href", "/purchasing");
    // And the page does not fetch purchasing's queues any more — moving the card must not
    // leave this page fetching what it no longer shows.
    expect(api.purchaseOrders).not.toHaveBeenCalled();
    expect(api.receiptsNeedingPo).not.toHaveBeenCalled();
    expect(api.pendingReceipts).not.toHaveBeenCalled();
  });

  it("carries the bank statements (2026-09-21): a Bank column on the P&L, the queue and the missing bills on the attention strip, and the cards", async () => {
    mockEverything();
    vi.spyOn(api, "financialsSummary").mockResolvedValue({
      ...summary,
      months: [{ ...summary.months[0], bank: 250, expenses: 2050, net: 2150 }],
      totals: { ...summary.totals, bank: 250, expenses: 2050, net: 2150 },
      bank: { accounts: 4, unclassified: 2, unclassifiedOut: 315.5, lastImportAt: "2026-09-30T12:00:00.000Z" },
    });
    vi.spyOn(api, "bankLines").mockImplementation(async (params = {}) => (params.classification === "unclassified"
      ? [
        { id: "l1", accountId: "a", accountName: "Chase Checking", accountPurpose: "operating", statementId: "s", postedAt: "2026-09-08T12:00:00.000Z", amount: -250, description: "ACME INSURANCE", bankRef: null, bankType: null, runningBalance: null, payeeKey: "ACME INSURANCE", classification: "unclassified", category: null, transferKind: null, counterpartyAccountId: null, counterpartyName: null, matchedKind: null, matchedId: null, matchedMonth: null, matchedLabel: null, reason: null, hint: null, classifiedBy: null, classifiedAt: null, candidates: { bills: [], purchaseOrders: [], payments: [] } },
        { id: "l2", accountId: "a", accountName: "Chase Checking", accountPurpose: "operating", statementId: "s", postedAt: "2026-09-09T12:00:00.000Z", amount: -65.5, description: "SOME VENDOR", bankRef: null, bankType: null, runningBalance: null, payeeKey: "SOME VENDOR", classification: "unclassified", category: null, transferKind: null, counterpartyAccountId: null, counterpartyName: null, matchedKind: null, matchedId: null, matchedMonth: null, matchedLabel: null, reason: null, hint: null, classifiedBy: null, classifiedAt: null, candidates: { bills: [], purchaseOrders: [], payments: [] } },
      ]
      : []));
    vi.spyOn(api, "bankConfirmations").mockResolvedValue({
      year: 2026, coveredMonths: ["2026-09"], unconfirmedBillMonths: 1, purchaseOrders: [],
      bills: [{ billId: "bill-sw", name: "Software Co", month: "2026-09", scheduled: 49, status: "unconfirmed", line: null, card: null }],
    });

    renderWithProviders(<FinancialsPage />);

    const strip = await screen.findByRole("region", { name: /needs attention/i });
    expect(within(strip).getByText("2 bank lines to classify")).toBeInTheDocument();
    expect(within(strip).getByText("1 bill not seen on a statement")).toBeInTheDocument();
    expect(within(strip).getByText(/Software Co — \$49\.00 scheduled for 2026-09, not on the bank statement/)).toBeInTheDocument();
    // The P&L: the Bank column, the month and total rows reading it, and the honesty line about the queue.
    expect(screen.getByRole("columnheader", { name: "Bank" })).toBeInTheDocument();
    expect(await screen.findAllByText("$250.00")).toHaveLength(2);
    expect(screen.getByText(/2 bank lines \(\$315\.50 out\) are not classified yet and are not in Expenses/)).toBeInTheDocument();
    // The cards are mounted.
    expect(screen.getByRole("button", { name: /bank lines to classify/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^bank statements/i })).toBeInTheDocument();
  });

  it("opens with its own attention strip: money owed, and money that cannot arrive", async () => {
    mockEverything([
      invoice({ id: "inv-owed", number: "EST-2026-0007", balance: 4200 }),
      invoice({
        id: "inv-bounced", number: "EST-2026-0008", balance: 900,
        customer: { id: "acct-2", name: "Bob Bounce" },
        lastBounceAt: "2026-09-18T12:00:00.000Z",
        lastDelivery: { provider: "resend", status: "bounced", statusAt: "2026-09-18T12:00:00.000Z", to: "bob@example.com", error: "mailbox full", createdAt: "2026-09-18T11:59:00.000Z" },
      }),
      // Paid in full — not outstanding, so not in any count.
      invoice({ id: "inv-paid", number: "EST-2026-0009", balance: 0, totalPaid: 500, billedTotal: 500, paymentStatus: "paid" }),
    ]);
    vi.spyOn(api, "warrantyReceivables").mockResolvedValue({
      rows: [
        {
          estimateId: "est-w", number: "EST-2026-0005", title: "Water heater", company: "RELY", claimNumber: "C-1", authNumber: null,
          account: { id: "acct-3", name: "Patricia Warranty" }, covered: 370, paid: 0, balance: 370, status: "overdue",
          daysOutstanding: 41, submittedAt: "2026-08-10T12:00:00.000Z", expectedAt: "2026-09-01T12:00:00.000Z",
          approvedAt: null, receivedAt: null, depositedAt: null, checkNumber: null,
        },
      ],
      totals: { count: 1, open: 1, overdue: 1, covered: 370, paid: 0, balance: 370 },
    } as Awaited<ReturnType<typeof api.warrantyReceivables>>);

    renderWithProviders(<FinancialsPage />);

    const strip = await screen.findByRole("region", { name: /needs attention/i });
    expect(within(strip).getByText("2 invoices outstanding · $5,100.00 owed")).toBeInTheDocument();
    expect(within(strip).getByText("1 invoice email bounced")).toBeInTheDocument();
    expect(within(strip).getByText("1 warranty claim overdue")).toBeInTheDocument();
    // Rows are the money that cannot arrive — the bounced invoice and the overdue claim —
    // never the plain outstanding one, which is this tab's normal state.
    expect(within(strip).getByText(/Bob Bounce — owes \$900\.00, invoice email bounced/)).toBeInTheDocument();
    expect(within(strip).getByText(/RELY owes \$370\.00 on Patricia Warranty/)).toBeInTheDocument();
    expect(within(strip).queryByText(/Jane Homeowner/)).not.toBeInTheDocument();
  });
});

describe("FinancialsPage — Outstanding counts what the warranty company still owes (Kyle, 2026-11-15)", () => {
  // Patricia Copeland: homeowner share paid (balance 0), RELY's $370 check not in yet.
  const copeland = (overrides: Partial<InvoiceSummary> = {}) => invoice({
    id: "inv-copeland", number: "EST-2026-0011", balance: 0, totalPaid: 1200, collected: 1200, billedTotal: 1200, paymentStatus: "paid",
    customer: { id: "acct-cope", name: "Patricia Copeland" },
    warrantyCovered: 370, warrantyPaid: 0, warrantyBalance: 370,
    warrantyClaim: { company: "RELY" } as InvoiceSummary["warrantyClaim"],
    ...overrides,
  });
  const outstandingSection = async () => (await screen.findByRole("heading", { name: /^Outstanding \(/ })).closest("section")!;

  it("an invoice with balance 0 and warrantyBalance 370 is counted in the tile and listed with the company's line", async () => {
    mockEverything([
      copeland(),
      invoice({ id: "inv-plain", number: "EST-2026-0012", balance: 100, billedTotal: 100, customer: { id: "acct-2", name: "Plain Homeowner" } }),
    ]);

    renderWithProviders(<FinancialsPage />);

    const card = within(await outstandingSection());
    expect(await card.findByRole("heading", { name: "Outstanding (2)" })).toBeInTheDocument();
    // The Outstanding tile = the homeowner's $100 + RELY's $370.
    expect(card.getByText("$470.00")).toBeInTheDocument();
    // The row says who owes what: the homeowner paid, RELY owes.
    const row = card.getByRole("button", { name: /Patricia Copeland/ });
    expect(within(row).getByText("RELY owes $370.00")).toBeInTheDocument();
    expect(within(row).getByText(/Homeowner paid/)).toBeInTheDocument();
    // The attention chip uses the same rule.
    const strip = await screen.findByRole("region", { name: /needs attention/i });
    expect(within(strip).getByText("2 invoices outstanding · $470.00 owed")).toBeInTheDocument();
  });

  it("names both payers when both still owe, and the invoice leaves Outstanding once the warranty check is recorded", async () => {
    mockEverything([
      copeland({ balance: 200, paymentStatus: "partial", totalPaid: 1000 }),
    ]);
    const first = renderWithProviders(<FinancialsPage />);
    const both = within(await within(await outstandingSection()).findByRole("button", { name: /Patricia Copeland/ }));
    expect(both.getByText("Homeowner owes $200.00")).toBeInTheDocument();
    expect(both.getByText("RELY owes $370.00")).toBeInTheDocument();
    first.unmount();

    // The warranty check is recorded: warrantyBalance 0, nothing else owed.
    vi.restoreAllMocks();
    mockEverything([copeland({ warrantyPaid: 370, warrantyBalance: 0 })]);
    renderWithProviders(<FinancialsPage />);
    const card = within(await outstandingSection());
    // Wait for the invoices to load (the Collected tile shows Copeland's $1,200) before asserting she is gone.
    expect(await card.findByText("$1,200.00")).toBeInTheDocument();
    expect(card.getByRole("heading", { name: "Outstanding (0)" })).toBeInTheDocument();
    expect(card.getByText("Nothing is owed. Every signed invoice is paid in full.")).toBeInTheDocument();
  });
});

describe("FinancialsPage — job profitability pick list (ruling 6; review finding, 2026-10-09)", () => {
  it("a job whose card fee is still pending with Stripe says 'profit before pending card fees' in the pick list, not only one click deeper", async () => {
    mockEverything();
    vi.spyOn(api, "accounts").mockResolvedValue([
      { id: "cust-9", name: "Pat Pending", email: "pat@example.com", phone: "615-555-0199", isTestAccount: false, properties: [{ id: "prop-9", addressLine1: "9 Pending Pl", city: "Smyrna", state: "TN" }] },
    ] as never);
    vi.spyOn(api, "jobProfitability").mockResolvedValue([
      {
        visitId: "visit-9", customer: "Pat Pending", customerId: "cust-9", propertyId: "prop-9", address: "9 Pending Pl, Smyrna", jobType: "Panel upgrade",
        status: "completed", completedAt: "2026-09-20T12:00:00.000Z", quoted: 3000, materialSpend: 400, materialSource: "po", laborHours: 4, laborCost: 300,
        synchronyCut: 0, cardFees: 0, cardFeesPending: [{ paymentId: "pay-9", amount: 1000, reason: "Stripe has not settled this payment yet — its processing fee is not known." }],
        marginBeforeLabor: 2600, margin: 2300,
      },
      {
        visitId: "visit-8", customer: "Pat Pending", customerId: "cust-9", propertyId: "prop-9", address: "9 Pending Pl, Smyrna", jobType: "Outlet add",
        status: "completed", completedAt: "2026-08-20T12:00:00.000Z", quoted: 500, materialSpend: 50, materialSource: "po", laborHours: 1, laborCost: 75,
        synchronyCut: 0, cardFees: 14.8, cardFeesPending: [], marginBeforeLabor: 435.2, margin: 360.2,
      },
    ] as never);

    renderWithProviders(<FinancialsPage />);

    // The payments card carries the same account search — scope to this card.
    const card = within((await screen.findByText("Job profitability")).closest("section")!);
    fireEvent.change(card.getByPlaceholderText(/Search account by name/), { target: { value: "Pat" } });
    fireEvent.click(await card.findByRole("button", { name: /Pat Pending/ }));
    fireEvent.click(await card.findByRole("button", { name: /9 Pending Pl/ }));

    const pendingRow = await card.findByRole("button", { name: /Panel upgrade/ });
    expect(within(pendingRow).getByText("$2,300.00")).toBeInTheDocument();
    expect(within(pendingRow).getByText("profit before pending card fees")).toBeInTheDocument();
    const settledRow = card.getByRole("button", { name: /Outlet add/ });
    expect(within(settledRow).getByText("$360.20")).toBeInTheDocument();
    expect(within(settledRow).queryByText(/pending/)).not.toBeInTheDocument();
  });
});

describe("FinancialsPage — Balances strip names the shared account (Kyle, 2026-11-15)", () => {
  it("says 'Field Expenses account balance — shared by 2 trucks' instead of naming one of the two trucks", async () => {
    mockEverything();
    vi.spyOn(api, "financialsBalances").mockResolvedValue({
      payments: { available: 500, pending: 0 },
      financialAccounts: [{ id: "fa_1", cashUsd: 812.25, inboundPending: 0, outboundPending: 0, status: "open", truckId: "t1", truckName: "Truck 1", truckCount: 2 }],
      available: true,
      readAt: "2026-09-18T12:00:00.000Z",
    });

    renderWithProviders(<FinancialsPage />);

    expect(await screen.findByText(/Field Expenses account balance — shared by 2 trucks:/)).toBeInTheDocument();
    expect(screen.queryByText(/^Truck 1 /)).not.toBeInTheDocument();
  });
});

describe("FinancialsPage — write-offs (Grok team request, 2026-12-13)", () => {
  it("shows 'Written off this month' and 'Written off this year' — beside the P&L, apart from Collected", async () => {
    mockEverything();
    vi.spyOn(api, "financialsSummary").mockResolvedValue({ ...summary, writtenOff: { thisMonth: 4.87, thisYear: 19.5 } });

    renderWithProviders(<FinancialsPage />);

    const month = (await screen.findByText("Written off this month")).parentElement!;
    expect(within(month).getByText("$4.87")).toBeInTheDocument();
    const year = screen.getByText("Written off this year").parentElement!;
    expect(within(year).getByText("$19.50")).toBeInTheDocument();
    // Collected is untouched: the P&L total still reads the summary's own collected.
    expect(await screen.findAllByText("$4,100.00")).toHaveLength(2);
  });

  it("a PAST year shows no 'Written off this month' tile (there is no this month in it) - just the year's total, named by its year (review finding F6)", async () => {
    mockEverything();
    vi.spyOn(api, "financialsSummary").mockResolvedValue({ ...summary, year: 2025, writtenOff: { thisMonth: null, thisYear: 12.5 } });

    renderWithProviders(<FinancialsPage />);

    const tile = (await screen.findByText("Written off in 2025")).parentElement!;
    expect(within(tile).getByText("$12.50")).toBeInTheDocument();
    expect(screen.queryByText("Written off this month")).not.toBeInTheDocument();
    expect(screen.queryByText("Written off this year")).not.toBeInTheDocument();
  });

  it("an invoice closed by a write-off reads 'Closed — written off' on its row, never 'paid in full'", async () => {
    mockEverything([
      invoice({
        id: "inv-wo", number: "2026-1125", title: "Outlet repair", billedTotal: 82.89, totalPaid: 82.89, balance: 0, collected: 78.02,
        paymentStatus: "paid", writtenOff: 4.87, closedByWriteOff: true, lastPaidAt: "2026-10-31T17:00:00.000Z",
      }),
    ]);

    renderWithProviders(<FinancialsPage />);

    const card = within((await screen.findByText("Payments received & invoices")).closest("section")!);
    fireEvent.change(card.getByPlaceholderText(/Search account by name/), { target: { value: "Jane" } });
    fireEvent.click(await card.findByRole("button", { name: /Jane Homeowner/ }));
    fireEvent.click(await card.findByRole("button", { name: /12 Main St/ }));
    fireEvent.click(await card.findByRole("button", { name: /No job opened yet/ }));

    const row = await card.findByRole("button", { name: /Outlet repair/ });
    expect(within(row).getByText("Closed — written off")).toBeInTheDocument();
    expect(within(row).getByText("written off $4.87")).toBeInTheDocument();
    expect(within(row).queryByText("paid in full")).not.toBeInTheDocument();
  });

  it("the payment ledger lists a write-off as its own 'Write-off' row, muted, with 'Reverse…' on it", async () => {
    mockEverything();
    vi.spyOn(api, "paymentsList").mockResolvedValue([
      {
        id: "wo-1", amount: 4.87, method: "write_off", status: "paid", note: null, paidAt: "2026-12-13T18:00:00.000Z", createdAt: "2026-12-13T18:00:00.000Z",
        payer: "customer", writeOffReason: "Small balance", writeOffBy: "Kyle", voidedAt: null,
      },
    ]);

    renderWithProviders(<FinancialsPage />);

    fireEvent.click(await screen.findByRole("button", { name: /payment ledger \(1\)/ }));
    expect(await screen.findByText("Write-off")).toBeInTheDocument();
    expect(screen.getByText(/Written off \$4\.87 · Small balance · .* · by Kyle/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reverse…" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Void…" })).not.toBeInTheDocument();
  });
});
