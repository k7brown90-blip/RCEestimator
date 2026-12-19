import { LOST_REASONS, type IssuedEstimateStatus } from "../../../shared/estimateStatus";
import type { AcceptedVia, SignedChannel } from "../../../shared/acceptance";
import { LEAD_PLATFORMS, type LeadPlatform } from "../../../shared/leadPlatform";
import type { DraftOptionSet, EstimateOptionLetter } from "../../../shared/estimateOptions";
import type { DraftLifecycle } from "../../../shared/draftLifecycle";
import type { QuoteMoney, QuoteRange } from "../../../shared/quoteMoney";
import type { LeadBallpark } from "../../../shared/leadBallpark";

export type { IssuedEstimateStatus };
export type EstimateStatus = "draft" | "review" | "sent" | "accepted" | "declined" | "expired" | "revised";

/** Visit.status — the job's own lifecycle, distinct from its estimate's status. */
export type JobStatus =
  | "estimate"
  | "contracted"
  | "scheduled"
  | "in_progress"
  | "completed"
  | "cancelled";

/** Jobs in these states belong to the Archived tab. */
export const ARCHIVED_JOB_STATUSES: JobStatus[] = ["completed", "cancelled"];

export const isArchivedJob = (status: string): boolean =>
  ARCHIVED_JOB_STATUSES.includes(status as JobStatus);

/**
 * Kyle, 2026-08-29: "Signed estimates turn into active jobs. Consultations
 * just get marked completed and archived." Estimate-stage visits are
 * consultations — never counted as active jobs anywhere in the UI.
 */
export const ACTIVE_JOB_STATUSES: JobStatus[] = ["contracted", "scheduled", "in_progress"];

export const isActiveJob = (status: string): boolean =>
  ACTIVE_JOB_STATUSES.includes(status as JobStatus);

export type JobCosts = {
  estimatedCost: number | null;
  materialCost: number;
  laborHours: number;
  laborRate: number;
  laborCost: number;
  overhead: number;
  totalCost: number;
  revenue: number | null;
  grossProfit: number | null;
  margin: number | null;
  /**
   * Where materialCost came from (Kyle, 2026-09-19, "the P.O. is the money"):
   * the money on the P.O.s tagged to the job — card charges plus typed
   * not-on-card amounts — or nothing.
   */
  materialSource?: MaterialSource;
  /**
   * Synchrony's cut and card processing fees (Kyle, 2026-10-09, ruling 6) — inside totalCost,
   * each its own row. `cardFeesPending` lists card payments whose Stripe fee is not known yet,
   * with why: shown as "pending — <reason>", never $0. Optional so an older server build parses.
   */
  synchronyCut?: number;
  cardFees?: number;
  cardFeesPending?: CardFeePending[];
};

export type CardFeePending = { paymentId: string; amount: number; reason: string };

/**
 * "Card processing fees" as every cost surface prints it: the fees that could be read, and a
 * pending note when any card payment's fee is not known yet (ruling 6 — pending, never $0).
 */
export function cardFeesPendingNote(costs: { cardFees?: number; cardFeesPending?: CardFeePending[] }): string | null {
  const pending = costs.cardFeesPending ?? [];
  if (pending.length === 0) return null;
  const n = pending.length;
  return `${n} card payment${n === 1 ? "" : "s"} pending — ${pending[0].reason}`;
}

export type MaterialSource = "po" | "none";

/** The label every money surface prints beside a material figure. */
export const MATERIAL_SOURCE_LABEL: Record<MaterialSource, string> = {
  po: "from the job's P.O.s",
  none: "no P.O. money on this job",
};

// ─── Materials used on a job (Kyle, 2026-09-09, Build 4) ─────────────────────

export type OnHand = { qty: number; unit: string | null; avgUnitCost: number | null };

export type SuggestedMaterialLine = {
  itemId: string;
  name: string;
  qty: number;
  unit: string | null;
  onHand: number;
  avgUnitCost: number | null;
  /** Already consumed for this job, so a second close-out pass does not double up. */
  consumedQty: number;
};

export type JobMaterialLine = {
  movementId: string;
  kind: "consume" | "return" | "correction";
  itemId: string;
  name: string;
  unit: string | null;
  qty: number;
  unitCost: number | null;
  /** Signed: a consume charges, a return credits. */
  cost: number;
  reason: string | null;
  actor: string;
  at: string;
  onVisitId: string | null;
};

export type JobMaterialShortageLine = {
  itemId: string;
  name: string;
  unit: string | null;
  neededQty: number;
  consumedQty: number;
  /** On the ONE truck named at `JobMaterialsView.truck`. */
  onHand: number;
  /** Already on this job's open (not cancelled, not yet landed) purchase orders. */
  qtyOnOpenPOs: number;
  /** max(0, (neededQty - consumedQty) - onHand - qtyOnOpenPOs). */
  shortBy: number;
};

export type JobMaterialsView = {
  jobId: string;
  truck: { id: string; name: string };
  estimate: { id: string; number: string; title: string } | null;
  suggested: SuggestedMaterialLine[];
  /** The pre-fill for "Create P.O." — only positive shortages. */
  shortages: JobMaterialShortageLine[];
  lines: JobMaterialLine[];
  /** What the ledger says the job drew off the truck — inventory, not cost. */
  stock: { consumed: number; returned: number; net: number; movementCount: number } | null;
  receipts: Array<{
    id: string; vendor: string | null; amount: number; category: string; status: string; receivedAt: string;
    purchaseOrderId: string | null; purchaseOrderNumber: string | null;
    hasFile: boolean;
    note: string | null;
  }>;
  /** THE MONEY: card charges + typed not-on-card amounts on the job's P.O.s. */
  materialCost: number;
  materialSource: MaterialSource;
  po: { card: number; typed: number; net: number; poCount: number } | null;
  /** The signed estimate's frozen material — display only, never cost. */
  estimateMaterial: number | null;
};

export type ConsumeLineInput = { itemId?: string; name?: string | null; qty: number; unit?: string | null };

export type MaterialsByMonth = {
  year: number;
  months: { month: number; bought: number; used: number; inventoryValue: number }[];
  totals: { bought: number; used: number };
};

export type AssignedTechnician = {
  id: string;
  name: string;
  role: string;
  assignmentStatus?: string;
};

export type JobSummary = {
  visitId: string;
  visitDate: string;
  mode: string;
  purpose?: string | null;
  status: JobStatus;
  jobType?: string | null;
  scheduledStart?: string | null;
  scheduledEnd?: string | null;
  estimatedDurationDays?: number | null;
  estimatedDurationHours?: number | null;
  contractedAt?: string | null;
  confirmationStatus?: string | null;
  technicians: AssignedTechnician[];
  property: {
    id: string;
    name: string;
    addressLine1: string;
    city: string;
    state: string;
  };
  customer: {
    id: string;
    name: string;
    phone?: string | null;
  };
  completedAt?: string | null;
  estimate: {
    id: string;
    title: string;
    status: EstimateStatus;
    revision: number;
    totalCost: number | null;
    /** Unsigned one-or-the-other only: the card prints this range instead of the sum (Kyle, 2026-11-18). */
    quotedRange?: QuoteRange | null;
    hasAcceptance: boolean;
  } | null;
  costs: JobCosts;
};

export type Customer = {
  id: string;
  name: string;
  email?: string | null;
  phone?: string | null;
  /** The price-book practice account — kept out of every money report. */
  isTestAccount?: boolean;
  /**
   * WHICH PLATFORM brought this account (Kyle, 2026-09-20) — copied from the lead when a NEW
   * account is created at convert, and never overwritten afterwards. Null on every account that
   * predates the field or came in another door; the funnel reads that as "unknown".
   */
  platform?: LeadPlatform | null;
  /**
   * LIFETIME MONEY COLLECTED — the ONE definition (services/lifetimeCollected.ts): payments that
   * are paid, not the retired "discount" rows, either payer, test account excluded. Served by the
   * accounts list so no surface computes its own answer (PUNCHLIST E5).
   */
  lifetimeCollected?: number;
  properties?: Property[];
};

export type Property = {
  id: string;
  customerId: string;
  name: string;
  addressLine1: string;
  addressLine2?: string | null;
  city: string;
  state: string;
  postalCode: string;
  notes?: string | null;
  occupancyType?: string | null;
  /**
   * Explicit office override for the code jurisdiction at this address. Null means
   * "derive it from the ZIP" — see services/jurisdictionResolver.ts. The Health
   * Record reads this to decide which NEC edition an address is assessed under.
   */
  jurisdictionId?: string | null;
  customer?: Customer;
  systemSnapshot?: SystemSnapshot | null;
  visits?: Visit[];
  estimates?: Estimate[];
};

/**
 * One shape for creating and editing an address.
 *
 * `null` clears a field; omitting it leaves it alone. `jurisdictionId: null` hands
 * the decision back to the ZIP-based resolver, which is the right default — a
 * value here is an override the office made deliberately.
 */
export type PropertyWriteInput = {
  name?: string;
  addressLine1?: string;
  addressLine2?: string | null;
  city?: string;
  state?: string;
  postalCode?: string;
  notes?: string | null;
  occupancyType?: string;
  jurisdictionId?: string | null;
  /** Moves the address to another account. Refused once it has job history. */
  customerId?: string;
};

export type SystemSnapshot = {
  id: string;
  propertyId: string;
  serviceSummary?: string | null;
  panelSummary?: string | null;
  groundingSummary?: string | null;
  wiringMethodSummary?: string | null;
  deficienciesJson?: string | null;
  changeLogJson?: string | null;
  updatedAt: string;
};

export type Visit = {
  id: string;
  propertyId: string;
  customerId: string;
  mode: string;
  purpose?: string | null;
  jobType?: string | null;
  notes?: string | null;
  status?: string | null;
  visitDate: string;
  scheduledStart?: string | null;
  scheduledEnd?: string | null;
  estimatedDurationDays?: number | null;
  estimatedDurationHours?: number | null;
  googleEventId?: string | null;
  confirmationStatus?: string | null;
  contractedAt?: string | null;
  /** Set when the visit (a consultation, or later a job) was closed out. */
  completedAt?: string | null;
  estimatedCost?: number | null;
  laborHours?: number | null;
  overheadAllocation?: number | null;
  revenue?: number | null;
  property?: Property;
  customer?: Customer;
  customerRequest?: {
    id: string;
    requestText: string;
    urgency?: string | null;
  } | null;
  observations?: Array<{ id: string; observationText: string; location?: string | null; createdAt: string }>;
  findings?: Array<{ id: string; findingText: string; confidence?: string | null; createdAt: string }>;
  limitations?: Array<{ id: string; limitationText: string; createdAt: string }>;
  recommendations?: Array<{ id: string; recommendationText: string; priority?: string | null; createdAt: string }>;
  estimates?: Estimate[];
};

export type EstimateOption = {
  id: string;
  estimateId: string;
  optionLabel: string;
  description?: string | null;
  sortOrder: number;
  accepted: boolean;
  subtotalLabor: number;
  subtotalMaterial: number;
  subtotalOther: number;
  totalCost: number;
  assemblies?: EstimateAssembly[];
};

export type EstimateAssembly = {
  id: string;
  optionId: string;
  assemblyTemplateId: string;
  location?: string | null;
  quantity: number;
  parameters?: Record<string, unknown>;
  totalCost: number;
  laborCost: number;
  materialCost: number;
  otherCost: number;
  assemblyNotes?: string | null;
  assemblyTemplate?: AssemblyTemplate;
  companionSuggestions?: CompanionSuggestion[];
  components?: Array<{
    id: string;
    componentType: string;
    code: string;
    description: string;
    quantity: number;
    unit?: string | null;
    unitCost: number;
    laborHours: number;
    laborRate: number;
    extendedCost: number;
  }>;
};

export type CompanionSuggestion = {
  assemblyNumber: number;
  templateId: string;
  name: string;
  reason: string;
  required: boolean;
};

