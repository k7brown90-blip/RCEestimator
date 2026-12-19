import type {
  ConfirmBookingResult,
  Account,
  AccountSummary,
  AssemblyTemplate,
  AvailabilityResponse,
  CalendarSchedule,
  CampaignArticle,
  CampaignBlock,
  CampaignOverview,
  CompanionSuggestion,
  CrmFollowUpsMetrics,
  CrmFunnelMetrics,
  CrmOverview,
  CrmFunnelReport,
  Customer,
  CustomerMatch,
  LeadMatch,
  EmailBouncePollResult,
  EmailBounceRow,
  EmailDeliveryRow,
  EmailStatus,
  Estimate,
  EstimateAssembly,
  FindingEvent,
  InvoiceSummary,
  JobSummary,
  Lead,
  LeadPipeline,
  LeadWriteInput,
  ModifierDef,
  MonthSchedule,
  PbAtomic,
  PbChainRow,
  PbComputeResponse,
  PbDifficulty,
  PbDraft,
  PbFinalizeResult,
  PbIssuedEstimate,
  WarrantyClaim,
  WarrantyClaimRef,
  PbNecCategory,
  PbOption,
  PbQuestion,
  PbReview,
  PbWalkthroughRow,
  Property,
  PropertyFinding,
  PropertyWriteInput,
  PurchaseOrderDetail,
  PurchaseOrderLine,
  PurchaseOrderSummary,
  ReceiptRecord,
  SearchResponse,
  ReviewReceiptRow,
  Balances,
  BankAccountView,
  BankClassifyInput,
  BankConfirmations,
  BankImportResult,
  BankLineView,
  BankStatementView,
  TreasurySettings,
  AdminLoginStatus,
  AgentAccessMode,
  AgentAccessState,
  AgentKeyActivity,
  AgentKeyCreateInput,
  AgentKeyPatchInput,
  AgentWebhooksResponse,
  AgentWebhooksSave,
  WebhookTestResult,
  HubDecision,
  HubNotifyResponse,
  HubPushKey,
  HubEventView,
  HubEventsConfig,
  HubEventsPage,
  AgentKeyView,
  AgentKeysData,
  SessionView,
  CrmLoginView,
  TreasurySweepRow,
  SweepView,
  CardSpendKind,
  CardSpendRow,
  CardSpendSyncResult,
  IssuingCardsResponse,
  OffCardMethod,
  TruckDetail,
  TruckRecord,
  TrucksResponse,
  InventoryItem,
  InventoryOverview,
  LandingDefaults,
  StockLevelView,
  StockMovementView,
  StockRequestView,
  ToolCondition,
  ToolDetail,
  ToolMovementView,
  ToolView,
  ConsumeLineInput,
  JobMaterialsView,
  MaterialSource,
  CardFeePending,
  MaterialsByMonth,
  MaterialRow,
  MaterialWithCompletion,
  OnHand,
  ScheduleJobResult,
  TechDayAvailability,
  Visit,
  WeekSchedule,
} from "./types";
import type { DraftOptionSet } from "../../../shared/estimateOptions";
import type { FinancingChoiceOption, FinancingPlan } from "../../../shared/financing";
import type { FinancingStatus } from "../../../shared/financingDisplay";
import type { QuoteRange } from "../../../shared/quoteMoney";
import type { WriteOffReasonKey } from "../../../shared/writeOff";
import type { NotPlacedScope } from "../../../shared/suggestedLines";
import type { CompletionEntryBody, CompletionLinesResponse, CompletionLineView, ReceiptReportOption } from "../../../shared/jobCompletion";
import type {
  ApprovalsResponse, AuditResponse, GroupChoices, HubBadge, ThreadDetail, ThreadsResponse, TimelineResponse,
} from "../../../shared/hub/views";
export type { CompletionEntryBody, CompletionLinesResponse, CompletionLineView, ReceiptReportOption };

const API_BASE = "/api";

// ─── Job photo gallery (2026-08-28) ───────────────────────────────────────────

export type PhotoTag = "before" | "after" | "assessment" | "reference";

export interface VisitPhotoMeta {
  id: string;
  mimeType: string;
  sizeBytes: number;
  caption: string | null;
  tag: PhotoTag | null;
  uploadedAt: string;
  technician?: { id: string; name: string } | null;
}

export interface PropertyPhotos {
  jobPhotos: Array<VisitPhotoMeta & {
    visitId: string;
    visitDate: string;
    purpose: string | null;
    jobType: string | null;
  }>;
  assessmentPhotos: Array<{
    id: string;
    mimeType: string;
    sizeBytes: number;
    uploadedAt: string;
    inspectionId: string;
    inspectionDate: string;
    visitId: string | null;
  }>;
}

// ─── Contacts, job lifecycle & financials (2026-08-25) ────────────────────────

export interface CustomerContact {
  id: string;
  customerId: string;
  label: string;
  email: string | null;
  phone: string | null;
  createdAt: string;
}

/**
 * One conversation with the customer, on the ACCOUNT (Kyle, 2026-10-01). `takenBy` is typed by
 * whoever took the call — there is no per-user identity behind the PIN, so the server never
 * invents one. `visit` is the job the note was tagged to, if any; null once that job is deleted
 * (the note itself survives on the account). `updatedAt > createdAt` means it was edited — the
 * server pins both to one instant at create, so the comparison is exact.
 */
export interface CustomerNote {
  id: string;
  customerId: string;
  visitId: string | null;
  body: string;
  takenBy: string;
  createdAt: string;
  updatedAt: string;
  visit: {
    id: string;
    jobType: string | null;
    purpose: string | null;
    visitDate: string;
    property: { addressLine1: string } | null;
  } | null;
}

export interface PurchaseOrderRow {
  id: string;
  /** PO-YYYY-NNNN (Kyle, 2026-09-09). */
  number: string;
  purpose: "truck_stock" | "warehouse" | "tool";
  status: "open" | "purchased" | "verified" | "closed" | "cancelled";
  supplier: string;
  sentAt: string | null;
  createdAt: string;
  receiptCount: number;
  /**
   * The money (Kyle, 2026-09-20). Same rule as jobCosting.ts's poMaterialByJob
   * — material/other card spend, non-ignored, plus the typed not-on-card
   * amount (null for a tool PO) — NOT PurchaseOrderSummary.cardTotal, which
   * sums every live charge regardless of kind.
   */
  cardTotal: number;
  offCardAmount: number | null;
  moneyTotal: number;
  /** Receipts carrying a photo or PDF — the proof. */
  proofCount: number;
  items: { name: string; qty: number; unit?: string; partNumber?: string }[];
}

export type PurchaseOrderLineInput = {
  itemId?: string | null;
  name: string;
  qty: number;
  unit?: string | null;
  partNumber?: string | null;
  unitCost?: number | null;
};

export interface FinancialsSummary {
  year: number;
  stripeConfigured: boolean;
  /** Stripe fees (Build 5): false + reason when the key cannot read balance transactions. */
  feesAvailable?: boolean;
  feesReason?: string | null;
  /** Hours counted in payroll with no rate on file — they cost $0 and the P&L says so (rule 6). */
  payrollUnratedHours?: number;
  /** stripeFees is Stripe's processing fee for the month — its own column, and inside expenses. Collected stays gross. */
  /**
   * Expenses = card charges + typed not-on-card P.O. amounts + bills + Stripe fees (Kyle, 2026-09-19)
   * + payroll (Kyle, 2026-09-20: wages + commissions from the hours ledger, in the month worked). Net is the number.
   * payroll is its own column AND inside expenses, like stripeFees.
   */
  /**
   * bank (2026-09-21): statement lines Kyle classified as expenses — ACH, autopay, checks out of
   * Chase. Its own column AND inside expenses, like stripeFees and payroll. A transfer or an
   * already-counted line is not here.
   */
  /** synchronyCuts (2026-10-09): what Synchrony kept from financed balances — inside expenses, like stripeFees; its own category row. */
  months: { month: number; invoiced: number; collected: number; /** Written off that month (2026-12-13) — its own figure, never in collected. */ writtenOff?: number; stripeFees: number; synchronyCuts?: number; payroll: number; bank: number; expenses: number; net: number }[];
  totals: { invoiced: number; collected: number; writtenOff?: number; stripeFees: number; synchronyCuts?: number; payroll: number; bank: number; expenses: number; net: number };
  /** "Written off this month / this year" (2026-12-13): the selected year's total, and this calendar month's ONLY when the year is the current one (null for a past year, which shows no month tile). Never part of collected. */
  writtenOff?: { thisMonth: number | null; thisYear: number };
  expensesByCategory: { category: string; monthly: number[]; total: number }[];
  /** The bank queue: lines nobody has classified are NOT in Expenses yet, and the P&L says so. */
  bank?: { accounts: number; unclassified: number; unclassifiedOut: number; lastImportAt: string | null };
  /** The Materials card (Kyle, 2026-09-09, Build 4): bought / used / inventory value per month. */
  materials?: Omit<MaterialsByMonth, "year">;
}

export interface JobProfitRow {
  visitId: string;
  customer: string;
  customerId: string;
  propertyId: string;
  address: string;
  jobType: string | null;
  status: string;
  completedAt: string | null;
  quoted: number | null;
  materialSpend: number;
  /** "po" when the job's P.O.s carry money, else "none" (Kyle, 2026-09-19). */
  materialSource?: MaterialSource;
  laborHours: number;
  laborCost: number;
  /** Synchrony's cut and card processing fees (Kyle, 2026-10-09, ruling 6) — inside both margins. Optional so an older server build parses. */
  synchronyCut?: number;
  cardFees?: number;
  cardFeesPending?: CardFeePending[];
  marginBeforeLabor: number | null;
  margin: number | null;
}

/** One receipt on a job (Kyle, 2026-09-07 — Financials job drill-down). Bytes are fetched separately. */
export interface JobReceiptRow {
  id: string;
  vendor: string | null;
  category: string;
  amount: number;
  status: string;
  source: string;
  receivedAt: string;
  hasImage: boolean;
  imageMime: string | null;
  lineItems: { name?: string; qty?: number; unit?: string; unitCost?: number }[];
}

export interface ReceiptInsights {
  year: number;
  receiptsParsed: number;
  topItems: { name: string; receipts: number; totalQty: number; avgUnitCost: number | null; vendors: string[] }[];
  priceDrift: { receiptItem: string; bookItem: string; supplier: string; bookCost: number; receiptAvgCost: number; driftPct: number }[];
}

export interface CompanyBillRow {
  id: string;
  name: string;
  category: string;
  amount: number;
  cadence: "one_time" | "weekly" | "monthly" | "quarterly" | "annual";
  billDate?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  notes?: string | null;
  createdAt: string;
}

/** One row of "Signed — awaiting deposit" (GET /jobs/awaiting-deposit). `visitId` is the id the job drawer opens with. */
export interface AwaitingDepositJob {
  visitId: string;
  customerId: string;
  customerName: string;
  propertyId: string;
  address: string;
  jobType: string | null;
  purpose: string | null;
  estimateNumber: string;
  /** The customer's financing choice or the office's verification (Kyle, 2026-11-28, Tier 4); null when they have chosen nothing. */
  financing?: FinancingStatus | null;
}

export interface NextStepJob {
  visitId: string;
  customerId: string;
  customerName: string;
  propertyId: string;
  address: string;
  jobType: string | null;
  purpose: string | null;
  completedAt: string | null;
}

/**
 * What the "Email the customer" request carries (POST /customer-emails; server: services/customerEmail.ts).
 * The estimate-only fields are shared/estimateEmail.ts's - the same body the field app builds.
 */
export interface CustomerEmailInput {
  kind: "invoice" | "deposit" | "financing" | "estimate" | "review" | "receipt";
  /** invoice / deposit / financing / estimate / receipt. */
  estimateId?: string;
  /** review: the job's Visit.id. */
  visitId?: string;
  to?: string | null;
  cc?: string[];
  /** The optional note - the screens call it "Note". */
  message?: string | null;
  photoIds?: string[];
  attachHealthReport?: boolean;
  attachGeneratorReport?: boolean;
  includeFinancingLink?: boolean;
  /**
   * receipt only (Kyle, 2026-10-29): the report ids to attach - "completion", "health:<id>",
   * "generator:<id>", "diagnostic:<id>" - exactly the `id`s of PaymentInfo.email.reports. A report
   * that is not this job's or cannot be produced refuses the whole send with the reason.
   */
  reports?: string[];
}

export interface CustomerEmailSent {
  sent: true;
  kind: CustomerEmailInput["kind"];
  to: string;
  cc?: string[];
  /** invoice / deposit: the dollars that were owed in the email. */
  amount?: number;
  /** invoice: it went out in the reminder voice (and stamped the reminder clock). */
  reminder?: boolean;
  /**
   * estimate: which estimate the email was FOR. When the send saved the draft first (`savedFirst`,
   * Kyle 2026-11-27 "email sends what is on screen") that can be a NEW revision, so a screen
   * re-points at `estimateId`; `replacedInPlace` says the save kept the same row and link.
   */
  estimateId?: string;
  number?: string;
  revision?: number;
  savedFirst?: boolean;
  replacedInPlace?: boolean;
}

/**
 * What a host's `onSent` hears about the estimate an email was for (CustomerEmailSent's estimate fields).
 * `message` is the line the panel itself showed ("Saved your changes and emailed ..."), and `failed` says
 * it is the refusal of a send that saved and then did not go. A host that RE-POINTS at another estimate
 * (a new revision) loses the panel's own line with the remount, so it shows `message` itself.
 */
export type EmailSentInfo = Pick<CustomerEmailSent, "estimateId" | "number" | "revision" | "savedFirst" | "replacedInPlace"> & {
  message?: string;
  failed?: boolean;
};

export interface PaymentInfo {
  /** The ROOT invoice (2026-09-20) — a change order's money answers about the invoice it joined. */
  estimateId: string;
  number: string;
  billedTotal: number;
  depositDue: number;
  /** False = no deposit on this invoice; nothing gates scheduling (Kyle, 2026-09-20). */
  depositRequired: boolean;
  /** The root first, then its signed change orders — listed beneath the total. */
  documents: { id: string; number: string; revision: number; title: string; kind: "invoice" | "change_order"; signedAt: string | null; billedTotal: number; depositRequired: boolean }[];
  depositPaid: number;
  totalPaid: number;
  /** What is OWED: billedTotal + the financing fee (when one is applied) − totalPaid. */
  balance: number;
  /** billedTotal − totalPaid — the figure the financing fee is worked on. Optional so an older server build parses. */
  balanceBeforeFee?: number;
  /**
   * The financing fee applied to this invoice (Kyle, 2026-10-08, decisions 7, 8, 12), or null.
   * Dollars only — no plan rate ever reaches this app. `locked` = a Synchrony payment is recorded
   * against it, so it can only come off by voiding that payment.
   */
  financingFee?: FinancingFeeView | null;
  /**
   * Where the job's financing stands (Kyle, 2026-11-28, Tier 4): the customer's choice until the
   * office verifies it, then the verification. Null when nothing was chosen or verified.
   */
  financingStatus?: FinancingStatus | null;
  depositSatisfied: boolean;
  /** The HOMEOWNER is paid up; the warranty share may still be open (Kyle, 2026-09-10). */
  paidInFull: boolean;
  /**
   * WRITE-OFFS (2026-12-13): the live write-off rows' total. `totalPaid` and `balance` are SETTLEMENT figures that include it, so what the
   * customer actually paid is `totalPaid - writtenOff`. Optional so an older server build parses.
   */
  writtenOff?: number;
  /** Paid up BECAUSE of a write-off: reads "Closed — written off", never "Paid in full". */
  closedByWriteOff?: boolean;
  /** Both payers paid up. */
  fullyPaid?: boolean;
  payUrl: string;
  depositPayUrl: string;
  stripeConfigured: boolean;
  /**
   * Who the "Email the customer" panel on the payment card writes to (2026-10-27): the account, the
   * address on file, and the job with its status. Null/absent from an older server build.
   */
  email?: {
    customerId: string;
    customerEmail: string | null;
    jobId: string | null;
    jobStatus: string | null;
    reviewRequestedAt: string | null;
    /**
     * What is on file for the job, for the receipt's "Attach reports" list (2026-10-29). Absent from
     * an older server build. Completion comes first; `available: false` rows are shown greyed with
     * `blockedReason` (e.g. "No lines are written up yet").
     */
    reports?: ReceiptReportOption[];
  } | null;
  payments: {
    id: string; amount: number; method: string; kind: string; status: string; paidAt: string | null;
    /** "customer" | "warranty" (Kyle, 2026-09-10). */
    payer?: string;
    checkNumber?: string | null;
    /** A write-off row's own words (2026-12-13): the reason, who wrote it off, the optional note. Null on every other row. */
    note?: string | null;
    writeOffReason?: string | null;
    writeOffBy?: string | null;
    /** Voided (Kyle, 2026-10-08): still listed, struck through, counted nowhere. */
    voidedAt?: string | null;
    voidReason?: string | null;
    /** A Synchrony row (2026-10-09): the plan, the authorization number, what landed net and Synchrony's cut. */
    financingPlanNumber?: string | null;
    financingAuthNumber?: string | null;
    financingNet?: number | null;
    financingCut?: number | null;
    /** A card refund recorded from Stripe (2026-10-09, ruling 7): how much went back and when. The row stays listed. */
    refundedAmount?: number;
    refundedAt?: string | null;
    refunds?: PaymentRefundRow[];
  }[];
  /** Home-warranty coverage (Kyle, 2026-09-09): already off billedTotal, which is the homeowner share. */
  warrantyCovered?: number;
  warrantyClaim?: WarrantyClaimRef | null;
  /** The warranty company's side of the account (Kyle, 2026-09-10): covered, paid, balance, and the claim with its dates. */
  warranty?: { covered: number; paid: number; balance: number; claim: WarrantyClaim } | null;
}

/** The financing fee on an invoice, as the payment panel shows it (services/financingFee.ts). Dollars, no rate. */
export interface FinancingFeeView {
  id: string;
  planNumber: string;
  planDescription: string;
  fee: number;
  feeBase: number;
  appliedAt: string;
  locked: boolean;
  lockedByPaymentId: string | null;
  /** Kyle, 2026-11-28: the option the office verified, the Synchrony approval number, who and when. Null on a fee that predates them. */
  option?: FinancingChoiceOption | null;
  approvalNumber?: string | null;
  verifiedAt?: string | null;
  verifiedBy?: string | null;
  /** The "Deposit discount (3%)" taken off with the deposit option, dollars; 0 otherwise. */
  depositDiscount?: number;
}

/** What "Verify financing" shows: the customer's choice, and each plan's figures for each option. */
export interface FinancingOptions {
  estimateId: string;
  number: string;
  /** What remains owing before any fee - the figure the fee is worked on. */
  balance: number;
  /** Why financing cannot be verified at all right now (paid in full, already verified) - null when it can. */
  blockedReason: string | null;
  /** Why "with deposit" cannot be verified yet (the deposit is not collected) - null when it can. The no-deposit option never waits on this. */
  withDepositBlockedReason: string | null;
  applied: FinancingFeeView | null;
  /** The customer's choice (or the office's), prefilled into the form. */
  choice: FinancingStatus | null;
  options: {
    planNumber: string;
    description: string;
    withDeposit: { fee: number; discount: number; financed: number };
    noDeposit: { fee: number; financed: number };
  }[];
}