export type Estimate = {
  id: string;
  visitId: string;
  propertyId: string;
  status: EstimateStatus;
  revision: number;
  title: string;
  notes?: string | null;
  materialMarkupPct: number;
  laborMarkupPct: number;
  options: EstimateOption[];
  permitStatus?: {
    required: boolean;
    permitType?: string | null;
    status: string;
    permitNumber?: string | null;
    cost: number;
  } | null;
  inspections: Array<{ id: string; inspectionType: string; status: string; notes?: string | null; correctionsJson?: string | null }>;
  proposalDeliveries: Array<{ id: string; deliveredAt: string; pdfPath: string; method: string }>;
  signatures: Array<{ id: string; signerName: string; signerEmail?: string | null; signedAt: string }>;
  acceptance?: { id: string; optionId: string; status: string; acceptedAt: string; signatureId?: string | null } | null;
  changeOrders: Array<{ id: string; sequenceNumber: number; title: string; reasonType?: string | null; deltaTotal: number; createdAt: string }>;
};

export type AssemblyTemplate = {
  id: string;
  assemblyNumber: number;
  name: string;
  description?: string | null;
  category?: string | null;
  tier: string;
  parameterDefinitions?: AssemblyParameterDefinition[];
  variants?: AssemblyTemplateVariant[];
  components: Array<{
    id: string;
    componentType: string;
    description: string;
    quantity: number;
    unitCost: number;
    laborHours: number;
    laborRate: number;
  }>;
};

export type AssemblyParameterDefinition = {
  id: string;
  templateId: string;
  key: string;
  label: string;
  valueType: "string" | "integer" | "number" | "boolean" | "enum";
  required: boolean;
  defaultValueJson?: string | null;
  enumOptionsJson?: string | null;
  unit?: string | null;
  helpText?: string | null;
  estimatorFacing: boolean;
  sortOrder: number;
  minValue?: number | null;
  maxValue?: number | null;
};

export type AssemblyTemplateVariant = {
  id: string;
  templateId: string;
  variantKey: string;
  variantValue?: string | null;
  notes?: string | null;
};

// ─── Atomic Model Types ───────────────────────────────────────────────────────

export type AtomicUnit = {
  id: string;
  code: string;
  category: string;
  name: string;
  unitType: string;
  visibilityTier: number;
  baseLaborHrs: number;
  baseLaborRate: number;
  baseMaterialCost: number;
  necRefsJson?: string | null;
  requiresCableLength: boolean;
  requiresEndpoint: boolean;
  resolverGroupId?: string | null;
  isActive: boolean;
  sortOrder: number;
};

export type ModifierDef = {
  id: string;
  modifierType: string;
  value: string;
  label: string;
  laborMultiplier: number;
  materialMult: number;
  appliesTo: "ITEM" | "ESTIMATE";
  isDefault: boolean;
};

export type ItemModifier = {
  id: string;
  modifierType: string;
  modifierValue: string;
  laborMultiplier: number;
  materialMult: number;
};

export type EstimateItem = {
  id: string;
  estimateOptionId: string;
  atomicUnitId: string;
  location?: string | null;
  quantity: number;
  snapshotLaborHrs: number;
  snapshotLaborRate: number;
  snapshotMaterialCost: number;
  // Circuit-specific
  circuitVoltage?: number | null;
  circuitAmperage?: number | null;
  environment?: string | null;
  exposure?: string | null;
  cableLength?: number | null;
  resolvedWiringMethod?: string | null;
  resolvedCableCode?: string | null;
  resolvedCableLaborHrs?: number | null;
  resolvedCableLaborCost?: number | null;
  resolvedCableMaterialCost?: number | null;
  // Costs
  laborCost: number;
  materialCost: number;
  totalCost: number;
  modifiers?: ItemModifier[];
  atomicUnit?: Pick<AtomicUnit, "code" | "name" | "category" | "unitType" | "requiresCableLength">;
};

export type SupportItem = {
  id: string;
  estimateId: string;
  supportType: string;
  description: string;
  laborHrs?: number | null;
  laborRate?: number | null;
  laborCost: number;
  otherCost: number;
  totalCost: number;
  isOverridden: boolean;
  overrideNote?: string | null;
  sourceRule?: string | null;
};

// ─── Calendar / Schedule Types ───────────────────────────────────────────────

export type CalendarEvent = {
  id: string;
  summary: string;
  description: string | null;
  start: string;
  end: string;
  startLocal: string;
  endLocal: string;
  location: string | null;
};

export type MonthSchedule = {
  year: number;
  month: number;
  days: Array<{ date: string; dayOfMonth: number; weekday: number; events: CalendarEvent[] }>;
};

export type WeekSchedule = {
  weekOf: string;
  days: Array<{ date: string; events: CalendarEvent[] }>;
};

export type AvailabilitySlot = { start: string; end: string };
export type DayAvailability = { date: string; slots: AvailabilitySlot[]; timezone: string };
export type AvailabilityResponse = {
  available_slots: DayAvailability[];
  current_time_central: string;
  current_date_central: string;
};

/**
 * Estimates book a 2-hour slot with an hour of travel leeway; production work
 * claims whole business days. Derived server-side from Visit.status.
 */
export type AppointmentKind = "estimate" | "production";

export type ScheduleJobResult = {
  jobId: string;
  scheduledStart: string;
  scheduledEnd: string;
  durationDays: number;
  appointmentKind: AppointmentKind;
  travelBufferMinutes: number;
  customerNotified: boolean;
  kyleNotified: boolean;
  googleEventId: string;
};

export type CalendarAppointment = {
  visitId: string;
  customerId: string;
  customerName: string;
  customerPhone: string | null;
  propertyId: string;
  address: string;
  status: JobStatus;
  jobType: string | null;
  purpose: string | null;
  appointmentKind: AppointmentKind;
  scheduledStart: string;
  scheduledEnd: string | null;
  /** Set once the consultation was closed out (its status stays "estimate"). */
  completedAt: string | null;
  travelBufferMinutes: number;
  estimatedDurationDays: number | null;
  estimatedDurationHours: number | null;
  confirmationStatus: string | null;
  googleEventId: string | null;
  technicians: AssignedTechnician[];
  revenue: number | null;
  estimateTotal: number | null;
};

export type UnscheduledJob = {
  visitId: string;
  customerId: string;
  customerName: string;
  propertyId: string;
  address: string;
  status: JobStatus;
  jobType: string | null;
  purpose: string | null;
  appointmentKind: AppointmentKind;
  estimatedDurationDays: number | null;
  /** Set once the consultation was closed out (its status stays "estimate"). */
  completedAt: string | null;
  createdAt: string;
  /** Contracted rows: is the deposit in (Kyle's rail ruling, 2026-09-02)? Null for estimate visits. */
  depositSatisfied: boolean | null;
};

/**
 * The CRM calendar. Appointments come from Visit rows (authoritative — they carry
 * the job link, costs and tech assignments); googleOnlyEvents are calendar entries
 * with no matching job, kept visible so manual bookings don't disappear.
 */
export type CalendarSchedule = {
  start: string;
  end: string;
  appointments: CalendarAppointment[];
  unscheduled: UnscheduledJob[];
  googleOnlyEvents: CalendarEvent[];
};

export type LeadStatus = "new" | "contacted" | "converted" | "lost";
/**
 * Every value that actually reaches this column. `savannah_text` is written by
 * the SMS agent and `retention` by the annual-renewal sweep — both were missing,
 * so the source badge rendered unstyled for them. `manual` is the CRM's own form.
 */
export type LeadSource =
  | "manual"
  | "phone"
  | "email"
  | "web"
  | "referral"
  | "savannah_text"
  | "retention";

export const LEAD_SOURCES: LeadSource[] = [
  "manual", "phone", "email", "web", "referral", "savannah_text", "retention",
];

/**
 * Where a lead sits in the funnel.
 * - open — not yet scheduled and not written off. This is the Leads tab.
 *   A converted lead still counts as open until it has an appointment;
 *   conversion creates a job, not a booking.
 * - scheduled — has an appointment, so it lives on the Calendar.
 * - closed — lost, or its job is completed/cancelled.
 */
export type LeadPipeline = "open" | "scheduled" | "closed";

/** The Visit a lead was converted into, resolved server-side. */
export type LeadLinkedVisit = {
  id: string;
  status: JobStatus;
  scheduledStart: string | null;
  scheduledEnd: string | null;
  estimatedDurationDays: number | null;
  jobType: string | null;
  purpose: string | null;
};

/**
 * The website booking chat on a lead (plan 2026-10-30-website-booking-chat) — what the lead
 * drawer's "Website chat" section shows. Customer-provided text, recorded as written.
 */
export type BookingChatStatus = "open" | "unbooked" | "held" | "confirmed" | "released" | "out_of_scope";

export type LeadBookingChat = {
  id: string;
  status: BookingChatStatus;
  srcParam: string | null;
  platform: string | null;
  priority: boolean;
  /** The customer's exact words about the priority condition. */
  priorityQuote: string | null;
  originalRequest: string | null;
  squareFootage: string | null;
  yearBuilt: string | null;
  concerns: Array<{ room: string; description: string; photoId: string | null }>;
  questionsForKyle: string[];
  prepAreas: string[];
  transcript: Array<{ role: string; content: string; at: string }>;
  heldStart: string | null;
  heldEnd: string | null;
  /** "Tuesday, November 3, 8:00 AM – 10:00 AM" in Central Time, worded by the server. */
  heldLabel: string | null;
  messageCount: number;
  lastActivityAt: string;
  kyleNotifiedAt: string | null;
  confirmedAt: string | null;
  releasedAt: string | null;
  createdAt: string;
};

/** What "Confirm booking" answers with (POST /leads/:leadId/confirm-booking). */
export type ConfirmBookingResult = {
  visitId: string;
  customerId: string;
  scheduledStart: string;
  scheduledEnd: string;
  label: string;
  photosCopied: number;
  /** Where the customer's confirmation email went; null = the account has no email. */
  customerEmail: string | null;
  kyleEmailed: boolean;
  warnings: string[];
};

/** A photo the homeowner sent through the chat. Metadata only — the bytes are fetched with the session. */
export type LeadPhotoMeta = {
  id: string;
  kind: "concern" | "panel" | string;
  room: string | null;
  caption: string | null;
  mimeType: string;
  sizeBytes: number;
  uploadedAt: string;
};

export type Lead = {
  id: string;
  name: string;
  email?: string | null;
  phone?: string | null;
  source: LeadSource;
  /**
   * WHICH PLATFORM sent the lead (Kyle, 2026-09-20) — google | yelp | nextdoor | angi |
   * referral | repeat_customer | other, from shared/leadPlatform.ts. Separate from `source`,
   * which is the CHANNEL it arrived on. `null` = never tagged; the funnel reads that as
   * "unknown" rather than guessing, and it is editable after the fact because a phone lead
   * arrives untagged.
   */
  platform?: LeadPlatform | null;
  /**
   * Google Ads attribution (2026-12-07): the landing-page UTM tags and the Google click id, posted by
   * the website quick form. Read-only intake facts; null when the visitor arrived without them.
   */
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  gclid?: string | null;
  /** More ad attribution (2026-12-19): iOS/Safari click ids, the ad group, and the landing / sending pages. */
  wbraid?: string | null;
  gbraid?: string | null;
  utmContent?: string | null;
  landingPage?: string | null;
  currentPage?: string | null;
  status: LeadStatus;
  leadStatus?: LeadPipelineStatus;
  notes?: string | null;
  /** Free text from the intake webhook. Manual entry fills the structured fields. */
  address?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
  jobType?: string | null;
  callType?: string | null;
  referredBy?: string | null;
  urgentFlag?: boolean;
  warrantyCall?: boolean;
  warrantyNote?: string | null;
  contactPreference?: string | null;
  bestTimeToReach?: string | null;
  followUpDate?: string | null;
  followUpReason?: string | null;
  followUpCount?: number;
  lostReason?: string | null;
  /** Internal only — verbatim customer feedback, never shown to the customer. */
  lostNotes?: string | null;
  customerId?: string | null;
  propertyId?: string | null;
  visitId?: string | null;
  existingVisitId?: string | null;
  linkedVisit?: LeadLinkedVisit | null;
  /** Website booking chat — null for a lead that did not come through it. Only on the single-lead read. */
  bookingChat?: LeadBookingChat | null;
  photos?: LeadPhotoMeta[];
  /**
   * The lead's saved ballpark estimate (Kyle, 2026-11-15, plan lead-intake-fixes F4) — a lead holds
   * one. Only on the single-lead read; the lead drawer and the lead page show it. Once the lead is
   * converted it is the consultation's quote (`visitId` set).
   */
  ballparks?: LeadBallpark[];
  /**
   * Kyle 2026-11-26: `false` means ONE thing, the person replied STOP (the only reason a text is
   * blocked); `true` = ticked the website form's box; `null` = everything else. A lead with a
   * phone is textable whether it is `null` or `true`. No CRM surface shows it, and `LeadWriteInput`
   * below deliberately has no such field.
   */
  smsConsent?: boolean | null;
  createdAt: string;
  /**
   * When the lead FIRST reached Red Cedar - the marketplace's own day for a back-entered Yelp or
   * Angi lead (stored as noon UTC, read with `formatDay`/`dayOf` from shared/calendarDay.ts).
   * `createdAt` is only when the row was typed in. The Received label and list order read this.
   */
  receivedAt: string;
  /** The marketplace's own link to the lead (http or https). Optional. */
  sourceUrl?: string | null;
  updatedAt: string;
};

/** One shape for create and edit, so the two can't drift apart. */
export type LeadWriteInput = {
  name?: string;
  email?: string | null;
  phone?: string | null;
  source?: LeadSource;
  platform?: LeadPlatform | null;
  status?: LeadStatus;
  leadStatus?: LeadPipelineStatus;
  notes?: string | null;
  address?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
  jobType?: string | null;
  callType?: string | null;
  referredBy?: string | null;
  urgentFlag?: boolean;
  warrantyCall?: boolean;
  warrantyNote?: string | null;
  contactPreference?: string | null;
  bestTimeToReach?: string | null;
  followUpDate?: string | null;
  followUpReason?: string | null;
  lostReason?: string | null;
  lostNotes?: string | null;
  customerId?: string | null;
  propertyId?: string | null;
  /**
   * The day the lead really arrived, `YYYY-MM-DD`. LEFT OUT (undefined) when the box is untouched:
   * a new lead then takes "now", and an edit never rewrites a stored date it was not asked to.
   * Sent as "" to put a lead back on the day it was entered.
   */
  receivedAt?: string | null;
  /** The marketplace link; "" or null clears it. */
  sourceUrl?: string | null;
};

/** An account that might already be this caller. See services/customerMatch.ts. */
export type CustomerMatch = {
  customerId: string;
  name: string;
  email: string | null;
  phone: string | null;
  score: number;
  /** Why it surfaced — rendered in words, never as a bare score. */
  matchedOn: ("phone" | "email" | "name")[];
  properties: {
    id: string;
    name: string;
    addressLine1: string;
    addressLine2: string | null;
    city: string;
    state: string;
    postalCode: string;
  }[];
  visitCount: number;
  lastVisitAt: string | null;
};

/**
 * A lead that looks like the one being typed - the "Already a lead" part of the lead form's match
 * panel (plan lead-intake-fixes F2). Open or lost leads only; a converted lead shows as its account.
 */
export type LeadMatch = {
  leadId: string;
  name: string;
  phone: string | null;
  email: string | null;
  status: LeadStatus;
  platform: LeadPlatform | null;
  /** The day it really arrived (Lead.receivedAt). */
  receivedAt: string;
  matchedOn: ("phone" | "email" | "name")[];
};

/** WHICH PLATFORM sent the lead — shared/leadPlatform.ts owns it, the CRM only renders it. */
export const LEAD_PLATFORM_OPTIONS = LEAD_PLATFORMS;
export type { LeadPlatform };

// ONE list for leads AND estimates (Kyle, 2026-09-20) — shared/estimateStatus.ts owns it.
export const LEAD_LOST_REASONS = LOST_REASONS;
export const LEAD_FOLLOW_UP_REASONS = [
  "comparing_estimates", "still_planning", "consulting_partner", "no_answer",
] as const;
export const LEAD_CONTACT_PREFERENCES = ["phone", "email", "either"] as const;
export const LEAD_CALL_TYPES = [
  "new_job", "warranty", "reschedule", "cancellation", "estimate_followup", "callback",
  "vendor", "referral", "invoice", "dispute", "wrong_number", "solicitation", "other",
] as const;

export type LeadPipelineStatus =
  | "new"
  | "booked"
  | "unresolved"
  | "planning"
  | "no_answer"
  | "won"
  | "lost";

// ─── ACCOUNTS ────────────────────────────────────────────────────────────────
//
// "Account" is the CRM-facing name for a client: one account, many properties.
// The server model is still Customer, so Account aliases it rather than
// duplicating the shape.

export type Account = Customer;

export type AccountProperty = Property & {
  activeJobCount: number;
  completedJobCount: number;
  lastInspectionDate: string | null;
  openFindingCount: number;
  openDefectCount: number;
};

/**
 * A row in the finding ledger — what was documented at an address and whether it
 * was ever resolved.
 *
 * `track` is the whole design in one field. `defect` is a code violation or
 * hazard and ends *corrected*; `upgrade` is wear or an installation below our
 * standard and ends *upgraded*. Only the defect track produces cure certificates.
 */
export type PropertyFinding = {
  id: string;
  propertyId: string;
  itemId: string;
  locationKey: string;
  cycle: number;
  track: "defect" | "upgrade";
  title: string;
  citations: string[];
  /** False for pre-ledger records. The UI says so rather than showing nothing. */
  citationsAvailable: boolean;
  jurisdictionId: string;
  severity: "FAIL" | "MONITOR" | "BELOW_STANDARD";
  critical: boolean;
  findingText: string;
  resolutionNote: string | null;
  expectedEolYear: number | null;
  status: string;
  openedAt: string;
  observedCount: number;
  /** Set when a later assessment passed this item. Evidence, never a cure. */
  verifiedPassAt: string | null;
  scheduledVisitId: string | null;
  resolvedAt: string | null;
  resolutionMethod: string | null;
  resolvedByParty: string | null;
  certificateDocId: string | null;
  declinedAt: string | null;
  declinedByName: string | null;
  declinedByRelation: string | null;
};

/** A stored Article 220 capacity check. */
export type CapacityCheckRecord = {
  id: string;
  visitId: string | null;
  propertyId: string;
  method: string;
  serviceAmps: number;
  variant: string | null;
  newLoadLabel: string | null;
  calculatedAmps: number;
  loadPct: number;
  fits: boolean;
  qualifies: boolean;
  supersedesId: string | null;
  /** Set when the calculation was taken during a Health Record, not run standalone. */
  sourceInspectionId: string | null;
  studyOrderedAt: string | null;
  studyInstallVisitId: string | null;
  studyRemovalVisitId: string | null;
  createdAt: string;
};

export type CapacityCheckResult = {
  id: string;
  method: string;
  variant: "A" | "B";
  totalVA: number;
  amps: number;
  serviceAmps: number;
  loadPct: number;
  spareAmps: number;
  fits: boolean;
  citation: string;
  assumedValues: string[];
  breakdown: { label: string; appliedVA: number; rule: string }[];
  /** What to do next, decided by the calculation rather than by the salesperson. */
  nextStep: "quote_addition" | "quote_service_upgrade" | "data_insufficient";
};

export type DemandStudyOrder = {
  capacityCheckId: string;
  installVisitId: string;
  removalVisitId: string;
  recordingWindow: { start: string; end: string; days: number };
  scheduled: { visitId: string; date: string; error?: string }[];
};

/**
 * One technician's calendar picture for a single day — the scheduler's tech
 * picker. `calendarAccessible: false` means Google omitted their calendar from
 * the freebusy response (not shared with the app's account); the UI must show
 * that as a warning, never as "free all day".
 */
export type TechDayAvailability = {
  technicianId: string;
  name: string;
  email: string;
  calendarAccessible: boolean;
  busy: { start: string; end: string; startLocal: string; endLocal: string }[];
  /** Server-computed: free at the requested start+duration. Null when no slot was requested or calendar unreadable. */
  freeAtRequested: boolean | null;
};

/** Append-only history for one finding — the sequence is what defends anybody. */
export type FindingEvent = {
  id: string;
  fromStatus: string | null;
  toStatus: string;
  actorType: string;
  actorName: string;
  visitId: string | null;
  inspectionId: string | null;
  note: string | null;
  createdAt: string;
};

// ─── Purchase orders (Kyle, 2026-09-09) ───────────────────────────────────────
// "Purchasing needs to start with a P.O. number then the purchase and photo
// verification of the receipt." Purpose is chosen ("Truck Stock, Warehouse, or
// Tool purchase"; default truck stock); material lands on a truck or in the
// warehouse, never on a job.

export type PoPurpose = "truck_stock" | "warehouse" | "tool";
export type PoStatus = "open" | "purchased" | "verified" | "closed" | "cancelled";

export type PurchaseOrderLine = {
  id: string;
  itemId: string | null;
  name: string;
  qty: number;
  unit: string | null;
  partNumber: string | null;
  unitCost: number | null;
  qtyLanded: number | null;
  /** When the line landed on its truck / in the warehouse (Build 3). */
  landedAt: string | null;
  sortOrder: number;
};

export type PurchaseOrderSummary = {
  id: string;
  number: string;
  purpose: PoPurpose;
  destinationType: "truck" | "warehouse";
  truckId: string | null;
  truckName: string | null;
  jobId: string | null;
  jobLabel: string | null;
  accountId: string | null;
  accountName: string | null;
  supplier: string;
  status: PoStatus;
  notes: string | null;
  /** "system" = drafted from a card transaction (Kyle, 2026-09-09: "PO after the fact"). */
  openedBy: "owner" | "tech" | "system";
  openedByTechnicianId: string | null;
  openedAt: string;
  purchasedAt: string | null;
  verifiedAt: string | null;
  closedAt: string | null;
  cancelledAt: string | null;
  sentAt: string | null;
  /** Kyle, 2026-09-09 (Build 3): when the material landed. Null until it does. */
  landedAt: string | null;
  createdAt: string;
  receiptCount: number;
  /** Receipts carrying a photo or PDF — the proof (Kyle, 2026-09-19). */
  proofCount: number;
  cardSpendCount: number;
  cardMatched: boolean;
  /** THE MONEY (Kyle, 2026-09-19): Σ live card charges + the typed not-on-card amount. */
  cardTotal: number;
  offCardAmount: number | null;
  offCardMethod: OffCardMethod | null;
  offCardNote: string | null;
  offCardAt: string | null;
  moneyTotal: number;
  /** Drafted from a card transaction with no PO behind it; cannot close without a receipt photo. */
  afterTheFact: boolean;
  lines: PurchaseOrderLine[];
};

export type PurchaseOrderEvent = {
  id: string;
  at: string;
  actor: string;
  kind: "created" | "edited" | "status" | "receipt_attached" | "receipt_detached" | "line_added" | "line_edited" | "line_removed" | "card_matched" | "card_detached" | "landed" | "money_edited" | "migrated";
  reason: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
};

export type PurchaseOrderReceipt = {
  id: string;
  jobId: string | null;
  vendor: string | null;
  category: string;
  amount: number;
  status: string;
  source: string;
  receivedAt: string;
  hasImage: boolean;
};

export type PurchaseOrderDetail = PurchaseOrderSummary & {
  events: PurchaseOrderEvent[];
  receipts: PurchaseOrderReceipt[];
  /** THE MONEY: every card transaction on this PO, ignored ones included (Kyle, 2026-09-19). */
  cardSpends: { id: string; merchantName: string; amount: number; kind: string; status: string; occurredAt: string; ignoredReason: string | null; note: string | null }[];
};

export type OffCardMethod = "cash" | "check" | "personal_card" | "other" | "unknown";
export const OFF_CARD_METHOD_LABEL: Record<OffCardMethod, string> = {
  cash: "cash", check: "check", personal_card: "personal card", other: "other", unknown: "not on the card",
};