export interface PaymentRow {
  id: string;
  amount: number;
  method: string;
  status: string;
  note: string | null;
  paidAt: string | null;
  createdAt: string;
  customer?: { id: string; name: string } | null;
  /** "customer" | "warranty" (Kyle, 2026-09-10). */
  payer?: string;
  checkNumber?: string | null;
  /** Voided (Kyle, 2026-10-08, decision 11): the row stays, struck through, and counts nowhere. */
  voidedAt?: string | null;
  voidedBy?: string | null;
  voidReason?: string | null;
  /** A write-off row (2026-12-13): the reason, who wrote it off. Null on every other row. */
  writeOffReason?: string | null;
  writeOffBy?: string | null;
  /** A Synchrony row (2026-10-09): plan, authorization number, net funded and Synchrony's cut. */
  financingPlanNumber?: string | null;
  financingAuthNumber?: string | null;
  financingNet?: number | null;
  financingCut?: number | null;
  /** A card refund recorded from Stripe (2026-10-09, ruling 7): how much went back and when. The row stays listed; collected = amount − refundedAmount. */
  refundedAmount?: number;
  refundedAt?: string | null;
  refunds?: PaymentRefundRow[];
}

/** One Stripe refund against a card payment (2026-10-09, ruling 7) — written only by the Stripe webhook. */
export interface PaymentRefundRow {
  id: string;
  stripeRefundId: string;
  amount: number;
  /** Stripe's: pending | succeeded | failed | canceled. Only succeeded counts. */
  status: string;
  reason: string | null;
  refundedAt: string;
}

/** One row of GET /warranty-receivables (Kyle, 2026-09-10): the warranty company's open money. */
export interface WarrantyReceivableRow {
  estimateId: string;
  number: string;
  title: string;
  account: { id: string; name: string };
  signedAt: string | null;
  company: string;
  claimNumber: string;
  authNumber: string | null;
  covered: number;
  paid: number;
  balance: number;
  lastPaidAt: string | null;
  submittedAt: string | null;
  expectedAt: string | null;
  approvedAt: string | null;
  receivedAt: string | null;
  depositedAt: string | null;
  checkNumber: string | null;
  daysOutstanding: number;
  status: "not submitted" | "submitted" | "overdue" | "paid";
}

export interface WarrantyReceivables {
  rows: WarrantyReceivableRow[];
  totals: { count: number; open: number; overdue: number; covered: number; paid: number; balance: number };
}

/**
 * The visit modes the server will accept (`POST /visits`, zod enum in app.ts).
 *
 * Typed as a union rather than `string` because it was `string`: AccountDetailPage sent
 * `mode: "onsite"`, the compiler was satisfied, and "Schedule a visit" answered 400 every
 * time anyone pressed it. `tests/visitModes.test.ts` keeps this list equal to the server's.
 */
export const VISIT_MODES = ["new_construction", "remodel", "service_diagnostic", "maintenance"] as const;
export type VisitMode = (typeof VISIT_MODES)[number];

function withDateRange(path: string, range?: { startDate?: string; endDate?: string }) {
  const search = new URLSearchParams();
  if (range?.startDate) search.set("startDate", range.startDate);
  if (range?.endDate) search.set("endDate", range.endDate);
  const query = search.toString();
  return query ? `${path}?${query}` : path;
}

/**
 * An error that kept the response body.
 *
 * Most failures only need their message rendered, but some are a question rather
 * than a fault — the duplicate-account 409 hands back the accounts it matched so
 * the caller can offer them.
 */
export class ApiError extends Error {
  status?: number;
  body?: Record<string, unknown>;
}

/**
 * "Email: Invalid email" out of a Zod `flatten()` body, or null when the refusal is not a
 * field-level one. `formErrors` (whole-body complaints) ride along after the fields.
 */
function fieldMessage(body: Record<string, unknown> | undefined): string | null {
  const details = body?.details as { fieldErrors?: Record<string, string[]>; formErrors?: string[] } | undefined;
  if (!details) return null;
  const label = (field: string) => field.charAt(0).toUpperCase() + field.slice(1).replace(/([A-Z])/g, " $1").toLowerCase();
  const parts = Object.entries(details.fieldErrors ?? {})
    .filter(([, messages]) => messages?.length)
    .map(([field, messages]) => `${label(field)}: ${messages[0]}`);
  for (const formError of details.formErrors ?? []) parts.push(formError);
  return parts.length > 0 ? parts.join(" · ") : null;
}

const sessionToken = () =>
  (typeof localStorage !== "undefined" ? localStorage.getItem("rce_token") : null);

/**
 * Fetch a binary resource that sits behind the session, as an object URL.
 *
 * A browser will not attach an Authorization header to `<img src>` or a plain
 * link, so anything protected has to be fetched properly and handed to the DOM
 * as a blob. Doing it any other way means putting the session token in the URL,
 * where it ends up in server logs and browser history.
 *
 * The caller owns the returned URL and must revokeObjectURL it.
 */
export async function fetchProtectedObjectUrl(path: string): Promise<string> {
  const token = sessionToken();
  const response = await fetch(`${API_BASE}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) {
    throw new ApiError(`Could not load ${path} (${response.status})`);
  }
  return URL.createObjectURL(await response.blob());
}

/**
 * Fetch a server-rendered HTML document that sits behind the session. (P028)
 *
 * `request<T>` assumes JSON; the customer view is HTML on purpose — it is the SAME document the
 * emailed link serves, and re-rendering it in React would create a second place for hours to
 * leak into. So this returns the text as-is for the signing screen to display in a sandboxed
 * iframe.
 */
/** What saving Settings -> Purchasing "Sales tax rate (%)" did to the price book (server: priceBookTaxReprice.ts). */
export type TaxRepriceOutcome =
  | {
      status: "repriced" | "current" | "skipped_no_saved_rate";
      previousRate: number | null;
      newRate: number | null;
      itemsRepriced: number;
      assembliesRepriced: number;
      editsWritten: number;
      handPriced: Array<{ itemId: string; description: string | null; why: string }>;
      handPricedCount: number;
      openDrafts: number;
    }
  | { status: "failed"; reason: string };

// ─── Price Book editor payloads (the app is the book — 2026-08-30) ───────────
export interface PbCatalogAtomic {
  itemId: string;
  description: string | null;
  category: string | null;
  subCategory: string | null;
  unitLabel: string | null;
  sector: string | null;
  rowType: string | null;
  notes: string | null;
  companyCost: number | null;
  /** companyCost with the sales tax in it (Kyle, 2026-11-24, "Tax in sell, all items"). Null: no cost, or a hand-set price the tax reprice left alone. */
  companyCostWithTax?: number | null;
  companyPrice: number | null;
  markupTier: string | null;
  laborNormal: number | null;
  laborDifficult: number | null;
  laborVeryDifficult: number | null;
  sellNormal: number | null;
  sellDifficult: number | null;
  sellVeryDifficult: number | null;
  source: string | null;
  retiredAt: string | null;
  /** "E" | "C" | "M" | null — per-unit/hundred/thousand. Needed client-side only for the
   * assembly component picker's live labour preview (mirrors laborHoursFor's own divisor use). */
  laborUnitDivisor?: number | null;
  /** Where the hours came from ("E [NECA 2019-20 p.179, ...]" for an agent's item); shared/priceBookLaborSource.ts reads it as the item's "Labour source". */
  laborUnitBasisRaw?: string | null;
}

export interface PbCatalogEdit {
  id: string;
  itemId: string;
  field: string;
  oldValue: string | null;
  newValue: string | null;
  editedBy: string;
  note: string | null;
  createdAt: string;
}

export type PbCatalogPatch = Partial<{
  description: string;
  category: string;
  subCategory: string | null;
  unitLabel: string | null;
  notes: string | null;
  sector: string | null;
  rowType: string;
  companyCost: number | null;
  laborNormal: number | null;
  laborDifficult: number | null;
  laborVeryDifficult: number | null;
}>;

export interface PbCatalogCreate {
  itemId?: string | null;
  idPrefix?: string | null;
  description: string;
  category: string;
  subCategory?: string | null;
  unitLabel?: string | null;
  sector?: string | null;
  rowType: string;
  companyCost?: number | null;
  laborNormal?: number | null;
  laborDifficult?: number | null;
  laborVeryDifficult?: number | null;
  notes?: string | null;
}

// ─── Assemblies (2026-09-12, barcode/materials plan Unit 1) ─────────────────
// An assembly IS a PriceBookAtomic row (rowType "ASSEMBLY") plus a component list — see
// src/services/priceBookAssembly.ts. Cost and (non-overridden) labour are server-derived from
// components; these types describe that contract, not a separate model.

export type PbLaborTier = "laborNormal" | "laborDifficult" | "laborVeryDifficult";

export interface PbAssemblyComponentInput {
  childItemId: string;
  quantity: number;
}

export interface PbAssemblyCreate {
  itemId?: string | null;
  idPrefix?: string | null;
  description: string;
  category: string;
  subCategory?: string | null;
  unitLabel?: string | null;
  notes?: string | null;
  components: PbAssemblyComponentInput[];
  /** Explicit tier overrides. Absent tiers default to the server's auto-sum. */
  laborOverrides?: Partial<Record<PbLaborTier, number>>;
}

// ─── Edit an assembly after it is created (2026-09-16, barcode/materials plan Unit 4) ───────
// GET .../assemblies/:itemId (getAssemblyDetail, priceBookAssembly.ts:453) returns these shapes.
// `components[].child` is a NARROWER select than PbCatalogAtomic — only the fields the rollup
// and the drawer's read-only preview need.

export interface PbAssemblyComponentChild {
  itemId: string;
  description: string | null;
  unitLabel: string | null;
  companyCost: number | null;
  laborNormal: number | null;
  laborDifficult: number | null;
  laborVeryDifficult: number | null;
  laborUnitDivisor: number | null;
  rowType: string | null;
}

export interface PbAssemblyComponentRow {
  id: string;
  parentItemId: string;
  childItemId: string;
  quantity: number;
  child: PbAssemblyComponentChild;
}

export interface PbTierRollup {
  /** Null when incomplete — never a summed zero. */
  value: number | null;
  complete: boolean;
  missingItemIds: string[];
}

export interface PbComponentRollup {
  companyCost: number | null;
  costComplete: boolean;
  unpricedComponentItemIds: string[];
  labor: Record<PbLaborTier, PbTierRollup>;
}

export interface PbEffectiveLaborTier {
  value: number | null;
  overridden: boolean;
  /** Only present when overridden AND the live component total differs from the stored value. */
  driftFromComputed: number | null;
}

export interface PbAssemblyDetail {
  atomic: PbCatalogAtomic;
  components: PbAssemblyComponentRow[];
  rollup: PbComponentRollup;
  labor: Record<PbLaborTier, PbEffectiveLaborTier>;
}

// ─── The material database (2026-09-12, barcode/materials plan Unit 2/6) ────
// See src/services/materials.ts. `MaterialPromoteInput` mirrors PromoteMaterialInput there —
// creating a brand-new price book item for a material with no counterpart in the book.

export interface MaterialPromoteInput {
  description: string;
  category: string;
  subCategory?: string | null;
  unitLabel?: string | null;
  sector?: string | null;
  rowType: string;
  laborNormal?: number | null;
  laborDifficult?: number | null;
  laborVeryDifficult?: number | null;
  notes?: string | null;
  itemId?: string | null;
  idPrefix?: string | null;
  companyCost?: number | null;
}

async function requestHtml(path: string): Promise<{ html: string; figuresKey: string | null }> {
  const token = sessionToken();
  const response = await fetch(`${API_BASE}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) {
    throw Object.assign(new ApiError(`Could not load the estimate (${response.status})`), {
      status: response.status,
    });
  }
  // X-Figures-Key: the server's fingerprint of the document it just rendered (customer-view only).
  return { html: await response.text(), figuresKey: response.headers.get("X-Figures-Key") };
}

/**
 * Sliding session renewal (Kyle, 2026-11-15: "continual access to the CRM"). The login token lasts
 * 8 hours; a session in use trades it for a fresh one once it is more than halfway through its
 * life, so work in progress is never locked out. An untouched session still expires and the 401
 * path below sends it to /login as before.
 *
 * Raw fetch, never `request`, so it cannot recurse into itself. Single-flight: concurrent requests
 * share one refresh. Any failure is silent — the old token is still valid at half-life, and a truly
 * expired one is handled by the ordinary 401 path. The token goes in the Authorization header only,
 * and is never logged.
 */
let refreshInFlight: Promise<void> | null = null;

function tokenIsPastHalfLife(token: string): boolean {
  try {
    const payload = token.split(".")[1];
    if (!payload) return false;
    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const claims = JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="))) as {
      iat?: unknown;
      exp?: unknown;
    };
    if (typeof claims.iat !== "number" || typeof claims.exp !== "number") return false;
    const nowSeconds = Date.now() / 1000;
    return nowSeconds >= claims.iat + (claims.exp - claims.iat) / 2;
  } catch {
    return false;
  }
}

function refreshSessionIfNeeded(token: string | null): void {
  if (!token || refreshInFlight || !tokenIsPastHalfLife(token)) return;
  refreshInFlight = (async () => {
    try {
      const response = await fetch(`${API_BASE}/auth/refresh`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) return;
      const body = (await response.json()) as { token?: unknown };
      // Only replace the token we refreshed from. If the session was ended meanwhile (a 401
      // removed it) or replaced by a new login, leave that alone.
      if (typeof body.token === "string" && localStorage.getItem("rce_token") === token) {
        localStorage.setItem("rce_token", body.token);
      }
    } catch {
      // Silent: the normal 401 path still handles a genuinely expired session.
    } finally {
      refreshInFlight = null;
    }
  })();
}

/**
 * The same Authorization header every request carries, and the same sliding renewal, for the one caller that
 * cannot use `request`: the live Messages stream (lib/hubStream.ts reads a fetch body, and an EventSource cannot
 * send a header). The token goes in the header only, never in a URL.
 */
export function authHeaders(): Record<string, string> {
  const token = sessionToken();
  refreshSessionIfNeeded(token);
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** The API's base path, for the stream. */
export const apiBase = (): string => API_BASE;

/** Exported for the commercial module (pages/commercial/commercialApi.ts), which keeps its own calls out of this file. */
export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const token = sessionToken();
  refreshSessionIfNeeded(token);
  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers ?? {}),
    },
  });

  if (!response.ok) {
    if (response.status === 401) {
      localStorage.removeItem("rce_token");
      window.location.href = "/login";
      throw new Error("Session expired");
    }
    const text = await response.text();
    if (text) {
      let parsedError: string | undefined;
      let body: Record<string, unknown> | undefined;
      try {
        const parsed = JSON.parse(text) as { error?: string; details?: unknown };
        body = parsed as Record<string, unknown>;
        if (parsed.error) {
          parsedError = parsed.error;
        }
      } catch {
        // Non-JSON error body; fall back to plain text
      }

      // Some refusals carry data the UI needs to act on rather than just
      // display — the duplicate-account 409 returns the matching accounts so the
      // picker can open. The message alone would throw that away.
      //
      // A validation refusal names the boxes that failed (2026-09-22): "Validation failed" on its
      // own is unactionable, so the fields ride in the message — "Email: Invalid email".
      throw Object.assign(new ApiError(fieldMessage(body) ?? parsedError ?? text), {
        status: response.status,
        body,
      });
    }
    throw Object.assign(new ApiError(`Request failed: ${response.status}`), { status: response.status });
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const successText = await response.text();
  if (!successText) {
    return undefined as T;
  }

  return JSON.parse(successText) as T;
}