/** A receipt row from /receipt-review or /receipts-needing-po. */
export type ReviewReceiptRow = {
  id: string;
  jobId: string | null;
  vendor: string | null;
  category: string;
  amount: number;
  source: string;
  receivedAt: string;
  accountId: string | null;
  accountName: string | null;
  jobLabel: string;
  purchaseOrderId: string | null;
  purchaseOrderNumber: string | null;
  needsPo: boolean;
};

/** One receipt, from GET /health-record-admin/receipts/:id — the receipt drawer's record. Never the image bytes. */
export type ReceiptRecord = ReviewReceiptRow & {
  status: string;
  technicianId: string | null;
  createdAt: string;
  hasImage: boolean;
  imageMime: string | null;
  lineItems: { name?: string; qty?: number; unit?: string; unitCost?: number }[];
  purchaseOrderStatus: string | null;
  poWaivedAt: string | null;
  poWaivedReason: string | null;
  reconciliationNote: string | null;
};

// ── Trucks, cards, card spend (Kyle, 2026-09-09) ─────────────────────────────
// "Each tech will have their own card for material and gas through stripe and
// I will have to set up a financial account for each." Spend routes to a truck
// by the card; gas and maintenance belong to the truck, never a job.

// permit / inspection joined on 2026-09-11: JOB FEES, the third term in the
// commission math (job profit = revenue − material − fees). They are not truck
// overhead, so they have no column in TruckMtd.
export type CardSpendKind = "materials" | "fuel" | "maintenance" | "tool" | "permit" | "inspection" | "other";
/** "unmatched" is simply live (the name predates 2026-09-19); "ignored" is off every money figure. */
export type CardSpendStatus = "unmatched" | "ignored";

export type CardSpendRow = {
  id: string;
  stripeTransactionId: string;
  stripeCardId: string;
  truckId: string | null;
  truckName: string | null;
  kind: CardSpendKind;
  /** Dollars — positive for a purchase, negative for a refund. */
  amount: number;
  currency: string;
  merchantName: string;
  merchantCategory: string | null;
  merchantCity: string | null;
  merchantState: string | null;
  /** Stripe's own state for the swipe: pending until it posts (Kyle, 2026-09-10). */
  settlement?: "pending" | "posted" | "void";
  purchaseOrderId: string | null;
  purchaseOrderNumber: string | null;
  purchaseOrderStatus: string | null;
  purchaseOrderAfterTheFact: boolean;
  purchaseOrderJobId: string | null;
  /** A receipt photo/PDF sits on this charge's PO — the proof (Kyle, 2026-09-19). */
  proven: boolean;
  /** A live materials charge with no proof on its PO (or no PO) — the prompt for the photo. */
  needsProof: boolean;
  status: CardSpendStatus;
  ignoredReason: string | null;
  note: string | null;
  occurredAt: string;
  createdAt: string;
};

/** `sharedByTrucks` (Kyle, 2026-11-15): how many active trucks draw on this one financial account — the balance is the ACCOUNT's. */
export type TruckBalance = { cashUsd: number; inboundPending: number; outboundPending: number; status: string; sharedByTrucks?: number };
export type TruckMtd = { fuel: number; maintenance: number; materials: number; tool: number; other: number };

export type TruckRow = {
  id: string;
  name: string;
  technicianId: string | null;
  technicianName: string | null;
  isActive: boolean;
  stripeCardId: string | null;
  cardLast4: string | null;
  stripeFinancialAccountId: string | null;
  notes: string | null;
  balance: TruckBalance | null;
  mtd: TruckMtd;
  unmatchedMaterials: number;
  /** Build 3: stock on the truck at moving-average cost, and the tools on it. */
  stockValue: number;
  toolCount: number;
};

export type TrucksResponse = {
  balancesAvailable: boolean;
  balancesReason: string | null;
  trucks: TruckRow[];
  unassigned: (TruckMtd & { unmatched: number }) | null;
};

export type TruckRecord = {
  id: string;
  name: string;
  technicianId: string | null;
  isActive: boolean;
  createdAt: string;
  stripeCardId: string | null;
  cardLast4: string | null;
  stripeFinancialAccountId: string | null;
  notes: string | null;
  technician: { id: string; name: string } | null;
};

export type TruckDetail = {
  truck: TruckRecord;
  year: number;
  ledger: { kind: CardSpendKind; total: number; rows: CardSpendRow[] }[];
  needingReceipt: CardSpendRow[];
  purchaseOrders: PurchaseOrderSummary[];
  balance: TruckBalance | null;
  balancesAvailable: boolean;
  balancesReason: string | null;
  stockValue: number;
  toolCount: number;
};

export type IssuingCardsResponse =
  | { available: true; cards: { id: string; last4: string; cardholderName: string | null; status: string; financialAccountId: string | null }[] }
  | { available: false; reason: string };

export type Balances = {
  payments: { available: number; pending: number } | null;
  financialAccounts: { id: string; cashUsd: number; inboundPending: number; outboundPending: number; status: string; truckId: string | null; truckName: string | null; truckCount?: number }[];
  available: boolean;
  reason?: string;
  readAt: string;
};

// ─── Treasury: floats + the month-end sweep (Kyle, 2026-09-09, Build 5) ──────
// "At the end of each month I will take whatever money is over that value and
// deposit it into the Chase savings accounts." Floats are set in Settings; the
// sweep runs on a click from the number Financials shows — never on a schedule.

export type TreasurySettings = {
  mainFinancialAccountId: string | null;
  mainFloat: number;
  truckFloats: Record<string, number>;
  chaseAccountLabel: string | null;
  /** Stripe's payout-method id for the Chase account — the outbound transfer destination. */
  chaseExternalAccountId: string | null;
};

/** Settings -> "AI admin login" (Kyle, 2026-11-15). The server never returns the password or its hash. */
export type AdminLoginStatus = {
  configured: boolean;
  username: string | null;
  enabled: boolean;
  updatedAt: string | null;
};

/** GET /auth/session (work order agent-team, HA2): who is signed in and what they may do. No token, no hash. */
export type SessionView = {
  kind: "kyle-pin" | "user" | "ai-admin";
  name: string;
  /** owner | admin | office | tech for a person, "owner" for the PIN, "ai-admin" for the AI admin. */
  role: string;
  isKyle: boolean;
  /** The Kyle-only powers this session holds (shared/crmPowers.ts keys). */
  powers: string[];
};

/** Team -> "CRM login" (HA4): one person's CRM sign-in as the server shows it. NEVER carries the hash. */
export type CrmLoginView = {
  id: string;
  technicianId: string;
  name: string;
  username: string;
  role: string;
  isPrincipal: boolean;
  powers: string[];
  enabled: boolean;
  hasPassword: boolean;
  personActive: boolean;
  updatedAt: string;
};

export type TreasurySweepRow = {
  id: string;
  financialAccountId: string;
  amount: number;
  destinationLabel: string;
  stripeTransferId: string | null;
  /** created | failed | posted | returned | canceled */
  status: string;
  error: string | null;
  requestedBy: string;
  createdAt: string;
  updatedAt: string;
};

export type SweepView = {
  asOf: string;
  stripeAvailable: boolean;
  stripeReason: string | null;
  main: { financialAccountId: string; balance: number; inboundPending: number; outboundPending: number; float: number; excess: number } | null;
  trucks: { truckId: string; truckName: string; financialAccountId: string | null; balance: number | null; float: number; excessOrShortfall: number | null }[];
  destination: { label: string; externalAccountId: string } | null;
  canSweep: boolean;
  reason: string | null;
  recent: TreasurySweepRow[];
};

// ─── Inventory ledger and tool register (Kyle, 2026-09-09, Build 3) ──────────
// "tracks what is on the truck and what is at the warehouse so on future jobs
// I can label some stock as truckstock and it won't double count the cost."
// Locations are string keys: "warehouse" | "truck:<truckId>".

export type MovementKind = "purchase_in" | "transfer" | "consume" | "return" | "supplier_return" | "count" | "correction";

export type StockLevelView = {
  id: string;
  locationKey: string;
  itemId: string;
  name: string;
  unit: string | null;
  qtyOnHand: number;
  avgUnitCost: number;
  value: number;
  parLevel: number | null;
  low: boolean;
  updatedAt: string;
};

export type StockMovementView = {
  id: string;
  kind: MovementKind;
  itemId: string;
  name: string;
  unit: string | null;
  qty: number;
  delta: number | null;
  unitCost: number | null;
  fromLocationKey: string | null;
  toLocationKey: string | null;
  purchaseOrderId: string | null;
  purchaseOrderLineId: string | null;
  jobId: string | null;
  correctsId: string | null;
  reason: string | null;
  actor: string;
  at: string;
};

export type StockRequestView = {
  id: string;
  truckId: string;
  truckName: string;
  itemId: string | null;
  name: string;
  qty: number;
  unit: string | null;
  note: string | null;
  status: "open" | "fulfilled" | "declined";
  requestedByTechnicianId: string | null;
  createdAt: string;
  resolvedAt: string | null;
};

export type UnlandedPo = {
  id: string;
  number: string;
  supplier: string;
  status: PoStatus;
  purpose: PoPurpose;
  truckId: string | null;
  truckName: string | null;
  purchasedAt: string | null;
  receiptCount: number;
  lineCount: number;
};

export type InventoryTruck = {
  truck: { id: string; name: string; technicianId: string | null; technicianName: string | null };
  locationKey: string;
  levels: StockLevelView[];
  value: number;
  lowStock: StockLevelView[];
};

export type InventoryOverview = {
  warehouse: { locationKey: string; levels: StockLevelView[]; value: number };
  trucks: InventoryTruck[];
  openRequests: StockRequestView[];
  unlandedPos: UnlandedPo[];
};

// Kyle, 2026-09-23: landing is inventory, not money. A line's cost comes from its OWN
// matched receipt line (plus its own tax share), else the typed cost, else the book price,
// else it is unpriced. Never a share of the receipt total, never an even split.
export type LandingCostSource = "receipt-line" | "po-line" | "book" | "none";

export type LandingReceiptLine = {
  receiptId: string;
  index: number;
  name: string;
  qty: number;
  unit: string | null;
  unitCost: number | null;
  lineTotal: number | null;
  itemId: string | null;
  matchedLineId: string | null;
};

export type LandingReceiptView = {
  receiptId: string;
  vendor: string | null;
  amount: number;
  parseError: string | null;
  lines: LandingReceiptLine[];
  unmatched: LandingReceiptLine[];
};

export type LandingLineDefault = {
  lineId: string;
  itemId: string | null;
  name: string;
  unit: string | null;
  qtyExpected: number;
  qtyLandedDefault: number;
  unitCostDefault: number;
  costSource: LandingCostSource;
  weight: number;
  weightBasis: string;
  /** This line's share of the tax the receipt carries past its printed lines. */
  taxShare: number;
  bookPurchasePrice: number | null;
  matchedReceiptLine: { receiptId: string; name: string; qty: number; unit: string | null; unitCost: number | null } | null;
  matchedReceiptLines: Array<{ receiptId: string; index: number; name: string; qty: number; unit: string | null; unitCost: number | null; lineTotal: number | null }>;
};

/** A line the panel offers to add in one click when the PO has none (Kyle, 2026-09-11). */
export type LandingSuggestedLine = {
  receiptId: string;
  name: string;
  qty: number;
  unit: string | null;
  unitCost: number | null;
};

export type LandingDefaults = {
  purchaseOrder: PurchaseOrderSummary;
  destinationKey: string | null;
  destinationLabel: string;
  receiptTotal: number;
  matchedTotal: number;
  parsedTotal: number;
  taxTotal: number;
  linesTotal: number;
  /** Display only (Kyle, 2026-09-23) — a receipt legitimately carries items never on this P.O., so this is often false and never gates landing. */
  balanced: boolean;
  suggestedLines: LandingSuggestedLine[];
  receiptCount: number;
  receiptLines: LandingReceiptView[];
  hasReceiptPhoto: boolean;
  blocker: string | null;
  lines: LandingLineDefault[];
};

export type ToolCondition = "good" | "needs_repair" | "retired";

export type ToolView = {
  id: string;
  name: string;
  serial: string | null;
  cost: number | null;
  purchasedAt: string | null;
  purchaseOrderId: string | null;
  purchaseOrderNumber: string | null;
  condition: ToolCondition;
  locationKey: string;
  notes: string | null;
  createdAt: string;
};

export type ToolMovementView = { id: string; toolId: string; fromLocationKey: string; toLocationKey: string; actor: string; reason: string | null; at: string };
export type ToolDetail = ToolView & { movements: ToolMovementView[] };

// ─── The material database (2026-09-12, barcode/materials plan Unit 2/6) ────
// A Material is a purchasable PRODUCT as a supplier sells it (a scan gives a price and a pack
// size, never labour) — distinct from PriceBookAtomic, the estimating unit. See
// src/services/materials.ts for the full design. Completion (assigned vs. unassigned) is DERIVED
// server-side and returned as `completion` below; the client must never recompute it.
export type MaterialRow = {
  id: string;
  upc: string | null;
  sku: string | null;
  supplier: string | null;
  description: string | null;
  packQty: number | null;
  packUnit: string | null;
  lastCost: number | null;
  lastSeenAt: string;
  firstSeenAt: string;
  symbology: string | null;
  itemId: string | null;
};

export type MaterialCompletionReason = "no_link" | "no_labor" | "no_cost";

export type MaterialCompletion = {
  assigned: boolean;
  /** Every reason the material is unassigned, empty when `assigned` is true. Server-derived. */
  missing: MaterialCompletionReason[];
};

export type MaterialWithCompletion = {
  material: MaterialRow;
  completion: MaterialCompletion;
};

/** The book, picker-shaped (from /inventory/items). */
export type InventoryItem = {
  itemId: string;
  description: string | null;
  unit: string | null;
  category: string | null;
  purchasePrice: number | null;
  costBasisUsed: number | null;
  lastCost: number | null;
};

export type CardSpendSyncResult =
  | { available: true; seen: number; created: number; updated: number; dry: boolean }
  | { available: false; reason: string };

export type AccountPurchaseOrder = {
  id: string;
  number: string;
  purpose: PoPurpose;
  status: PoStatus;
  supplier: string;
  itemCount: number;
  sentAt: string | null;
  createdAt: string;
};

export type AccountReceipt = {
  id: string;
  jobId: string | null;
  vendor: string | null;
  category: string;
  amount: number;
  status: string;
  source: string;
  receivedAt: string;
  /** The PO this receipt verifies (Kyle, 2026-09-09) — null reads "needs PO" on a materials receipt. */
  purchaseOrderId: string | null;
  purchaseOrderNumber: string | null;
};

export type AccountJob = {
  /** Set when this visit's costs are counted under its sold job's card (the P&L chain). */
  costsRolledUpTo?: string | null;
  visitId: string;
  propertyId: string;
  propertyLabel: string;
  status: JobStatus;
  archived: boolean;
  jobType: string | null;
  purpose: string | null;
  mode: string;
  visitDate: string;
  scheduledStart: string | null;
  scheduledEnd: string | null;
  /** When this job finished — null until it is. Used to resolve "the account's most recently
   * completed job" for the account-level review-request control (item E / ruling E2). */
  completedAt: string | null;
  costs: JobCosts;
  purchaseOrders: AccountPurchaseOrder[];
  receipts: AccountReceipt[];
  documents: { id: string; type: string; signedAt: string | null; sentAt: string | null }[];
  latestEstimate: {
    id: string;
    title: string;
    status: EstimateStatus;
    revision: number;
    totalCost: number | null;
    hasAcceptance: boolean;
  } | null;
};

/**
 * One row of the Invoices tab (Kyle, 2026-08-26: "tracks the invoices sent and
 * what ones are paid"). An invoice is a signed issued estimate; the money
 * mirrors paymentSummary — totalPaid includes any legacy "discount" rows from
 * the retired 3% non-card programme, `collected` is real money only.
 */
export type InvoiceSummary = {
  remindersSent: number;
  lastReminderAt: string | null;
  id: string;
  number: string;
  revision: number;
  /** The draft this invoice's estimate was issued from. Provenance only since plan A
   * (2026-10-02): photos live on the job, so nothing reads anything by draft any more. */
  draftId: string;
  /** Every address on the account (item J) — the photo picker attaches any photo on the
   * account, not just this invoice's own `propertyId`. */
  accountProperties: Array<{ id: string; name: string; addressLine1: string; city: string }>;
  title: string;
  customer: { id: string; name: string };
  // Kyle, 2026-09-07 (invoices merged into Financials): contact info for the expanded
  // panel, and the property/job the invoice belongs to for the account → property → job
  // drill-down.
  customerPhone: string | null;
  customerEmail: string | null;
  propertyId: string;
  job: { id: string; jobType: string | null; purpose: string | null; status: string; scheduledStart: string | null } | null;
  serviceAddress: string;
  signedAt: string;
  /** "office" (2026-09-24) is an acceptance the office recorded, not a signature — see shared/acceptance.ts. */
  signedChannel: SignedChannel | null;
  /** How the customer told the office, when signedChannel is "office". */
  acceptedVia?: AcceptedVia | null;
  sentAt: string | null;
  sentTo: string | null;
  billedTotal: number;
  depositDue: number;
  /** False = no document on this invoice requires a deposit (Kyle, 2026-09-20). */
  depositRequired?: boolean;
  /** Signed change orders that joined this invoice — their shares are inside billedTotal. */
  changeOrders?: { id: string; number: string; revision: number; title: string; billedTotal: number; signedAt: string | null }[];
  totalPaid: number;
  discountTotal: number;
  /** WRITE-OFFS (2026-12-13): inside `totalPaid` (it closes the balance) but never money. Optional so an older server build parses. */
  writtenOff?: number;
  /** Paid up BECAUSE of a write-off: reads "Closed — written off", never "paid in full". */
  closedByWriteOff?: boolean;
  collected: number;
  /** What is owed — the documents plus the financing fee when one is applied (2026-10-09). */
  balance: number;
  /** The financing fee on this invoice (Kyle, 2026-10-08), its own line beside the balance; null when none. */
  financingFee?: { id: string; planNumber: string; planDescription: string; fee: number; locked: boolean } | null;
  lastPaidAt: string | null;
  paymentStatus: "unpaid" | "partial" | "deposit_paid" | "paid";
  /** Home-warranty coverage (Kyle, 2026-09-09) — already off billedTotal; shown beside it. */
  warrantyCovered?: number;
  warrantyClaim?: WarrantyClaimRef | null;
  /** The warranty receivable (Kyle, 2026-09-10): what the company has paid and still owes. */
  warrantyPaid?: number;
  warrantyBalance?: number;
  warrantyStatus?: "not submitted" | "submitted" | "overdue" | "paid" | null;
  /** Gmail reported the last email about this row undeliverable (Kyle, 2026-09-09). Additive. */
  lastBounceAt?: string | null;
  lastBounceReason?: string | null;
  /** The last email's real delivery state — Resend's report, or "sent via Gmail" (Kyle, 2026-09-09). Additive. */
  lastDelivery?: EmailLastDelivery | null;
};

/**
 * A home-warranty claim on an issued estimate (Kyle, 2026-09-09: "The warranty
 * company is covering $370 of this bill... show on the invoice sent to her that
 * the warranty is covering what ever their chosen amount is with the claim
 * number."). The homeowner signs; the warranty company is a second payer.
 */
export type WarrantyClaim = {
  company: string;
  claimNumber: string;
  authNumber: string | null;
  coveredAmount: number;
  note: string | null;
  setAt: string;
  /** Receivable tracking (Kyle, 2026-09-10) — absent on claims recorded before it existed. */
  submittedAt?: string | null;
  expectedAt?: string | null;
  approvedAt?: string | null;
  receivedAt?: string | null;
  depositedAt?: string | null;
  checkNumber?: string | null;
  events?: { at: string; actor: string; kind: string; reason?: string; detail?: string }[];
};
export type WarrantyClaimRef = Pick<WarrantyClaim, "company" | "claimNumber" | "authNumber">;

export type AccountInspectionSummary = {
  id: string;
  visitId: string;
  propertyId: string;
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
  criticalFindings: string[];
  contractorReviewed: boolean;
};

export type AccountSummary = {
  account: {
    id: string;
    name: string;
    email: string | null;
    phone: string | null;
    createdAt: string;
    /** Practice work — kept out of every company financial total. */
    isTestAccount: boolean;
    /** The manual "review confirmed" mark (item E / ruling E2, 2026-10-02) — who and when,
     * null until a human checks Google and marks it; reversible (DELETE clears both). */
    reviewConfirmedAt: string | null;
    reviewConfirmedBy: string | null;
  };
  properties: AccountProperty[];
  jobs: AccountJob[];
  totals: {
    /**
     * CONTRACTED revenue — the full bill of this account's signed invoices. It is what pairs
     * with `lifetimeCost` to make a margin, so it stays; it is NOT what Kyle means by lifetime
     * spend. `lifetimeCollected` below is that (PUNCHLIST E5).
     */
    lifetimeRevenue: number;
    lifetimeCost: number;
    lifetimeProfit: number;
    lifetimeMargin: number | null;
    /**
     * Card payments on this account whose Stripe fee is not known yet (ruling 6). While above
     * zero, lifetimeCost / lifetimeProfit are "before pending card fees" and the tiles say so.
     * Optional so an older server build parses.
     */
    cardFeesPendingCount?: number;
    activeJobCount: number;
    completedJobCount: number;
    propertyCount: number;
    /** MONEY COLLECTED, by the one rule in services/lifetimeCollected.ts. Either payer. */
    lifetimeCollected: number;
    lifetimeCustomerPaid: number;
    lifetimeWarrantyPaid: number;
    lifetimePaymentCount: number;
    lastPaidAt: string | null;
  };
  /** Signed agreements filed against any of this account's addresses (2026-08-20). */
  documents: Array<{
    id: string;
    type: string;
    audience: "customer" | "company";
    estimateNumber: string | null;
    /** This document is a signed CHANGE ORDER, not an invoice of its own (2026-09-29). */
    isChangeOrder: boolean;
    /** The invoice a change order joined — its root's number. Null on an ordinary estimate. */
    invoiceNumber: string | null;
    /** The estimate this renders. Emailing an invoice targets it, not this row. */
    estimateId: string | null;
    /** The draft behind that estimate — null on the handful of rows issued before drafts
     * carried provenance. Provenance only: photos live on the job (plan A, 2026-10-02). */
    draftId: string | null;
    customerEmail: string | null;
    signedByName: string | null;
    signedAt: string | null;
    createdAt: string;
    propertyId: string | null;
  }>;
  inspections: AccountInspectionSummary[];
  findings: PropertyFinding[];
};

export type AnalyticsRange = {
  startDate: string;
  endDate: string;
  start: string;
  end: string;
};

export type FunnelStage = {
  status: LeadPipelineStatus;
  count: number;
  percent: number;
};

export type CrmFunnelMetrics = {
  range: AnalyticsRange;
  total: number;
  openCount: number;
  /**
   * Leads that became an OPPORTUNITY (the `leadStatus` value is still "won" — Savannah's
   * call-disposition tool outside this repo writes it — but it is never shown as a win).
   */
  opportunityCount: number;
  lostCount: number;
  stages: FunnelStage[];
};

export type OverdueLead = {
  id: string;
  name: string;
  phone?: string | null;
  source: string;
  jobType?: string | null;
  leadStatus: string;
  status: LeadStatus;
  followUpDate?: string | null;
};