export const api = {
  // ─── Feedback ────────────────────────────────────────────────────────
  sendFeedback: (input: { message: string; page?: string }) =>
    request<{ ok: boolean }>("/feedback", { method: "POST", body: JSON.stringify(input) }),

  jobs: (params?: { archived?: boolean }) => {
    const suffix = params?.archived === undefined ? "" : `?archived=${params.archived}`;
    return request<JobSummary[]>(`/jobs${suffix}`);
  },

  // The Invoices tab (Kyle, 2026-08-26) — every signed estimate with its money rolled up.
  invoices: () => request<InvoiceSummary[]>("/invoices"),

  // ── Bounced emails (Kyle, 2026-09-09: "My emails are not getting to the clients") ──
  emailBounces: (unresolvedOnly = true) =>
    request<EmailBounceRow[]>(`/email-bounces${unresolvedOnly ? "?unresolved=1" : ""}`),
  resolveEmailBounce: (id: string, note: string | null) =>
    request<EmailBounceRow>(`/email-bounces/${id}/resolve`, { method: "POST", body: JSON.stringify({ note }) }),
  /** "Check now" — runs the mailbox poll on demand and returns the counts. */
  pollEmailBounces: () => request<EmailBouncePollResult>("/email-bounces/poll", { method: "POST" }),

  // ── Transactional email delivery (Kyle, 2026-09-09: Resend first, Gmail fallback) ──
  /** Which pipe customer email leaves through, whether the webhook is verified, the last 24 h by status. */
  emailStatus: () => request<EmailStatus>("/email-status"),
  /** Every customer email about an estimate, a visit, a lead, or an account, newest first. */
  emailDeliveries: (q: { estimateId?: string; visitId?: string; leadId?: string; customerId?: string; limit?: number } = {}) => {
    const p = new URLSearchParams();
    if (q.estimateId) p.set("estimateId", q.estimateId);
    if (q.visitId) p.set("visitId", q.visitId);
    if (q.leadId) p.set("leadId", q.leadId);
    if (q.customerId) p.set("customerId", q.customerId);
    if (q.limit) p.set("limit", String(q.limit));
    const qs = p.toString();
    return request<EmailDeliveryRow[]>(`/email-deliveries${qs ? `?${qs}` : ""}`);
  },
  /**
   * The single free-form send (2026-09-20 communications build): "Follow ups can be done by
   * sending an email straight from the CRM." `to: null` uses the record's own primary email.
   */
  sendRecordEmail: (input: { target: "lead" | "account" | "job"; id: string; to?: string | null; cc?: string[]; subject: string; body: string; estimateId?: string }) =>
    // The AI admin's session sends through the one agent send (Kyle 2026-11-24, no check-ins); a guard that refuses answers 409 with the reason.
    request<{ sent: boolean; drafted?: boolean; messageId?: string; to: string; cc?: string[]; suppressed: boolean }>("/communications/email", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  /**
   * The Conversation's "Text the customer" box (Kyle 2026-11-26): one text to the record's phone on file, any lead or customer. STOP is the
   * only refusal; a text that does not go answers 409 with the reason (it is recorded in the conversation as "Not texted").
   */
  sendRecordText: (input: { target: "lead" | "account" | "job"; id: string; body: string; clientMessageId?: string }) =>
    request<{ sent: boolean; messageId: string }>("/communications/text", { method: "POST", body: JSON.stringify(input) }),

  // ─── Accounts ─────────────────────────────────────────────────────────────
  // The server exposes these under both /accounts and /customers (same handlers,
  // Prisma model is still Customer). The client speaks "account" throughout.
  accounts: () => request<Account[]>("/accounts"),
  account: (accountId: string) => request<Account>(`/accounts/${accountId}`),
  accountSummary: (accountId: string) => request<AccountSummary>(`/accounts/${accountId}/summary`),

  /** Take a stale estimate visit off the scheduling rail (Kyle, 2026-09-02). */
  archiveVisit: (visitId: string) =>
    request<{ archived: true }>(`/crm/visits/${visitId}/archive`, { method: "POST" }),
  createAccount: (input: { name: string; email?: string; phone?: string }) =>
    request<Account>("/accounts", { method: "POST", body: JSON.stringify(input) }),
  updateAccount: (
    accountId: string,
    input: { name?: string; email?: string | null; phone?: string | null; isTestAccount?: boolean },
  ) =>
    request<Account>(`/accounts/${accountId}`, { method: "PATCH", body: JSON.stringify(input) }),
  deleteAccount: (accountId: string) => request<void>(`/accounts/${accountId}`, { method: "DELETE" }),

  // The server still serves /customers for the voice agents and webhooks; the
  // CRM client speaks only "account".
  properties: () => request<Property[]>("/properties"),
  property: (propertyId: string) => request<Property>(`/properties/${propertyId}`),
  createProperty: (input: PropertyWriteInput & { customerId: string; name: string; addressLine1: string; city: string; state: string; postalCode: string }) =>
    request<Property>("/properties", { method: "POST", body: JSON.stringify(input) }),
  /** `customerId` moves an address between accounts — 409s once it has job history. */
  updateProperty: (propertyId: string, input: PropertyWriteInput) =>
    request<Property>(`/properties/${propertyId}`, { method: "PATCH", body: JSON.stringify(input) }),
  deleteProperty: (propertyId: string) => request<void>(`/properties/${propertyId}`, { method: "DELETE" }),
  updateSnapshot: (propertyId: string, input: {
    serviceSummary?: string;
    panelSummary?: string;
    groundingSummary?: string;
    wiringMethodSummary?: string;
    deficiencies?: string[];
  }) => request(`/properties/${propertyId}/snapshot`, { method: "PATCH", body: JSON.stringify(input) }),
  visits: () => request<Visit[]>("/visits"),
  visit: (visitId: string) => request<Visit>(`/visits/${visitId}`),
  createVisit: (input: { propertyId: string; customerId: string; mode: VisitMode; purpose?: string; notes?: string }) => request<Visit>("/visits", { method: "POST", body: JSON.stringify(input) }),
  updateVisit: (visitId: string, input: { mode?: string; purpose?: string; jobType?: string; notes?: string }) =>
    request<Visit>(`/visits/${visitId}`, { method: "PATCH", body: JSON.stringify(input) }),
  deleteVisit: (visitId: string) => request<void>(`/visits/${visitId}`, { method: "DELETE" }),
  /** Close out a consultation (estimate-stage visit): completed + archived in one act (Kyle, 2026-08-29). */
  completeConsultation: (visitId: string) =>
    request<{ completed: true; completedAt: string }>(`/visits/${visitId}/complete-consultation`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
  upsertCustomerRequest: (visitId: string, input: { requestText: string; urgency?: string }) => request(`/visits/${visitId}/customer-request`, { method: "POST", body: JSON.stringify(input) }),
  updateCustomerRequest: (visitId: string, input: { requestText: string; urgency?: string }) => request(`/visits/${visitId}/customer-request`, { method: "PATCH", body: JSON.stringify(input) }),
  addObservation: (visitId: string, input: { observationText: string; location?: string }) => request(`/visits/${visitId}/observations`, { method: "POST", body: JSON.stringify(input) }),
  updateObservation: (visitId: string, observationId: string, input: { observationText: string; location?: string }) => request(`/visits/${visitId}/observations/${observationId}`, { method: "PATCH", body: JSON.stringify(input) }),
  deleteObservation: (visitId: string, observationId: string) => request(`/visits/${visitId}/observations/${observationId}`, { method: "DELETE" }),
  addFinding: (visitId: string, input: { findingText: string; confidence?: string }) => request(`/visits/${visitId}/findings`, { method: "POST", body: JSON.stringify(input) }),
  updateFinding: (visitId: string, findingId: string, input: { findingText: string; confidence?: string }) => request(`/visits/${visitId}/findings/${findingId}`, { method: "PATCH", body: JSON.stringify(input) }),
  deleteFinding: (visitId: string, findingId: string) => request(`/visits/${visitId}/findings/${findingId}`, { method: "DELETE" }),
  addLimitation: (visitId: string, input: { limitationText: string }) => request(`/visits/${visitId}/limitations`, { method: "POST", body: JSON.stringify(input) }),
  updateLimitation: (visitId: string, limitationId: string, input: { limitationText: string }) => request(`/visits/${visitId}/limitations/${limitationId}`, { method: "PATCH", body: JSON.stringify(input) }),
  deleteLimitation: (visitId: string, limitationId: string) => request(`/visits/${visitId}/limitations/${limitationId}`, { method: "DELETE" }),
  addRecommendation: (visitId: string, input: { recommendationText: string; priority?: string }) => request(`/visits/${visitId}/recommendations`, { method: "POST", body: JSON.stringify(input) }),
  updateRecommendation: (visitId: string, recommendationId: string, input: { recommendationText: string; priority?: string }) => request(`/visits/${visitId}/recommendations/${recommendationId}`, { method: "PATCH", body: JSON.stringify(input) }),
  deleteRecommendation: (visitId: string, recommendationId: string) => request(`/visits/${visitId}/recommendations/${recommendationId}`, { method: "DELETE" }),
  createEstimate: (input: { visitId: string; propertyId: string; title: string; notes?: string }) => request<{ id: string }>("/estimates", { method: "POST", body: JSON.stringify(input) }),
  estimate: (estimateId: string) => request<Estimate>(`/estimates/${estimateId}`),
  deleteEstimate: (estimateId: string) => request(`/estimates/${estimateId}`, { method: "DELETE" }),
  createOption: (estimateId: string, input: { optionLabel: string; description?: string }) => request(`/estimates/${estimateId}/options`, { method: "POST", body: JSON.stringify(input) }),
  updateOption: (optionId: string, input: { optionLabel?: string; description?: string | null }) => request(`/options/${optionId}`, { method: "PATCH", body: JSON.stringify(input) }),
  deleteOption: (optionId: string) => request(`/options/${optionId}`, { method: "DELETE" }),
  addAssembly: (optionId: string, input: { assemblyTemplateId: string; location?: string; quantity?: number; parameters?: Record<string, unknown>; assemblyNotes?: string }) =>
    request<EstimateAssembly>(`/options/${optionId}/assemblies`, { method: "POST", body: JSON.stringify(input) }),
  updateAssembly: (assemblyId: string, input: { location?: string | null; quantity?: number; parameters?: Record<string, unknown> }) =>
    request<EstimateAssembly>(`/assemblies/${assemblyId}`, { method: "PATCH", body: JSON.stringify(input) }),
  deleteAssembly: (assemblyId: string) => request(`/assemblies/${assemblyId}`, { method: "DELETE" }),
  assemblySuggestions: (optionId: string, params: { assemblyTemplateId?: string; assemblyNumber?: number }) => {
    const search = new URLSearchParams();
    if (params.assemblyTemplateId) {
      search.set("assemblyTemplateId", params.assemblyTemplateId);
    }
    if (params.assemblyNumber !== undefined) {
      search.set("assemblyNumber", String(params.assemblyNumber));
    }
    const suffix = search.toString();
    return request<{ suggestions: CompanionSuggestion[] }>(`/options/${optionId}/assembly-suggestions${suffix ? `?${suffix}` : ""}`);
  },
  changeEstimateStatus: (estimateId: string, status: string) => request(`/estimates/${estimateId}/status`, { method: "POST", body: JSON.stringify({ status }) }),
  updateEstimateMarkup: (estimateId: string, input: { materialMarkupPct?: number; laborMarkupPct?: number }) => request(`/estimates/${estimateId}/markup`, { method: "PATCH", body: JSON.stringify(input) }),
  upsertPermitStatus: (estimateId: string, input: { required: boolean; permitType?: string; status: string; permitNumber?: string; cost?: number }) => request(`/estimates/${estimateId}/permit-status`, { method: "PUT", body: JSON.stringify(input) }),
  upsertInspectionStatus: (estimateId: string, input: { inspectionType: string; status: string; notes?: string; corrections?: string[] }) => request(`/estimates/${estimateId}/inspection-status`, { method: "PUT", body: JSON.stringify(input) }),
  generateProposal: (estimateId: string) => request<{ filePath: string; deliveryId: string }>(`/estimates/${estimateId}/proposals`, { method: "POST" }),
  sendProposal: (estimateId: string) => request<{ signUrl: string; documentId: string; emailSent: boolean }>(`/estimates/${estimateId}/send-proposal`, { method: "POST" }),
  generateWorkOrder: (estimateId: string) => request<{ filePath: string; documentId: string }>(`/estimates/${estimateId}/work-order`, { method: "POST" }),
  generateMaterialListDoc: (estimateId: string) => request<{ filePath: string; documentId: string }>(`/estimates/${estimateId}/material-list`, { method: "POST" }),
  materialList: (optionId: string) => request<{ optionLabel: string; items: Array<{ code: string; description: string; quantity: number; unit: string; unitCost: number }> }>(`/options/${optionId}/materials`),
  recordSignature: (estimateId: string, input: { signerName: string; signerEmail?: string; signatureData: string; consentText: string }) => request<{ id: string }>(`/estimates/${estimateId}/signatures`, { method: "POST", body: JSON.stringify(input) }),
  acceptProposal: (estimateId: string, input: { optionId: string; signatureId?: string; notes?: string; status?: "accepted" | "declined" }) => request(`/estimates/${estimateId}/acceptance`, { method: "POST", body: JSON.stringify(input) }),
  createChangeOrder: (estimateId: string, input: {
    parentOptionId: string;
    title: string;
    reason?: string;
    reasonType?: string;
    deltaLabor?: number;
    deltaMaterial?: number;
    deltaOther?: number;
    assembliesAdded?: unknown[];
  }) => request(`/estimates/${estimateId}/change-orders`, { method: "POST", body: JSON.stringify(input) }),
  assemblies: (params?: { query?: string; category?: string; tier?: string }) => {
    const search = new URLSearchParams();
    if (params?.query) search.set("query", params.query);
    if (params?.category) search.set("category", params.category);
    if (params?.tier) search.set("tier", params.tier);
    const suffix = search.toString() ? `?${search.toString()}` : "";
    return request<AssemblyTemplate[]>(`/assemblies${suffix}`);
  },
  // ─── Atomic Model ────────────────────────────────────────────────────────
  //
  // Re-pointed by P014 (T1): `/atomic-units` now reads the imported price book, so these return
  // `PbAtomic` — three published labour columns and a unit basis — not the legacy one-labour-
  // number `AtomicUnit`. The `tier` filter is gone: the workbook publishes no visibility tier
  // and the route now rejects the parameter rather than ignoring it.
  atomicUnits: (params?: { category?: string; search?: string; article?: string; limit?: number }) => {
    const search = new URLSearchParams();
    if (params?.category) search.set("category", params.category);
    if (params?.search) search.set("search", params.search);
    if (params?.article) search.set("article", params.article);
    if (params?.limit) search.set("limit", String(params.limit));
    const suffix = search.toString() ? `?${search.toString()}` : "";
    return request<{ atomics: PbAtomic[]; count: number; total: number; truncated: boolean }>(
      `/atomic-units${suffix}`
    );
  },
  atomicUnit: (code: string) => request<PbAtomic>(`/atomic-units/${code}`),
  modifiers: (appliesTo?: "ITEM" | "ESTIMATE") => {
    const suffix = appliesTo ? `?appliesTo=${appliesTo}` : "";
    return request<ModifierDef[]>(`/modifiers${suffix}`);
  },
  presets: () => request<Array<{ id: string; name: string; description?: string | null; category?: string | null; itemsJson: string }>>("/presets"),
  jobTypes: () => request<Array<{ id: string; name: string; description?: string | null }>>("/job-types"),
  // ─── Leads ────────────────────────────────────────────────────────────────
  // `pipeline` is the funnel filter behind the Leads tab; `status` is the older
  // per-lead state, kept because several callers still filter on it directly.
  leads: (params?: string | { status?: string; leadStatus?: string; pipeline?: LeadPipeline }) => {
    const normalized = typeof params === "string" ? { status: params } : params ?? {};
    const search = new URLSearchParams();
    if (normalized.status) search.set("status", normalized.status);
    if (normalized.leadStatus) search.set("leadStatus", normalized.leadStatus);
    if (normalized.pipeline) search.set("pipeline", normalized.pipeline);
    const query = search.toString();
    return request<Lead[]>(`/leads${query ? `?${query}` : ""}`);
  },
  /** One lead, for editing a single row instead of pulling the whole collection. */
  lead: (leadId: string) => request<Lead>(`/leads/${leadId}`),
  /**
   * Manual lead entry. `POST /crm/leads`, not `POST /leads` — the latter is the
   * intake webhook and is gated on a shared secret the browser cannot hold.
   */
  createLead: (input: LeadWriteInput) =>
    request<{ lead: Lead; matches: CustomerMatch[] }>("/crm/leads", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  updateLead: (leadId: string, input: LeadWriteInput) =>
    request<Lead>(`/leads/${leadId}`, { method: "PATCH", body: JSON.stringify(input) }),
  deleteLead: (leadId: string) =>
    request<void>(`/leads/${leadId}`, { method: "DELETE" }),
  /**
   * Convert. The optional body is how the duplicate picker answers the server's
   * 409: link to a chosen account and address, or confirm a genuinely new one.
   */
  convertLead: (
    leadId: string,
    input?: {
      customerId?: string;
      propertyId?: string;
      propertyName?: string;
      addressLine1?: string;
      addressLine2?: string | null;
      city?: string;
      state?: string;
      postalCode?: string;
      jurisdictionId?: string;
      createNewAccount?: boolean;
    },
  ) =>
    request<{ customer: Customer; property: Property | null; visit: Visit | null; lead: Lead }>(
      `/leads/${leadId}/convert`,
      { method: "PATCH", body: JSON.stringify(input ?? {}) },
    ),
  /**
   * Website booking chat (plan 2026-10-30): the lead's chat holds a slot on the calendar. ONE
   * operation — convert (same duplicate-account refusal as `convertLead`, same picker answer),
   * schedule the job at the held time, email the customer, copy the photos to the job.
   */
  confirmBooking: (
    leadId: string,
    input?: {
      customerId?: string;
      propertyId?: string;
      propertyName?: string;
      addressLine1?: string;
      addressLine2?: string | null;
      city?: string;
      state?: string;
      postalCode?: string;
      jurisdictionId?: string;
      createNewAccount?: boolean;
    },
  ) =>
    request<ConfirmBookingResult>(`/leads/${leadId}/confirm-booking`, { method: "POST", body: JSON.stringify(input ?? {}) }),
  /** Drop the chat's held slot from the calendar; the lead stays. */
  releaseHold: (leadId: string) =>
    request<{ released: true }>(`/leads/${leadId}/release-hold`, { method: "POST" }),
  /** Delete one of the homeowner's chat photos (and its id from the concerns that point at it). */
  deleteLeadPhoto: (leadId: string, photoId: string) =>
    request<{ deleted: true }>(`/leads/${leadId}/photos/${photoId}`, { method: "DELETE" }),
  /** A chat photo's bytes as an object URL (the session rides in a header, never the URL). The caller revokes it. */
  leadPhotoUrl: (leadId: string, photoId: string) =>
    fetchProtectedObjectUrl(`/leads/${leadId}/photos/${photoId}`),
  /** Accounts that might already be this caller — drives the duplicate picker. */
  customerMatches: (params: {
    phone?: string; email?: string; name?: string;
    /** Lead form only: also return accounts whose FULL name matches with no phone or email hit. */
    includeNameOnly?: boolean;
    /** Lead form only: also return open and lost leads that look like this one. */
    includeLeads?: boolean;
    /** The lead being edited, so it never lists itself. */
    excludeLeadId?: string;
  }) => {
    const search = new URLSearchParams();
    if (params.phone?.trim()) search.set("phone", params.phone.trim());
    if (params.email?.trim()) search.set("email", params.email.trim());
    if (params.name?.trim()) search.set("name", params.name.trim());
    if (params.includeNameOnly) search.set("includeNameOnly", "1");
    if (params.includeLeads) search.set("includeLeads", "1");
    if (params.excludeLeadId) search.set("excludeLeadId", params.excludeLeadId);
    // `leadMatches` is only filled when `includeLeads` was asked for (and absent from older mocks).
    return request<{ matches: CustomerMatch[]; leadMatches?: LeadMatch[] }>(`/crm/customer-matches?${search.toString()}`);
  },
  // ─── Calendar / Schedule ────────────────────────────────────────────────────
  weekSchedule: () => request<WeekSchedule>("/crm/schedule/week"),
  monthSchedule: (year: number, month: number) => request<MonthSchedule>(`/crm/schedule/month?year=${year}&month=${month}`),
  calendarAvailability: () => request<AvailabilityResponse>("/crm/schedule/availability"),
  /** Appointments from the DB plus unlinked Google events. `start`/`end` are YYYY-MM-DD, end inclusive. */
  calendarSchedule: (start: string, end: string) =>
    request<CalendarSchedule>(`/crm/schedule/calendar?start=${start}&end=${end}`),
  // ─── CRM Analytics ────────────────────────────────────────────────────────
  crmOverview: (range?: { startDate?: string; endDate?: string }) =>
    request<CrmOverview>(withDateRange("/crm/analytics/overview", range)),
  crmFunnel: (range?: { startDate?: string; endDate?: string }) =>
    request<CrmFunnelMetrics>(withDateRange("/crm/analytics/funnel", range)),
  crmFollowUps: () => request<CrmFollowUpsMetrics>("/crm/analytics/follow-ups"),
  /**
   * The four-phase funnel on its own (2026-09-20) — the same payload as `crmOverview().phases`.
   * The path still reads "win-loss" because that is the route that existed; what it returns is
   * no longer won-leads-over-lost-leads. `/crm/analytics/cycle-time` is gone with the legacy
   * Estimate model it read.
   */
  crmPhases: (range?: { startDate?: string; endDate?: string }) =>
    request<CrmFunnelReport>(withDateRange("/crm/analytics/win-loss", range)),
  // ─── Job Scheduling ──────────────────────────────────────────────────────
  scheduleJob: (jobId: string, input: { startDate: string; startTime?: string; endDate?: string; endTime?: string; technicianId?: string; helperTechnicianIds?: string[]; overrideCalendarConflict?: boolean }) =>
    request<ScheduleJobResult>(`/crm/jobs/${jobId}/schedule`, { method: "POST", body: JSON.stringify(input) }),
  // Per-tech busy blocks for one day — drives the scheduler's tech picker.
  // calendarAccessible=false means Google can't read that tech's calendar
  // (not shared), which the UI must show as a warning, never as "free".
  techAvailability: (date: string, opts?: { start?: string; durationMinutes?: number }) => {
    const query = new URLSearchParams({ date });
    if (opts?.start) query.set("start", opts.start);
    if (opts?.durationMinutes) query.set("durationMinutes", String(opts.durationMinutes));
    return request<{ date: string; techs: TechDayAvailability[] }>(`/crm/schedule/tech-availability?${query.toString()}`);
  },
  rescheduleJob: (jobId: string, input: { newStartDate: string; newStartTime?: string; endDate?: string; endTime?: string; reason: string; technicianId?: string; overrideCalendarConflict?: boolean }) =>
    request<ScheduleJobResult>(`/crm/jobs/${jobId}/reschedule`, { method: "POST", body: JSON.stringify(input) }),
  /** Ride along on an already-scheduled visit at the same account (Kyle, 2026-09-06). */
  coScheduleJob: (jobId: string, withJobId: string) =>
    request<{ scheduled: true; scheduledStart: string; scheduledEnd: string }>(`/crm/jobs/${jobId}/schedule-with`, { method: "POST", body: JSON.stringify({ withJobId }) }),
  cancelJob: (jobId: string, input: { reason: string }) =>
    request<{ jobId: string; cancelled: boolean }>(`/crm/jobs/${jobId}/cancel`, { method: "POST", body: JSON.stringify(input) }),
  // ─── Health Record (field inspection PWA) ─────────────────────────────────
  technicians: () => request<Technician[]>("/health-record-admin/technicians"),
  createTechnician: (input: { name: string; email?: string; phone?: string; employeeNumber?: string; role?: string }) =>
    request<Technician>("/health-record-admin/technicians", { method: "POST", body: JSON.stringify(input) }),
  updateTechnician: (
    technicianId: string,
    input: {
      name?: string; isActive?: boolean; rotateToken?: boolean; employeeNumber?: string | null;
      // Rates are typed by Kyle, never defaulted (2026-09-11). null = "rate not set".
      hourlyRate?: number | null; commissionPercent?: number | null;
    },
  ) =>
    request<Technician>(`/health-record-admin/technicians/${technicianId}`, { method: "PATCH", body: JSON.stringify(input) }),
  verifyTechCalendar: (technicianId: string) =>
    request<{ accessible: boolean; email: string | null }>(`/health-record-admin/technicians/${technicianId}/verify-calendar`, { method: "POST" }),
  assignTechnician: (visitId: string, input: { technicianId: string; role?: "primary" | "helper" }) =>
    request<VisitAssignment & CrewChangeNotes>(`/health-record-admin/visits/${visitId}/assign`, { method: "POST", body: JSON.stringify(input) }),
  visitAssignments: (visitId: string) => request<VisitAssignment[]>(`/health-record-admin/visits/${visitId}/assignments`),
  /** Make this assignment's technician the lead; the current lead becomes a helper (Kyle, 2026-11-15). */
  makeLeadAssignment: (assignmentId: string) =>
    request<VisitAssignment & CrewChangeNotes>(`/health-record-admin/assignments/${assignmentId}`, { method: "PATCH", body: JSON.stringify({ role: "primary" }) }),
  removeAssignment: (assignmentId: string) =>
    request<CrewChangeNotes & { removed?: boolean }>(`/health-record-admin/assignments/${assignmentId}`, { method: "DELETE" }),
  // ─── Job photo gallery (2026-08-28) ───────────────────────────────────────
  visitPhotos: (visitId: string) =>
    request<VisitPhotoMeta[]>(`/health-record-admin/visits/${visitId}/photos`),
  uploadVisitPhoto: (visitId: string, input: { dataUrl: string; caption?: string | null; tag?: PhotoTag | null }) =>
    request<VisitPhotoMeta>(`/health-record-admin/visits/${visitId}/photos`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  updateVisitPhoto: (photoId: string, input: { caption?: string | null; tag?: PhotoTag | null }) =>
    request<{ id: string; caption: string | null; tag: PhotoTag | null }>(
      `/health-record-admin/visit-photos/${photoId}`,
      { method: "PATCH", body: JSON.stringify(input) },
    ),
  deleteVisitPhoto: (photoId: string) =>
    request<{ deleted: true }>(`/health-record-admin/visit-photos/${photoId}`, { method: "DELETE" }),
  propertyPhotos: (propertyId: string) =>
    request<PropertyPhotos>(`/health-record-admin/properties/${propertyId}/photos`),
  customerInspections: (customerId: string) =>
    request<HealthInspectionSummary[]>(`/health-record-admin/customers/${customerId}/inspections`),
  /** Every electrical assessment at this address, across every visit — the property health record. */
  propertyInspections: (propertyId: string) =>
    request<HealthInspectionSummary[]>(`/health-record-admin/properties/${propertyId}/inspections`),
  visitInspections: (visitId: string) =>
    request<HealthInspectionSummary[]>(`/health-record-admin/visits/${visitId}/inspections`),
  /** Every circuit diagnostic run at this address, across every visit — the property health record. */
  propertyDiagnosticReports: (propertyId: string) =>
    request<{ reports: import("../../../shared/diagnostics").DiagnosticReportView[] }>(
      `/health-record-admin/properties/${propertyId}/diagnostic-reports`,
    ),
  /** Render a circuit diagnostic's PDF fresh (sends nothing); open it with `/documents/<id>/pdf`. */
  diagnosticReportPdf: (reportId: string) =>
    request<{ documentId: string }>(`/health-record-admin/diagnostic-reports/${reportId}/report`, { method: "POST", body: JSON.stringify({}) }),
  healthInspection: (inspectionId: string) =>
    request<HealthInspectionDetail>(`/health-record-admin/inspections/${inspectionId}`),
  reviewInspection: (inspectionId: string, input: { reviewedBy: string }) =>
    request<{ id: string; contractorReviewed: boolean; reviewedAt: string; reviewedBy: string }>(
      `/health-record-admin/inspections/${inspectionId}/review`,
      { method: "POST", body: JSON.stringify(input) },
    ),
  // Article 220 capacity checks were removed from the CRM 2026-08-02 — load
  // calculation is Health Report product surface (field PWA + demand-study
  // endpoints under /health-record-admin/capacity-checks), not CRM.
  // ─── Finding ledger ───────────────────────────────────────────────────────
  ledgerFindings: (params: { propertyId?: string; customerId?: string; track?: string; status?: string; needsCloseout?: boolean }) => {
    const query = new URLSearchParams();
    if (params.propertyId) query.set("propertyId", params.propertyId);
    if (params.customerId) query.set("customerId", params.customerId);
    if (params.track) query.set("track", params.track);
    if (params.status) query.set("status", params.status);
    if (params.needsCloseout) query.set("needsCloseout", "true");
    return request<PropertyFinding[]>(`/health-record-admin/findings?${query.toString()}`);
  },
  // Named `ledger*` throughout: `Finding` is also a visit-scoped observation on
  // the older estimate flow, and confusing the two would be expensive.
  ledgerFinding: (findingId: string) =>
    request<PropertyFinding & { events: FindingEvent[] }>(`/health-record-admin/findings/${findingId}`),
  /**
   * The owner's transitions. Resolving lives here and nowhere else — a
   * technician can claim a cure, but only the licence holder signs one.
   */
  updateLedgerFinding: (findingId: string, input: Record<string, unknown>) =>
    request<PropertyFinding>(`/health-record-admin/findings/${findingId}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),
  issueFindingCertificate: (input: {
    propertyId: string;
    findingIds: string[];
    track: "defect" | "upgrade";
    attestedBy: string;
    visitId?: string | null;
  }) =>
    request<{ documentId: string; pdfPath: string; findingIds: string[] }>(
      "/health-record-admin/findings/certificate",
      { method: "POST", body: JSON.stringify(input) },
    ),
  issueFindingDeclination: (input: { propertyId: string; findingIds: string[]; preparedBy: string }) =>
    request<{ documentId: string; pdfPath: string }>(
      "/health-record-admin/findings/declination-letter",
      { method: "POST", body: JSON.stringify(input) },
    ),
  runInspectionRetention: () =>
    request<{ checked: number; created: number }>("/health-record-admin/retention/run", {
      method: "POST",
      body: JSON.stringify({}),
    }),
  generateHealthReport: (inspectionId: string) =>
    request<{ documentId: string; pdfPath: string }>(
      `/health-record-admin/inspections/${inspectionId}/report`,
      { method: "POST", body: JSON.stringify({}) },
    ),
  /** P031 generator sizing document — available once the inspection carries a load calc. */
  generateGeneratorReport: (inspectionId: string) =>
    request<{ documentId: string; pdfPath: string }>(
      `/health-record-admin/inspections/${inspectionId}/generator-report`,
      { method: "POST", body: JSON.stringify({}) },
    ),
  /** The stored A2 load calculation + generator design — feeds the CRM's generator designer. */
  /** Correct the A2 inputs from the office (2026-09-01). Creates a REVISION and re-sends per Kyle's overwrite ruling. */
  updateInspectionLoadCalc: (inspectionId: string, body: {
    serviceAmps: number;
    floorAreaSqFt: number;
    loads: unknown[];
  }) =>
    request<{ inspectionId: string; resend: { sent: boolean; to?: string; reason?: string; skipped?: string } }>(
      `/health-record-admin/inspections/${inspectionId}/load-calc`,
      { method: "PUT", body: JSON.stringify(body) },
    ),
  inspectionLoadCalc: (inspectionId: string) =>
    request<{
      input: import("../../../shared/loadcalc/loadcalc").LoadCalcInput;
      result: import("../../../shared/loadcalc/loadcalc").LoadCalcResult;
      generator: {
        recommendation: import("../../../shared/loadcalc/generator").GeneratorRecommendation;
        fuel: "NG" | "LP";
        softStart: boolean;
        altitudeSteps: number;
        includeInEstimate: boolean;
        shedSelection?: string[];
      } | null;
    }>(`/health-record-admin/inspections/${inspectionId}/load-calc`),
  /** Save a generator design; the server recomputes the recommendation from the stored calc. */
  saveGeneratorDesign: (
    inspectionId: string,
    input: { fuel: "NG" | "LP"; softStart: boolean; altitudeSteps: number; includeInEstimate: boolean; shedSelection?: string[] },
  ) =>
    request<{ ok: true }>(`/health-record-admin/inspections/${inspectionId}/generator`, {
      method: "PUT",
      body: JSON.stringify(input),
    }),
  /** Email the report to the customer — logged as a delivery. */
  emailHealthReport: (inspectionId: string, to?: string, includeGenerator?: boolean) =>
    request<{ sent: true; sentTo: string; documentId: string }>(
      `/health-record-admin/inspections/${inspectionId}/email`,
      { method: "POST", body: JSON.stringify({ ...(to ? { to } : {}), includeGenerator: includeGenerator ?? false }) },
    ),

  // ─── Account contacts (2026-08-25) ─────────────────────────────────────────
  accountContacts: (accountId: string) =>
    request<CustomerContact[]>(`/accounts/${accountId}/contacts`),
  addAccountContact: (accountId: string, input: { label: string; email?: string | null; phone?: string | null }) =>
    request<CustomerContact>(`/accounts/${accountId}/contacts`, { method: "POST", body: JSON.stringify(input) }),
  deleteAccountContact: (accountId: string, contactId: string) =>
    request<void>(`/accounts/${accountId}/contacts/${contactId}`, { method: "DELETE" }),
  // Edit in place (2026-10-01). Replaces an add-then-delete that left a duplicate behind when
  // the delete half failed. An omitted field keeps its value; an explicit null clears it.
  patchAccountContact: (accountId: string, contactId: string, input: { label?: string; email?: string | null; phone?: string | null }) =>
    request<CustomerContact>(`/accounts/${accountId}/contacts/${contactId}`, { method: "PATCH", body: JSON.stringify(input) }),
  // ─── Account conversation notes (2026-10-01). Read through hubTimeline (one conversation per record, D3). ──
  addAccountNote: (accountId: string, input: { body: string; takenBy: string; visitId?: string | null }) =>
    request<CustomerNote>(`/accounts/${accountId}/notes`, { method: "POST", body: JSON.stringify(input) }),
  updateAccountNote: (accountId: string, noteId: string, input: { body?: string; takenBy?: string }) =>
    request<CustomerNote>(`/accounts/${accountId}/notes/${noteId}`, { method: "PATCH", body: JSON.stringify(input) }),
  deleteAccountNote: (accountId: string, noteId: string) =>
    request<void>(`/accounts/${accountId}/notes/${noteId}`, { method: "DELETE" }),

  // ─── Job lifecycle (2026-08-25) ────────────────────────────────────────────
  completeJob: (jobId: string) =>
    request<{ completed: true; completedAt: string; warnings: string[] }>(`/jobs/${jobId}/complete`, {
      method: "POST", body: JSON.stringify({}),
    }),
  reopenJob: (jobId: string) =>
    request<{ reopened: true }>(`/jobs/${jobId}/reopen`, { method: "POST", body: JSON.stringify({}) }),
  /**
   * Pause JOB (Kyle, 2026-09-21): a job underway goes back to scheduling, keeping its estimate,
   * payments, P.O.s, time and materials. Not the job clock's pause.
   */
  pauseJobForLater: (jobId: string, reason?: string | null) =>
    request<{ paused: true; sessionsClosed: number; calendarEventDeleted: boolean; laborHours: number }>(`/jobs/${jobId}/pause-for-later`, {
      method: "POST", body: JSON.stringify({ reason: reason ?? null }),
    }),
  jobPurchaseOrders: (jobId: string) =>
    request<PurchaseOrderRow[]>(`/jobs/${jobId}/purchase-orders`),
  // ─── Materials used — the costing switch (Kyle, 2026-09-09, Build 4) ─────────
  // A job is charged ONLY when stock is consumed off a truck, at the truck's
  // moving average. The view carries the suggested lines off the signed
  // estimate (on-hand beside each), what has been consumed, and the receipts
  // (those on a PO flagged "inventory, not job cost").
  jobMaterials: (jobId: string, truckId?: string | null) =>
    request<JobMaterialsView>(`/jobs/${jobId}/materials${truckId ? `?truckId=${encodeURIComponent(truckId)}` : ""}`),
  /** Truck → job. 409 names the item and on-hand when short unless allowNegative + reason (recorded). */
  consumeForJob: (jobId: string, input: { truckId?: string | null; lines: ConsumeLineInput[]; reason?: string | null; allowNegative?: boolean }) =>
    request<StockMovementView[]>(`/jobs/${jobId}/consume`, { method: "POST", body: JSON.stringify(input) }),
  /** Job → truck (or, with warehouse: true, the warehouse), credited at the cost the job was charged. */
  returnForJob: (jobId: string, input: { truckId?: string | null; warehouse?: boolean; lines: ConsumeLineInput[]; reason?: string | null }) =>
    request<StockMovementView[]>(`/jobs/${jobId}/return`, { method: "POST", body: JSON.stringify(input) }),
  /** On-hand for a set of items on one truck (the default truck when none is named). Read-only. */
  inventoryOnHand: (itemIds: string[], truckId?: string | null) => {
    const qs = new URLSearchParams({ itemIds: itemIds.join(",") });
    if (truckId) qs.set("truckId", truckId);
    return request<Record<string, OnHand>>(`/inventory/on-hand?${qs.toString()}`);
  },
  financialsMaterials: (year: number) => request<MaterialsByMonth>(`/financials/materials?year=${year}`),
  /** Receipts on one job, no image bytes (Kyle, 2026-09-07 — Financials drill-down). */
  jobReceipts: (jobId: string) => request<JobReceiptRow[]>(`/jobs/${jobId}/receipts`),
  /**
   * Review a receipt from the account page (Kyle, 2026-09-08): confirm a field
   * capture so it counts toward the job's material, fix its amount/vendor, or
   * move it to another job. The server re-rolls the job total.
   */
  reviewReceipt: (
    receiptId: string,
    input: {
      status?: "confirmed" | "pending_review";
      amount?: number;
      vendor?: string | null;
      jobId?: string | null;
      category?: string;
      purchaseOrderId?: string | null;
      // Correction path for a Vision year mis-parse (2026-09-14, legacy purchase
      // close-out Unit 4) — YYYY-MM-DD, the receipt's actual purchase date.
      receivedAt?: string;
      // The reader's "could not reconcile" flag (2026-09-18) — null clears it once checked by hand.
      reconciliationNote?: string | null;
    },
  ) =>
    request<{ id: string; jobId: string | null; amount: number; status: string; purchaseOrderId: string | null }>(`/health-record-admin/receipts/${receiptId}`, { method: "PATCH", body: JSON.stringify(input) }),
  /** Every receipt waiting for review across accounts, with account and job labels (Kyle, 2026-09-08). */
  pendingReceipts: () => request<ReviewReceiptRow[]>("/receipt-review"),
  /**
   * Operator-triggered re-parse for a receipt stuck in pending_review with no
   * vendor/amount (Unit 2, Kyle 2026-09-12 — async Vision needs a retry path).
   * Safe to call repeatedly: it only fills fields still empty.
   */
  reparseReceipt: (receiptId: string) =>
    request<{ success: boolean; parsed: boolean; data: { id: string; amount: number; vendor: string | null; status: string } }>(
      `/health-record-admin/receipts/${receiptId}/reparse`,
      { method: "POST", body: "{}" },
    ),
  /** Confirmed materials receipts with no PO (Kyle, 2026-09-09: purchasing starts with a PO). */
  receiptsNeedingPo: () => request<ReviewReceiptRow[]>("/receipts-needing-po"),
  /** One receipt, for the receipt drawer (2026-09-20). */
  receipt: (receiptId: string) => request<ReceiptRecord>(`/health-record-admin/receipts/${receiptId}`),
  /** Remove a receipt (duplicate upload); the server re-rolls the job total. */
  deleteReceipt: (receiptId: string) => request<void>(`/health-record-admin/receipts/${receiptId}`, { method: "DELETE" }),
  // ─── Purchase orders — the document (Kyle, 2026-09-09) ─────────────────────
  purchaseOrders: (params: { status?: string; truckId?: string; jobId?: string } = {}) => {
    const q = new URLSearchParams();
    if (params.status) q.set("status", params.status);
    if (params.truckId) q.set("truckId", params.truckId);
    if (params.jobId) q.set("jobId", params.jobId);
    const qs = q.toString();
    return request<PurchaseOrderSummary[]>(`/purchase-orders${qs ? `?${qs}` : ""}`);
  },
  purchaseOrder: (id: string) => request<PurchaseOrderDetail>(`/purchase-orders/${id}`),
  purchaseOrderTrucks: () => request<{ id: string; name: string; technicianId: string | null }[]>("/purchase-orders/trucks"),
  startPurchaseOrder: (input: {
    supplier: string; purpose?: "truck_stock" | "warehouse" | "tool"; truckId?: string | null; jobId?: string | null;
    notes?: string | null; lines?: PurchaseOrderLineInput[];
  }) => request<PurchaseOrderSummary>("/purchase-orders", { method: "POST", body: JSON.stringify(input) }),
  /** Header edits — a reason is required and lands in the trail. */
  updatePurchaseOrder: (id: string, input: {
    reason: string; supplier?: string; purpose?: "truck_stock" | "warehouse" | "tool"; truckId?: string | null;
    jobId?: string | null; notes?: string | null;
  }) => request<PurchaseOrderSummary>(`/purchase-orders/${id}`, { method: "PATCH", body: JSON.stringify(input) }),
  addPurchaseOrderLine: (id: string, line: PurchaseOrderLineInput & { reason?: string }) =>
    request<PurchaseOrderLine>(`/purchase-orders/${id}/lines`, { method: "POST", body: JSON.stringify(line) }),
  editPurchaseOrderLine: (id: string, lineId: string, patch: Partial<PurchaseOrderLineInput> & { qtyLanded?: number | null; reason: string }) =>
    request<PurchaseOrderLine>(`/purchase-orders/${id}/lines/${lineId}`, { method: "PATCH", body: JSON.stringify(patch) }),
  removePurchaseOrderLine: (id: string, lineId: string, reason: string) =>
    request<void>(`/purchase-orders/${id}/lines/${lineId}`, { method: "DELETE", body: JSON.stringify({ reason }) }),
  transitionPurchaseOrder: (id: string, to: "purchased" | "verified" | "closed" | "cancelled", reason?: string) =>
    request<{ id: string; number: string; status: string }>(`/purchase-orders/${id}/status`, { method: "POST", body: JSON.stringify({ to, reason }) }),
  /** THE MONEY typed by hand (Kyle, 2026-09-19): the not-on-card amount. Reason required; null = on the card after all. */
  setPurchaseOrderMoney: (id: string, input: { reason: string; offCardAmount?: number | null; offCardMethod?: OffCardMethod | null; offCardNote?: string | null; offCardAt?: string | null }) =>
    request<PurchaseOrderSummary>(`/purchase-orders/${id}/money`, { method: "PATCH", body: JSON.stringify(input) }),
  attachReceiptToPurchaseOrder: (poId: string, receiptId: string) =>
    request<{ receiptId: string; purchaseOrderId: string; jobId: string | null }>(`/purchase-orders/${poId}/receipts/${receiptId}`, { method: "POST", body: "{}" }),
  detachReceiptFromPurchaseOrder: (poId: string, receiptId: string) =>
    request<void>(`/purchase-orders/${poId}/receipts/${receiptId}`, { method: "DELETE" }),
  /**
   * "No PO — legacy" (2026-09-14, legacy purchase close-out Unit 2): a receipt
   * whose PO can never exist leaves "Receipts needing a PO" by being waived,
   * never attached — attaching would silently erase real job cost. Reason is
   * required and lands in SystemEvent.
   */
  waiveReceiptPo: (receiptId: string, reason: string) =>
    request<{ id: string; purchaseOrderId: string | null; poWaivedAt: string; poWaivedReason: string }>(`/receipts/${receiptId}/waive-po`, { method: "POST", body: JSON.stringify({ reason }) }),

  // ── Trucks, cards, card spend (Kyle, 2026-09-09) ──────────────────────────
  trucks: () => request<TrucksResponse>("/trucks"),
  truck: (id: string, year: number) => request<TruckDetail>(`/trucks/${id}?year=${year}`),
  /** Delete a truck that has no history; a truck with history is retired instead (Kyle, 2026-09-10). */
  deleteTruck: (id: string) => request<void>(`/trucks/${id}`, { method: "DELETE" }),
  createTruck: (input: { name: string; technicianId?: string | null }) =>
    request<TruckRecord>("/trucks", { method: "POST", body: JSON.stringify(input) }),
  updateTruck: (id: string, input: {
    name?: string; technicianId?: string | null; stripeCardId?: string | null; cardLast4?: string | null;
    stripeFinancialAccountId?: string | null; notes?: string | null; isActive?: boolean;
  }) => request<TruckRecord>(`/trucks/${id}`, { method: "PATCH", body: JSON.stringify(input) }),
  truckStripeCards: () => request<IssuingCardsResponse>("/trucks/stripe-cards"),
  cardSpend: (params: { status?: string; kind?: string; truckId?: string; year?: number } = {}) => {
    const qs = new URLSearchParams();
    if (params.status) qs.set("status", params.status);
    if (params.kind) qs.set("kind", params.kind);
    if (params.truckId) qs.set("truckId", params.truckId);
    if (params.year) qs.set("year", String(params.year));
    const q = qs.toString();
    return request<CardSpendRow[]>(`/card-spend${q ? `?${q}` : ""}`);
  },
  /** Reason required — every edit leaves a trail. */
  updateCardSpend: (id: string, input: {
    reason: string; kind?: CardSpendKind; truckId?: string | null; purchaseOrderId?: string | null; status?: "ignored" | "unmatched";
  }) => request<CardSpendRow>(`/card-spend/${id}`, { method: "PATCH", body: JSON.stringify(input) }),
  syncCardSpend: (days: number) => request<CardSpendSyncResult>("/card-spend/sync", { method: "POST", body: JSON.stringify({ days }) }),
  financialsBalances: () => request<Balances>("/financials/balances"),
  // ── Treasury: floats + the month-end sweep (Kyle, 2026-09-09, Build 5). The POST is the click; nothing schedules it. ──
  treasurySettings: () => request<TreasurySettings>("/settings/treasury"),
  saveTreasurySettings: (input: TreasurySettings) =>
    request<TreasurySettings>("/settings/treasury", { method: "PUT", body: JSON.stringify(input) }),
  // ── Settings -> "AI admin login" (Kyle, 2026-11-15): the AI admin's own username + password. ──
  adminLogin: () => request<AdminLoginStatus>("/settings/admin-login"),
  saveAdminLogin: (input: { username: string; password: string }) =>
    request<AdminLoginStatus>("/settings/admin-login", { method: "PUT", body: JSON.stringify(input) }),
  turnOffAdminLogin: () => request<AdminLoginStatus>("/settings/admin-login/disable", { method: "POST" }),
  turnOnAdminLogin: () => request<AdminLoginStatus>("/settings/admin-login/enable", { method: "POST" }),
  removeAdminLogin: () => request<AdminLoginStatus>("/settings/admin-login", { method: "DELETE" }),
  // ── Settings -> "Agent keys" (K-U2). The plaintext key is in the create and rotate answers ONLY; these are
  // called from handlers that keep it in component state, never in the query cache. The kill switch is the
  // one owner-settings key agentAccess - the server stamps who and when. ──
  agentKeys: () => request<AgentKeysData>("/settings/agent-keys"),
  createAgentKey: (input: AgentKeyCreateInput) =>
    request<{ key: AgentKeyView; secret: string }>("/settings/agent-keys", { method: "POST", body: JSON.stringify(input) }),
  updateAgentKey: (id: string, input: AgentKeyPatchInput) =>
    request<{ key: AgentKeyView }>(`/settings/agent-keys/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(input) }),
  agentKeyActivity: (id: string) => request<AgentKeyActivity>(`/settings/agent-keys/${encodeURIComponent(id)}/activity`),
  rotateAgentKey: (id: string) =>
    request<{ key: AgentKeyView; retired: AgentKeyView; secret: string }>(`/settings/agent-keys/${encodeURIComponent(id)}/rotate`, { method: "POST" }),
  revokeAgentKey: (id: string) =>
    request<{ key: AgentKeyView }>(`/settings/agent-keys/${encodeURIComponent(id)}/revoke`, { method: "POST", body: JSON.stringify({}) }),
  setAgentAccess: (mode: AgentAccessMode) =>
    request<{ key: "agentAccess"; value: AgentAccessState }>("/owner-settings/agentAccess", { method: "PUT", body: JSON.stringify({ mode }) }),
  // ── Settings -> "Agent events" (BA5) and "Agent webhooks" (TC4). The log never carries a payload, an address or the secret. ──
  hubEvents: (filter: { status?: string; type?: string; target?: string; limit?: number; before?: string } = {}) => {
    const q = new URLSearchParams();
    if (filter.status && filter.status !== "all") q.set("status", filter.status);
    if (filter.type) q.set("type", filter.type);
    if (filter.target) q.set("target", filter.target);
    if (filter.limit) q.set("limit", String(filter.limit));
    if (filter.before) q.set("before", filter.before);
    const qs = q.toString();
    return request<HubEventsPage>(`/hub/events${qs ? `?${qs}` : ""}`);
  },
  hubEventsConfig: () => request<HubEventsConfig>("/hub/events/config"),
  // ── The Messages hub (work order agent-team, U2/U3) ──
  /** One record's whole conversation: call notes, emails and hub messages, newest first. Ask for ONE record. */
  hubTimeline: (record: { customerId?: string; leadId?: string; visitId?: string; propertyId?: string }) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(record)) if (v) q.set(k, v);
    return request<TimelineResponse>(`/hub/timeline?${q.toString()}`);
  },
  hubThreads: (filter: { kind?: string; status?: string; needsApproval?: boolean; q?: string } = {}) => {
    const q = new URLSearchParams();
    if (filter.kind) q.set("kind", filter.kind);
    if (filter.status) q.set("status", filter.status);
    if (filter.needsApproval) q.set("needs", "approval");
    if (filter.q?.trim()) q.set("q", filter.q.trim());
    const qs = q.toString();
    return request<ThreadsResponse>(`/hub/threads${qs ? `?${qs}` : ""}`);
  },
  hubThread: (id: string) => request<ThreadDetail>(`/hub/threads/${encodeURIComponent(id)}`),
  // ── Office-made group chats (C7): Messages -> New group chat, and the group's own drawer. ──
  hubGroupChoices: () => request<GroupChoices>("/hub/groups/choices"),
  createHubGroup: (input: { name: string; technicianIds: string[]; agentKeyIds: string[] }) =>
    request<{ id: string }>("/hub/groups", { method: "POST", body: JSON.stringify(input) }),
  addHubGroupMembers: (id: string, input: { technicianIds: string[]; agentKeyIds: string[] }) =>
    request<ThreadDetail>(`/hub/groups/${encodeURIComponent(id)}/members`, { method: "POST", body: JSON.stringify(input) }),
  removeHubGroupMember: (id: string, input: { technicianId?: string; agentKeyId?: string }) =>
    request<ThreadDetail>(`/hub/groups/${encodeURIComponent(id)}/members`, { method: "DELETE", body: JSON.stringify(input) }),
  deleteHubGroup: (id: string) => request<void>(`/hub/groups/${encodeURIComponent(id)}`, { method: "DELETE" }),
  patchHubThread: (id: string, input: { title?: string; status?: "open" | "closed" }) =>
    request<ThreadDetail>(`/hub/threads/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(input) }),
  /** Open a job's crew thread, making it the first time. */
  openJobThread: (visitId: string) =>
    request<{ id: string }>(`/hub/threads/job/${encodeURIComponent(visitId)}`, { method: "POST" }),
  /**
   * photoIds: a job thread's photos (VisitPhoto ids filed on that job). attachmentIds: a Team thread's photos (uploadHubAttachment).
   * clientMessageId: ONE id per composed message, sent again on every retry of it: the server answers a repeat with the message it
   * already made instead of making a second.
   */
  postHubMessage: (threadId: string, input: { body: string; photoIds?: string[]; attachmentIds?: string[]; clientMessageId?: string }) =>
    request<{ id: string }>(`/hub/threads/${encodeURIComponent(threadId)}/messages`, { method: "POST", body: JSON.stringify(input) }),
  markHubThreadRead: (threadId: string) =>
    request<void>(`/hub/threads/${encodeURIComponent(threadId)}/read`, { method: "POST" }),
  editHubMessage: (id: string, input: { body: string }) =>
    request<{ id: string; editedAt: string | null }>(`/hub/messages/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(input) }),
  deleteHubMessage: (id: string, input: { reason: string }) =>
    request<void>(`/hub/messages/${encodeURIComponent(id)}`, { method: "DELETE", body: JSON.stringify(input) }),
  hubBadge: () => request<HubBadge>("/hub/badge"),
  /** A photo on a Team thread: the picture as the raw body (already shrunk to 1600 px). Held on the message once sent. */
  uploadHubAttachment: (threadId: string, picture: Blob) =>
    request<{ id: string; mimeType: string; sizeBytes: number }>(`/hub/threads/${encodeURIComponent(threadId)}/attachments`, {
      method: "POST", headers: { "Content-Type": picture.type || "image/jpeg" }, body: picture,
    }),
  /** Take back a photo that was added and not sent. */
  removeHubAttachment: (id: string) => request<void>(`/hub/attachments/${encodeURIComponent(id)}`, { method: "DELETE" }),
  // ── Notifications on this device (U7) and Settings -> "Message reminders" (U8, the owner setting hubNotify). ──
  hubPushKey: () => request<HubPushKey>("/hub/push/key"),
  hubPushSubscribe: (subscription: { endpoint: string; keys: { p256dh: string; auth: string } }) =>
    request<{ subscribed: true }>("/hub/push/subscription", { method: "POST", body: JSON.stringify(subscription) }),
  /** removed:false = that device is not this person's, so the browser keeps its own subscription. */
  hubPushUnsubscribe: (endpoint: string) =>
    request<{ subscribed: false; removed: boolean }>("/hub/push/subscription", { method: "DELETE", body: JSON.stringify({ endpoint }) }),
  /** Is THIS device (its address, sent in the body) on for the signed-in person? */
  hubPushHere: (endpoint: string) =>
    request<{ subscribedHere: boolean }>("/hub/push/subscription/status", { method: "POST", body: JSON.stringify({ endpoint }) }),
  hubNotify: () => request<HubNotifyResponse>("/owner-settings/hubNotify"),
  saveHubNotify: (value: { start: string; end: string }) =>
    request<HubNotifyResponse>("/owner-settings/hubNotify", { method: "PUT", body: JSON.stringify(value) }),
  // ── Approve / Edit / Reject (U4) and the Message audit log (Kyle only) ──
  hubApprovals: (filter: { status?: "pending" | "all"; threadId?: string } = {}) => {
    const q = new URLSearchParams();
    if (filter.status) q.set("status", filter.status);
    if (filter.threadId) q.set("threadId", filter.threadId);
    const qs = q.toString();
    return request<ApprovalsResponse>(`/hub/approvals${qs ? `?${qs}` : ""}`);
  },
  approveHubMessage: (id: string) =>
    request<HubDecision>(`/hub/messages/${encodeURIComponent(id)}/approve`, { method: "POST", body: JSON.stringify({}) }),
  editApproveHubMessage: (id: string, input: { body: string; subject?: string; to?: string; cc?: string[] }) =>
    request<HubDecision>(`/hub/messages/${encodeURIComponent(id)}/edit-approve`, { method: "POST", body: JSON.stringify(input) }),
  rejectHubMessage: (id: string, input: { reason: string }) =>
    request<HubDecision>(`/hub/messages/${encodeURIComponent(id)}/reject`, { method: "POST", body: JSON.stringify(input) }),
  hubAudit: (filter: { threadId?: string; actor?: string; action?: string; before?: string } = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(filter)) if (v) q.set(k, v);
    const qs = q.toString();
    return request<AuditResponse>(`/hub/audit${qs ? `?${qs}` : ""}`);
  },
  resendHubEvent: (id: string) =>
    request<{ event: HubEventView }>(`/hub/events/${encodeURIComponent(id)}/resend`, { method: "POST" }),
  agentWebhooks: () => request<AgentWebhooksResponse>("/owner-settings/agentWebhooks"),
  saveAgentWebhooks: (value: AgentWebhooksSave) =>
    request<AgentWebhooksResponse>("/owner-settings/agentWebhooks", { method: "PUT", body: JSON.stringify(value) }),
  /** Make or replace an agent's own signing secret. The answer is the ONLY time the secret is shown. */
  generateWebhookSecret: (target: string) =>
    request<{ secret: string; masked: string; replaced: boolean }>(`/hub/webhooks/${encodeURIComponent(target)}/signing-secret`, { method: "POST" }),
  removeWebhookSecret: (target: string) =>
    request<{ removed: boolean }>(`/hub/webhooks/${encodeURIComponent(target)}/signing-secret`, { method: "DELETE" }),
  sendWebhookTest: (target: string) =>
    request<WebhookTestResult>(`/hub/webhooks/${encodeURIComponent(target)}/test`, { method: "POST" }),
  // ── Who is signed in (HA2/HA5) and Team -> "CRM login" (HA4, Kyle only). ──
  session: () => request<SessionView>("/auth/session"),
  crmLogins: () => request<{ logins: CrmLoginView[] }>("/crm-logins"),
  saveCrmLogin: (technicianId: string, input: { username: string; role: string; password?: string }) =>
    request<CrmLoginView>(`/crm-logins/${encodeURIComponent(technicianId)}`, { method: "PUT", body: JSON.stringify(input) }),
  turnOffCrmLogin: (technicianId: string) =>
    request<CrmLoginView>(`/crm-logins/${encodeURIComponent(technicianId)}/disable`, { method: "POST" }),
  turnOnCrmLogin: (technicianId: string) =>
    request<CrmLoginView>(`/crm-logins/${encodeURIComponent(technicianId)}/enable`, { method: "POST" }),
  removeCrmLogin: (technicianId: string) =>
    request<{ removed: true; technicianId: string }>(`/crm-logins/${encodeURIComponent(technicianId)}`, { method: "DELETE" }),
  setCrmLoginPowers: (technicianId: string, powers: string[]) =>
    request<CrmLoginView>(`/crm-logins/${encodeURIComponent(technicianId)}/powers`, { method: "PUT", body: JSON.stringify({ powers }) }),
  setCrmLoginPrincipal: (technicianId: string, principal: boolean) =>
    request<CrmLoginView>(`/crm-logins/${encodeURIComponent(technicianId)}/principal`, { method: "POST", body: JSON.stringify({ principal }) }),
  financialsSweep: (fresh = false) => request<SweepView>(`/financials/sweep${fresh ? "?fresh=1" : ""}`),
  runSweep: (input: { amount: number; confirm: string }) =>
    request<{ sweep: TreasurySweepRow; excessAtClick: number | null }>("/financials/sweep", { method: "POST", body: JSON.stringify(input) }),
  // ── Bank statements (Kyle, 2026-09-20): the registry, uploads, the queue, confirmations ──
  bankAccounts: () => request<BankAccountView[]>("/bank/accounts"),
  createBankAccount: (input: { name: string; institution?: string; last4?: string | null; kind: BankAccountView["kind"]; purpose: BankAccountView["purpose"] }) =>
    request<BankAccountView>("/bank/accounts", { method: "POST", body: JSON.stringify(input) }),
  updateBankAccount: (id: string, input: Partial<{ name: string; institution: string; last4: string | null; kind: BankAccountView["kind"]; purpose: BankAccountView["purpose"]; isActive: boolean }>) =>
    request<BankAccountView>(`/bank/accounts/${id}`, { method: "PATCH", body: JSON.stringify(input) }),
  /** Refused (409) while the account still has statements — deleting those is the explicit undo. */
  deleteBankAccount: (id: string) => request<void>(`/bank/accounts/${id}`, { method: "DELETE" }),
  bankStatements: (accountId?: string) => request<BankStatementView[]>(`/bank/statements${accountId ? `?accountId=${encodeURIComponent(accountId)}` : ""}`),
  /** The file as the raw body — the server sniffs CSV vs OFX from the bytes. Same bytes twice = duplicate, nothing imported. */
  importBankStatement: async (accountId: string, file: File): Promise<BankImportResult> => {
    const token = localStorage.getItem("rce_token");
    const response = await fetch(`/api/bank/accounts/${accountId}/statements?fileName=${encodeURIComponent(file.name)}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: file,
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw new Error((body as { error?: string } | null)?.error ?? `Import failed (${response.status})`);
    }
    return (await response.json()) as BankImportResult;
  },
  /** Undoes the import: the statement, its lines, and every confirmation those lines made. */
  deleteBankStatement: (id: string) => request<void>(`/bank/statements/${id}`, { method: "DELETE" }),
  bankLines: (params: { classification?: BankLineView["classification"]; year?: number; accountId?: string } = {}) => {
    const q = new URLSearchParams();
    if (params.classification) q.set("classification", params.classification);
    if (params.year) q.set("year", String(params.year));
    if (params.accountId) q.set("accountId", params.accountId);
    const qs = q.toString();
    return request<BankLineView[]>(`/bank/lines${qs ? `?${qs}` : ""}`);
  },
  classifyBankLine: (id: string, input: BankClassifyInput) =>
    request<BankLineView>(`/bank/lines/${id}`, { method: "PATCH", body: JSON.stringify(input) }),
  deleteBankLine: (id: string, reason?: string) =>
    request<void>(`/bank/lines/${id}${reason ? `?reason=${encodeURIComponent(reason)}` : ""}`, { method: "DELETE" }),
  /** Run the rules again over every line no human has touched. */
  autoClassifyBankLines: () => request<{ classified: number; unclassified: number }>("/bank/lines/auto", { method: "POST", body: "{}" }),
  bankConfirmations: (year: number) => request<BankConfirmations>(`/bank/confirmations?year=${year}`),
  // ── Inventory ledger, landing, tools, restock (Kyle, 2026-09-09, Build 3) ──
  inventory: () => request<InventoryOverview>("/inventory"),
  inventoryMovements: (params: { itemId?: string; locationKey?: string; purchaseOrderId?: string; limit?: number } = {}) => {
    const qs = new URLSearchParams();
    if (params.itemId) qs.set("itemId", params.itemId);
    if (params.locationKey) qs.set("locationKey", params.locationKey);
    if (params.purchaseOrderId) qs.set("purchaseOrderId", params.purchaseOrderId);
    if (params.limit) qs.set("limit", String(params.limit));
    const q = qs.toString();
    return request<StockMovementView[]>(`/inventory/movements${q ? `?${q}` : ""}`);
  },
  inventoryItems: (q: string) => request<InventoryItem[]>(`/inventory/items?q=${encodeURIComponent(q)}`),

  // ── The material database (2026-09-12, barcode/materials plan Unit 2/6) ────
  // Completion (assigned vs. unassigned) is derived server-side — never recompute it here.
  materials: () => request<MaterialWithCompletion[]>("/materials"),
  unassignedMaterials: () => request<MaterialWithCompletion[]>("/materials/unassigned"),
  /** Give the material a `lastCost` directly (e.g. clearing a "no cost" gap by hand). */
  updateMaterialCost: (id: string, lastCost: number) =>
    request<MaterialRow>(`/materials/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ lastCost }) }),
  /** LINK — join an existing price book item that already carries labour. */
  linkMaterial: (id: string, itemId: string) =>
    request<MaterialRow>(`/materials/${encodeURIComponent(id)}/link`, { method: "POST", body: JSON.stringify({ itemId }) }),
  /** PROMOTE — create a brand-new price book item for a material with no counterpart in the book. */
  promoteMaterial: (id: string, input: MaterialPromoteInput) =>
    request<{ material: MaterialRow; atomic: PbCatalogAtomic }>(`/materials/${encodeURIComponent(id)}/promote`, {
      method: "POST", body: JSON.stringify(input),
    }),

  /** Warehouse → truck. The from side is always the warehouse (Kyle's rule). */
  transferStock: (input: { itemId: string; qty: number; toTruckId: string; reason?: string | null }) =>
    request<StockMovementView>("/inventory/transfer", { method: "POST", body: JSON.stringify(input) }),
  /**
   * Material going back to the supplier — office side, any location (2026-09-22, supplier
   * returns Unit 3). Priced at that location's own moving average; reason required, PO optional.
   */
  supplierReturn: (input: { itemId: string; qty: number; fromLocationKey: string; purchaseOrderId?: string | null; reason: string }) =>
    request<StockMovementView>("/inventory/supplier-return", { method: "POST", body: JSON.stringify(input) }),
  countStock: (input: { locationKey: string; reason: string; lines: { itemId: string; name?: string | null; unit?: string | null; qty: number; unitCost?: number | null }[] }) =>
    request<StockMovementView[]>("/inventory/count", { method: "POST", body: JSON.stringify(input) }),
  correctMovement: (input: { correctsId: string; delta: number; unitCost?: number | null; reason: string }) =>
    request<StockMovementView>("/inventory/correction", { method: "POST", body: JSON.stringify(input) }),
  setParLevel: (levelId: string, parLevel: number | null) =>
    request<StockLevelView>(`/inventory/levels/${levelId}`, { method: "PATCH", body: JSON.stringify({ parLevel }) }),
  landingDefaults: (poId: string) => request<LandingDefaults>(`/purchase-orders/${poId}/landing`),
  /**
   * The receipt photo straight onto a PO (Kyle, 2026-09-11: "This should not
   * pull up existing job costs but be an upload as the receipts will be photos
   * added from the phone or computer"). No amount → the server reads the photo.
   */
  uploadPoReceipt: async (poId: string, input: { image: File; amount?: number | null; vendor?: string | null }) => {
    const receiptId = crypto.randomUUID().replaceAll("-", "");
    const query = new URLSearchParams();
    if (input.amount != null) query.set("amount", String(input.amount));
    if (input.vendor) query.set("vendor", input.vendor);
    const token = localStorage.getItem("rce_token");
    const response = await fetch(`/api/purchase-orders/${poId}/receipts/${receiptId}?${query.toString()}`, {
      method: "PUT",
      headers: {
        "Content-Type": input.image.type || "image/jpeg",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: input.image,
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw new Error((body as { error?: string } | null)?.error ?? `Receipt upload failed (${response.status})`);
    }
    return (await response.json()) as { id: string; amount: number; vendor: string | null; parsed: boolean; lineCount: number; note: string | null };
  },
  landPurchaseOrder: (poId: string, input: { lines: { lineId: string; qtyLanded: number; unitCost: number }[]; reason?: string | null }) =>
    request<{ id: string; number: string; status: string; landedAt: string; destination: string }>(`/purchase-orders/${poId}/land`, { method: "POST", body: JSON.stringify(input) }),
  tools: (locationKey?: string) => request<ToolView[]>(`/tools${locationKey ? `?locationKey=${encodeURIComponent(locationKey)}` : ""}`),
  tool: (id: string) => request<ToolDetail>(`/tools/${id}`),
  createTool: (input: { name: string; serial?: string | null; cost?: number | null; locationKey: string; notes?: string | null }) =>
    request<ToolView>("/tools", { method: "POST", body: JSON.stringify(input) }),
  updateTool: (id: string, input: { reason: string; name?: string; serial?: string | null; cost?: number | null; condition?: ToolCondition; notes?: string | null }) =>
    request<ToolView>(`/tools/${id}`, { method: "PATCH", body: JSON.stringify(input) }),
  moveTool: (id: string, input: { toLocationKey: string; reason?: string | null }) =>
    request<{ tool: ToolView; movement: ToolMovementView }>(`/tools/${id}/move`, { method: "POST", body: JSON.stringify(input) }),
  stockRequests: (status?: string) => request<StockRequestView[]>(`/inventory/requests${status ? `?status=${status}` : ""}`),
  fulfillStockRequest: (id: string, itemId?: string | null) =>
    request<{ request: StockRequestView; movement: StockMovementView }>(`/inventory/requests/${id}/fulfill`, { method: "POST", body: JSON.stringify({ itemId: itemId ?? null }) }),
  declineStockRequest: (id: string, reason: string) =>
    request<StockRequestView>(`/inventory/requests/${id}/decline`, { method: "POST", body: JSON.stringify({ reason }) }),
  // ─── The Needs-next-step queue (Phase 4) ───────────────────────────────────
  needsNextStep: () => request<NextStepJob[]>("/jobs/needs-next-step"),
  // Signed, deposit not in (Kyle, 2026-11-27) - the Jobs page and the Calendar rail share this one list.
  awaitingDeposit: () => request<AwaitingDepositJob[]>("/jobs/awaiting-deposit"),
  dispositionJob: (jobId: string, action: "archive" | "book-followup") =>
    request<{ done: true; followupVisitId: string | null }>(`/jobs/${jobId}/next-step`, {
      method: "POST",
      body: JSON.stringify({ action }),
    }),

  // ─── Payments & deposits (2026-08-25) ──────────────────────────────────────
  jobPaymentInfo: (jobId: string) => request<PaymentInfo | null>(`/jobs/${jobId}/payment-info`),

  // ─── The Job Completion Report (Kyle, 2026-10-29) ─────────────────────────
  // One record, two doors: the technician's field app writes the same rows (server:
  // services/jobCompletion.ts; contract: shared/jobCompletion.ts).
  /** The job's signed-invoice lines (selected options only), each with its entry or null; an empty list carries `reason`. */
  jobCompletionLines: (jobId: string) => request<CompletionLinesResponse>(`/jobs/${jobId}/completion-lines`),
  /** Save (replace) one line's write-up. A photo that is not on this job is refused with a readable 400. */
  saveJobCompletionLine: (jobId: string, lineId: string, input: CompletionEntryBody) =>
    request<CompletionLineView>(`/jobs/${jobId}/completion-lines/${lineId}`, { method: "PUT", body: JSON.stringify(input) }),
  /** "Clear" - take one line's write-up off the report. */
  clearJobCompletionLine: (jobId: string, lineId: string) =>
    request<{ cleared: boolean }>(`/jobs/${jobId}/completion-lines/${lineId}`, { method: "DELETE" }),
  /** The Preview path: pass to openProtectedPdf(). 409 { error } when no line is written up yet. */
  jobCompletionReportUrl: (jobId: string) => `/jobs/${jobId}/completion-report.pdf`,

  // ─── Email campaigns (Kyle, 2026-09-02) ───────────────────────────────────
  campaignOverview: () => request<CampaignOverview>(`/email-campaigns/overview`),
  addLeadToCampaign: (leadId: string) =>
    request<{ added: true; listName: string }>(`/leads/${leadId}/add-to-campaign`, { method: "POST" }),
  /** The standing rule's exit for the button above: same drawer, removes what it added. */
  removeLeadFromCampaign: (leadId: string) =>
    request<{ removed: number }>(`/leads/${leadId}/campaign`, { method: "DELETE" }),
  campaignLeadMembership: () => request<{ leadIds: string[] }>(`/email-campaigns/lead-membership`),
  campaignArticles: () => request<{ articles: CampaignArticle[] }>(`/email-campaigns/articles`),
  createCampaign: (input: { name: string; subject: string; blocks: CampaignBlock[]; listId?: string }) =>
    request<{ id: string }>(`/email-campaigns`, { method: "POST", body: JSON.stringify(input) }),
  updateCampaign: (id: string, input: { name?: string; subject?: string; blocks?: CampaignBlock[]; listId?: string }) =>
    request<{ ok: true }>(`/email-campaigns/${id}`, { method: "PATCH", body: JSON.stringify(input) }),
  campaignPreview: (id: string) => request<{ html: string; subject: string }>(`/email-campaigns/${id}/preview`),
  campaignTestSend: (id: string) => request<{ sent: true; to: string }>(`/email-campaigns/${id}/test`, { method: "POST" }),
  campaignSend: (id: string) => request<{ started: true }>(`/email-campaigns/${id}/send`, { method: "POST" }),
  createEmailList: (input: { name: string; includeAllAccounts: boolean }) =>
    request<{ id: string }>(`/email-lists`, { method: "POST", body: JSON.stringify(input) }),
  addListMember: (listId: string, input: { email: string; name?: string }) =>
    request<{ added: true }>(`/email-lists/${listId}/members`, { method: "POST", body: JSON.stringify(input) }),
  removeListMember: (listId: string, memberId: string) =>
    request<{ removed: true }>(`/email-lists/${listId}/members/${memberId}`, { method: "DELETE" }),

  estimatePaymentInfo: (estimateId: string) =>
    request<PaymentInfo | null>(`/issued-estimates/${estimateId}/payment-info`),
  /**
   * THE ONE CUSTOMER-EMAIL CALL (Kyle, 2026-10-27, "one tool for one task"): everything the "Email the
   * customer" panel sends except a free-form message (sendRecordEmail). It replaced emailDepositRequest,
   * emailBalanceRequest, sendPaymentReminder, emailFinancing, emailReviewRequest, sendInvoice and
   * pbIssuedSend - one call per removed button. `kind` picks the email; `estimateId` (a Visit.id
   * `visitId` for the review ask) says which record; to / cc / message / photoIds are the same on every
   * kind, and nothing given = the customer on file. A refusal comes back as a readable 400 { error }.
   */
  sendCustomerEmail: (input: CustomerEmailInput) =>
    request<CustomerEmailSent>("/customer-emails", { method: "POST", body: JSON.stringify(input) }),
  /**
   * The SAME ask, resolved by ACCOUNT (item E / ruling E2, 2026-10-02) — for the "send while on
   * the phone with them" button on the account page, which has no job id in hand. The server
   * resolves this account's own most recently completed job; every guard from the job-keyed
   * door above still applies and comes back the same way, as a readable 400 `{ error }`.
   */
  emailAccountReviewRequest: (accountId: string) =>
    request<{ ok: true; to: string; visitId: string }>(`/accounts/${accountId}/email-review-request`, { method: "POST" }),
  /**
   * The manual "review confirmed" mark (item E / ruling E2) — a recorded fact, not a toggle
   * the system derives: Google never tells us a review landed. `confirmedBy` is required, same
   * house pattern as `addAccountNote`'s `takenBy` — no per-user identity to default it to.
   * Reversible: `clearReviewConfirmed` undoes it.
   */
  setReviewConfirmed: (accountId: string, input: { confirmedBy: string }) =>
    request<{ reviewConfirmedAt: string; reviewConfirmedBy: string }>(
      `/accounts/${accountId}/review-confirmed`,
      { method: "POST", body: JSON.stringify(input) },
    ),
  clearReviewConfirmed: (accountId: string) =>
    request<{ reviewConfirmedAt: null; reviewConfirmedBy: null }>(
      `/accounts/${accountId}/review-confirmed`,
      { method: "DELETE" },
    ),

  // ─── Financials (2026-08-25) ───────────────────────────────────────────────
  financialsSummary: (year: number) => request<FinancialsSummary>(`/financials/summary?year=${year}`),
  receiptInsights: (year: number) => request<ReceiptInsights>(`/financials/receipt-insights?year=${year}`),
  jobProfitability: (year: number) => request<JobProfitRow[]>(`/financials/job-profitability?year=${year}`),
  companyBills: () => request<CompanyBillRow[]>("/financials/bills"),
  createCompanyBill: (input: Omit<CompanyBillRow, "id" | "createdAt">) =>
    request<CompanyBillRow>("/financials/bills", { method: "POST", body: JSON.stringify(input) }),
  deleteCompanyBill: (id: string) => request<void>(`/financials/bills/${id}`, { method: "DELETE" }),
  paymentsList: (year: number) => request<PaymentRow[]>(`/financials/payments?year=${year}`),
  recordPayment: (input: {
    amount: number;
    /** "synchrony" (2026-10-09) is the financed balance: needs the fee on the invoice, `planNumber` and `authNumber`. */
    method: "cash" | "check" | "zelle" | "ach" | "other" | "synchrony";
    kind?: "deposit" | "final" | "other";
    /** "warranty" records the warranty company's check against the claim (Kyle, 2026-09-10); default "customer". */
    payer?: "customer" | "warranty";
    checkNumber?: string | null;
    paidAt?: string;
    customerId?: string;
    estimateId?: string;
    note?: string;
    planNumber?: string;
    authNumber?: string;
  }) =>
    request<PaymentRow>("/financials/payments", { method: "POST", body: JSON.stringify(input) }),
  // ─── The financing fee (Kyle, 2026-10-08, decisions 7, 8, 12; Phase 6 Unit 6A) ────────────
  /** "Pay balance with Synchrony": the balance after the deposit and each plan's fee on it. */
  financingOptions: (estimateId: string) =>
    request<FinancingOptions>(`/financials/financing-fees/options?estimateId=${encodeURIComponent(estimateId)}`),
  /**
   * "Verify financing" (Kyle, 2026-11-28): the option, the plan and Synchrony's approval number. With
   * the deposit it is refused until the deposit is in; with no deposit it unticks "Deposit required".
   */
  verifyFinancing: (estimateId: string, input: { planNumber: string; option: FinancingChoiceOption; approvalNumber: string }) =>
    request<FinancingFeeView>("/financials/financing-fees", { method: "POST", body: JSON.stringify({ estimateId, ...input }) }),
  /** Clears the customer's financing choice from the invoice (the office's way out of it). Refused once financing is verified. */
  clearFinancingChoice: (estimateId: string) =>
    request<{ ok: true }>("/financials/financing-choice/clear", { method: "POST", body: JSON.stringify({ estimateId }) }),
  /** "Remove verification" — reason required; refused once a Synchrony payment is recorded against it. */
  removeFinancingFee: (feeId: string, reason: string) =>
    request<{ ok: true; id: string; removedAt: string; removeReason: string }>(
      `/financials/financing-fees/${feeId}/remove`,
      { method: "POST", body: JSON.stringify({ reason }) },
    ),
  /**
   * Void a recorded payment (Kyle, 2026-10-08, decision 11): administrator only — this is the
   * CRM session's route and there is no field-app equivalent. Reason required; the row is kept
   * and marked. A Stripe payment is refused (refund it in Stripe).
   */
  voidPayment: (paymentId: string, reason: string) =>
    request<{ ok: true; id: string; voidedAt: string; voidedBy: string; voidReason: string; bankLinesReopened?: number }>(
      `/financials/payments/${paymentId}/void`,
      { method: "POST", body: JSON.stringify({ reason }) },
    ),
  /**
   * WRITE OFF A BALANCE (Grok team request, 2026-12-13; routes/financials.ts): closes an uncollectible balance without counting as money, and sends the
   * customer nothing. Needs the `write_off_balances` power. The amount is more than $0 and no more than the balance; "Other" needs `otherText`.
   */
  writeOffBalance: (input: { estimateId: string; amount: number; reason: WriteOffReasonKey; otherText?: string; note?: string }) =>
    request<PaymentRow>("/financials/payments/write-off", { method: "POST", body: JSON.stringify(input) }),
  /** Every warranty receivable — signed estimates with a claim, with money and status (Kyle, 2026-09-10). */
  warrantyReceivables: () => request<WarrantyReceivables>("/warranty-receivables"),
  // ─── Company settings ───────────────────────────────────────────────────
  companySettings: () => request<CompanySettings>("/crm/settings"),
  /** The Synchrony plan list for the Settings card (the stored list, or the seeded defaults). Carries Synchrony’s rate to Red Cedar - the Settings card only. */
  financingPlans: () => request<{ plans: FinancingPlan[] }>("/crm/financing-plans"),
  saveCompanySetting: (key: string, value: unknown) =>
    request<{ key: string; value: unknown; updatedAt: string; reprice?: TaxRepriceOutcome }>(`/crm/settings/${key}`, {
      method: "PUT",
      body: JSON.stringify(value),
    }),

  // ─── PRICE BOOK INTAKE (P012) ──────────────────────────────────────────────
  // Every one of these hits the PIN-protected surface. The AI reaches none of them.

  pbSections: () =>
    request<{ sections: Array<{ section: string; itemCount: number }> }>("/price-book/sections"),

  pbNecCategories: () => request<{ categories: PbNecCategory[] }>("/price-book/nec-categories"),

  pbAtomics: (opts?: { search?: string; article?: string; category?: string; limit?: number }) => {
    const q = new URLSearchParams();
    if (opts?.search) q.set("search", opts.search);
    if (opts?.article) q.set("article", opts.article);
    if (opts?.category) q.set("category", opts.category);
    if (opts?.limit) q.set("limit", String(opts.limit));
    const qs = q.toString();
    return request<{ atomics: PbAtomic[]; count: number; total: number; truncated: boolean }>(
      `/price-book/atomics${qs ? `?${qs}` : ""}`
    );
  },

  /**
   * The primary intake path (P023): the model composes proposed lines against the real catalog.
   * `path` is always present — "ai" or "basic" — because a tech must never wonder which brain
   * produced what they are reading.
   */
  pbProposeFromWalkthrough: (draftId: string, text: string) =>
    request<{
      path: "ai" | "basic";
      degradedReason?: string;
      proposed: Array<{ id: string; itemId: string; quantity: number; description: string | null }>;
      /** Scope the model could not place: a note to read, nothing stored (Kyle, 2026-11-28). */
      notPlaced: NotPlacedScope[];
      rejected: Array<{ itemId: string; reason: string }>;
      usage: { model: string; inputTokens: number | null; outputTokens: number | null; totalTokens: number | null; elapsedMs: number } | null;
    }>(`/price-book/drafts/${draftId}/propose`, { method: "POST", body: JSON.stringify({ text }) }),

  pbDrafts: () => request<{ drafts: PbDraft[] }>("/price-book/drafts"),

  pbCreateDraft: (input: {
    title: string;
    jobDescription?: string | null;
    /** Context (P024). Optional everywhere — an unattached draft is the working default. */
    leadId?: string | null;
    customerId?: string | null;
    visitId?: string | null;
  }) =>
    request<PbDraft>("/price-book/drafts", { method: "POST", body: JSON.stringify(input) }),

  pbReview: (draftId: string) => request<PbReview>(`/price-book/drafts/${draftId}/review`),

  /** New estimate from a sent one (Kyle, 2026-08-31): duplicate the draft behind it, exactly. */
  pbDuplicateDraft: (draftId: string) =>
    request<{ id: string; title: string }>(`/price-book/drafts/${draftId}/duplicate`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  /**
   * The estimate's title and scope of work, edited on the draft (2026-10-08, Phase 2). The draft's
   * values ARE the estimate's: a first issue reads them, and "Save changes to the estimate" re-reads
   * them into the revision. Same function behind the field's "Title & scope".
   */
  pbSetDraftDetails: (draftId: string, input: { title?: string; jobDescription?: string | null }) =>
    request<{ id: string; title: string; jobDescription: string | null }>(`/price-book/drafts/${draftId}/details`, {
      method: "PUT",
      body: JSON.stringify(input),
    }),

  /** Delete a draft nothing has been issued from. 409 with the reason once anything was issued. */
  pbDeleteDraft: (draftId: string) =>
    request<{ deleted: true; title: string }>(`/price-book/drafts/${draftId}`, { method: "DELETE" }),

  /**
   * Kyle's names for the three options (2026-08-20).
   *
   * "It would be nice to be able to rename the options at the review screen in order to specify
   *  the scope of work to the job being quoted."
   *
   * These are what the customer reads on the tick boxes of the issued estimate — "Exterior pathway
   * lights" instead of "Option B" — so they are frozen onto it at graduation.
   */
  /** The discount on a draft — "military" | "senior" | "custom" (with its percent) | null (2026-08-22; custom 2026-09-01). */
  pbSetDiscount: (draftId: string, type: "military" | "senior" | "custom" | null, percent?: number | null) =>
    request<{ discountType: string | null; discountPercent: number | null }>(`/price-book/drafts/${draftId}/discount`, {
      method: "PUT",
      body: JSON.stringify({ type, percent: percent ?? null }),
    }),

  // The draft-photo calls (pbUploadPhoto / pbPhotos / pbDeletePhoto) are retired (plan A, Kyle
  // 2026-10-02: "Draft photos don't make sense to me"). A photo added while building an estimate
  // is a job photo — `uploadVisitPhoto` above, against the job the estimate is for.

  pbDraftOptions: (draftId: string) =>
    request<Array<{ option: PbOption; label: string | null; note: string | null }>>(
      `/price-book/drafts/${draftId}/options`,
    ),

  pbSaveDraftOption: (
    draftId: string,
    option: PbOption,
    input: { label?: string | null; note?: string | null },
  ) =>
    request<{ option: PbOption; label: string | null; note: string | null }>(
      `/price-book/drafts/${draftId}/options/${option}`,
      { method: "PUT", body: JSON.stringify(input) },
    ),

  pbCompute: (draftId: string) =>
    request<PbComputeResponse>(`/price-book/drafts/${draftId}/compute`),

  // Human-added line. Lands CONFIRMED — this is the path an AI proposal can never take.
  // Quantity is just a number: the server decides how it was counted (Kyle, 2026-10-08).
  pbAddLine: (
    draftId: string,
    input: {
      itemId: string;
      quantity: number;
      difficulty?: PbDifficulty;
      location?: string | null;
      note?: string | null;
      /** Which option the line goes in. Absent means A. */
      option?: PbOption;
    }
  ) => request(`/price-book/drafts/${draftId}/lines`, { method: "POST", body: JSON.stringify(input) }),

  // Edit / remove a line already on the draft (Kyle, 2026-08-17). Both refuse on a finalized
  // draft server-side — a line on an issued estimate is a record, not a working document.
  pbEditLine: (
    lineId: string,
    // customName: the name the customer reads for this line (Kyle, 2026-10-27); null or "" puts the
    // price-book name back.
    patch: { quantity?: number; difficulty?: PbDifficulty; location?: string | null; note?: string | null; option?: PbOption; customName?: string | null }
  ) => request(`/price-book/lines/${lineId}`, { method: "PATCH", body: JSON.stringify(patch) }),

  pbDeleteLine: (lineId: string) =>
    request<void>(`/price-book/lines/${lineId}`, { method: "DELETE" }),

  pbConfirmLine: (
    lineId: string,
    edits?: { quantity?: number; difficulty?: PbDifficulty; location?: string | null; note?: string | null }
  ) => request(`/price-book/lines/${lineId}/confirm`, { method: "POST", body: JSON.stringify(edits ?? {}) }),

  pbRejectLine: (lineId: string) =>
    request<void>(`/price-book/lines/${lineId}/reject`, { method: "POST" }),

  /**
   * Raise a question by hand.
   *
   * NO LONGER CALLED FROM ANY SCREEN. Kyle, 2026-08-18 (P031): "Get rid of the log as question
   * completely"; Kyle, 2026-11-28: "I dont want these questions as I already confirmed the line
   * item once" - the AI proposer no longer raises them either, and Review has no "Open questions"
   * panel. The server route is left in place; a question it records blocks nothing and shows nowhere.
   */
  pbAddQuestion: (draftId: string, question: string, rawText?: string | null) =>
    request<PbQuestion>(`/price-book/drafts/${draftId}/questions`, {
      method: "POST",
      body: JSON.stringify({ question, rawText: rawText ?? null }),
    }),

  pbResolveWalkthrough: (rows: Array<{ raw: string; quantity?: number }>) =>
    request<{ rows: PbWalkthroughRow[] }>("/price-book/resolve-walkthrough", {
      method: "POST",
      body: JSON.stringify({ rows }),
    }),

  // Finalize returns 409 with reasons when the engine refuses. `request` throws on non-2xx,
  // so the caller catches and surfaces the reasons verbatim — the UI never re-words a refusal.
  pbFinalize: (draftId: string, context: "customer" | "internal") =>
    request<PbFinalizeResult>(`/price-book/drafts/${draftId}/finalize`, {
      method: "POST",
      body: JSON.stringify({ context }),
    }),

  // ── Issued estimates (P027) ──
  // `pbIssue` returns 409 with the engine's verbatim refusal reasons when the draft is not
  // gap-free — the same contract as finalize, and the UI shows those reasons unedited.
  pbIssue: (
    draftId: string,
    // accountId + serviceAddressId are REQUIRED (P029). An estimate cannot be issued unattached,
    // and the address is not optional when an account has several — the operator picks.
    input: {
      accountId: string;
      serviceAddressId: string;
      title?: string | null;
      waiveTrip?: boolean;
      /** P031: attach the generator sizing one-pager from this address's field assessment. */
      includeGenerator?: boolean;
      /** The deposit checkbox (Kyle, 2026-09-20). Absent = on for an estimate, off for a change order. */
      depositRequired?: boolean;
      /** Change orders only: attach to the parent's current job when signed. */
      addToCurrentJob?: boolean;
    }
  ) =>
    // `replacedInPlace` (2026-11-27): true when the press updated the live estimate where it is.
    request<{ issued: true; estimateId: string; number: string; revision: number; unpriced?: string[]; replacedInPlace?: boolean }>(
      `/price-book/drafts/${draftId}/issue`,
      { method: "POST", body: JSON.stringify(input) }
    ),

  /** The terms Kyle can change after issue (2026-09-20): the deposit flag, and — until it has a job — "add to current job". */
  pbSetTerms: (estimateId: string, input: { depositRequired?: boolean; addToCurrentJob?: boolean }) =>
    request<{ ok: true; depositRequired: boolean; addToCurrentJob: boolean }>(`/issued-estimates/${estimateId}/terms`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),

  // ─── Price Book editor (2026-08-30 — the app is the book) ─────────────────
  pbCatalogCategories: () =>
    request<{
      categories: Array<{
        name: string;
        count: number;
        sortOrder: number;
        subCategories: Array<{ name: string | null; count: number }>;
      }>;
    }>("/price-book/catalog/categories"),
  pbCatalogCategoryOrder: (names: string[]) =>
    request<{ ok: true }>("/price-book/catalog/categories/order", {
      method: "PUT",
      body: JSON.stringify({ names }),
    }),
  pbCatalogRenameCategory: (from: string, to: string) =>
    request<{ ok: true; renamed: number }>("/price-book/catalog/categories/rename", {
      method: "POST",
      body: JSON.stringify({ from, to }),
    }),
  pbCatalogItems: (params?: { category?: string; search?: string }) => {
    const qs = new URLSearchParams();
    if (params?.category) qs.set("category", params.category);
    if (params?.search) qs.set("search", params.search);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request<{ atomics: PbCatalogAtomic[] }>(`/price-book/catalog/items${suffix}`);
  },
  pbCatalogItem: (itemId: string) =>
    request<{ atomic: PbCatalogAtomic; edits: PbCatalogEdit[] }>(
      `/price-book/catalog/items/${encodeURIComponent(itemId)}`,
    ),
  pbCatalogUpdateItem: (itemId: string, patch: PbCatalogPatch) =>
    request<{ atomic: PbCatalogAtomic }>(`/price-book/catalog/items/${encodeURIComponent(itemId)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  pbCatalogCreateItem: (input: PbCatalogCreate) =>
    request<{ atomic: PbCatalogAtomic }>("/price-book/catalog/items", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  pbCatalogRetireItem: (itemId: string) =>
    request<{ atomic: PbCatalogAtomic }>(`/price-book/catalog/items/${encodeURIComponent(itemId)}/retire`, {
      method: "POST", body: JSON.stringify({}),
    }),
  pbCatalogRestoreItem: (itemId: string) =>
    request<{ atomic: PbCatalogAtomic }>(`/price-book/catalog/items/${encodeURIComponent(itemId)}/restore`, {
      method: "POST", body: JSON.stringify({}),
    }),
  pbCatalogRetired: () =>
    request<{ atomics: Array<{ itemId: string; description: string | null; category: string | null; retiredAt: string }> }>(
      "/price-book/catalog/retired",
    ),

  /** Create an assembly — a PriceBookAtomic (rowType "ASSEMBLY") plus its component list. Cost
   * and non-overridden labour come back server-computed; nothing here is client-authoritative. */
  pbCatalogCreateAssembly: (input: PbAssemblyCreate) =>
    request<{ atomic: PbCatalogAtomic }>("/price-book/catalog/assemblies", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  /** Full detail for the edit drawer — components (with each child's estimating facts), the
   * live rollup, and each tier's effective (overridden-or-auto) labour value. */
  pbCatalogAssemblyDetail: (itemId: string) =>
    request<PbAssemblyDetail>(`/price-book/catalog/assemblies/${encodeURIComponent(itemId)}`),

  /** Full REPLACE, not a delta (priceBookAssembly.ts:377-384) — the server deletes every existing
   * component and recreates the list from this payload. Always send the COMPLETE list. */
  pbCatalogSetAssemblyComponents: (itemId: string, components: PbAssemblyComponentInput[]) =>
    request<{ atomic: PbCatalogAtomic; rollup: PbComponentRollup }>(
      `/price-book/catalog/assemblies/${encodeURIComponent(itemId)}/components`,
      { method: "PUT", body: JSON.stringify({ components }) },
    ),

  /** Set (a number) or clear (null — reverts to the live component auto-sum) one tier's
   * override. Never inferred from equalling the sum — this is an explicit flag server-side. */
  pbCatalogSetLaborOverride: (itemId: string, tier: PbLaborTier, value: number | null) =>
    request<{ atomic: PbCatalogAtomic }>(
      `/price-book/catalog/assemblies/${encodeURIComponent(itemId)}/labor-override`,
      { method: "PUT", body: JSON.stringify({ tier, value }) },
    ),

  /** The billed labour rate in the price book now (null when the cell is blank). */
  billedRate: () => request<{ rate: number | null }>("/price-book/billed-rate"),
  /** Read-only: what a new rate would reprice, with examples and the rows it will leave alone. */
  billedRatePreview: (rate: number) =>
    request<BilledRatePreview>(`/price-book/billed-rate/preview?rate=${encodeURIComponent(String(rate))}`),
  /** The write: Rate Config cell + every priced row + open drafts' snapshot, in one transaction. */
  billedRateApply: (rate: number) =>
    request<BilledRateApplied>("/price-book/billed-rate", { method: "POST", body: JSON.stringify({ rate }) }),

  pbIssuedList: (draftId?: string) =>
    request<{ estimates: PbIssuedEstimate[] }>(
      draftId ? `/issued-estimates?draftId=${encodeURIComponent(draftId)}` : "/issued-estimates"
    ),

  pbIssuedDetail: (id: string) =>
    request<{
      estimate: PbIssuedEstimate;
      customerLink: string;
      /** Every address on the account (2026-10-01, item J) — the photo picker attaches any
       * photo on the account, not just this estimate's own serviceAddressId. */
      accountProperties: Array<{ id: string; name: string; addressLine1: string; city: string }>;
    }>(`/issued-estimates/${id}`),

  // ── In-person signing (P028; device lock removed 2026-08-18 on Kyle's instruction) ──
  // `selectedOptions`: what the office chose on Present - a one-or-the-other estimate paints that one
  // option's price (the iframe runs no script), never the sum of all options (Kyle, 2026-11-18).
  // Returns the page AND `figuresKey`, the server's fingerprint of the document it rendered. The
  // signing screen sends the key back with the signature (pbSignInPerson), so a signature is never
  // recorded against an estimate that was saved after the customer started reading (2026-11-27).
  pbCustomerView: (id: string, selectedOptions?: readonly string[]) =>
    requestHtml(`/issued-estimates/${id}/customer-view${selectedOptions?.length ? `?selectedOptions=${encodeURIComponent(selectedOptions.join(","))}` : ""}`),

  /**
   * Raise a change order against a SIGNED estimate (Kyle, 2026-08-19).
   *
   * Creates an EMPTY draft pointing at it — a change order describes the CHANGE, so pre-filling
   * it with the original lines would invite signing the whole job twice.
   *
   * ONE RULE with the field's button (2026-10-08): when a change order is already open for the
   * invoice it is REOPENED, not duplicated - `resumed` is true and the draft already has its work.
   */
  pbChangeOrder: (estimateId: string) =>
    request<{ draftId: string; changeOrderFor: string; resumed?: boolean }>(
      `/issued-estimates/${estimateId}/change-order`,
      { method: "POST" },
    ),

  pbSignInPerson: (id: string, signerName: string, signatureImage: string, selectedOptions?: string[], figuresKey?: string | null) =>
    // jobVisitId: the job auto-created from the signed quote, so the signed screen can go
    // straight to the calendar to schedule it. Null when creation was refused or failed —
    // the signature itself is already durable either way.
    // selectedOptions: what was ticked on the presentation screen — required to be exactly
    // one on a one-or-the-other estimate (server-enforced).
    // jobJoined (2026-09-20): a change order attached to the parent's current job — nothing new to schedule.
    request<{ signed: true; estimateId: string; jobVisitId: string | null; jobJoined?: boolean }>(
      `/issued-estimates/${id}/sign-in-person`,
      {
        method: "POST",
        // figuresKey: which document the customer was shown (from pbCustomerView). The server
        // refuses the signature when the estimate has been saved since.
        body: JSON.stringify({ signerName, signatureImage, ...(selectedOptions ? { selectedOptions } : {}), ...(figuresKey ? { figuresKey } : {}) }),
      },
    ),

  // ── Option mode + copy (Kyle, 2026-08-25) ──
  pbOptionsMode: (draftId: string) =>
    request<{ exclusiveOptions: boolean }>(`/price-book/drafts/${draftId}/options-mode`),
  pbSetOptionsMode: (draftId: string, exclusive: boolean) =>
    request<{ exclusiveOptions: boolean }>(`/price-book/drafts/${draftId}/options-mode`, {
      method: "PUT",
      body: JSON.stringify({ exclusive }),
    }),
  // "+ Add Option D" / "Remove Option D" / drag-and-drop save (Kyle, 2026-10-08). The rules —
  // which letter is next, the cap of eight, the signed-draft refusal, "the order must be
  // complete" — are in the service; the field's quote routes call the same functions.
  pbAddOption: (draftId: string) =>
    request<{ option: PbOption; optionSet: DraftOptionSet }>(`/price-book/drafts/${draftId}/options`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
  // `expectedLines` is the count the confirm showed; the server deletes nothing (409) if the option
  // holds a different number now.
  pbRemoveOption: (draftId: string, option: PbOption, expectedLines?: number) =>
    request<{ option: PbOption; linesRemoved: number; optionSet: DraftOptionSet }>(
      `/price-book/drafts/${draftId}/options/${option}${expectedLines === undefined ? "" : `?expectedLines=${expectedLines}`}`,
      { method: "DELETE" },
    ),
  /**
   * The FULL ordered list of the draft's confirmed lines, each with the option it now sits in and
   * (`was`) the option this screen last saw it in.
   */
  pbSaveLineOrder: (draftId: string, order: Array<{ lineId: string; option: PbOption; was?: PbOption }>) =>
    request<{ ok: true; saved: number; changed: number }>(`/price-book/drafts/${draftId}/line-order`, {
      method: "PUT",
      body: JSON.stringify({ order }),
    }),
  pbCopyOption: (draftId: string, from: PbOption, to: PbOption) =>
    request<{ copied: number; from: string; to: string }>(`/price-book/drafts/${draftId}/options/copy`, {
      method: "POST",
      body: JSON.stringify({ from, to }),
    }),

  // ── The account spine (P029) ──
  accountEstimates: (accountId: string, serviceAddressId?: string) =>
    request<{ estimates: PbIssuedEstimate[] }>(
      `/accounts/${accountId}/estimates${serviceAddressId ? `?serviceAddressId=${encodeURIComponent(serviceAddressId)}` : ""}`
    ),

  /** True delete of an ISSUED estimate, unsigned only — the server refuses a signed one outright
      (2026-08-22). Named apart from `deleteEstimate` above, which belongs to the legacy system. */
  deleteIssuedEstimate: (estimateId: string) =>
    request<{ deleted: true }>(`/issued-estimates/${estimateId}`, { method: "DELETE" }),

  /**
   * Void a SIGNED estimate (2026-09-17 — "There is no way to cancel... a signed estimate which
   * we need to be able to do"). Cancels the estimate's job too; deposit refunds and open P.O.s
   * are left for Kyle to handle by hand, which the response reports back.
   */
  voidIssuedEstimate: (estimateId: string, reason: string) =>
    request<{
      voided: true;
      jobId: string | null;
      jobAction: "none" | "already_cancelled" | "left_open_other_estimates" | "cancelled_unscheduled" | "cancelled";
      customerNotified: boolean;
      kyleNotified: boolean;
      payments: { id: string; amount: number; method: string; kind: string; paidAt: string | null }[];
      paymentsTotal: number;
      openPurchaseOrders: { number: string; status: string }[];
    }>(`/issued-estimates/${estimateId}/void`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    }),

  /**
   * Mark a sent/viewed/expired estimate LOST (Kyle, 2026-09-20) — the customer hired someone
   * else or is not moving forward. Not void: this is what the win rate reads. Reason from
   * LEAD_LOST_REASONS, the same list leads use.
   */
  markEstimateLost: (estimateId: string, input: { reason: string; notes?: string | null }) =>
    request<{ lost: true; reason: string; notes: string | null }>(`/issued-estimates/${estimateId}/lost`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  /** The way back: a lost estimate returns to sent / viewed / expired, whichever it really is. */
  reopenEstimate: (estimateId: string) =>
    request<{ reopened: true; status: "sent" | "viewed" | "expired" }>(`/issued-estimates/${estimateId}/reopen`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
  /**
   * Archive an unsigned estimate by hand (Kyle, 2026-10-01: "the other ones that are not chosen
   * should be archived"). Not lost (the customer did not say no), not void (nothing was signed):
   * the row keeps its status and is filed behind the Sent card's toggle with the reason.
   */
  archiveEstimate: (estimateId: string, input: { reason?: string | null }) =>
    request<{ archived: true; archivedAt: string; reason: string | null }>(`/issued-estimates/${estimateId}/archive`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  /** The way back: clears the archive; the row returns to the card its status puts it in. */
  unarchiveEstimate: (estimateId: string) =>
    request<{ unarchived: true; status: string }>(`/issued-estimates/${estimateId}/unarchive`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
  /**
   * "Customer accepted" (Kyle, 2026-09-24) — the office records an acceptance it was told about
   * by phone / email / text / in writing / in person. Lands on status "signed" with NO signature
   * image and signedChannel "office"; the job, the invoice email and the deposit request follow
   * as they do after a signature. `selectedOptions` absent = the whole estimate.
   */
  acceptEstimate: (
    estimateId: string,
    input: { acceptedVia: string; acceptedBy: string; note?: string | null; selectedOptions?: string[] | null },
  ) =>
    request<{
      accepted: true; estimateId: string; jobVisitId: string | null; jobJoined: boolean;
      /** The other presented, unsigned estimates at this address that the acceptance archived (2026-10-01). */
      archived?: { id: string; number: string; revision: number; total: number; status: string; quotedRange?: QuoteRange | null }[];
    }>(`/issued-estimates/${estimateId}/accept`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  /** Undo an office-recorded acceptance while nothing has moved; refused once money, a change order or a scheduled job exists. */
  unacceptEstimate: (estimateId: string) =>
    request<{ unaccepted: true; status: "sent" | "viewed" | "expired"; jobAction: "none" | "cancelled_unscheduled" }>(`/issued-estimates/${estimateId}/unaccept`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  estimateChain: () => request<{ estimates: PbChainRow[] }>("/issued-estimates/chain"),

  /**
   * One issued estimate in the account-row projection, for the estimate drawer (2026-09-20).
   * Not `pbIssuedDetail`: that route returns the customer's capability link, which must never
   * enter a drawer payload (PUNCHLIST B4).
   */
  estimateRecord: (estimateId: string) =>
    request<{ estimate: PbIssuedEstimate }>(`/issued-estimates/${estimateId}/record`),

  /**
   * Global search (2026-09-20): one call, six record kinds, ranked numbers-first and capped per
   * kind. A result carries the drawer to open (or `href` for an account). Never a capability
   * token (PUNCHLIST B4) — the server selects explicit fields.
   */
  search: (q: string, per?: number) =>
    request<SearchResponse>(`/search?q=${encodeURIComponent(q)}${per ? `&per=${per}` : ""}`),

  pbCreateJob: (id: string) =>
    request<{ created: boolean; visitId: string }>(`/issued-estimates/${id}/create-job`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  pbAttachDraft: (draftId: string, input: { accountId: string; serviceAddressId: string }) =>
    request<{ ok: true }>(`/price-book/drafts/${draftId}/attach`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  testAccount: () => request<{ exists: boolean; account?: { id: string; name: string }; properties?: Array<{ id: string; name: string; addressLine1: string }>; counts?: { estimates: number; drafts: number } }>("/test-account"),
  testAccountCreate: () => request<{ account: { id: string }; property: { id: string } }>("/test-account", { method: "POST", body: JSON.stringify({}) }),
  testAccountDelete: () => request<{ deleted: boolean; counts: { estimates: number; drafts: number; visits: number; properties: number } }>("/test-account", { method: "DELETE" }),

  pbIssuedRevise: (id: string) =>
    // `replacedInPlace` (2026-11-27): true when the save updated the estimate where it is - same
    // id, number, revision and customer link - because nobody outside the office had seen it.
    request<{ revised: true; estimateId: string; number: string; revision: number; replacedInPlace?: boolean }>(
      `/issued-estimates/${id}/revise`,
      { method: "POST", body: JSON.stringify({}) }
    ),

  /**
   * Home-warranty coverage on an UNSIGNED issued estimate (Kyle, 2026-09-09). `null` clears.
   * The server answers 409 once the estimate is signed — revise it to change coverage then.
   */
  pbSetWarranty: (
    id: string,
    input: { company: string; claimNumber: string; authNumber?: string | null; coveredAmount: number; note?: string | null } | null,
  ) =>
    request<{
      ok: true;
      warranty: WarrantyClaim | null;
      warrantyCovered: number;
      preCoverageTotal: number;
      homeownerTotal: number;
      depositDue: number;
    }>(`/issued-estimates/${id}/warranty`, {
      method: "PATCH",
      // A bare `null` body is refused by the server's strict JSON parser; `{ clear: true }` clears.
      body: JSON.stringify(input ?? { clear: true }),
    }),

  /**
   * Claim tracking on a covered estimate (Kyle, 2026-09-10): submitted / expected / approved /
   * received / deposited / check #, note — bookkeeping, allowed after signing, every change with
   * a reason on the trail. expectedAt defaults to submitted + 45 days when omitted.
   */
  pbWarrantyTracking: (
    id: string,
    input: {
      submittedAt?: string | null; expectedAt?: string | null; approvedAt?: string | null;
      receivedAt?: string | null; depositedAt?: string | null; checkNumber?: string | null;
      note?: string | null; reason: string;
    },
  ) =>
    request<{ ok: true; warranty: WarrantyClaim; changed: boolean }>(`/issued-estimates/${id}/warranty/tracking`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),

  // ── Time and payroll (Kyle, 2026-09-11): two clocks, kept separate ─────────
  // Payroll hours are edited on the Team tab, job hours on the Jobs tab, and
  // every edit takes a reason that lands on the trail.

  payrollWeek: (technicianId: string, start: string) =>
    request<PayrollWeek>(`/time/technicians/${technicianId}/week?start=${encodeURIComponent(start)}`),

  createShiftEntry: (input: { technicianId: string; startedAt: string; endedAt?: string | null; note?: string | null }) =>
    request<{ id: string }>("/time/shifts", { method: "POST", body: JSON.stringify(input) }),
  updateShiftEntry: (id: string, input: { startedAt?: string; endedAt?: string | null; note?: string | null; reason: string }) =>
    request<{ id: string }>(`/time/shifts/${id}`, { method: "PATCH", body: JSON.stringify(input) }),
  deleteShiftEntry: (id: string, reason: string) =>
    request<void>(`/time/shifts/${id}`, { method: "DELETE", body: JSON.stringify({ reason }) }),

  jobTime: (visitId: string) => request<JobTimeView>(`/time/jobs/${visitId}`),
  createJobSession: (visitId: string, input: { technicianId: string; startedAt: string; endedAt?: string | null; note?: string | null }) =>
    request<{ id: string }>(`/time/jobs/${visitId}/sessions`, { method: "POST", body: JSON.stringify(input) }),
  updateJobSession: (id: string, input: { startedAt?: string; endedAt?: string | null; note?: string | null; reason: string }) =>
    request<{ id: string }>(`/time/sessions/${id}`, { method: "PATCH", body: JSON.stringify(input) }),
  deleteJobSession: (id: string, reason: string) =>
    request<void>(`/time/sessions/${id}`, { method: "DELETE", body: JSON.stringify({ reason }) }),

  /** Rule 5: close a flagged clock at the time it really ended. */
  confirmTimeEntry: (input: { kind: "shift" | "job"; id: string; endedAt: string; reason: string }) =>
    request<{ id: string }>("/time/confirm", { method: "POST", body: JSON.stringify(input) }),

  commissionQuote: (visitId: string, technicianId: string) =>
    request<CommissionQuote>(`/time/commissions/quote?visitId=${encodeURIComponent(visitId)}&technicianId=${encodeURIComponent(technicianId)}`),
  /** The commissions recorded on ONE job (test or not — asking about a job answers about that job). */
  jobCommissions: (visitId: string) =>
    request<CommissionRow[]>(`/time/commissions?visitId=${encodeURIComponent(visitId)}`),
  createCommission: (input: {
    technicianId: string; visitId?: string | null; basis: "job_profit" | "manual";
    percent?: number | null; amount?: number | null; note?: string | null; reason?: string | null;
  }) => request<{ id: string }>("/time/commissions", { method: "POST", body: JSON.stringify(input) }),
  /** Void a recorded commission (reason required; the row stays, marked void). The old hard DELETE answers 410. */
  voidCommission: (id: string, reason: string) =>
    request<{ ok: boolean; id: string }>(`/time/commissions/${id}/void`, { method: "POST", body: JSON.stringify({ reason }) }),

};

// ─── Time and payroll types (Kyle, 2026-09-11) ───────────────────────────────

export interface PayrollEntry {
  kind: "shift" | "job";
  id: string;
  startedAt: string;
  endedAt: string | null;
  minutes: number | null;
  /**
   * What this entry pays at: the rate frozen when it closed, or the tech's
   * CURRENT rate for entries that closed before a rate existed. Null only when
   * no rate has ever been set.
   */
  rateApplied: number | null;
  /** True when the rate came off the entry, false when it is the current rate. */
  rateFrozen?: boolean;
  regularMinutes: number;
  overtimeMinutes: number;
  pay: number | null;
  source?: string;
  note: string | null;
  visitId?: string;
  visitLabel?: string | null;
  endedReason?: string | null;
  flagged: boolean;
  confirmed: boolean;
  open: boolean;
}

export interface FlaggedClock {
  kind: "shift" | "job";
  id: string;
  technicianId: string | null;
  visitId: string | null;
  startedAt: string;
  hoursOpen: number;
  /** Whose job it was (Kyle, 2026-09-11: "it says job started but doesn't say which job"). */
  jobLabel: string | null;
}

export interface CommissionRow {
  id: string;
  technicianId: string;
  technicianName?: string;
  visitId: string | null;
  visitLabel: string | null;
  basis: string;
  percent: number | null;
  amount: number;
  note: string | null;
  reason: string | null;
  earnedAt: string;
  paidAt: string | null;
  /** Set when the commission was voided: kept on the list, struck through, never summed. */
  voidedAt?: string | null;
  voidedBy?: string | null;
  voidReason?: string | null;
}

export interface PayrollWeek {
  technicianId: string;
  technicianName: string;
  weekStart: string;
  weekEnd: string;
  shiftMinutes: number;
  jobMinutes: number;
  /** Job time paid with no shift clocked — the payroll floor. Add to shiftMinutes for paid hours. */
  impliedMinutes: number;
  /** Paid − job: drive, shop, supply house. Company overhead, never job cost. */
  unbilledMinutes: number;
  regularMinutes: number;
  overtimeMinutes: number;
  rate: number | null;
  rateSet: boolean;
  regularPay: number;
  /** The extra 0.5× riding the hours that crossed 40, in the order worked. */
  overtimePremium: number;
  commissions: number;
  total: number;
  openEntries: number;
  flagged: FlaggedClock[];
  shifts: PayrollEntry[];
  sessions: PayrollEntry[];
  commissionRows: CommissionRow[];
}

export interface JobTimeView {
  visitId: string;
  technicians: Array<{
    technicianId: string;
    name: string;
    minutes: number;
    hours: number;
    rate: number | null;
    rateSet: boolean;
    cost: number | null;
    /** A counted session of theirs closed with no rate (optional so an older server build parses). */
    rateMissing?: boolean;
    assigned: boolean;
  }>;
  sessions: PayrollEntry[];
  totalMinutes: number;
  totalHours: number;
  laborCost: number | null;
  anyRateMissing: boolean;
}

/** One technician's labor on the job at total cost (decision 10, Kyle 2026-10-08) — its own row. */
export interface CommissionLaborRow {
  technicianId: string;
  name: string;
  hours: number;
  /** Hours × the rate frozen on each session; null when a session has no rate. */
  wage: number | null;
  rateMissing: boolean;
  /** wage × (1 + employer cost % / 100); null when the wage or the percent is missing. */
  total: number | null;
}

/**
 * The commission math, every term its own row (decision 10, Kyle 2026-10-08): revenue (+ financing
 * fee) − material − fees (permits/inspections, Synchrony's cut, Stripe's fee per card payment) −
 * labor at total cost = profit, floored at $0 for the commission. `profit` is null while anything
 * is MISSING, and `missing` says what in words.
 */
export interface CommissionQuote {
  visitId: string;
  technicianId: string;
  revenue: number | null;
  materialCost: number;
  materialSource: string;
  fees: number;
  /** "synchrony" (2026-10-09): Synchrony's cut on a financed balance. "stripe" (Unit 6D): Stripe's processing fee on one card payment. */
  feeRows: Array<{ kind: "receipt" | "card" | "synchrony" | "stripe"; id: string; label: string; category: string; amount: number }>;
  /** Card payments whose Stripe fee could not be read, each with the reason — profit is null while any exist. */
  feeProblems: Array<{ paymentId: string; amount: number; reason: string }>;
  /** The financing fee counted into revenue (decision 10). */
  financingFee: number;
  laborRows: CommissionLaborRow[];
  laborWage: number | null;
  employerCostPercent: number | null;
  employerCostSet: boolean;
  laborCost: number | null;
  missing: string[];
  /** May be negative — shown as such; the commission is taken on commissionableProfit. */
  profit: number | null;
  commissionableProfit: number | null;
  percent: number | null;
  percentSet: boolean;
  amount: number | null;
}

// ─── Health Record types ─────────────────────────────────────────────────────

export interface Technician {
  id: string;
  name: string;
  email?: string | null;
  phone?: string | null;
  employeeNumber?: string | null;
  role: string;
  /** Kyle's session only: every other session gets the row without it (work order agent-team, U10). */
  accessToken?: string;
  isActive: boolean;
  /** Set by the Team page's "verify calendar" probe — Google can read their calendar. */
  calendarShared: boolean;
  /** Typed by Kyle, never defaulted. Null shows as "rate not set", never as $0. */
  hourlyRate?: number | null;
  /** Percentage of JOB PROFIT (revenue − material − fees), hand-entered. */
  commissionPercent?: number | null;
  createdAt: string;
  _count?: { assignments: number; healthInspections: number };
}

// ─── Company settings types ─────────────────────────────────────────────

export interface CompanyProfile {
  companyName: string;
  address: string;
  phone: string;
  email: string;
  licenseNumber: string;
  licenseState: string;
  licenseExpiration: string;
  insuranceCarrier: string;
  insurancePolicyNumber: string;
  insuranceExpiration: string;
  financingUrl: string;
}

export interface OperatingHours {
  weekdays: string;
  saturday: string;
  sunday: string;
  afterHoursPolicy: string;
}

export interface Territory {
  zip: string;
  area: string;
  codeCycle: string;
  utilityProvider: string;
  utilityPhone: string;
  utilityEmail: string;
  utilityNotes: string;
  inspectorName: string;
  inspectorPhone: string;
  inspectorEmail: string;
  inspectorNotes: string;
}

export interface LegalInfo {
  warrantyText: string;
  policiesText: string;
  insuranceNotes: string;
}

/** Kyle, 2026-09-23: "Get the direct cost and apply TN tax rate." salesTaxRate is a
 * DECIMAL FRACTION (0.0975), never a percent — the Settings field converts on save/load. */
export interface PurchasingSettings {
  salesTaxRate: number;
}

/** Kyle, 2026-10-27: "I want to be able to edit the chosen hourly rate in the app." The shapes of
 * GET /price-book/billed-rate/preview and POST /price-book/billed-rate (src/services/billedRateChange.ts). */
export interface BilledRateTierChange { from: number | null; to: number | null }
export interface BilledRatePreview {
  currentRate: number | null;
  newRate: number;
  rowsInBook: number;
  repriceCount: number;
  unchangedCount: number;
  assemblyCount: number;
  convertedRows: { itemId: string; description: string | null; kind: "RATE-AS-MATERIAL" | "PER-DOLLAR" }[];
  samples: {
    itemId: string;
    description: string | null;
    normal: BilledRateTierChange | null;
    difficult: BilledRateTierChange | null;
    veryDifficult: BilledRateTierChange | null;
  }[];
  untouched: { itemId: string; description: string | null; why: string }[];
  untouchedCount: number;
  openDrafts: number;
}
export interface BilledRateApplied {
  previousRate: number | null;
  newRate: number;
  rowsUpdated: number;
  editsWritten: number;
  untouched: { itemId: string; description: string | null; why: string }[];
  untouchedCount: number;
  draftsResnapshotted: number;
}

/** Kyle, 2026-10-08 (decision 10): labor on a job is the TOTAL cost Red Cedar pays. The employer cost
 * on top of wages is a PERCENT (9.5 = 9.5%) — the server refuses a fraction; null until Kyle sets it,
 * and the commission basis says "employer cost % not set" until then. */
export interface PayrollSettings {
  employerCostPercent: number | null;
}

export interface CompanySettings {
  companyProfile?: CompanyProfile | null;
  operatingHours?: OperatingHours | null;
  territories?: Territory[] | null;
  legal?: LegalInfo | null;
  purchasing?: PurchasingSettings | null;
  payroll?: PayrollSettings | null;
}

/** What the crew routes say beside the change itself (services/visitCrew.ts). */
export interface CrewChangeNotes {
  /** A different tech became the lead (the lead was removed, or the job had none). */
  promoted?: { technicianId: string; name: string } | null;
  /** The change saved but the Google event could not be updated; shown to the office as-is. */
  warning?: string | null;
}

export interface VisitAssignment {
  id: string;
  visitId: string;
  technicianId: string;
  role: string;
  status: string;
  assignedAt: string;
  completedAt?: string | null;
  technician: { id: string; name: string; role?: string; isActive?: boolean; employeeNumber?: string | null };
}

export interface HealthInspectionSummary {
  id: string;
  visitId: string;
  propertyId: string;
  customerId: string;
  jurisdictionId: string;
  inspectionDate: string;
  /** v1 only — the retired 0-100 headline. Null on findings-led v2 records. */
  score: number | null;
  schemaVersion: "v1" | "v2" | "v3";
  scope: "full" | "phase1";
  itemsAssessed: number;
  failCount: number;
  monitorCount: number;
  passCount: number;
  belowStandardCount: number;
  naCount: number;
  criticalFindingsJson: string;
  contractorReviewed: boolean;
  reviewedBy?: string | null;
  syncedAt: string;
  technician?: { id: string; name: string; employeeNumber?: string | null } | null;
  // ── Account Health Records section (2026-08-24) ──
  acknowledgedAt?: string | null;
  customerSignerName?: string | null;
  ackSkippedReason?: string | null;
  property?: { id: string; addressLine1: string; city: string; state: string } | null;
  deliveries?: Array<{ id: string; sentTo: string; sentBy: string; sentAt: string }>;
  /** True when the A2 load calc is on the record — unlocks the generator sizing report. */
  hasLoadCalc?: boolean;
}

export interface HealthInspectionDetail extends HealthInspectionSummary {
  itemsJson: string;
  loadCalcJson?: string | null;
  appVersion?: string | null;
  reviewedAt?: string | null;
  reviewedBy?: string | null;
  photos?: Array<{ id: string; mimeType: string; sizeBytes: number; uploadedAt: string }>;
}

/**
 * Open a session-protected PDF in a new tab.
 *
 * ── WHY A PLAIN LINK DOES NOT WORK ─────────────────────────────────────────────────────────────
 *
 * Every PDF on this app sits behind the operator session, and the session is a Bearer token in
 * localStorage — a browser will not attach it to an `<a href>`. I shipped the signed-agreement
 * links on the account page as plain anchors on 2026-08-20 and every one of them would have
 * answered 401. It looks like a working link right up until it is pressed.
 *
 * So the bytes are fetched properly and handed to the tab as a blob. The tab is opened
 * SYNCHRONOUSLY, before the await, because a `window.open` that happens after an async hop has
 * lost the user gesture and gets blocked as a popup.
 */
export async function openProtectedPdf(path: string): Promise<void> {
  const tab = window.open("", "_blank");
  try {
    const url = await fetchProtectedObjectUrl(path);
    if (tab) tab.location.href = url;
    else window.location.href = url;
  } catch (err) {
    tab?.close();
    // Surfaced rather than swallowed — a button that silently does nothing is the defect this
    // whole screen has been paying for.
    alert(`Could not open the document: ${(err as Error).message}`);
  }
}