export type CrmFollowUpsMetrics = {
  asOf: string;
  openLeadCount: number;
  overdueCount: number;
  dueTodayCount: number;
  dueNext7DaysCount: number;
  noFollowUpCount: number;
  overdueLeads: OverdueLead[];
  callType?: string | null;
  leadStatus?: LeadPipelineStatus;
  followUpDate?: string | null;
  followUpReason?: string | null;
  followUpCount?: number;
  lostReason?: string | null;
  lostNotes?: string | null;
  bestTimeToReach?: string | null;
  contactPreference?: string | null;
};

/**
 * THE FOUR-PHASE FUNNEL (Kyle, 2026-09-20) — the server's `services/leadFunnel.ts` FunnelReport.
 *
 * It replaces `CrmWinLossMetrics` (won leads / won + lost leads — phase 1 data wearing a phase 3
 * label) and `CrmCycleTimeMetrics` (an acceptance rate read off the retired legacy Estimate
 * model). Every numerator and denominator is named, because the whole point of the rebuild is
 * that "win rate" meant four different things.
 */
export type FunnelPlatformRow = {
  platform: string;
  leads: number;
  opportunities: number;
  lost: number;
  quoted: number;
  opportunityRate: number | null;
};

export type CrmFunnelReport = {
  range: AnalyticsRange;
  /** Phase 1 — Lead -> Account. A lead becomes an OPPORTUNITY or it is lost; nothing is won here. */
  opportunity: {
    leads: number;
    opportunities: number;
    lost: number;
    open: number;
    /** Wrong number, solicitation, vendor — shown, never counted in either half of the rate. */
    notLeads: number;
    rate: number | null;
    byPlatform: FunnelPlatformRow[];
    /** Why a LEAD never became an opportunity. A different question from a lost quote. */
    lostReasons: Record<string, number>;
  };
  /** Phase 2 — Lead -> Estimate. */
  quoted: { leads: number; quoted: number; rate: number | null };
  /** Phase 3 — Estimate -> Job. THE win rate: contracted / issued, documents not revisions. */
  winRate: {
    issued: number;
    contracted: number;
    lost: number;
    open: number;
    /** Issued but never presented (draft) — outside the rate. */
    unsent: number;
    /** Dead documents — outside the rate. */
    voided: number;
    /** Archived (2026-10-01): the options not taken when another estimate at the address was signed — outside the rate, neither won nor lost. */
    withdrawn: number;
    rate: number | null;
    /** Why a QUOTE was lost. Same vocabulary as the lead reasons, a separate population. */
    lostReasons: Record<string, number>;
  };
  /** Phase 4 — Account -> repeat. Lifetime, ignores the date range. */
  retention: {
    accounts: number;
    payingAccounts: number;
    repeatAccounts: number;
    lifetimeCollected: number;
    averagePerPayingAccount: number | null;
    newsletter: { reachable: number; unsubscribed: number; noEmail: number };
    byPlatform: Array<{ platform: string; accounts: number; payingAccounts: number; repeatAccounts: number; collected: number }>;
    topAccounts: Array<{ id: string; name: string; platform: string | null; collected: number; signedInvoices: number }>;
  };
};

export type CrmOverview = {
  generatedAt: string;
  funnel: CrmFunnelMetrics;
  followUps: CrmFollowUpsMetrics;
  phases: CrmFunnelReport;
};

// ─── PRICE BOOK INTAKE (P012) ────────────────────────────────────────────────
// Shapes returned by the /price-book endpoints. Every money field on ComputedEstimate is
// produced by the pricing engine on the server; the UI displays them and never computes one.

export type PbQuantitySource = "COUNT" | "MEASURED_LENGTH" | "TERMINATION_COUNT" | "MANUAL";
export type PbDifficulty = "NORMAL" | "DIFFICULT" | "VERY_DIFFICULT";

export interface PbNecCategory {
  article: string;
  title: string | null;
  scopeRule: string | null;
  atomicCount: number;
}

export interface PbAtomic {
  itemId: string;
  description: string | null;
  category: string | null;
  unit: string | null;
  rowType: string | null;
  laborNormal: number | null;
  laborDifficult: number | null;
  laborVeryDifficult: number | null;
  laborUnitBasis: string | null;
  costBasisUsed: number | null;
  sellPricePerUnit: number | null;
  necArticle: string | null;
  hasLabourUnitBasis: boolean;
  hasPriceAtActiveSupplier: boolean;
  /** Priced from Kyle's own sell columns — no supplier price needed (2026-08-22). */
  isFlatPriced?: boolean;
  isContinuousLength: boolean;
  /** A hand-built product (rowType ASSEMBLY): one line, the parts kept underneath. */
  isAssembly?: boolean;
  /** False when all three published labour columns are blank — no hour at any difficulty. */
  hasPublishedLabour: boolean;
  /** False for a LABOR PRODUCT — "no price at supplier" is not a gap on one. */
  sellsMaterial: boolean;
  /** Sold by the hour: quantity IS hours (DG001 diagnostics). */
  isHourlyProduct: boolean;
}

export interface PbDraft {
  id: string;
  title: string;
  supplierId: string;
  status: string;
  /** The scope of work the customer reads under the title (review payload only; editable on the draft, 2026-10-08). */
  jobDescription?: string | null;
  /** Set when this draft is a change order on a signed estimate (Kyle, 2026-08-19). */
  changeOrderForId?: string | null;
  /** Context (P024, Option A). All nullable — an unattached draft is the working default. */
  leadId?: string | null;
  customerId?: string | null;
  visitId?: string | null;
  customer?: { id: string; name: string } | null;
  visit?: { id: string; purpose: string | null; jobType: string | null } | null;
  lead?: { id: string; name: string } | null;
  rateProvisional: boolean;
  provisionalReason: string | null;
  billedLaborRate: number | null;
  updatedAt?: string;
  _count?: { lines: number; questions: number };
  /**
   * Review payload only (2026-11-15): why this draft cannot be sent yet — it is a ballpark on a lead
   * with no visit — or null. The server's sentence (shared/leadBallpark.ts); the builder greys the
   * send controls with it.
   */
  ballparkLockReason?: string | null;
}

export interface PbLine {
  id: string;
  itemId: string;
  /** The PRICE-BOOK name (never the custom one - that is `customName`). */
  description: string | null;
  /**
   * The name the customer reads for this line when it has been worded for the job (Kyle,
   * 2026-10-27); null = the price-book name. Set and cleared by PATCH /price-book/lines/:id.
   */
  customName?: string | null;
  /** The option the line is in, from the draft itself (confirmed lines; the Review board groups by it). */
  option?: PbOption;
  quantity: number;
  quantitySource: PbQuantitySource;
  difficulty: PbDifficulty;
  location: string | null;
  note: string | null;
  /** The atomic's unit — "hr" means quantity IS hours and the edit sheet says so. */
  unit: string | null;
  proposedBy?: string | null;
  reasoning?: string | null;
  proposedAt?: string | null;
  confirmedBy?: string | null;
  confirmedAt?: string | null;
  editedBeforeConfirm?: boolean;
}

export interface PbQuestion {
  id: string;
  question: string;
  rawText: string | null;
  raisedBy: string;
  createdAt: string;
}

export interface PbReview {
  draft: PbDraft;
  /**
   * Issued or not, changed since, deletable — ONE server answer for every screen
   * (shared/draftLifecycle.ts; the field's quote payload carries the same object). Optional only so
   * fixtures from before 2026-10-08 still type; the server always sends it.
   */
  lifecycle?: DraftLifecycle;
  /** The options this draft has (A, B, C plus any added) and the letter "Add option" creates next. */
  optionSet: DraftOptionSet;
  proposedLines: PbLine[];
  confirmedLines: PbLine[];
  // No `openQuestions` (Kyle, 2026-11-28): the AI no longer asks questions and nothing blocks on one.
  counts: { proposed: number; confirmed: number };
}

export interface PbLineGap {
  kind: string;
  itemId: string;
  message: string;
  routesTo: string;
}

export interface PbComputedLine {
  /** Passed through by the engine so rows can be grouped without a second lookup. */
  option: PbOption;
  /** The draft line id. Join on this, never on itemId — a draft may carry an atomic twice. */
  id?: string;
  itemId: string;
  description: string | null;
  /** The line's own customer-facing name, or null for the price-book `description` (2026-10-27). */
  customName?: string | null;
  quantity: number;
  quantitySource: PbQuantitySource;
  difficulty: PbDifficulty;
  unit: string | null;
  laborUnitBasis: string | null;
  laborHours: number | null;
  laborDollars: number | null;
  costBasis: number | null;
  materialCost: number | null;
  materialSell: number | null;
  gaps: PbLineGap[];
  complete: boolean;
}

export interface PbComputed {
  supplierId: string;
  billedLaborRate: number | null;
  lines: PbComputedLine[];
  laborHours: number;
  laborDollars: number;
  materialCost: number;
  /** AFTER the job-level material check. What the customer is charged. */
  materialSell: number;
  /**
   * What the job-level material check did, per option (2026-08-21).
   *
   * Shown on the totals bar so an adjustment Kyle can be asked about by a customer is never one he
   * has to discover from the arithmetic.
   */
  materialCaps?: Record<string, {
    materialCost: number;
    uncappedSell: number;
    blended: number;
    ceiling: number;
    bandLabel: string;
    cappedSell: number;
    reduction: number;
    applied: boolean;
  }>;
  /**
   * The third gate (2026-08-22): every combination the customer could tick, priced as one job.
   * Keyed "A", "A+B", "A+B+C". `reduction` is the multi-option saving for that selection —
   * the sales lever the presentation screen shows while Kyle is standing in front of them.
   */
  combinationDiscounts?: Record<string, {
    reduction: number;
    ceiling: number;
    bandLabel: string;
    applied: boolean;
  }>;
  subtotal: number | null;
  jobFixedCost: number | null;
  total: number | null;
  gaps: PbLineGap[];
  incompleteLineCount: number;
  totalLineCount: number;
  completenessSummary: string;
}

/** What `GET /price-book/drafts/:id/compute` returns. */
export interface PbComputeResponse {
  /** The discount programme on the draft, with its terms (2026-08-22; custom 2026-09-01). Amount is per-selection; cap null = uncapped. */
  discount?: { type: "military" | "senior" | "custom"; rate: number; cap: number | null; percent: number } | null;
  computed: PbComputed;
  options: PbOptionSummary[];
  /**
   * The customer's price for every combination that could be ticked, the discount's finished
   * dollars and the one-or-the-other range — worked out by the server's ONE pricer
   * (shared/quoteMoney.ts), the same object the field's quote payload carries. The Presentation
   * page and Estimate Intake's discount block render it; neither adds anything up (2026-10-08).
   */
  money: QuoteMoney;
  rateProvisional?: boolean;
  provisionalReason?: string | null;
  /** Where the draft stands (shared/draftLifecycle.ts) — the presentation screen reads it to reuse an estimate that already exists. */
  lifecycle?: DraftLifecycle;
}

/**
 * Which option a line belongs to (Kyle, 2026-08-19: A, B, C; 2026-10-08: continues to H, eight in
 * all). One list for server, CRM and field: shared/estimateOptions.ts.
 */
export type PbOption = EstimateOptionLetter;

export interface PbOptionSummary {
  option: PbOption;
  lineCount: number;
  laborHours: number;
  laborDollars: number;
  materialSell: number;
  /**
   * Labour + material for this option only.
   *
   * The trip charge is NOT in here. It is charged once for the visit, and any combination of
   * options signed together is a single job — so adding it per option would charge a customer
   * who takes all three three times over.
   */
  subtotal: number | null;
  complete: boolean;
}

export interface PbFinalizeResult {
  finalized: boolean;
  reasons?: string[];
  warnings?: string[];
  computed: PbComputed;
}

export interface PbWalkthroughRow {
  /** Words the tech wrote that appear nowhere in the catalog (P031). */
  unknownWords?: string[];
  raw: string;
  parsedQuantity: number | null;
  searchTerm: string;
  status: "MATCHED" | "AMBIGUOUS" | "UNMATCHED";
  /** "all words" | "single-word fallback" — a fallback hit is never auto-trusted. */
  matchedOn?: string;
  candidates: Array<{
    itemId: string;
    description: string | null;
    unit: string | null;
    isContinuousLength: boolean;
    hasLabourUnitBasis: boolean;
    hasPriceAtActiveSupplier: boolean;
  }>;
}

// ─── Issued estimates — the customer-facing artifact (P027) ──────────────────
// NOTE: there is no hours field anywhere in these types, and that is deliberate.
// Kyle 2026-08-17: "Never show labor hour estimate to the customer."

export interface PbIssuedLine {
  id: string;
  itemId: string;
  description: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  sortOrder: number;
}

export interface PbIssuedEvent {
  id: string;
  type: string;
  at: string;
  actor: string;
  detail: string | null;
}

export interface PbIssuedEstimate {
  id: string;
  /**
   * The draft this was issued FROM — how the Edit button gets back into the builder.
   *
   * Kyle, 2026-08-20: "There should be a view button that does exactly what clicking on the
   * estimate does now and an edit button that loads this into the estimate builder to finalize
   * and send to the customer."
   *
   * The account endpoint has always returned it; only the type never named it.
   */
  draftId: string;
  /** The spine (P029). Both are needed to reopen the builder in the right account context. */
  customerId: string;
  serviceAddressId: string;
  number: string;
  revision: number;
  /** The shared vocabulary (PUNCHLIST E2 closed 2026-09-20): one union, not two copies. */
  status: IssuedEstimateStatus;
  title: string;
  customerName: string;
  customerEmail: string | null;
  serviceAddress?: string | null;
  /** What the signed document actually bills — taken options + trip − combo discount (2026-08-22).
      Equals `total` until signing narrows the selection. */
  billedTotal?: number;
  /**
   * Set only on an UNSIGNED one-or-the-other estimate (Kyle, 2026-11-18, "Price range"): each end
   * is what the customer pays for that option alone. `total`/`billedTotal` add every option, so
   * a row with this prints `quotedRangeText(quotedRange, money)` instead. Null/absent otherwise.
   */
  quotedRange?: QuoteRange | null;
  workSubtotal?: number;
  tripCharge?: number;
  tripWaived?: boolean;
  total: number;
  createdAt: string;
  sentAt: string | null;
  sentTo: string | null;
  firstViewedAt: string | null;
  signedAt: string | null;
  signerName: string | null;
  /**
   * "in_person" (P028), "email" (P027) or "office" (2026-09-24: the office recorded an acceptance
   * it was told about — no signature image; `acceptedVia` says how). Null before P028.
   */
  signedChannel?: SignedChannel | null;
  /** How the customer told the office (phone / email / text / writing / in_person); null unless signedChannel is "office". */
  acceptedVia?: AcceptedVia | null;
  /** The office's internal note on the acceptance; never customer-facing. */
  acceptedNote?: string | null;
  /**
   * The PHONE's clock when the customer signed on the technician's phone (Phase 7 unit U7,
   * 2026-10-10) — set only on an in-person signature the phone captured, possibly with no signal
   * and delivered later. `signedAt` stays the server's receipt time; the drawer prints both
   * ("signed in person on the phone at … · recorded …"). Null everywhere else.
   */
  signatureCapturedAt?: string | null;
  /** Days the quote stays open from `createdAt` — shared/estimateExpiry.ts is the arithmetic. */
  validDays?: number;
  /** The named options frozen at issue; the office picks among them when recording an acceptance. */
  options?: { option: string; label?: string | null; subtotal: number }[];
  /** One-or-the-other options (Kyle, 2026-08-25): an acceptance names exactly one. */
  exclusiveOptions?: boolean;
  /** What was bought, once signed/accepted. */
  selectedOptions?: string[];
  /** Lost (Kyle, 2026-09-20): the customer's decision, reason from LEAD_LOST_REASONS. All null unless status is "lost". */
  lostAt?: string | null;
  lostReason?: string | null;
  lostNotes?: string | null;
  /**
   * Archived (Kyle, 2026-10-01): put away because another estimate at the address was signed, or
   * by hand. NOT a status — the row keeps its status; always unsigned. Unarchive is the way back.
   */
  archivedAt?: string | null;
  archivedReason?: string | null;
  supersededBy?: { id: string; revision: number } | null;
  lines?: PbIssuedLine[];
  events?: PbIssuedEvent[];
  /** Home-warranty coverage (Kyle, 2026-09-09) — the raw record; null when none. */
  warrantyJson?: string | null;
  /** The claim as applied, from the account-estimates route; already off billedTotal. */
  warranty?: WarrantyClaim | null;
  warrantyCovered?: number;
  /** What the warranty company has paid on it so far (Kyle, 2026-09-10). */
  warrantyPaid?: number;
  /** Gmail reported the last email about this row undeliverable (Kyle, 2026-09-09). Additive. */
  lastBounceAt?: string | null;
  lastBounceReason?: string | null;
  /** The last email's real delivery state — Resend's report, or "sent via Gmail" (Kyle, 2026-09-09). Additive. */
  lastDelivery?: EmailLastDelivery | null;
  /** The ROOT invoice this change order joins (2026-09-20); null on an ordinary estimate. */
  changeOrderForId?: string | null;
  /** That invoice's number, from the account-estimates route. */
  changeOrderForNumber?: string | null;
  /** The deposit is optional (Kyle, 2026-09-20): on = ⅓ before scheduling, today's rule. */
  depositRequired?: boolean;
  /** Change orders only: signing attaches to the parent's current job instead of a new one. */
  addToCurrentJob?: boolean;
  /** The job created (or joined) at signing — the estimate drawer's door to the job drawer (2026-09-20). */
  jobVisitId?: string | null;
}

/**
 * One Gmail Delivery Status Notification, parsed (Kyle, 2026-09-09: "very few are actually
 * getting through, this is priority number one"). From GET /email-bounces.
 */
export type EmailBounceRow = {
  id: string;
  /** "gmail" = a DSN the watcher read; "resend" = the delivery webhook (Kyle, 2026-09-09). */
  provider?: "gmail" | "resend";
  providerMessageId?: string | null;
  recipient: string;
  /** Enhanced status code, e.g. "5.1.1" (no such address) or "5.7.0" (receiver refused). */
  status: string | null;
  /** The Diagnostic-Code line, e.g. "smtp; 554 ... ESMTP server not available". */
  diagnostic: string | null;
  action: string | null;
  remoteMta: string | null;
  originalSubject: string | null;
  kind: EmailKind;
  estimateNumber: string | null;
  issuedEstimateId: string | null;
  visitId: string | null;
  bouncedAt: string;
  resolvedAt: string | null;
  resolvedNote: string | null;
  account: { id: string; name: string } | null;
  estimate: { id: string; number: string; revision: number; title: string } | null;
  visit: { id: string; purpose: string | null; jobType: string | null; scheduledStart: string | null } | null;
};

export type EmailBouncePollResult =
  | { available: true; scanned: number; new: number; errors: number }
  | { available: false; reason: string };

// ─── Transactional email delivery (Kyle, 2026-09-09: "I need the emails working") ───────────

export type EmailKind =
  | "estimate" | "invoice" | "appointment" | "deposit" | "balance" | "receipt"
  | "health_record" | "document" | "campaign" | "communication"
  // Added 2026-10-01 (plan 2026-10-01-manual-sends-archiving-and-one-calendar.md, item B) —
  // matches src/services/transactionalEmail.ts's EmailKind. The standalone financing
  // invitation and Google review ask each need their own kind so PaymentPanel's "last sent"
  // read (GET /email-deliveries filtered by estimateId/visitId) can tell them apart from
  // every other email on the same record.
  | "financing" | "review_request" | "other";

export type EmailDeliveryStatus = "sent" | "delivered" | "delayed" | "bounced" | "complained" | "failed";

/**
 * The newest customer email about a row and what became of it. Resend reports delivered /
 * delayed / bounced / complained by webhook; a Gmail send stays "sent" (Gmail reports nothing —
 * the DSN watcher covers its bounces); "failed" means neither pipe took it.
 */
export type EmailLastDelivery = {
  provider: "resend" | "gmail";
  status: EmailDeliveryStatus;
  statusAt: string | null;
  to: string;
  /** Extra recipients on the same message (2026-10-24). Absent on rows from before the CC build. */
  cc?: string[];
  error: string | null;
  createdAt: string;
};

/** One row of GET /email-deliveries. */
export type EmailDeliveryRow = EmailLastDelivery & {
  id: string;
  providerMessageId: string | null;
  subject: string;
  kind: EmailKind;
  estimateNumber: string | null;
  issuedEstimateId: string | null;
  visitId: string | null;
  /** Added 2026-09-20 (communications build) — which lead/account a free-form follow-up was about. */
  leadId: string | null;
  customerId: string | null;
  estimate: { id: string; number: string; revision: number; title: string } | null;
};

/** GET /email-status — the transport's health for the Financials strip. */
export type EmailStatus = {
  provider: "resend" | "gmail";
  from: string;
  replyTo: string;
  bccSelf: boolean;
  resendConfigured: boolean;
  gmailConfigured: boolean;
  webhookSecretSet: boolean;
  lastWebhookEventAt: string | null;
  last24h: Record<EmailDeliveryStatus | "total", number>;
};

/** One row of the Estimates chain view (P029): account + address + status + job. */
export interface PbChainRow {
  id: string;
  number: string;
  revision: number;
  status: IssuedEstimateStatus;
  title: string;
  total: number;
  /** Sell price (taken options + trip − caps − discount); equals `total` when nothing is selected. */
  billedTotal?: number;
  /** Unsigned one-or-the-other only: print this range instead of the total (Kyle, 2026-11-18). */
  quotedRange?: QuoteRange | null;
  /** Pick-one estimate: the range above is shown only when this is on and the estimate is unsigned. */
  exclusiveOptions?: boolean | null;
  createdAt: string;
  sentAt: string | null;
  signedAt: string | null;
  signedChannel: SignedChannel | null;
  /** How the customer told the office, when signedChannel is "office" (2026-09-24). */
  acceptedVia?: AcceptedVia | null;
  /** Lost (2026-09-20) — the Lost card reads these. */
  lostAt?: string | null;
  lostReason?: string | null;
  lostNotes?: string | null;
  /** Archived (2026-10-01) — filed behind the Sent card's toggle with the reason. Not a status. */
  archivedAt?: string | null;
  archivedReason?: string | null;
  /** Days the quote stays open after sending (Kyle, 2026-09-07 — "expired" is derived from this). */
  validDays?: number;
  account: { id: string; name: string; isTestAccount: boolean };
  serviceAddress: { id: string; name: string; addressLine1: string; city: string; state: string } | null;
  supersededBy: { id: string; revision: number } | null;
  job: { id: string; status: string; scheduledStart: string | null } | null;
  /** Home-warranty credit (Kyle, 2026-09-09), already off billedTotal. */
  warrantyCovered?: number;
  /** Gmail reported the last email about this row undeliverable (Kyle, 2026-09-09). Additive. */
  lastBounceAt?: string | null;
  lastBounceReason?: string | null;
  /** The last email's real delivery state — Resend's report, or "sent via Gmail" (Kyle, 2026-09-09). Additive. */
  lastDelivery?: EmailLastDelivery | null;
}

// ─── Email campaigns (Kyle, 2026-09-02) ───────────────────────────────────────
export type CampaignBlock =
  | { kind: "text"; text: string }
  | { kind: "article"; articleId: string; title: string; excerpt: string; url: string; imageUrl?: string | null }
  | { kind: "promo"; headline: string; text: string; ctaLabel: string; ctaUrl: string };

export type CampaignArticle = {
  id: string; title: string; slug: string; excerpt: string; tag: string | null;
  publishedAt: string | null; url: string;
};

export type CampaignOverview = {
  lists: Array<{ id: string; name: string; includeAllAccounts: boolean; manualMembers: number; reach: number; members: Array<{ id: string; email: string; name: string | null; fromLead: boolean }> }>;
  campaigns: Array<{
    id: string; name: string; subject: string; status: "draft" | "sending" | "sent";
    listName: string; listId: string; blocks: CampaignBlock[];
    createdAt: string; sentAt: string | null;
    sentCount: number; failedCount: number; suppressedCount: number; fromArticle: boolean;
  }>;
  suppressedCount: number;
};

// ─── Global search (2026-09-20, drawers plan Phase 5) ────────────────────────────────────────
// Mirrors src/services/globalSearch.ts. `drawer` names one of lib/drawers.ts's DRAWER_KINDS;
// an account has no drawer and carries `href` instead.

export type SearchKind = "account" | "property" | "lead" | "job" | "estimate" | "po";
export type SearchMatch = "number" | "number_prefix" | "text" | "number_part";

export interface SearchResult {
  kind: SearchKind;
  id: string;
  title: string;
  subtitle: string | null;
  status: string | null;
  match: SearchMatch;
  drawer: { kind: "po" | "job" | "estimate" | "lead"; id: string } | null;
  href: string | null;
  at: string;
}

export interface SearchResponse {
  q: string;
  per: number;
  /** False when the server is searching without its trigram indexes (pg_trgm missing). */
  indexed: boolean;
  results: SearchResult[];
  more: Partial<Record<SearchKind, boolean>>;
}

// ─── Bank statements (Kyle, 2026-09-20): manual monthly upload per Chase account ────────────
// "I can manually upload the bank statements each month from each account. Plaid can be used
// at a later date." Every line is exactly one classification; only `expense` reaches the P&L.
// Shapes mirror routes/bank.ts and services/bankLedger.ts.

export type BankAccountKind = "checking" | "savings";
/** PURPOSE decides classification: money into capital / overhead / tax savings is a set-aside, never an expense. */
export type BankAccountPurpose = "operating" | "capital" | "overhead_savings" | "tax";
export type BankLineClassification = "unclassified" | "expense" | "transfer" | "already_counted" | "ignored";
export type BankTransferKind = "stripe" | "set_aside" | "set_aside_return" | "own_accounts";
export type BankCountedKind = "payroll" | "po_off_card" | "company_bill" | "payment";

export const BANK_EXPENSE_CATEGORIES = [
  "overhead", "insurance", "vehicle", "software", "marketing", "materials", "tools", "gas",
  "maintenance", "permit", "inspection", "tax", "bank_fees", "other",
] as const;

export type BankAccountView = {
  id: string;
  name: string;
  institution: string;
  last4: string | null;
  kind: BankAccountKind;
  purpose: BankAccountPurpose;
  isActive: boolean;
  createdAt: string;
  /** The running balance after the newest imported statement — null until one is imported. AS OF that statement, never live. */
  balance: { amount: number; asOf: string; statementId: string; fileName: string; importedAt: string } | null;
  statementCount: number;
  lineCount: number;
  unclassified: number;
};

export type BankStatementView = {
  id: string;
  accountId: string;
  accountName: string;
  fileName: string;
  format: string;
  periodStart: string | null;
  periodEnd: string | null;
  closingBalance: number | null;
  balanceAsOf: string | null;
  lineCount: number;
  unclassified: number;
  importedAt: string;
};

export type BankImportResult = {
  duplicate: boolean;
  statementId: string;
  fileName: string;
  format: string;
  imported: number;
  skipped: number;
  /** Pending rows left out of the file; each imports once it posts. */
  pendingSkipped: number;
  autoClassified: number;
  unclassified: number;
};

export type BankLineCandidates = {
  bills: { id: string; name: string; amount: number; month: string }[];
  purchaseOrders: { id: string; number: string; supplier: string; amount: number; date: string; method: string | null }[];
  payments: { id: string; amount: number; date: string; method: string; customerName: string | null }[];
};

export type BankLineView = {
  id: string;
  accountId: string;
  accountName: string;
  accountPurpose: BankAccountPurpose;
  statementId: string;
  postedAt: string;
  /** Signed dollars: negative is money out. */
  amount: number;
  description: string;
  bankRef: string | null;
  bankType: string | null;
  runningBalance: number | null;
  payeeKey: string;
  classification: BankLineClassification;
  category: string | null;
  transferKind: BankTransferKind | null;
  counterpartyAccountId: string | null;
  counterpartyName: string | null;
  matchedKind: BankCountedKind | null;
  matchedId: string | null;
  matchedMonth: string | null;
  /** "PO-2026-0021 — Home Depot ($495.24 typed)" / "Verizon Wireless ($85.00)" */
  matchedLabel: string | null;
  reason: string | null;
  hint: string | null;
  classifiedBy: "rule" | "owner" | null;
  classifiedAt: string | null;
  /** Only on unclassified lines: what fits the amount and the date. */
  candidates: BankLineCandidates | null;
};

export type BankClassifyInput = {
  classification: BankLineClassification;
  category?: string | null;
  transferKind?: BankTransferKind | null;
  counterpartyAccountId?: string | null;
  matchedKind?: BankCountedKind | null;
  matchedId?: string | null;
  matchedMonth?: string | null;
  note?: string | null;
};

export type BankConfirmationStatus = "confirmed" | "unconfirmed" | "not_imported" | "not_on_bank";

export type BankConfirmations = {
  year: number;
  /** "YYYY-MM" months an operating-account statement fully covers. */
  coveredMonths: string[];
  bills: {
    billId: string;
    name: string;
    month: string;
    scheduled: number;
    /** "confirmed" when a bank line OR a card charge paid it. */
    status: Exclude<BankConfirmationStatus, "not_on_bank">;
    /** The bank line that confirmed it; the scheduled amount stays the money. */
    line: { id: string; postedAt: string; amount: number; description: string; variance: number } | null;
    /** The card charge that paid it (2026-09-21): then the charge is the expense and the scheduled amount is OFF the P&L. */
    card: { spendId: string; occurredAt: string; amount: number; merchant: string } | null;
  }[];
  purchaseOrders: {
    purchaseOrderId: string;
    number: string;
    supplier: string;
    typed: number;
    method: string | null;
    offCardAt: string;
    status: BankConfirmationStatus;
    line: { id: string; postedAt: string; amount: number; description: string } | null;
  }[];
  /** Bill-months a statement covers and nothing confirms — the "stopped paying?" list. */
  unconfirmedBillMonths: number;
};

/** Settings -> "Agent keys" (work order agent-team, K-U2). The server never returns a hash, and the plaintext key only in the create and rotate answers. */
export type AgentKeyStatus = "active" | "retiring" | "retired" | "revoked" | "expired";
export type AgentAccessMode = "on" | "read_only" | "off";

export type AgentKeyView = {
  id: string;
  name: string;
  agentRole: string;
  environment: "live" | "test" | string;
  displayPrefix: string;
  scopes: string[];
  hubThreadKinds: string[];
  writesEnabled: boolean;
  /** W2: "Team posts publish immediately" (default on). */
  teamPostsPublish: boolean;
  /** Chicago ISO times. */
  expiresAt: string | null;
  retiresAt: string | null;
  revokedAt: string | null;
  revokedReason: string | null;
  lastUsedAt: string | null;
  lastUsedTool: string | null;
  createdAt: string;
  createdBy: string;
  rotatedFromId: string | null;
  status: AgentKeyStatus;
};

export type AgentAccessState = { mode: AgentAccessMode; changedAt: string | null; changedBy: string | null };

export type AgentKeysData = {
  pepperConfigured: boolean;
  environment: "live" | "test" | string;
  agentAccess: AgentAccessState;
  keys: AgentKeyView[];
};

export type AgentKeyCreateInput = {
  name: string;
  agentRole: string;
  scopes: string[];
  hubThreadKinds: string[];
  /** YYYY-MM-DD: the end of that day in Chicago. */
  expiresAt?: string | null;
};

export type AgentKeyPatchInput = {
  name?: string;
  scopes?: string[];
  hubThreadKinds?: string[];
  writesEnabled?: boolean;
  teamPostsPublish?: boolean;
  expiresAt?: string | null;
};

/** One line of a key's Activity (W2): who, when, what, and how it ended. Never a body or a message. Chicago ISO time. */
export type AgentActivityRow = {
  id: string;
  at: string;
  keyName: string;
  action: string | null;
  endpoint: string | null;
  resultCode: string | null;
  status: number | null;
};
export type AgentKeyActivity = { keyId: string; keyName: string; activity: AgentActivityRow[] };

/**
 * Settings -> "Agent events" (work order agent-team, BA5): one signed event the CRM sent, or kept, for
 * the AI agents. The summary is templated and holds no name, link or contact detail; the answer never
 * carries the payload, the receiving address or the secret. Times are Chicago ISO.
 */
export type HubEventView = {
  id: string;
  type: string;
  createdAt: string;
  summary: string;
  status: "pending" | "retrying" | "delivered" | "dead" | "no_target" | string;
  target: string | null;
  attempts: number;
  lastError: string | null;
  lastStatusCode: number | null;
  nextAttemptAt: string | null;
  deliveredAt: string | null;
  attemptLog: Array<{ at: string; statusCode: number | null; error: string | null; ms: number | null }>;
};
export type HubEventsPage = { events: HubEventView[]; nextBefore: string | null };
/** Booleans only: whether Admin or Inventory has a receiving address, and whether HUB_WEBHOOK_SECRET is set. */
export type HubEventsConfig = {
  /** Admin (the default target of eleven of the twelve event types) has a receiving address. */
  urlSet: boolean;
  secretSet: boolean;
  /** HUB_AGENT_WEBHOOK_URL is set in Railway and allowed (Admin uses it when no address is saved). Never the address itself. */
  adminEnvUrlSet: boolean;
  /** HUB_AGENT_WEBHOOK_URL is set but is not an allowed https address, so it is ignored. */
  adminEnvUrlRefused: boolean;
};

/** What Approve, Send my version and Reject answer: the card as it now stands, and what the send did. */
export type HubDecision = {
  card: import("../../../shared/hub/views").ApprovalCardView;
  send: { status: string; error: string | null } | null;
};


/** Settings -> "Message reminders" (U8), the owner setting `hubNotify`: the hours of the day, Chicago. Weekdays are fixed. */
export type HubNotifyResponse = {
  key: "hubNotify";
  value: { start: string; end: string };
};

/** GET /hub/push/key (U7): are notifications set up on the server, the public key a browser subscribes with, and is this person already subscribed. */
export type HubPushKey = {
  configured: boolean;
  publicKey: string | null;
  reason: string | null;
  subscribed: boolean;
};

/** Settings -> "Agent webhooks" (TC4), the owner setting `agentWebhooks`. `routes` holds only the types Kyle re-pointed. */
export type AgentWebhookTargetView = {
  id: import("../../../shared/hub/events").HubWebhookTargetId;
  url: string | null;
  enabled: boolean;
  /** Custom headers: the name and "••••" + last four. The value is never sent back (work order C6b). */
  headers?: Array<{ name: string; masked: string }>;
  /** This agent's own signing secret, masked; null when it has none. */
  signingSecret?: { masked: string; createdAt: string } | null;
  /** Which secret signs this agent's events: its own, Admin's HUB_WEBHOOK_SECRET fallback, or none. */
  secretSource?: "own" | "env" | "none";
};
export type AgentWebhooksValue = {
  targets: AgentWebhookTargetView[];
  routes: Record<string, import("../../../shared/hub/events").HubWebhookTargetId>;
};
/** GET and PUT /owner-settings/agentWebhooks: the masked value and whether secrets can be stored (AGENT_KEY_PEPPER set). */
export type AgentWebhooksResponse = { key: "agentWebhooks"; value: AgentWebhooksValue; status?: { pepperSet: boolean } };
/** What the screen sends: a header with a value is new or re-entered, one without a value is kept as stored; no `headers` keeps them all. */
export type AgentWebhooksSave = {
  targets: Array<{ id: import("../../../shared/hub/events").HubWebhookTargetId; url: string | null; enabled: boolean; headers?: Array<{ name: string; value?: string }> }>;
  routes: Record<string, import("../../../shared/hub/events").HubWebhookTargetId>;
};
/** POST /hub/webhooks/:target/test: the logged test.ping and how the receiver answered. */
export type WebhookTestResult = { event: HubEventView; statusCode: number | null; ms: number | null; error: string | null };
