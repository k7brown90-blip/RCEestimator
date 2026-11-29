// CRM sync layer — connects the offline-first PWA to the Red Cedar CRM backend.
// Auth: per-technician bearer token issued by the admin (CRM Settings page).
// Pushes are idempotent (inspection UUID is the primary key server-side) and
// queued in IndexedDB so completed inspections sync automatically when a
// connection is available.

import {
  db,
  type AssignmentRecord,
  type FindingRecord,
  type MaterialCacheRecord,
  type PhotoSyncRecord,
  type ReceiptSyncRecord,
  type ShownFigures,
  type SyncQueueRecord,
} from '../db/database'
import type { CrmAssignment, Inspection, JurisdictionProfile, Property } from '../domain/types'
import { summarizeFindings } from '../domain/findings'
import { jurisdictions } from '../data/jurisdictions'
import { buildLedgerFindings } from '../domain/ledgerFindings'
import { buildReport } from '../domain/report'
import type { DraftOptionSet, EstimateOptionLetter } from '../../../shared/estimateOptions'
import type { QuoteMoney } from '../../../shared/quoteMoney'
import type { FinancingChoiceOption } from '../../../shared/financing'
import type { FinancingStatus } from '../../../shared/financingDisplay'
import type { DraftLifecycle } from '../../../shared/draftLifecycle'
import type { CatalogSection, FieldCatalogPage, FieldCatalogRow, FieldCatalogSnapshotResponse } from '../../../shared/quoteCatalog'
import type { PhonePriceSheetResponse } from '../../../shared/fieldPriceSheet'
import type { CompletionEntryBody, CompletionLinesResponse, CompletionLineView } from '../../../shared/jobCompletion'
import type { EstimatePhoto } from '../../../shared/estimatePhotos'
import { estimateEmailRequest, type EstimateEmailAnswer, type EstimateEmailChoices } from '../../../shared/estimateEmail'
import type { QuoteSuggestedLine, FieldWalkthroughRow, WalkthroughProposal } from '../../../shared/suggestedLines'
import type { ApprovalCardView, ApprovalsResponse, TechBadge, TechThreadDetail, TechThreadsResponse } from '../../../shared/hub/views'
import { toPushV2 } from '../domain/v2Types'

const BASE_URL_KEY = 'rce_crm_base_url'
const TOKEN_KEY = 'rce_crm_tech_token'

export interface CrmSettings {
  baseUrl: string
  token: string
}

/**
 * The PWA is served by the CRM itself (under /field), so the CRM is whatever
 * origin we were loaded from — no need to key a URL in on a phone. An explicitly
 * saved baseUrl still wins, for pointing a device at a different environment.
 */
export function defaultBaseUrl(): string {
  return window.location.origin
}

export function getCrmSettings(): CrmSettings | null {
  const baseUrl = localStorage.getItem(BASE_URL_KEY) || defaultBaseUrl()
  const token = localStorage.getItem(TOKEN_KEY)
  if (!token) return null
  return { baseUrl, token }
}

export function saveCrmSettings(settings: CrmSettings): void {
  localStorage.setItem(BASE_URL_KEY, settings.baseUrl.replace(/\/+$/, ''))
  localStorage.setItem(TOKEN_KEY, settings.token.trim())
}

export function clearCrmSettings(): void {
  localStorage.removeItem(BASE_URL_KEY)
  localStorage.removeItem(TOKEN_KEY)
}

/**
 * Enrollment via the QR code on the CRM's Team page, which encodes
 * /field/#t=<token>.
 *
 * The token arrives in the URL fragment rather than a query string because
 * fragments are never sent to the server — the credential stays out of the
 * request logs. We strip it from the URL immediately so it doesn't linger in
 * browser history or get handed on if the technician shares the address.
 *
 * Must run before React mounts: PropertyScreen reads the connection state in a
 * useState initializer, which only runs once.
 *
 * Returns true if a token was consumed from the fragment.
 */
export function consumeEnrollmentToken(): boolean {
  const hash = window.location.hash
  if (!hash) return false

  const token = new URLSearchParams(hash.slice(1)).get('t')?.trim()
  // Always clear the fragment, even on a malformed one — leaving a partial
  // credential in the address bar is worse than a no-op.
  if (hash.includes('t=')) {
    history.replaceState(null, '', window.location.pathname + window.location.search)
  }
  if (!token) return false

  // Overwrite any existing token: re-scanning is how a device is moved to a
  // different technician.
  saveCrmSettings({ baseUrl: defaultBaseUrl(), token })
  return true
}

/**
 * A CRM request that failed with a parsed JSON body — carries it through so a
 * caller that needs more than `.message` (e.g. QuoteScreen's issue-refusal
 * list, which reads `err.body.reasons`) can read it. `body` is whatever the
 * server sent (`{ success: false, error, reasons? }` etc.), verbatim.
 */
export class CrmRequestError extends Error {
  readonly body: unknown
  /**
   * The HTTP status the server answered with (Phase 7, 2026-10-09). The quote queue sorts its
   * answers by it — 401 "sign in again", 4xx a refusal that stops the draft's chain, 5xx "try
   * again later" — so it rides here. Undefined only when a 200 carried `success: false`.
   */
  readonly status: number | undefined
  constructor(message: string, body: unknown, status?: number) {
    super(message)
    this.name = 'CrmRequestError'
    this.body = body
    this.status = status
  }
}

/**
 * The request never got an answer: `fetch` itself threw (the browser's "Failed to fetch"
 * TypeError, an abort, a timeout) — no signal, a dead server, a blocked connection. Thrown ONLY by
 * `crmFetch`, at the one place a request goes out, so it is exact: a TypeError thrown by a bug in
 * the phone's own code is NOT one of these (D7, 2026-10-13 — before, every non-HTTP error read as
 * "no signal", so a code bug would retry for ever under "Waiting for signal").
 */
export class CrmNetworkError extends Error {
  readonly cause: unknown
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause))
    this.name = 'CrmNetworkError'
    this.cause = cause
  }
}

/**
 * "No signal" for every queue means the request never got an answer — fetch threw, not the server
 * saying no. An HTTP refusal is NEVER offline (Phase 7 trap: treating a 409 as "no signal" would
 * queue a refused edit forever), and neither is an error thrown by this phone's own code (D7).
 */
export function isNetworkFailure(error: unknown): boolean {
  return error instanceof CrmNetworkError
}

/** `fetch`, with whatever it throws wrapped as a CrmNetworkError. Every CRM request goes out through here. */
async function crmFetch(url: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init)
  } catch (error) {
    throw new CrmNetworkError(error)
  }
}

async function crmRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const settings = getCrmSettings()
  if (!settings) throw new Error('CRM not configured')
  const response = await crmFetch(`${settings.baseUrl}/api/health-record${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${settings.token}`,
      ...(init?.headers ?? {}),
    },
  })
  const body = (await response.json().catch(() => null)) as
    | { success?: boolean; data?: T; error?: { message?: string } }
    | null
  if (!response.ok || body?.success === false) {
    throw new CrmRequestError(
      body?.error?.message ?? `CRM request failed (${response.status})`,
      body,
      response.ok ? undefined : response.status,
    )
  }
  return body?.data as T
}

export interface CrmTechnician {
  id: string
  name: string
  role: string
  employeeNumber?: string | null
}

const ME_KEY = 'me'

/**
 * Who this device belongs to. Cached so the technician's name is available
 * offline — it goes on every report, so a dead signal can't block starting work.
 */
export async function fetchMe(): Promise<CrmTechnician> {
  const me = await crmRequest<CrmTechnician>('/me')
  await db.meta.put({ key: ME_KEY, value: me, updatedAt: new Date().toISOString() })
  return me
}

export async function cachedMe(): Promise<CrmTechnician | null> {
  const row = await db.meta.get(ME_KEY)
  return (row?.value as CrmTechnician | undefined) ?? null
}

export interface AssignmentsResult {
  assignments: CrmAssignment[]
  /** True when the network read failed and this came from the local cache. */
  stale: boolean
  cachedAt: string | null
  error?: string
}

/**
 * Refresh the technician's queue and cache it.
 *
 * On failure this returns the last cached copy rather than an error, because a
 * technician standing at a panel with no signal still needs to work. The caller
 * gets `stale: true` so the UI can say where the list came from.
 */
export async function syncAssignments(): Promise<AssignmentsResult> {
  const now = new Date().toISOString()
  try {
    const assignments = await crmRequest<CrmAssignment[]>('/assignments')
    const records: AssignmentRecord[] = assignments.map((a) => ({ ...a, cachedAt: now }))
    await db.transaction('rw', db.assignments, async () => {
      // Prune first: an assignment reassigned to someone else must disappear,
      // not linger because bulkPut only ever adds.
      await db.assignments.clear()
      if (records.length > 0) await db.assignments.bulkPut(records)
    })
    return { assignments, stale: false, cachedAt: now }
  } catch (error) {
    const cached = await db.assignments.toArray()
    return {
      assignments: cached,
      stale: true,
      cachedAt: cached[0]?.cachedAt ?? null,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

/**
 * The profile a record was assessed under. Falls back to the first profile only
 * so payload assembly can't throw on a phone — the jurisdiction itself came from
 * the office on the assignment, so an unknown id here means the app is older
 * than the profile list, not that the address is unknown.
 */
function profileFor(jurisdictionId: string): JurisdictionProfile {
  return jurisdictions.find((profile) => profile.id === jurisdictionId) ?? jurisdictions[0]
}

/**
 * Build the v2 push payload. `schemaVersion` is what the server and the PDF
 * generator branch on — v1 rows keep their headline score, v2 rows lead with
 * the per-result counts instead.
 *
 * `findings` carries each FAIL / MONITOR / BELOW STANDARD with its own title and
 * citations, because the server has no checklist to look them up in. See
 * domain/ledgerFindings.ts.
 */
export function buildPushPayload(inspection: Inspection, property: Property): object {
  const summary = summarizeFindings(inspection)
  const report = buildReport(inspection, profileFor(inspection.jurisdictionId))
  return {
    findings: buildLedgerFindings(report),
    inspectionId: inspection.id,
    visitId: property.crm.visitId,
    jurisdictionId: inspection.jurisdictionId,
    inspectionDate: inspection.date,
    // v3 = the consolidated nine-row walk (2026-08-26); the PDF renders the
    // glance per row instead of per fixed section group.
    schemaVersion: 'v3',
    scope: inspection.scope,
    itemsAssessed: summary.itemsAssessed,
    failCount: summary.failCount,
    monitorCount: summary.monitorCount,
    passCount: summary.passCount,
    belowStandardCount: summary.belowStandardCount,
    naCount: summary.naCount,
    criticalFindings: inspection.criticalFindings,
    contractorReviewed: inspection.contractorReviewed,
    items: inspection.items,
    loadCalc: inspection.loadCalc,
    // Structured protocol-v2 capture — optional; the server validates the
    // hard rules again on ingest and rejects the whole push on violation.
    ...(inspection.v2 ? { v2: toPushV2(inspection.v2) } : {}),
    // Per-section notes + on-site acknowledgment (2026-08-24). Optional on the
    // server for old bundles; this bundle always sends what it captured.
    ...(inspection.sectionNotes?.length ? { sectionNotes: inspection.sectionNotes } : {}),
    // Revision linkage (2026-09-01): the office supersedes the original and
    // re-sends the corrected report to the customer.
    ...(inspection.revises ? { revises: inspection.revises } : {}),
    ...(inspection.acknowledgment ? { acknowledgment: inspection.acknowledgment } : {}),
    ...(inspection.ackSkippedReason ? { ackSkippedReason: inspection.ackSkippedReason } : {}),
    // The build id, not a frozen phase label — so the office can see exactly
    // which bundle a record came from and spot a stale cached app at a glance.
    appVersion: `phase-2 · ${__BUILD_ID__}`,
  }
}

/**
 * Queue a completed inspection for CRM sync and attempt an immediate push.
 * Photo evidence is queued alongside — every critical finding's photo must
 * reach the office record, not stay on the technician's phone.
 */
export async function queueInspectionSync(inspection: Inspection, property: Property): Promise<void> {
  const payload = buildPushPayload(inspection, property)
  const record: SyncQueueRecord = {
    inspectionId: inspection.id,
    visitId: property.crm.visitId,
    payload: JSON.stringify(payload),
    attempts: 0,
    queuedAt: new Date().toISOString(),
  }
  await db.syncQueue.put(record)

  const photoIds = inspection.items.flatMap((item) => item.photoIds)
  const photoRecords: PhotoSyncRecord[] = photoIds.map((photoId) => ({
    photoId,
    inspectionId: inspection.id,
    attempts: 0,
    queuedAt: new Date().toISOString(),
  }))
  if (photoRecords.length > 0) {
    await db.photoSyncQueue.bulkPut(photoRecords)
  }
  void flushSyncQueue()
}

/** Upload one queued photo's bytes to the CRM (idempotent by photo UUID). */
async function pushPhoto(record: PhotoSyncRecord): Promise<void> {
  const settings = getCrmSettings()
  if (!settings) throw new Error('CRM not configured')
  const photo = await db.photos.get(record.photoId)
  if (!photo) {
    // Blob no longer on this device — nothing we can ever upload; drop the entry.
    await db.photoSyncQueue.delete(record.photoId)
    return
  }
  const response = await crmFetch(
    `${settings.baseUrl}/api/health-record/inspections/${record.inspectionId}/photos/${record.photoId}`,
    {
      method: 'PUT',
      headers: {
        'Content-Type': photo.mimeType || 'image/jpeg',
        Authorization: `Bearer ${settings.token}`,
      },
      body: photo.blob,
    },
  )
  if (!response.ok) {
    throw new Error(`Photo upload failed (${response.status})`)
  }
  await db.photoSyncQueue.delete(record.photoId)
}

// ── Resend outcomes (open item 3, 2026-09-01). When a REVISION pushes, the
// server re-sends the corrected report and the outcome rides the response.
// Stored per inspection id so the report screen can show "re-sent to X" (or
// the held reason) instead of a static promise. localStorage: tiny, per-device.
export interface ResendOutcome {
  sent: boolean
  to?: string
  reason?: string
  skipped?: string
  at: string
}
const RESEND_KEY = 'rce-resend-outcomes'

function readResendMap(): Record<string, ResendOutcome> {
  try { return JSON.parse(localStorage.getItem(RESEND_KEY) ?? '{}') as Record<string, ResendOutcome> } catch { return {} }
}

export function getResendOutcome(inspectionId: string): ResendOutcome | null {
  return readResendMap()[inspectionId] ?? null
}

function saveResendOutcome(inspectionId: string, outcome: Omit<ResendOutcome, 'at'>): void {
  try {
    const map = readResendMap()
    map[inspectionId] = { ...outcome, at: new Date().toISOString() }
    // Keep the map small — this is a notice, not a ledger (the office record is).
    const ids = Object.keys(map)
    if (ids.length > 20) for (const stale of ids.slice(0, ids.length - 20)) delete map[stale]
    localStorage.setItem(RESEND_KEY, JSON.stringify(map))
  } catch { /* storage unavailable — the office record still has it */ }
}

/** Push every queued inspection; leaves failures in the queue for retry. */
export async function flushSyncQueue(): Promise<{ pushed: number; remaining: number }> {
  if (!getCrmSettings()) {
    const remaining = await db.syncQueue.count()
    return { pushed: 0, remaining }
  }
  const pending = await db.syncQueue.orderBy('queuedAt').toArray()
  let pushed = 0
  for (const record of pending) {
    try {
      const result = await crmRequest<{ resend?: { sent: boolean; to?: string; reason?: string; skipped?: string } | null }>(
        '/inspections', { method: 'POST', body: record.payload },
      )
      if (result?.resend) saveResendOutcome(record.inspectionId, result.resend)
      await db.syncQueue.delete(record.inspectionId)
      pushed += 1
    } catch (error) {
      await db.syncQueue.update(record.inspectionId, {
        attempts: record.attempts + 1,
        lastError: error instanceof Error ? error.message : String(error),
      })
    }
  }

  // Photo evidence: uploaded after inspections so the server-side record exists.
  // Failures stay queued for the next flush (server 404s until the inspection lands).
  const pendingPhotos = await db.photoSyncQueue.orderBy('queuedAt').toArray()
  for (const record of pendingPhotos) {
    try {
      await pushPhoto(record)
    } catch (error) {
      await db.photoSyncQueue.update(record.photoId, {
        attempts: record.attempts + 1,
        lastError: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const remaining = await db.syncQueue.count()
  return { pushed, remaining }
}

export function pendingSyncCount(): Promise<number> {
  return db.syncQueue.count()
}

// ─── Finding ledger ─────────────────────────────────────────────────────────

export interface FindingsResult {
  findings: FindingRecord[]
  stale: boolean
  cachedAt: string | null
  error?: string
}

/**
 * What's already known at this address.
 *
 * Same degrade-to-cache contract as the assignment queue: standing in a
 * driveway with no bars, the last known list beats an error message. The caller
 * is told which it got.
 */
export async function fetchPropertyFindings(propertyId: string): Promise<FindingsResult> {
  const now = new Date().toISOString()
  const cached = () => db.findings.where('propertyId').equals(propertyId).toArray()

  try {
    const rows = await crmRequest<Omit<FindingRecord, 'cachedAt'>[]>(
      `/properties/${propertyId}/findings`,
    )
    const records: FindingRecord[] = rows.map((row) => ({ ...row, cachedAt: now }))
    await db.transaction('rw', db.findings, async () => {
      // Prune first — a finding closed at the office must disappear here, not
      // linger because bulkPut only ever adds.
      const stale = await cached()
      if (stale.length > 0) await db.findings.bulkDelete(stale.map((f) => f.id))
      if (records.length > 0) await db.findings.bulkPut(records)
    })
    return { findings: records, stale: false, cachedAt: now }
  } catch (error) {
    const rows = await cached()
    return {
      findings: rows,
      stale: true,
      cachedAt: rows[0]?.cachedAt ?? null,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export function cachedFindings(propertyId: string): Promise<FindingRecord[]> {
  return db.findings.where('propertyId').equals(propertyId).toArray()
}

/**
 * Claim that the technician fixed something on this visit.
 *
 * Queued, never sent directly, because the common cure happens in a crawlspace.
 * The claim does not close the finding — it drafts the close-out for the licence
 * holder to countersign. The UI says so; so does the server.
 */
export async function submitCureClaim(
  findingId: string,
  claim: { workPerformed: string; performedAt: string; visitId?: string; photoIds?: string[] },
): Promise<void> {
  const actionId = crypto.randomUUID()
  await db.findingActionQueue.put({
    actionId,
    findingId,
    kind: 'cure_claim',
    payload: JSON.stringify({ claimId: actionId, photoIds: [], ...claim }),
    attempts: 0,
    queuedAt: new Date().toISOString(),
  })
  void flushFindingActions()
}

/** Capture a refusal at the door, in the customer's own words. */
export async function submitDeclination(
  findingId: string,
  declination: {
    declinedByName: string
    declinedByRelation: 'owner' | 'tenant' | 'property_manager'
    declinedVerbatim: string
    declinedChannel?: 'in_person' | 'phone' | 'email' | 'sms'
  },
): Promise<void> {
  const actionId = crypto.randomUUID()
  await db.findingActionQueue.put({
    actionId,
    findingId,
    kind: 'declination',
    payload: JSON.stringify({ declinedChannel: 'in_person', ...declination }),
    attempts: 0,
    queuedAt: new Date().toISOString(),
  })
  // Reflect it locally so the tech doesn't re-pitch what they just recorded as
  // refused, even if the push hasn't gone out yet.
  await db.findings.update(findingId, {
    status: 'declined',
    declinedByName: declination.declinedByName,
    declinedByRelation: declination.declinedByRelation,
    declinedVerbatim: declination.declinedVerbatim,
  })
  void flushFindingActions()
}

/** Push every queued ledger action; leaves failures queued for retry. */
export async function flushFindingActions(): Promise<{ pushed: number; remaining: number }> {
  if (!getCrmSettings()) {
    return { pushed: 0, remaining: await db.findingActionQueue.count() }
  }
  const pending = await db.findingActionQueue.orderBy('queuedAt').toArray()
  let pushed = 0
  for (const record of pending) {
    const path = record.kind === 'cure_claim'
      ? `/findings/${record.findingId}/cure-claim`
      : `/findings/${record.findingId}/declination`
    try {
      await crmRequest(path, { method: 'POST', body: record.payload })
      await db.findingActionQueue.delete(record.actionId)
      pushed += 1
    } catch (error) {
      await db.findingActionQueue.update(record.actionId, {
        attempts: record.attempts + 1,
        lastError: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return { pushed, remaining: await db.findingActionQueue.count() }
}

export function pendingFindingActionCount(): Promise<number> {
  return db.findingActionQueue.count()
}

// ─── The job site (Phase 2, 2026-08-25) ──────────────────────────────────────

export interface JobBrief {
  /** Minutes already banked on the clock (closed punches). */
  laborMinutes: number
  /** Open punch start, or null when off the clock. */
  clockedInAt: string | null
  visitId: string
  status: string
  /**
   * The estimate is signed and the technician has not yet chosen Complete work now / Schedule
   * for later (2026-09-21). Optional: an older server leaves it out and the screen shows neither.
   */
  choicePending?: boolean
  jobType: string | null
  purpose: string | null
  notes: string | null
  scheduledStart: string | null
  scheduledEnd: string | null
  completedAt: string | null
  customerName: string
  customerPhone: string | null
  address: string
  estimate: {
    /** The issued estimate's id - the Job site screen's "Email the estimate" needs it. Optional for an older server. */
    id?: string
    number: string
    title: string
    scopeText: string | null
    /** When the customer signed; null on an unsigned root. Optional for an older server. */
    signedAt?: string | null
    /**
     * The tokenized customer page — same link `issueQuote` already returns, so the tech can
     * reopen "review & sign" after navigating away from the just-issued panel (2026-09-24).
     * Optional: an older server leaves it out and the reopen link just does not render.
     */
    customerUrl?: string
    lines: { description: string; quantity: number; option: string }[]
    /**
     * Signed change orders that joined this invoice (2026-09-20) — added scope on the SAME job.
     * Optional: a server from before this field still parses, and the brief just shows the root.
     */
    changeOrders?: {
      number: string
      title: string
      scopeText: string | null
      signedAt: string | null
      lines: { description: string; quantity: number; option: string }[]
    }[]
  } | null
}

/** What the tech needs on site — scope from the signed estimate, no hours. */
export async function fetchJobBrief(visitId: string): Promise<JobBrief> {
  return crmRequest(`/visits/${visitId}/job-brief`)
}

/** The driveway close-out. Warnings, never walls; the office is notified. */
export async function completeVisitFromField(visitId: string): Promise<{ completed: true; warnings: string[] }> {
  return crmRequest(`/visits/${visitId}/complete`, { method: 'POST', body: '{}' })
}

// ─── Materials used — the costing switch (Kyle, 2026-09-09, Build 4) ─────────
// "On future jobs I can label some stock as truckstock and it won't double
// count the cost." The tech confirms what came off the truck at close-out —
// pre-filled from the signed estimate, on-hand beside each line — and the job
// is charged at the truck's moving average. Online only and NOT queued: a
// consume that replayed later could double-charge. No negative override from
// the field; that is the office's, with a reason.

export interface FieldSuggestedLine {
  itemId: string
  name: string
  qty: number
  unit: string | null
  onHand: number
  avgUnitCost: number | null
  /** Already consumed for this job, so a second pass does not double up. */
  consumedQty: number
}

export interface FieldMaterialLine {
  movementId: string
  kind: 'consume' | 'return' | 'correction'
  itemId: string
  name: string
  unit: string | null
  qty: number
  unitCost: number | null
  cost: number
  reason: string | null
  actor: string
  at: string
}

export interface FieldShortageLine {
  itemId: string
  name: string
  unit: string | null
  neededQty: number
  consumedQty: number
  /** On the tech's own truck (`FieldJobMaterials.truck`). */
  onHand: number
  /** Already on this job's open (not cancelled, not yet landed) purchase orders. */
  qtyOnOpenPOs: number
  /** max(0, (neededQty - consumedQty) - onHand - qtyOnOpenPOs). */
  shortBy: number
}

export interface FieldJobMaterials {
  truck: { id: string; name: string }
  estimate: { id: string; number: string; title: string } | null
  suggested: FieldSuggestedLine[]
  /** The pre-fill for "Start PO" — only positive shortages (Unit P, 2026-09-17). */
  shortages: FieldShortageLine[]
  lines: FieldMaterialLine[]
  stock: { consumed: number; returned: number; net: number; movementCount: number } | null
  /** THE MONEY (2026-09-19): card charges + typed not-on-card amounts on the job's P.O.s. `stock` above is inventory only. */
  materialCost: number
  materialSource: 'po' | 'none'
}

export interface FieldConsumeLine {
  itemId?: string
  name?: string | null
  qty: number
  unit?: string | null
}

export async function fetchJobMaterials(visitId: string): Promise<FieldJobMaterials> {
  return crmRequest(`/visits/${visitId}/materials`, { method: 'GET' })
}

/** Truck → job at the truck's average. 409 names the item and on-hand when the truck is short. */
export async function consumeFromField(visitId: string, lines: FieldConsumeLine[], reason?: string | null): Promise<{ id: string; qty: number; unitCost: number | null; name: string }[]> {
  return crmRequest(`/visits/${visitId}/consume`, { method: 'POST', body: JSON.stringify({ lines, reason: reason ?? null }) })
}

/** Job → truck, credited at the cost the job was charged. */
export async function returnFromField(visitId: string, lines: FieldConsumeLine[], reason: string): Promise<{ id: string }[]> {
  return crmRequest(`/visits/${visitId}/return`, { method: 'POST', body: JSON.stringify({ lines, reason }) })
}

// ─── Purchase orders (Kyle, 2026-09-09) ───────────────────────────────────────
// "Purchasing needs to start with a P.O. number then the purchase and photo
// verification of the receipt." Purpose is chosen (truck stock default); the
// job is where the tech was, never where material lands. Online only — the
// number comes from the office's counter, so nothing here rides the sync queue.

export type FieldPoPurpose = 'truck_stock' | 'warehouse' | 'tool'

export interface FieldPoInput {
  supplier: string
  purpose?: FieldPoPurpose
  // itemId/unitCost (barcode/materials plan Unit 3, 2026-09-12): pre-filled by a scan or a
  // typed SKU that resolved against the material cache (lib/crmSync.ts resolveMaterialCode)
  // — carried straight through to the PO's first lines instead of being re-typed.
  items?: { name: string; qty: number; unit?: string; partNumber?: string; itemId?: string; unitCost?: number }[]
}

export interface FieldPoCreated {
  id: string
  number: string
  purpose: FieldPoPurpose
  status: string
  supplier: string
  createdAt: string
}

/** P.O. opened on a job from the driveway (Kyle, 2026-09-05 / 2026-09-09). */
export async function createPurchaseOrderFromField(visitId: string, input: FieldPoInput): Promise<FieldPoCreated> {
  return crmRequest(`/visits/${visitId}/purchase-orders`, { method: 'POST', body: JSON.stringify(input) })
}

/** A purchase with no job — truck stock, warehouse, or a tool run. */
export async function createStandalonePurchaseOrder(input: FieldPoInput): Promise<FieldPoCreated> {
  return crmRequest('/purchase-orders', { method: 'POST', body: JSON.stringify(input) })
}

export interface FieldPurchaseOrder {
  id: string
  number: string
  purpose: FieldPoPurpose
  status: string
  supplier: string
  jobId: string | null
  jobLabel: string | null
  truckName: string | null
  receiptCount: number
  // THE MONEY and the proof (Kyle, 2026-09-19) — what the phone prompts for.
  /** Receipts on this P.O. that carry a photo or PDF — the proof, not just any receipt row. */
  proofCount: number
  cardTotal: number
  offCardAmount: number | null
  moneyTotal: number
  items: { name: string; qty: number; unit?: string; partNumber?: string; itemId?: string; unitCost?: number }[]
  sentAt: string | null
  openedAt: string
  createdAt: string
}

export async function fetchPurchaseOrders(visitId: string): Promise<{ orders: FieldPurchaseOrder[] }> {
  return crmRequest(`/visits/${visitId}/purchase-orders`, { method: 'GET' })
}

/** This tech's open and purchased POs, newest first (plus ones the office opened). */
export async function fetchMyPurchaseOrders(): Promise<{ orders: FieldPurchaseOrder[] }> {
  return crmRequest('/purchase-orders', { method: 'GET' })
}

/**
 * Purchased at the counter; verified once the receipt photo is on it;
 * cancelled with a required reason — the same rule the CRM enforces (a PO's
 * status never moves money, THE P.O. IS THE MONEY).
 */
export async function setPurchaseOrderStatus(
  id: string,
  to: 'purchased' | 'verified' | 'cancelled',
  reason?: string,
): Promise<{ id: string; number: string; status: string }> {
  return crmRequest(`/purchase-orders/${id}/status`, { method: 'POST', body: JSON.stringify({ to, reason }) })
}

// ─── Receipts on a P.O. — edit / remove from the field (2026-09-21) ─────────
// "Nothing this app creates is permanent without a way out from where it's
// shown" — the same office logic (attach/detach, then update or delete),
// scoped to a receipt on the tech's own P.O. or visit. A receipt is proof,
// never money: none of this moves a job-cost figure.

export interface FieldReceipt {
  id: string
  vendor: string | null
  amount: number
  category: string
  hasImage: boolean
  createdAt: string
}

export async function fetchPoReceipts(poId: string): Promise<FieldReceipt[]> {
  return crmRequest(`/purchase-orders/${poId}/receipts`, { method: 'GET' })
}

export async function editPoReceipt(
  receiptId: string,
  patch: { vendor?: string | null; amount?: number; category?: string; purchaseOrderId?: string | null },
): Promise<{ id: string; jobId: string | null; category: string; vendor: string | null; amount: number; status: string; purchaseOrderId: string | null }> {
  return crmRequest(`/receipts/${receiptId}`, { method: 'PATCH', body: JSON.stringify(patch) })
}

export async function removePoReceipt(receiptId: string): Promise<void> {
  await crmRequest(`/receipts/${receiptId}`, { method: 'DELETE' })
}

// ─── Barcode / SKU materials lookup (2026-09-12, barcode/materials plan Unit 3) ──────────
//
// Kyle: "We can't have this turn into a complicated process ... I am in the middle of
// projects while adding these items in for the job that needs done same day." A known code
// must resolve with zero typing, offline included — the mapping is cached in IndexedDB
// (db.materials) and refreshed here, same degrade-to-cache contract as syncAssignments and
// fetchPropertyFindings. An unknown code must never block the purchase: resolveMaterialCode
// always returns something usable, either the cached/remote match or a placeholder built
// from the raw code, never a thrown error.

export interface CachedMaterial {
  id: string
  upc: string | null
  sku: string | null
  supplier: string | null
  description: string | null
  packQty: number | null
  packUnit: string | null
  lastCost: number | null
  itemId: string | null
}

export interface MaterialsSyncResult {
  materials: CachedMaterial[]
  stale: boolean
  cachedAt: string | null
  error?: string
}

/**
 * Refresh the barcode/SKU→material cache. Called alongside syncAssignments (AssignmentScreen)
 * so the table is warm before the tech ever opens a purchase screen. On failure this returns
 * the last cached copy rather than an error — standing in the aisle with no bars, the last
 * known table beats an empty one.
 */
export async function syncMaterials(): Promise<MaterialsSyncResult> {
  const now = new Date().toISOString()
  try {
    const { materials } = await crmRequest<{ materials: CachedMaterial[] }>('/materials')
    const records: MaterialCacheRecord[] = materials.map((m) => ({ ...m, cachedAt: now }))
    await db.transaction('rw', db.materials, async () => {
      // Prune first: a material deleted or re-keyed at the office must disappear here too,
      // not linger because bulkPut only ever adds — same reasoning as assignments/findings.
      await db.materials.clear()
      if (records.length > 0) await db.materials.bulkPut(records)
    })
    return { materials, stale: false, cachedAt: now }
  } catch (error) {
    const cached = await db.materials.toArray()
    return {
      materials: cached,
      stale: true,
      cachedAt: cached[0]?.cachedAt ?? null,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

/** How the code was captured — carried through to Material.symbology when a new row is created. */
export type MaterialCodeSource = 'upc' | 'sku' | 'manual'

export interface ResolvedMaterial {
  /** True when this code was already known (cache or server); false for a brand-new code. */
  found: boolean
  /** Where the answer came from. 'unresolved' means neither the cache nor the network had it
   *  (offline and never seen before) — the caller still gets a usable line, built from the
   *  raw code, and nothing is blocked or lost. */
  source: 'cache' | 'remote' | 'unresolved'
  material: CachedMaterial | null
}

/**
 * Resolve a scanned barcode or a typed SKU against the same cached lookup — a typed SKU
 * must resolve exactly the way a scanning does (Kyle, 2026-09-12), so this is the ONE
 * function both call.
 *
 * Cache first (instant, offline-safe). On a cache miss, tries the server, which both
 * resolves a known code and CREATES an unassigned material for a brand-new one — so by the
 * time this returns, a genuinely new code already has a Material row to grow into at the
 * desk. If that call also fails (no signal and never seen on this device), this still
 * returns cleanly with `source: 'unresolved'` rather than throwing: the caller uses the raw
 * code as the line's name/part number and the purchase proceeds regardless.
 */
export async function resolveMaterialCode(
  code: string,
  opts?: { source?: MaterialCodeSource; price?: number },
): Promise<ResolvedMaterial> {
  const trimmed = code.trim()
  if (!trimmed) return { found: false, source: 'unresolved', material: null }

  const cached = (await db.materials.where('upc').equals(trimmed).first())
    ?? (await db.materials.where('sku').equals(trimmed).first())
  if (cached) return { found: true, source: 'cache', material: cached }

  try {
    const result = await crmRequest<{ found: boolean; material: CachedMaterial }>('/materials/scan', {
      method: 'POST',
      body: JSON.stringify({ code: trimmed, source: opts?.source ?? 'manual', price: opts?.price ?? null }),
    })
    // Cache it locally so a repeat scan (or another tech's scan, once assignments resync)
    // resolves instantly next time, cache-first, with no network dependency.
    await db.materials.put({ ...result.material, cachedAt: new Date().toISOString() })
    return { found: result.found, source: 'remote', material: result.material }
  } catch {
    return { found: false, source: 'unresolved', material: null }
  }
}

/** A PO line, built from a resolved (or unresolved) code — never blocks on either outcome. */
export interface ScannedPoLine {
  name: string
  qty: number
  unit?: string
  partNumber?: string
  itemId?: string
  unitCost?: number
}

/**
 * Turn a scan/typed-code result into a PO line. A known material pre-fills name, pack unit,
 * part number, its price-book item link, and its last-seen pack price — zero typing. An
 * unresolved code still produces a usable line (the raw code as name and part number) so the
 * scan is never discarded; Kyle finishes it at a desk once the material is created.
 */
export function lineFromScannedCode(code: string, resolved: ResolvedMaterial, qty = 1): ScannedPoLine {
  const m = resolved.material
  if (!m) return { name: `Unrecognized item (${code})`, qty, partNumber: code }
  return {
    name: m.description ?? code,
    qty,
    ...(m.packUnit ? { unit: m.packUnit } : {}),
    partNumber: m.sku ?? m.upc ?? code,
    ...(m.itemId ? { itemId: m.itemId } : {}),
    ...(m.lastCost != null ? { unitCost: m.lastCost } : {}),
  }
}

// ─── My truck: stock, tools, restock, landing (Kyle, 2026-09-09, Build 3) ────
// "tracks what is on the truck and what is at the warehouse ... When they are
// used and stored the stock will be updated as to where the tool is currently
// at." Online only and NOT queued: a landing or a tool move that replayed
// later could double-count, so the failure text says "needs signal" instead.

export interface FieldStockLevel {
  id: string
  itemId: string
  name: string
  unit: string | null
  qtyOnHand: number
  avgUnitCost: number
  value: number
  parLevel: number | null
  low: boolean
}

export interface FieldTool {
  id: string
  name: string
  serial: string | null
  cost: number | null
  condition: string
  locationKey: string
  purchaseOrderNumber: string | null
  notes: string | null
}

export interface FieldStockRequest {
  id: string
  itemId: string | null
  name: string
  qty: number
  unit: string | null
  note: string | null
  createdAt: string
}

export interface FieldMyTruck {
  truck: { id: string; name: string }
  locationKey: string
  levels: FieldStockLevel[]
  tools: FieldTool[]
  openRequests: FieldStockRequest[]
  /** Where a tool can go from here: the warehouse, or any other active truck. */
  locations: { key: string; label: string }[]
  /** Purchased / verified POs on this truck that have not landed. */
  unlandedPos: FieldPurchaseOrder[]
  /** This truck's most recently landed POs — what a "Returned to store" pick should offer. */
  recentLandedPos: FieldPurchaseOrder[]
}

export async function fetchMyTruck(): Promise<FieldMyTruck> {
  return crmRequest('/my-truck', { method: 'GET' })
}

export interface FieldSupplierReturn {
  id: string
  qty: number
  unitCost: number | null
  name: string
}

/**
 * Truck → the store (2026-09-22): takes stock OFF this tech's own truck at its
 * moving average — never job-charged, never the P.O.'s unitCost. The body
 * carries no location: the truck is resolved server-side from the logged-in
 * tech, so a return can never be aimed at another truck or the warehouse.
 * Reason required. A return that would take a level below zero is refused
 * with the server's own message (names the item and what's on hand) — do not
 * invent client-side wording for that case. Online only, same as the rest of
 * My Truck (health-record.ts) — does not ride the offline sync queue.
 */
export async function supplierReturnFromField(input: {
  itemId: string
  qty: number
  purchaseOrderId?: string | null
  reason: string
}): Promise<FieldSupplierReturn> {
  return crmRequest('/my-truck/supplier-return', { method: 'POST', body: JSON.stringify(input) })
}

export interface FieldStockItem {
  itemId: string
  description: string | null
  unit: string | null
  lastCost: number | null
}

export async function searchStockItems(q: string): Promise<FieldStockItem[]> {
  return crmRequest(`/inventory/items?q=${encodeURIComponent(q)}`, { method: 'GET' })
}

export async function requestRestock(input: {
  itemId?: string | null
  name: string
  qty: number
  unit?: string | null
  note?: string | null
}): Promise<FieldStockRequest & { status: string }> {
  return crmRequest('/stock-requests', { method: 'POST', body: JSON.stringify(input) })
}

export async function moveToolFromField(toolId: string, toLocationKey: string, reason?: string): Promise<{ tool: FieldTool }> {
  return crmRequest(`/tools/${toolId}/move`, { method: 'POST', body: JSON.stringify({ toLocationKey, reason: reason ?? null }) })
}

// Kyle, 2026-09-23: landing is inventory, not money. A line's cost comes from its OWN matched
// receipt line (plus its own tax share), else the typed cost, else the book price, else it is
// unpriced. Never a share of the receipt total, never an even split.
export type FieldLandingCostSource = 'receipt-line' | 'po-line' | 'book' | 'none'

export interface FieldLandingReceiptLine {
  receiptId: string
  index: number
  name: string
  qty: number
  unit: string | null
  unitCost: number | null
  lineTotal: number | null
  matchedLineId: string | null
}

export interface FieldLandingReceipt {
  receiptId: string
  vendor: string | null
  amount: number
  parseError: string | null
  lines: FieldLandingReceiptLine[]
  unmatched: FieldLandingReceiptLine[]
}

export interface FieldLandingLine {
  lineId: string
  itemId: string | null
  name: string
  unit: string | null
  qtyExpected: number
  qtyLandedDefault: number
  unitCostDefault: number
  costSource: FieldLandingCostSource
  weightBasis: string
  /** This line's share of the tax the receipt carries past its printed lines. */
  taxShare: number
  matchedReceiptLine: { receiptId: string; name: string; qty: number; unit: string | null; unitCost: number | null } | null
}

/** A line the form offers to add when the PO has none (Kyle, 2026-09-11). */
export interface FieldLandingSuggestedLine {
  receiptId: string
  name: string
  qty: number
  unit: string | null
  unitCost: number | null
}

export interface FieldLanding {
  purchaseOrder: { id: string; number: string; purpose: FieldPoPurpose; landedAt: string | null }
  destinationLabel: string
  receiptTotal: number
  matchedTotal: number
  taxTotal: number
  linesTotal: number
  /** Display only (Kyle, 2026-09-23) — a receipt legitimately carries items never on this P.O., so this is often false and never gates landing. */
  balanced: boolean
  suggestedLines: FieldLandingSuggestedLine[]
  receiptCount: number
  receiptLines: FieldLandingReceipt[]
  blocker: string | null
  lines: FieldLandingLine[]
}

/**
 * A receipt line that is not on the PO becomes a PO line (Kyle, 2026-09-10) — so it lands at the
 * receipt's price. Also the door for adding an item at the counter to a P.O. already open
 * (2026-09-23) — a tech wanting more material on a trip they already started a PO for otherwise
 * has only "Start a purchase", which mints a duplicate P.O.
 *
 * `reason` defaults server-side to "added from the receipt at landing" (health-record.ts), which
 * is a lie for any OTHER caller — every caller besides LandPoForm's landing-time calls must pass
 * its own true reason.
 */
export async function addPurchaseOrderLineFromField(
  poId: string,
  line: { name: string; qty: number; unit?: string | null; unitCost?: number | null; reason?: string },
): Promise<{ id: string }> {
  return crmRequest(`/purchase-orders/${poId}/lines`, { method: 'POST', body: JSON.stringify(line) })
}

export async function fetchLandingDefaults(poId: string): Promise<FieldLanding> {
  return crmRequest(`/purchase-orders/${poId}/landing`, { method: 'GET' })
}

export async function landPurchaseOrderFromField(
  poId: string,
  lines: { lineId: string; qtyLanded: number; unitCost: number }[],
): Promise<{ id: string; number: string; status: string; landedAt: string; destination: string }> {
  return crmRequest(`/purchase-orders/${poId}/land`, { method: 'POST', body: JSON.stringify({ lines }) })
}

/** Landing and tool moves are online-only and never queued — refuse up front when the phone knows it has no signal. */
export function requireSignal(): void {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('no signal. This is online-only and is not queued — try again with bars.')
  }
}

/*
  ── TWO CLOCKS, KEPT SEPARATE (Kyle, 2026-09-11) ───────────────────────────────
  The SHIFT clock is payroll and lives on the MAIN screen — it works whether or
  not a job is assigned. The JOB clock is Arrive → Pause / Complete on the job
  site. Job time sits inside the shift: arriving while clocked out starts the
  shift too, and clocking out pauses a running job first. Both need signal on
  purpose — a punch is a timestamp, and a queued one would be a lie.
*/

export interface FlaggedClock {
  kind: 'shift' | 'job'
  id: string
  visitId: string | null
  startedAt: string
  hoursOpen: number
  /** Whose job it was (Kyle, 2026-09-11: "it says job started but doesn't say which job"). */
  jobLabel: string | null
}

export interface ShiftStatus {
  shiftId: string | null
  /** Open shift start, or null when clocked out. */
  clockedInAt: string | null
  openJob: { visitId: string; startedAt: string } | null
  todayShiftMinutes: number
  todayJobMinutes: number
  /** Rule 5: open past 12 hours — stopped accruing, waiting on a real end time. */
  flagged: FlaggedClock[]
}

export async function fetchShiftStatus(): Promise<ShiftStatus> {
  return crmRequest('/shift')
}
export async function startShift(): Promise<{ shiftId: string; clockedInAt: string }> {
  return crmRequest('/shift/start', { method: 'POST', body: '{}' })
}
export async function endShift(): Promise<{
  minutes: number; endedAt: string | null; pausedJob: { visitId: string; minutes: number } | null; rateSet: boolean
}> {
  return crmRequest('/shift/end', { method: 'POST', body: '{}' })
}
export async function confirmClock(kind: 'shift' | 'job', id: string, endedAt: string, reason?: string): Promise<{ confirmed: boolean }> {
  return crmRequest('/shift/confirm', { method: 'POST', body: JSON.stringify({ kind, id, endedAt, reason }) })
}

/** Arrive on site. startedShift true means the shift clock was started too. */
export async function arriveAtJob(visitId: string): Promise<{
  clockedInAt: string; startedShift: boolean; pausedOther: { visitId: string; minutes: number } | null
}> {
  return crmRequest(`/visits/${visitId}/arrive`, { method: 'POST', body: '{}' })
}
export async function pauseJobClock(visitId: string): Promise<{ minutes: number; laborMinutes: number; laborHours: number }> {
  return crmRequest(`/visits/${visitId}/pause`, { method: 'POST', body: '{}' })
}
export async function completeJobClock(visitId: string): Promise<{ minutes: number; laborMinutes: number; laborHours: number }> {
  return crmRequest(`/visits/${visitId}/complete-time`, { method: 'POST', body: '{}' })
}

/** LEGACY aliases, kept so an un-updated phone keeps working (they call arrive/pause). */
export async function clockIn(visitId: string): Promise<{ clockedInAt: string }> {
  return crmRequest(`/visits/${visitId}/clock-in`, { method: 'POST', body: '{}' })
}
export async function clockOut(visitId: string): Promise<{ minutes: number; laborMinutes: number; laborHours: number }> {
  return crmRequest(`/visits/${visitId}/clock-out`, { method: 'POST', body: '{}' })
}

/**
 * A job-site photo, uploaded now (needs signal — the caller shows the failure). Resolves to the
 * photo's id (client-generated; the server upserts on it) so a caller can link the photo to
 * something - the Job completion report puts it on an invoice line. Existing callers ignore it.
 */
export async function uploadJobPhoto(visitId: string, blob: Blob, caption?: string, existingPhotoId?: string): Promise<string> {
  const settings = getCrmSettings()
  if (!settings) throw new Error('CRM not configured')
  // A caller that may try the SAME picture again (a message that did not go, tapped to retry) passes the id it chose
  // the first time: the server upserts on it, so the retry updates the one photo instead of filing a second.
  const photoId = existingPhotoId ?? crypto.randomUUID()
  const response = await crmFetch(
    `${settings.baseUrl}/api/health-record/visits/${visitId}/photos/${photoId}`,
    {
      method: 'PUT',
      headers: {
        'Content-Type': blob.type || 'image/jpeg',
        Authorization: `Bearer ${settings.token}`,
        ...(caption ? { 'x-photo-caption': encodeURIComponent(caption) } : {}),
      },
      body: blob,
    },
  )
  if (!response.ok) throw new Error(`Photo upload failed (${response.status})`)
  return photoId
}

// ─── The Job completion report (Kyle, 2026-10-29) — the technician's door ────────────────────────
//    The SAME records the office edits in the CRM (services/jobCompletion.ts, one implementation).
//    Live calls: a write-up is text the office reads, so with no signal the screen says so and the
//    tech saves again later - there is no queue (nothing new beyond the job-photo path).

/** A photo on this visit, as the list shows it - no image bytes. */
export interface VisitPhotoSummary {
  id: string
  caption: string | null
  /** Gallery tag (before | after | assessment | reference), when the office set one. */
  tag: string | null
  /** ISO time it was filed. */
  uploadedAt: string
}

/** Every photo on THIS visit (the only ones a completion-report line can take), newest first. */
export async function fetchVisitPhotos(visitId: string): Promise<VisitPhotoSummary[]> {
  const r = await crmRequest<{ photos: VisitPhotoSummary[] }>(`/visits/${visitId}/photos`, { method: 'GET' })
  return r.photos
}

/** A small thumbnail of one of this visit's photos. The token needs a header, which an <img> tag cannot send - so this is a fetch, shown through a blob URL. */
export async function fetchVisitPhotoThumb(visitId: string, photoId: string): Promise<Blob> {
  const settings = getCrmSettings()
  if (!settings) throw new Error('CRM not configured')
  const response = await crmFetch(`${settings.baseUrl}/api/health-record/visits/${visitId}/photos/${photoId}/image?size=thumb`, {
    headers: { Authorization: `Bearer ${settings.token}` },
  })
  if (!response.ok) throw new Error(`Photo preview failed (${response.status})`)
  return response.blob()
}

/** Every invoice line (selected options only) with its write-up, or the reason there are none. */
export async function fetchCompletionLines(visitId: string): Promise<CompletionLinesResponse> {
  return crmRequest(`/visits/${visitId}/completion-lines`, { method: 'GET' })
}

/** Save one line's write-up. The server refuses an empty one (use Clear), an over-limit one, or a photo not on this job - with why. */
export async function saveCompletionLine(visitId: string, lineId: string, body: CompletionEntryBody): Promise<CompletionLineView> {
  return crmRequest(`/visits/${visitId}/completion-lines/${lineId}`, { method: 'PUT', body: JSON.stringify(body) })
}

/** Take one line's write-up off the report. */
export async function clearCompletionLine(visitId: string, lineId: string): Promise<{ cleared: boolean }> {
  return crmRequest(`/visits/${visitId}/completion-lines/${lineId}`, { method: 'DELETE' })
}

/**
 * A receipt from the field. Values typed by the tech ride the query string;
 * a photo without values goes through the office's Vision parse and lands in
 * pending review either way.
 *
 * `receiptId` comes from the CALLER (queueReceiptUpload mints it at capture
 * time, not here) — the server upserts on it (health-record.ts), so this is
 * the entire idempotency story: a retry after a dropped connection lands on
 * the same row instead of creating a second receipt.
 */
export async function uploadReceiptFromField(input: {
  receiptId: string
  /** Optional since 2026-09-09: a receipt for a job-less PO has no visit. */
  visitId?: string
  /** The PO this receipt verifies (Kyle, 2026-09-09) — attaches it and moves an open PO to purchased. */
  purchaseOrderId?: string
  blob: Blob
  amount?: number
  vendor?: string
  // permit / inspection are job FEES (Kyle, 2026-09-11) — the third term in
  // job profit, which is what commission is calculated on.
  category?: 'materials' | 'gas' | 'maintenance' | 'overhead' | 'permit' | 'inspection'
}): Promise<{ id: string; amount: number; status: string; purchaseOrderNumber?: string | null }> {
  const settings = getCrmSettings()
  if (!settings) throw new Error('CRM not configured')
  const query = new URLSearchParams()
  if (input.visitId) query.set('jobId', input.visitId)
  if (input.purchaseOrderId) query.set('purchaseOrderId', input.purchaseOrderId)
  if (input.amount) query.set('amount', String(input.amount))
  if (input.vendor) query.set('vendor', input.vendor)
  if (input.category) query.set('category', input.category)
  const response = await crmFetch(
    `${settings.baseUrl}/api/health-record/receipts/${input.receiptId}?${query.toString()}`,
    {
      method: 'PUT',
      headers: {
        'Content-Type': input.blob.type || 'image/jpeg',
        Authorization: `Bearer ${settings.token}`,
      },
      body: input.blob,
    },
  )
  const body = (await response.json().catch(() => null)) as
    | { success?: boolean; data?: { id: string; amount: number; status: string; purchaseOrderNumber?: string | null }; error?: { message?: string } }
    | null
  if (!response.ok || body?.success === false) {
    throw new Error(body?.error?.message ?? `Receipt upload failed (${response.status})`)
  }
  return body!.data!
}

// ─── Durable receipt queue (2026-09-12) ──────────────────────────────────────
// Incident, 2026-09-11: six purchases were photographed, but uploadReceiptFromField
// was a bare fetch that threw on failure, and every call site caught the error,
// showed text, and discarded the File. Four of six receipt photos were lost
// permanently — no row, no log, no queue entry, no trace anywhere.
//
// Fix: the photo is written to IndexedDB (db.photos) and a queue row
// (receiptSyncQueue) BEFORE any network call. A queue row is deleted only
// after a 2xx from the server, so a crash mid-upload — tab close, app kill,
// phone reboot — leaves the row for the next flush to retry.
//
// Compression (Kyle, 2026-09-12): supply-house receipts print SKUs and unit
// prices in 6-7pt on thermal paper, so blind downscaling is a bad trade. The
// full-resolution ORIGINAL is queued and kept until the server accepts; a
// compressed COPY (~2400px long edge, JPEG ~85) is what actually goes over
// the wire. If compression throws — unsupported HEIC, OOM on a low-end phone
// — the original is uploaded instead: losing bandwidth is acceptable, losing
// the receipt is the bug being fixed.

const RECEIPT_COMPRESS_LONG_EDGE = 2400
const RECEIPT_COMPRESS_QUALITY = 0.85

/**
 * Derive a compressed upload copy of a receipt photo. Never throws — any
 * failure (unsupported format, no canvas/createImageBitmap in this runtime,
 * OOM) falls back to returning the original blob unchanged, because losing
 * bandwidth is acceptable and losing the receipt is not.
 */
export async function compressReceiptImage(blob: Blob): Promise<{ blob: Blob; mimeType: string }> {
  try {
    if (typeof createImageBitmap !== 'function') {
      throw new Error('createImageBitmap unavailable in this runtime')
    }
    const bitmap = await createImageBitmap(blob)
    try {
      const longEdge = Math.max(bitmap.width, bitmap.height)
      const scale = Math.min(1, RECEIPT_COMPRESS_LONG_EDGE / longEdge)
      const width = Math.max(1, Math.round(bitmap.width * scale))
      const height = Math.max(1, Math.round(bitmap.height * scale))

      const useOffscreen = typeof OffscreenCanvas !== 'undefined'
      const canvas: OffscreenCanvas | HTMLCanvasElement = useOffscreen
        ? new OffscreenCanvas(width, height)
        : document.createElement('canvas')
      if (!useOffscreen) {
        ;(canvas as HTMLCanvasElement).width = width
        ;(canvas as HTMLCanvasElement).height = height
      }
      const ctx = canvas.getContext('2d') as (CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null)
      if (!ctx) throw new Error('2d canvas context unavailable')
      ctx.drawImage(bitmap, 0, 0, width, height)

      const compressed: Blob | null = useOffscreen
        ? await (canvas as OffscreenCanvas).convertToBlob({ type: 'image/jpeg', quality: RECEIPT_COMPRESS_QUALITY })
        : await new Promise<Blob | null>((resolve) =>
            (canvas as HTMLCanvasElement).toBlob(resolve, 'image/jpeg', RECEIPT_COMPRESS_QUALITY),
          )
      if (!compressed) throw new Error('canvas produced no blob')
      return { blob: compressed, mimeType: 'image/jpeg' }
    } finally {
      bitmap.close?.()
    }
  } catch {
    // Fall back to the original — see file header. Not logged as an error:
    // an unsupported format on a low-end phone is an expected path, not a bug.
    return { blob, mimeType: blob.type || 'image/jpeg' }
  }
}

export interface QueueReceiptInput {
  visitId?: string
  purchaseOrderId?: string
  blob: Blob
  amount?: number
  vendor?: string
  category?: 'materials' | 'gas' | 'maintenance' | 'overhead' | 'permit' | 'inspection'
}

/**
 * Queue a receipt photo for upload. Writes BOTH blobs (the untouched original
 * and a compressed copy) to db.photos and a receiptSyncQueue row BEFORE
 * attempting any network call — a failed upload from here on leaves a durable
 * trace instead of silently discarding the File.
 *
 * Returns the receiptId immediately so the caller can report "queued" without
 * waiting on the network.
 */
export async function queueReceiptUpload(input: QueueReceiptInput): Promise<{ receiptId: string }> {
  const receiptId = crypto.randomUUID().replaceAll('-', '')
  const originalPhotoId = crypto.randomUUID()
  const { blob: compressedBlob, mimeType: compressedMime } = await compressReceiptImage(input.blob)
  const photoId = compressedBlob === input.blob ? originalPhotoId : crypto.randomUUID()

  await db.photos.put({ id: originalPhotoId, blob: input.blob, mimeType: input.blob.type || 'image/jpeg' })
  if (photoId !== originalPhotoId) {
    await db.photos.put({ id: photoId, blob: compressedBlob, mimeType: compressedMime })
  }

  const record: ReceiptSyncRecord = {
    receiptId,
    photoId,
    originalPhotoId,
    ...(input.visitId ? { visitId: input.visitId } : {}),
    ...(input.purchaseOrderId ? { purchaseOrderId: input.purchaseOrderId } : {}),
    ...(input.amount != null ? { amount: input.amount } : {}),
    ...(input.vendor ? { vendor: input.vendor } : {}),
    ...(input.category ? { category: input.category } : {}),
    attempts: 0,
    queuedAt: new Date().toISOString(),
  }
  await db.receiptSyncQueue.put(record)
  void flushReceiptQueue()
  return { receiptId }
}

// A flush is triggered from several places that can overlap in time —
// queueReceiptUpload's own `void flushReceiptQueue()`, main.tsx on startup,
// the `online` listener, and queueReceiptAndReport's explicit call — and two
// overlapping passes would both read the same pending row before either
// deletes it, producing a second PUT (and a second inline OpenAI Vision call
// server-side) for the same receipt. Harmless to data (the server upserts on
// receiptId) but not free, so only one pass runs at a time: a flush already
// in flight is returned to every caller instead of starting a second one.
let receiptFlushInFlight: Promise<{ pushed: number; remaining: number }> | null = null

/**
 * Push every queued receipt, oldest first. On success the queue row and BOTH
 * blobs are deleted. On failure attempts/lastError are recorded and the row
 * stays queued for the next flush (startup, or the browser `online` event).
 */
export function flushReceiptQueue(): Promise<{ pushed: number; remaining: number }> {
  if (receiptFlushInFlight) return receiptFlushInFlight
  receiptFlushInFlight = runReceiptFlush().finally(() => {
    receiptFlushInFlight = null
  })
  return receiptFlushInFlight
}

async function runReceiptFlush(): Promise<{ pushed: number; remaining: number }> {
  if (!getCrmSettings()) {
    return { pushed: 0, remaining: await db.receiptSyncQueue.count() }
  }
  const pending = await db.receiptSyncQueue.orderBy('queuedAt').toArray()
  let pushed = 0
  for (const record of pending) {
    try {
      const photo = await db.photos.get(record.photoId)
      const original = photo ? null : await db.photos.get(record.originalPhotoId)
      const blobToSend = photo?.blob ?? original?.blob
      if (!blobToSend) {
        // Neither blob survives on this device — reachable in practice under
        // browser storage pressure (IndexedDB eviction). This is exactly the
        // failure this unit exists to eliminate, so the row is NOT silently
        // deleted: it stays queued, visible via pendingReceiptCount(), with
        // an explicit lastError explaining why it can never succeed from
        // here. Each retry costs only two local IndexedDB reads — cheap — so
        // leaving it queued rather than deleting it is the safe default; a
        // human has to notice and decide, not the retry loop.
        throw new Error('Photo bytes no longer on this device (evicted from local storage) — cannot upload; needs manual attention.')
      }
      await uploadReceiptFromField({
        receiptId: record.receiptId,
        visitId: record.visitId,
        purchaseOrderId: record.purchaseOrderId,
        blob: blobToSend,
        amount: record.amount,
        vendor: record.vendor,
        category: record.category,
      })
      await db.receiptSyncQueue.delete(record.receiptId)
      await db.photos.delete(record.photoId)
      if (record.originalPhotoId !== record.photoId) await db.photos.delete(record.originalPhotoId)
      pushed += 1
    } catch (error) {
      await db.receiptSyncQueue.update(record.receiptId, {
        attempts: record.attempts + 1,
        lastError: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return { pushed, remaining: await db.receiptSyncQueue.count() }
}

/** So the technician can SEE what hasn't gone up yet — the point of this queue. */
export function pendingReceiptCount(): Promise<number> {
  return db.receiptSyncQueue.count()
}

/** Whether one specific receipt is still waiting to go up (vs. already filed). */
export async function isReceiptQueued(receiptId: string): Promise<boolean> {
  return (await db.receiptSyncQueue.get(receiptId)) != null
}

/**
 * Queue a receipt and report which of the two true states it landed in:
 * 'filed' if a flush attempt (there is one, right here, even on good signal)
 * got it out the door before this returned; 'queued' otherwise — never a bare
 * failure that would make the caller discard the File. Call sites use this
 * instead of queueReceiptUpload directly so all three report the same way.
 */
export async function queueReceiptAndReport(
  input: QueueReceiptInput,
): Promise<{ receiptId: string; status: 'filed' | 'queued' }> {
  const { receiptId } = await queueReceiptUpload(input)
  // The write to IndexedDB above already made this durable regardless of what
  // happens next. This second flush call is redundant with the one
  // queueReceiptUpload fires in the background (idempotent, so harmless) —
  // it exists only so this function can await a real attempt and report
  // accurately instead of guessing with a timer.
  await flushReceiptQueue()
  const stillQueued = await isReceiptQueued(receiptId)
  return { receiptId, status: stillQueued ? 'queued' : 'filed' }
}

/**
 * The local Property for an assignment — reused if this job was opened before,
 * so a resumed inspection keeps its draft and photos. Shared by the Today list
 * and the job-site screen so they can never build it two different ways.
 */
export async function propertyForAssignment(
  assignment: CrmAssignment,
): Promise<Property> {
  const existing = (await db.properties.toArray()).find((p) => p.crm?.visitId === assignment.visitId)
  if (existing) return existing
  const property: Property = {
    id: crypto.randomUUID(),
    address: assignment.address.formatted,
    jurisdictionId: assignment.jurisdictionId,
    jurisdictionSource: assignment.jurisdictionSource,
    createdAt: new Date().toISOString(),
    crm: {
      visitId: assignment.visitId,
      propertyId: assignment.propertyId,
      customerId: assignment.customerId,
      customerName: assignment.customerName,
    },
  }
  const { saveProperty } = await import('../db/database')
  await saveProperty(property)
  return property
}

// ─── Payment collection (2026-08-25) ─────────────────────────────────────────

export interface VisitPaymentInfo {
  /**
   * The ROOT issued estimate this job's money hangs off (2026-10-01). Optional so an older
   * server build still parses; the financing send is keyed by it.
   */
  estimateId?: string
  number: string
  /**
   * The documents this ONE invoice is made of — the root, then its signed change orders
   * (2026-09-29). Optional so an older server build (or a cached response) still parses.
   */
  documents?: { number: string; title: string; kind: 'invoice' | 'change_order'; billedTotal: number }[]
  billedTotal: number
  depositDue: number
  depositPaid: number
  totalPaid: number
  balance: number
  depositSatisfied: boolean
  paidInFull: boolean
  payUrl: string
  depositPayUrl: string
  qrUrl: string
  depositQrUrl: string
  /**
   * FINANCING IN PROGRESS (Kyle, 2026-10-08; Phase 6 Unit 6A). The balance — fee included — is
   * being paid through Synchrony: the fee is shown as its own line, read-only, and the QR / pay
   * link are closed on the server while this is set. Dollars only, never a rate. The field never
   * records a Synchrony payment; that is the office's. Optional so an older server build parses.
   */
  financing?: { planNumber: string; planDescription: string; fee: number; depositDiscount?: number; reason: string } | null
  /**
   * Why the balance cannot be financed yet (Kyle, 2026-10-08, decision 8; Phase 6 Unit 6C) — the
   * 1/3 deposit has not been collected. The server's own sentence, the same one the CRM's greyed
   * "Pay balance with Synchrony" shows. Null/absent = nothing to say. Optional for older servers.
   */
  financingBlocked?: string | null
  /**
   * Where the financing stands (Kyle, 2026-11-28, Tier 4): what the customer chose on their own
   * estimate page, then the verification - "Financing chosen - with deposit - Plan 965 - not
   * verified". Null/absent = nothing chosen. Optional so an older server build parses.
   */
  financingStatus?: FinancingStatus | null
  /**
   * The plans this invoice can be financed on - number and description only, never a rate - so the
   * "Verify financing" form can offer them. Empty/absent once the fee is on or the invoice is paid.
   */
  financingPlans?: FieldFinancingPlan[]
  /** Why "with deposit" cannot be verified yet (the deposit is not in) - the CRM card's own sentence. Null/absent = it can. */
  financingWithDepositBlocked?: string | null
}

/** One plan the "Verify financing" form offers: finished dollars per option, never a rate. */
export interface FieldFinancingPlan {
  planNumber: string
  description: string
  withDeposit?: { fee: number; discount: number; financed: number }
  noDeposit?: { fee: number; financed: number }
}

/**
 * Where the money stands on an assigned visit — null when nothing signed yet.
 * The tech shows the QR or shares the link; the customer pays on their own
 * phone. Amounts are computed server-side off the signed estimate; nothing on
 * this device can change them.
 */
export async function fetchVisitPaymentInfo(visitId: string): Promise<VisitPaymentInfo | null> {
  return crmRequest(`/visits/${visitId}/payment-info`)
}

/**
 * "Verify financing" from the job site (Kyle, 2026-11-28): the customer is standing at the panel with
 * their Synchrony approval on their phone. The SAME verification the CRM card saves
 * (services/financingFee.ts verifyFinancing): the option, the plan and Synchrony's approval number.
 * Not queued offline - the server decides (deposit in? balance?), and the tech must read its answer.
 */
export async function verifyVisitFinancing(
  visitId: string,
  input: { option: FinancingChoiceOption; planNumber: string; approvalNumber: string },
): Promise<{ planNumber: string; approvalNumber: string | null }> {
  return crmRequest(`/visits/${visitId}/financing/verify`, { method: 'POST', body: JSON.stringify(input) })
}

/** "Clear the customer's choice" from the same screen - the office card's exit for a choice not yet verified. */
export async function clearVisitFinancingChoice(visitId: string): Promise<{ ok: true }> {
  return crmRequest(`/visits/${visitId}/financing/clear-choice`, { method: 'POST', body: '{}' })
}

/** The exit for the verification above, from the same screen: removed with a reason, the record kept. */
export async function removeVisitFinancing(visitId: string, reason: string): Promise<{ ok: true }> {
  return crmRequest(`/visits/${visitId}/financing/remove`, { method: 'POST', body: JSON.stringify({ reason }) })
}

// ─── Report delivery ────────────────────────────────────────────────────────

/**
 * Email the finished report to the customer, from the field (2026-08-24).
 *
 * Deliberately NOT queued offline: the server renders and sends the customer's
 * PDF and logs the delivery — none of
 * which should happen silently hours later from a retry queue. No signal means
 * the tech sees the failure and the office sends it from the CRM instead.
 */
export async function emailReportToCustomer(
  inspectionId: string,
  opts?: { includeGenerator?: boolean },
): Promise<{ sentTo: string; documentId: string }> {
  return crmRequest(`/inspections/${inspectionId}/email`, {
    method: 'POST',
    body: JSON.stringify({ includeGenerator: opts?.includeGenerator ?? false }),
  })
}

/**
 * Bill in writing from the driveway (Kyle, 2026-09-01): the deposit request or
 * the final bill lands in the customer's inbox with their pay link. The tech
 * never opens the customer's payment portal.
 */
export async function emailPaymentRequest(
  visitId: string,
  kind: 'deposit' | 'balance',
): Promise<{ ok: true; to: string; amount: number }> {
  return crmRequest(`/visits/${visitId}/email-payment-request`, {
    method: 'POST',
    body: JSON.stringify({ kind }),
  })
}

/**
 * Email the issued estimate to the customer (2026-10-01) — replaces the old "share the link"
 * button, which was the OS share sheet and on a phone that means texting it. Red Cedar has no SMS
 * (Kyle, 2026-08-16: "There will be NO automated texting ONLY emails"), so the field now sends the
 * estimate the same way it already sends the assessment and diagnostic reports: the server resolves
 * the customer's address and composes the email (`sendEstimateEmail`, the same function the CRM's
 * send button calls) — nothing here carries the estimate's signing token.
 *
 * "Email sends what is on screen" (Kyle, 2026-11-27): if the quote has been edited since it was issued,
 * the server SAVES it first (what "Save changes to the estimate" does) and emails the result, so the
 * answer can name a NEW revision (`estimateId`, `savedFirst`) - the caller re-reads the quote.
 */
export async function emailEstimateToCustomer(
  estimateId: string,
  opts: Partial<EstimateEmailChoices> = {},
): Promise<EstimateEmailAnswer> {
  // The same choices the office's Email estimate panel offers (Phase 4, 2026-10-08, one estimating
  // system): an address, a note, the Health Record report, the Generator Sizing sheet, the
  // Synchrony financing line (on unless switched off) and photos. The body is built by the SAME
  // function the CRM uses (shared/estimateEmail.ts), so a default cannot differ between the apps,
  // and the server parses it with the same schema (estimateEmailBodySchema). Photos keep the office
  // picker's rule narrowed to THIS JOB (Kyle, 2026-10-09, ruling 2): at most ten, only what was ticked;
  // the server re-checks every id against the job chain and refuses one from another job. Nothing
  // chosen sends `{}`.
  return crmRequest(`/issued-estimates/${estimateId}/email`, {
    method: 'POST',
    body: JSON.stringify(estimateEmailRequest(opts)),
  })
}

/**
 * The Synchrony financing link, on its own, from the driveway (Kyle, 2026-10-01: "I also need
 * to have the financing link available to email on its own ... These should be a manual send
 * both from the field app and from the CRM"). Same no-credit-terms rule as the CRM's send — see
 * services/financingEmail.ts — this is a link and an invitation to apply, nothing about rates
 * or terms.
 *
 * Call sites (2026-10-08, Phase 4): "Email the financing link" on the Quote screen's issued panel
 * and the Job site's awaiting-signature panel - BEFORE the customer signs (Kyle: "the financing
 * link should be able to be sent before signing") - and CollectPayment's button after. Refused by
 * the server, in its words, for a void, lost or superseded estimate (services/financingEmail.ts).
 */
export async function emailFinancing(estimateId: string): Promise<{ to: string }> {
  return crmRequest(`/issued-estimates/${estimateId}/email-financing`, { method: 'POST', body: '{}' })
}

/**
 * The Google review ask, on its own, pressed by the technician (Kyle, 2026-10-01: "a google
 * review request to email on its own" / "manual send both from the field app and from the
 * CRM"). Bypasses the automation gate the same way a manual press always does — see
 * services/reviewRequest.ts — but every other guard (job completed, no duplicate ask on this
 * job, email on file) still applies and comes
 * back as a readable refusal.
 */
export async function emailReviewRequest(visitId: string): Promise<{ to: string }> {
  return crmRequest(`/visits/${visitId}/email-review-request`, { method: 'POST', body: '{}' })
}

// ─── My accounts (Kyle, 2026-09-01: "The tech needs to assess accounts that
//     they service") — the properties this tech has actually worked, and one
//     address's full history. Server-gated to the tech's own assignments and
//     inspections; this is a service history, not a customer directory. ──────

export interface MyProperty {
  propertyId: string
  name: string
  customerName: string
  address: { line1: string; city: string; state: string; postalCode: string }
  lastServicedAt: string | null
  openFindingCount: number
  latestInspection: { id: string; date: string; score: number | null; hasLoadCalc: boolean } | null
}

export interface PropertyHistory {
  property: {
    id: string
    name: string
    address: { line1: string; city: string; state: string; postalCode: string }
    jurisdictionId: string | null
    customer: { id: string; name: string; email: string | null; phone: string | null }
  }
  inspections: Array<{
    id: string
    date: string
    score: number | null
    scope: string
    schemaVersion: string
    itemsAssessed: number
    failCount: number
    monitorCount: number
    passCount: number
    contractorReviewed: boolean
    hasLoadCalc: boolean
    technicianName: string | null
    mine: boolean
    revisesId: string | null
    supersededById: string | null
  }>
}

export async function fetchMyProperties(): Promise<MyProperty[]> {
  return crmRequest('/my-properties', { method: 'GET' })
}

export async function fetchPropertyHistory(propertyId: string): Promise<PropertyHistory> {
  return crmRequest(`/properties/${propertyId}/history`, { method: 'GET' })
}

/** Everything needed to reopen an assessment pre-filled — the revision flow. */
export interface InspectionFull {
  id: string
  visitId: string
  propertyId: string
  customerId: string
  customerName: string
  jurisdictionId: string
  date: string
  scope: string
  address: string
  items: unknown[]
  loadCalc: unknown
  sectionNotes: Array<{ group: string; note: string; includeOnReport: boolean }>
  supersededById: string | null
}

export async function fetchInspectionFull(inspectionId: string): Promise<InspectionFull> {
  return crmRequest(`/inspections/${inspectionId}/full`, { method: 'GET' })
}

// ─── Self-serve visits & scheduling (Kyle, 2026-09-01, phase 5) ─────────────

/** Open a service call at an address this tech services. The office is notified. */
export async function createServiceCall(propertyId: string, purpose: string): Promise<{ visitId: string }> {
  return crmRequest(`/properties/${propertyId}/service-call`, { method: 'POST', body: JSON.stringify({ purpose }) })
}

// ─── After the signature: two choices, and the way back (Kyle, 2026-09-21) ──
//    "Complete work now" ties the accepted estimate to the consultation, which
//    becomes the job — nothing booked, the customer sent nothing. "Schedule for
//    later" hands the job to the office. The field's own booking
//    (scheduleVisitFromField -> POST /visits/:id/schedule) is GONE: scheduling
//    is admin-only. "Pause job" sends any job underway back to the office to
//    reschedule, keeping everything on it — NOT the job clock's pause
//    (pauseJobClock), which only stops a time session.

export async function completeWorkNow(visitId: string): Promise<{ jobVisitId: string; removedVisitId: string | null; alreadyDone: boolean }> {
  return crmRequest(`/visits/${visitId}/complete-work-now`, { method: 'POST', body: '{}' })
}

export async function scheduleForLater(visitId: string): Promise<{ jobVisitId: string; depositRequestReleased: boolean }> {
  return crmRequest(`/visits/${visitId}/schedule-for-later`, { method: 'POST', body: '{}' })
}

export async function pauseJobForLater(visitId: string, reason?: string | null): Promise<{ paused: true; sessionsClosed: number; laborHours: number }> {
  return crmRequest(`/visits/${visitId}/pause-job`, { method: 'POST', body: JSON.stringify({ reason: reason ?? null }) })
}

// ─── Quote in the field (Kyle, 2026-09-01, step 4) ──────────────────────────
//    Same price book, same engine, same gates as the CRM — these call the
//    tech-authenticated wrappers, never a second pricing path.

// One catalog item as the phone sees it — words and yes/no gap badges, NO hours and NO costs. The
// shape is shared (shared/quoteCatalog.ts) so the server's projection and this type cannot drift.
export type QuoteCatalogRow = FieldCatalogRow
export type QuoteSection = CatalogSection

export interface QuoteLine {
  id: string
  itemId: string
  description: string
  quantity: number
  quantitySource: 'COUNT' | 'MEASURED_LENGTH' | 'TERMINATION_COUNT' | 'MANUAL'
  difficulty: 'NORMAL' | 'DIFFICULT' | 'VERY_DIFFICULT'
  // A-H (shared/estimateOptions.ts) — one list for server, CRM and field.
  option: EstimateOptionLetter
  // An AI-suggested line waits for the office to confirm it: it is not priced and the board does
  // not let it be dragged (the CRM keeps proposed lines in their own list too). Absent = confirmed.
  state?: 'PROPOSED' | 'CONFIRMED'
  note: string | null
  location: string | null
  // The name the customer reads for this line when it has been worded for the job (Kyle,
  // 2026-10-27); null/absent = the price-book name in `description`. Optional so an older server
  // still renders.
  customName?: string | null
  // No laborHours here (2026-09-21): hours never leave the office, same
  // standing rule as the job-brief's scope-only lines.
  lineTotal: number | null
  gaps: string[]
  // True when the item has since been retired from the price book ("no longer offered"); the
  // server still prices it (Phase 7 U1, 2026-10-09). Optional so an older server still renders.
  retired?: boolean
}

export interface QuoteState {
  draftId: string
  // The supplier the draft prices at (Phase 7 U1, 2026-10-09). Optional so an older server still renders.
  supplierId?: string
  // The title and the scope of work the customer reads — editable on the Quote screen (Phase 2,
  // 2026-10-08); the draft's values ARE the estimate's, on a first issue and on every revision.
  title: string
  jobDescription: string | null
  // Issued or not, changed since, deletable — decided by ONE server function for both apps
  // (shared/draftLifecycle.ts). The screen shows the issued estimate from this, offers "Edit the
  // estimate", and relabels Issue as "Save changes to the estimate".
  lifecycle: DraftLifecycle
  // The AI-suggested lines ("AI proposals") waiting on the tech — the same list the office's Estimate
  // Intake shows, from the same server function. Not priced; the draft cannot be issued while it has
  // anything in it (shared/suggestedLines.ts). There is no open-questions list any more (Kyle, 2026-11-28).
  suggestedLines: QuoteSuggestedLine[]
  // A change order is the one draft where a negative quantity is legal
  // (assertQuantityAllowed, server-side) — the quantity input reads this to
  // decide whether to let a negative value through.
  isChangeOrder: boolean
  // The invoice number a change order is against ("Change order to 2026-1012"); null for an ordinary quote.
  changeOrderFor: string | null
  lines: QuoteLine[]
  // The options this draft has (A, B, C plus any added) and the letter "Add option" creates next
  // — the same object the CRM's review payload carries, built by the same server function.
  optionSet: DraftOptionSet
  options: Array<{ option: EstimateOptionLetter; lineCount: number; subtotal: number | null; complete: boolean }>
  // The discount programme with its computed DOLLARS, and the one-or-the-other mode with the range
  // it shows — worked out by the server (services/quoteMoney.ts), so this phone does no money
  // arithmetic (2026-09-24 Unit A trap 2). Customer prices only.
  money: QuoteMoney
  total: number | null
  rateProvisional: boolean
}

/**
 * Find-or-create the visit's quote. With `draftId` — an id this phone minted with no signal — it
 * is the replay-safe PUT (Phase 7, 2026-10-09): the same id again answers 200 with the same draft,
 * and a visit whose quote the office started meanwhile answers 409 carrying `existingDraftId`
 * (read it off the thrown CrmRequestError's body). Without one, the POST exactly as before.
 */
export async function openQuoteForVisit(visitId: string, draftId?: string): Promise<{ draftId: string; resumed: boolean }> {
  if (draftId) return crmRequest(`/visits/${visitId}/quote/${draftId}`, { method: 'PUT', body: '{}' })
  return crmRequest(`/visits/${visitId}/quote`, { method: 'POST', body: '{}' })
}

/**
 * READ-ONLY: the visit's quote if it has one, null when it has none (404). Never starts one — the
 * assignment-sync cache pass (quoteSync.cacheVisitQuotes) calls this for every assigned visit and
 * must not leave a quote on a visit nobody has quoted (Phase 7, 2026-10-09).
 */
export async function fetchVisitQuote(visitId: string): Promise<{ draftId: string } | null> {
  try {
    return await crmRequest(`/visits/${visitId}/quote`, { method: 'GET' })
  } catch (error) {
    if (error instanceof CrmRequestError && error.status === 404) return null
    throw error
  }
}

// The picker: type to search, or tap a section card to browse it (assemblies are in both). The same
// browse the office's Estimate Intake runs, minus the labour columns (Phase 2 unit C, 2026-10-08).
export async function searchQuoteCatalog(search: string): Promise<FieldCatalogPage> {
  return crmRequest(`/quote-catalog?search=${encodeURIComponent(search)}`, { method: 'GET' })
}

export async function browseQuoteSection(section: string): Promise<FieldCatalogPage> {
  return crmRequest(`/quote-catalog?category=${encodeURIComponent(section)}`, { method: 'GET' })
}

export async function fetchQuoteSections(): Promise<{ sections: QuoteSection[] }> {
  return crmRequest('/quote-catalog/sections', { method: 'GET' })
}

/**
 * The whole price book in words, for the phone to keep (Phase 7 U2/U4, 2026-10-09). With the
 * version of the copy already saved, the server answers `{ unchanged: true }` and sends no rows.
 */
export async function fetchQuoteCatalogSnapshot(version?: string | null): Promise<FieldCatalogSnapshotResponse> {
  const q = version ? `?version=${encodeURIComponent(version)}` : ''
  return crmRequest(`/quote-catalog/snapshot${q}`, { method: 'GET' })
}

/**
 * The customer-price sheet for a labelled Preview with no signal (Phase 7 U3, 2026-10-09; Kyle's
 * ruling 8: Normal difficulty only). One customer price per live item, built by the office's own
 * engine — never a labour figure, cost, tier or rate. Same version skip as the catalog snapshot.
 */
export async function fetchPriceSheet(version?: string | null): Promise<PhonePriceSheetResponse> {
  const q = version ? `?version=${encodeURIComponent(version)}` : ''
  return crmRequest(`/quote-price-sheet${q}`, { method: 'GET' })
}

/**
 * Keep the server's answer for one quote on this phone (Phase 7, 2026-10-09) — the SAME payload
 * the online screen renders, so with no signal the screen renders this and overlays the tech's
 * waiting edits on it (quoteSync.overlayQuote). The payload does not carry the visit, so a save
 * from a plain fetchQuote keeps whatever visit the row already had; the flush and the cache pass
 * always pass it. `pendingRebase` is never touched here — only the queue sets and clears it.
 */
export async function saveQuoteMirror(
  payload: QuoteState,
  opts: { visitId?: string | null; origin?: 'phone' | 'server'; pricesNeedReview?: boolean; shownBeforeSync?: ShownFigures | null } = {},
): Promise<void> {
  await db.transaction('rw', db.quoteMirrors, async () => {
    const existing = await db.quoteMirrors.get(payload.draftId)
    await db.quoteMirrors.put({
      draftId: payload.draftId,
      visitId: opts.visitId ?? existing?.visitId ?? null,
      payload,
      snapshotAt: new Date().toISOString(),
      origin: opts.origin ?? existing?.origin ?? 'server',
      pricesNeedReview: opts.pricesNeedReview ?? existing?.pricesNeedReview ?? false,
      pendingRebase: existing?.pendingRebase ?? null,
      // What the phone showed before a sync (U6 "Check the prices"): only the flush writes it and only
      // "I've checked the prices" clears it; a plain refresh keeps whatever note is there.
      shownBeforeSync: opts.shownBeforeSync === undefined ? (existing?.shownBeforeSync ?? null) : opts.shownBeforeSync,
    })
  })
}

/**
 * The quote as the office has it. Every successful read is saved to the phone (saveQuoteMirror)
 * so the screen can open it with no signal; a failed save never fails the read — the online
 * screen is rendering from the payload in hand either way.
 */
export async function fetchQuote(draftId: string, opts: { visitId?: string | null } = {}): Promise<QuoteState> {
  const quote = await crmRequest<QuoteState>(`/quotes/${draftId}`, { method: 'GET' })
  try {
    await saveQuoteMirror(quote, { visitId: opts.visitId, origin: 'server' })
  } catch {
    /* the phone's copy is a convenience; the office's answer is already in hand */
  }
  return quote
}

// Quantity is just a number: the server decides how it was counted (Kyle, 2026-10-08).
// `lineId` (Phase 7, 2026-10-09): the id this phone minted for a line added with no signal —
// the replay-safe PUT, where the same id on this quote again answers 200 and writes nothing.
// Without one, the POST exactly as before, the database picking the id.
export async function addQuoteLine(draftId: string, line: {
  itemId: string; quantity: number;
  difficulty?: QuoteLine['difficulty']; option?: QuoteLine['option']; note?: string | null; location?: string | null;
}, lineId?: string): Promise<{ lineId: string }> {
  if (lineId) return crmRequest(`/quotes/${draftId}/lines/${lineId}`, { method: 'PUT', body: JSON.stringify(line) })
  return crmRequest(`/quotes/${draftId}/lines`, { method: 'POST', body: JSON.stringify(line) })
}

/**
 * `expected` (Phase 7, 2026-10-09): each changed field as this phone's screen last showed it. The
 * server accepts the edit when the field now equals that, or already equals the new value, and
 * otherwise refuses 409 "Changed at the office since you last saw it: quantity was 3, now 5".
 * Omitted = last write wins, exactly as before.
 */
export async function editQuoteLine(
  lineId: string,
  patch: Partial<Pick<QuoteLine, 'quantity' | 'difficulty' | 'option' | 'note' | 'location' | 'customName'>>,
  expected?: Partial<Pick<QuoteLine, 'quantity' | 'difficulty' | 'option' | 'note' | 'location' | 'customName'>>,
): Promise<void> {
  const body = expected ? { ...patch, expected } : patch
  await crmRequest(`/quote-lines/${lineId}`, { method: 'PATCH', body: JSON.stringify(body) })
}

export async function removeQuoteLine(lineId: string): Promise<void> {
  await crmRequest(`/quote-lines/${lineId}`, { method: 'DELETE' })
}

// Options past C and line order — the same service functions as the CRM (Kyle, 2026-10-08).
// `option` (Phase 7, 2026-10-09): the letter the screen showed it was adding, so a replay cannot add
// a second one — already present answers 200 (`created: false`) with nothing written. Without one,
// the empty body as before and the server picks the letter.
export async function addQuoteOption(
  draftId: string,
  option?: EstimateOptionLetter,
): Promise<{ option: EstimateOptionLetter; optionSet: DraftOptionSet; created?: boolean }> {
  return crmRequest(`/quotes/${draftId}/options`, { method: 'POST', body: option ? JSON.stringify({ option }) : '{}' })
}

// `expectedLines` is the count the confirm showed; the server deletes nothing (409) if the option
// holds a different number now (the office may have added lines since this screen loaded).
export async function removeQuoteOption(
  draftId: string,
  option: EstimateOptionLetter,
  expectedLines?: number,
): Promise<{ option: EstimateOptionLetter; linesRemoved: number; optionSet: DraftOptionSet }> {
  const q = expectedLines === undefined ? '' : `?expectedLines=${expectedLines}`
  return crmRequest(`/quotes/${draftId}/options/${option}${q}`, { method: 'DELETE' })
}

// Discount, option names, one-or-the-other mode and copy-an-option — the same service functions as
// the CRM's routes (Kyle, 2026-10-08). Each is ONE request with no queue of its own; the Quote
// screen reaches them through quoteSync.writeQuote (Phase 7 U5, 2026-10-10), which writes the edit
// to the phone first and replays it through these when signal returns. Copy-an-option is the one
// exception: decided at the office, called live, greyed with no signal.
// A refusal (a signed quote, a bad percentage) throws a CrmRequestError carrying the server's words.

// Each settings writer below takes an optional `expected` (Phase 7, 2026-10-09): the value this
// phone's screen last showed, so a replay after a lost answer is accepted and an edit the office
// overtook is refused 409 with both values (the server's assertExpected rule). Sent only when given.

/**
 * Military / Senior / a custom percentage; `type: null` clears the discount. The server bounds the percent.
 * `expected.percent` is compared with the STORED percent, which the server keeps only for a custom
 * programme — so it is the custom figure or null, never the 5% a military/senior row displays.
 */
export async function setQuoteDiscount(
  draftId: string,
  next: { type: 'military' | 'senior' | 'custom' | null; percent?: number | null },
  expected?: { type?: 'military' | 'senior' | 'custom' | null; percent?: number | null },
): Promise<{ discountType: string | null; discountPercent: number | null }> {
  const body: Record<string, unknown> = { type: next.type, percent: next.percent ?? null }
  if (expected) body.expected = expected
  return crmRequest(`/quotes/${draftId}/discount`, { method: 'PUT', body: JSON.stringify(body) })
}

/** "One-or-the-other options": the customer picks exactly ONE option instead of the options adding up. */
export async function setQuoteOptionsMode(
  draftId: string,
  exclusive: boolean,
  expected?: { exclusive?: boolean },
): Promise<{ exclusiveOptions: boolean }> {
  const body = expected ? { exclusive, expected } : { exclusive }
  return crmRequest(`/quotes/${draftId}/options-mode`, { method: 'PUT', body: JSON.stringify(body) })
}

/** Name an option and give it a short description. An empty string clears it (the server's rule). */
export async function saveQuoteOptionMeta(
  draftId: string,
  option: EstimateOptionLetter,
  meta: { label: string; note: string },
  expected?: { label?: string | null; note?: string | null },
): Promise<{ option: EstimateOptionLetter; label: string | null; note: string | null }> {
  const body = expected ? { ...meta, expected } : meta
  return crmRequest(`/quotes/${draftId}/options/${option}`, { method: 'PUT', body: JSON.stringify(body) })
}

/** "Copy lines": append every line of one option to another (never replaces what is there). */
export async function copyQuoteOption(
  draftId: string,
  from: EstimateOptionLetter,
  to: EstimateOptionLetter,
): Promise<{ copied: number; from: EstimateOptionLetter; to: EstimateOptionLetter }> {
  return crmRequest(`/quotes/${draftId}/options/copy`, { method: 'POST', body: JSON.stringify({ from, to }) })
}

/**
 * The FULL ordered list of the quote's lines, each with the option it now sits in and (`was`) the
 * option this screen last saw it in — a save from a screen the office has overtaken is refused (409).
 */
export async function saveQuoteLineOrder(
  draftId: string,
  order: Array<{ lineId: string; option: EstimateOptionLetter; was?: EstimateOptionLetter }>,
): Promise<{ saved: number; changed: number }> {
  return crmRequest(`/quotes/${draftId}/line-order`, { method: 'PUT', body: JSON.stringify({ order }) })
}

/**
 * Issue. `depositRequired` is the EXISTING optional deposit checkbox, at the tech's discretion
 * (Kyle, 2026-09-21) — passed through the same issue path the CRM uses; omitted = the service's
 * default (on for an estimate, off for a change order).
 */
export async function issueQuote(
  draftId: string,
  opts: { depositRequired?: boolean; includeGenerator?: boolean; addToCurrentJob?: boolean } = {},
): Promise<{ estimateId: string; number: string; unpriced: string[]; customerUrl: string }> {
  // Only what the tech actually chose goes on the wire: an absent key is the service's default
  // (deposit on for an estimate / off for a change order; no generator sheet; add-to-current-job on
  // when the job is live). includeGenerator and addToCurrentJob take effect on the FIRST issue only.
  const body: Record<string, boolean> = {}
  if (opts.depositRequired !== undefined) body.depositRequired = opts.depositRequired
  if (opts.includeGenerator !== undefined) body.includeGenerator = opts.includeGenerator
  if (opts.addToCurrentJob !== undefined) body.addToCurrentJob = opts.addToCurrentJob
  return crmRequest(`/quotes/${draftId}/issue`, { method: 'POST', body: JSON.stringify(body) })
}

// ─── Photos on the estimate, and raising a change order (Phase 2 unit E, 2026-10-08) ──────────
//    Live calls, deliberately — a photo is a file and the list is the office's — so with no signal
//    the Quote screen greys "Photos for the estimate" with its reason (Phase 7 U5, 2026-10-10).
//    A photo added from the Quote screen goes up through uploadJobPhoto above: the SAME job-photo
//    path the Job site screen uses. These calls only list, preview and take back.

/** The job photos that can ride this quote's estimate email: this job only (the quote's visit and its job chain). */
export async function fetchQuotePhotos(draftId: string): Promise<{ photos: EstimatePhoto[]; total: number; max: number; visitId: string }> {
  return crmRequest(`/quotes/${draftId}/photos`, { method: 'GET' })
}

/** A small preview. The token needs a header, which an <img> tag cannot send - so this is a fetch. */
export async function fetchQuotePhotoPreview(draftId: string, photoId: string): Promise<Blob> {
  const settings = getCrmSettings()
  if (!settings) throw new Error('CRM not configured')
  const response = await crmFetch(`${settings.baseUrl}/api/health-record/quotes/${draftId}/photos/${photoId}/preview`, {
    headers: { Authorization: `Bearer ${settings.token}` },
  })
  if (!response.ok) throw new Error(`Photo preview failed (${response.status})`)
  return response.blob()
}

/** Take back a photo this technician added to this job. The server refuses anyone else's, with why. */
export async function deleteQuotePhoto(draftId: string, photoId: string): Promise<{ deleted: true }> {
  return crmRequest(`/quotes/${draftId}/photos/${photoId}`, { method: 'DELETE' })
}

/**
 * "Raise a change order" from the job. The server finds the job's signed estimate from the visit
 * (this phone never holds an estimate id) and runs the same rules as the office's button; an open
 * change order on the same invoice is reopened instead of starting a second (resumed = true).
 */
export async function raiseChangeOrder(
  visitId: string,
): Promise<{ draftId: string; changeOrderFor: string; resumed: boolean }> {
  return crmRequest(`/visits/${visitId}/change-order`, { method: 'POST', body: '{}' })
}

// ─── Sign in person, on this phone (Phase 3 unit C, 2026-10-08) ──────────────
//    The customer is standing next to the tech, so the signature is a FIELD action (Kyle,
//    2026-09-24). The same server function the office's signing screen calls (signInPerson),
//    behind visit assignment. A signature is a legal record and the server must accept it before
//    the screen says "Signed" - there is no pretend-signed state. SINCE PHASE 7 U8 (2026-10-10)
//    the screen does not call this directly: every "Accept & Sign" is written to the phone first
//    (lib/signatureQueue.ts captureSignature, the signatureQueue store) and sent through this call
//    at once, carrying the capture fields below; with no answer it is "saved on this phone - NOT
//    recorded yet" and sent again when signal returns, under the same id, so the office records it
//    once. An issued estimate saved on this phone while it had signal can therefore be signed with
//    no signal (Kyle, 2026-10-09, rulings 9 and 10).

export interface InPersonSignResult {
  signed: true
  estimateId: string
  number: string
  /** The options the server recorded as taken. */
  selectedOptions: string[]
  /** What the signed document bills - the server's figure, frozen at signing. Never added up on the phone. */
  total: number
  jobVisitId: string | null
  /** A change order that joined the current job: nothing new to schedule. */
  jobJoined: boolean
  /** Numbers of the other estimates at this address that were put away. */
  archivedNumbers: string[]
}

/**
 * What the phone sends with a signature it captured (Phase 7 U7/U8): the id it minted at capture
 * (a resend after a lost answer gets the original success, never "already signed"), its clock at
 * capture, the revision and the server's own figures fingerprint it was showing
 * (lifecycle.issued.figuresKey - echoed, never computed here), and the consent sentence the
 * customer read. All judged on the server (applySignature); the office's screen sends none.
 */
export interface SignatureCapture {
  clientSignatureId: string
  /** ISO 8601, the phone's clock at capture. */
  capturedAt: string
  /**
   * ISO 8601, the phone's clock at THIS send (D2, 2026-10-13). The office trusts only the gap
   * between the two — how long the phone held the signature — so its own clock being wrong cannot
   * move the capture across the 30-day line.
   */
  sentAt: string
  /**
   * True when this send is not the capture's own first try: taken with no signal, or tried before
   * and got no answer (D1, 2026-10-13). A refusal of such a send means the customer may have left
   * believing they signed, so the office emails Kyle; a refusal of a first try is on the screen
   * in front of the customer and nobody is emailed.
   */
  heldOnPhone: boolean
  revision: number
  figuresKey: string
  consentText: string
}

/**
 * Record the customer's signature, drawn on this phone. The server answers 400 with a readable
 * reason (already signed, expired, closed, pick an option, ...), which reaches the caller verbatim
 * as the thrown error's message. ONE request, no queue of its own: lib/signatureQueue.ts owns the
 * row on the phone and calls this to send it.
 */
export async function signEstimateInPerson(
  estimateId: string,
  input: { signerName: string; signatureImage: string; selectedOptions: string[] } & Partial<SignatureCapture>,
): Promise<InPersonSignResult> {
  return crmRequest(`/issued-estimates/${estimateId}/sign-in-person`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

/**
 * File what became of a signature this phone held and never delivered (Phase 7 U8): cancelled by
 * the technician before it was recorded, or a refused one dismissed after the customer was called.
 * A record at the office (a "field-signature" SystemEvent), not a signature; idempotent on
 * (signatureId, event). The drawn mark never goes with it.
 */
export async function fileSignatureEvent(
  estimateId: string,
  input: { signatureId: string; event: 'cancelled' | 'dismissed'; reason: string; signerName: string; capturedAt?: string; refusal?: string },
): Promise<{ filed: true; duplicate: boolean }> {
  return crmRequest(`/issued-estimates/${estimateId}/signature-events`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

// ─── Title & scope, delete, copy to a new quote (Phase 2 unit B, 2026-10-08) ──
//    The same three service functions Estimate Intake calls (setDraftDetails, deleteDraft,
//    duplicateDraft), through tech-scoped wrappers. Title & scope reaches here through the Quote
//    screen's queue (quoteSync.writeQuote, Phase 7 U5); delete and copy-to-new are decided at the
//    office and called live — greyed with no signal, and "Delete this quote" on a quote the office
//    has never received is the phone's own deleteLocalOnlyQuote instead.

/**
 * The estimate's title and scope of work. Either field alone is a valid edit; an empty scope clears it.
 * `expected` (Phase 7): the title / scope this screen last showed — the server's replay rule, as above.
 */
export async function setQuoteDetails(
  draftId: string,
  patch: { title?: string; jobDescription?: string | null },
  expected?: { title?: string | null; jobDescription?: string | null },
): Promise<{ id: string; title: string; jobDescription: string | null }> {
  const body = expected ? { ...patch, expected } : patch
  return crmRequest(`/quotes/${draftId}/details`, { method: 'PUT', body: JSON.stringify(body) })
}

/** Delete a quote nothing has been issued from. The server refuses (409, with why) once anything was issued. */
export async function deleteQuote(draftId: string): Promise<{ deleted: true; title: string }> {
  return crmRequest(`/quotes/${draftId}`, { method: 'DELETE' })
}

/** "Copy to a new quote": a fresh draft on the same visit with this quote's lines, names and discount, priced at today's book. */
export async function copyQuoteToNew(draftId: string): Promise<{ draftId: string; title: string }> {
  return crmRequest(`/quotes/${draftId}/duplicate`, { method: 'POST', body: '{}' })
}

// ─── AI proposals and the walkthrough list (Phase 2 unit D, 2026-10-08) ──
//    The same service functions Estimate Intake calls (confirmProposedLine, rejectProposedLine,
//    proposeWalkthroughForDraft, resolveWalkthroughRows) through tech-scoped
//    wrappers. Live calls: the AI and the office's suggestions are online only (design §2), so with
//    no signal the Quote screen greys them with that reason (Phase 7 U5, 2026-10-10).

/** "Confirm" / "Edit & confirm": the suggestion becomes a real, priced line. Edits are optional. */
export async function confirmSuggestedLine(
  lineId: string,
  edits: { quantity?: number; difficulty?: QuoteLine['difficulty'] } = {},
): Promise<{ lineId: string }> {
  return crmRequest(`/quote-lines/${lineId}/confirm`, { method: 'POST', body: JSON.stringify(edits) })
}

/** "Reject": the suggestion is dropped (an unconfirmed suggestion is not a record). */
export async function rejectSuggestedLine(lineId: string): Promise<void> {
  await crmRequest(`/quote-lines/${lineId}/reject`, { method: 'POST', body: '{}' })
}

/**
 * "Build the draft (AI)". `path` says which brain answered: 'ai' wrote suggestions onto the quote
 * (they show under "AI proposals"; `notPlaced` is what it could not place — a note, nothing stored);
 * 'basic' means the model was unavailable, nothing was written, and `degradedReason` says why — the
 * screen then runs the basic match.
 */
export async function proposeFromWalkthroughList(draftId: string, text: string): Promise<WalkthroughProposal> {
  return crmRequest(`/quotes/${draftId}/walkthrough/propose`, { method: 'POST', body: JSON.stringify({ text }) })
}

/** "Basic match only": candidates for each typed line. Nothing is added until the tech taps one. */
export async function matchWalkthroughList(lines: string[]): Promise<{ rows: FieldWalkthroughRow[] }> {
  return crmRequest('/quote-catalog/resolve-walkthrough', {
    method: 'POST',
    body: JSON.stringify({ rows: lines.map((raw) => ({ raw })) }),
  })
}

// ─── Capacity checks ────────────────────────────────────────────────────────

export interface CapacityCheckPush {
  id: string
  visitId?: string | null
  propertyId: string
  serviceAmps: number
  floorAreaSqFt: number
  loads: unknown[]
  newLoads: unknown[]
  newLoadLabel?: string | null
}

/**
 * File a 220.83 calculation to the account.
 *
 * The server re-runs the calculation from these raw inputs rather than storing
 * the answer the phone computed — the 220.87 gate reads the stored verdict, so a
 * client that could write it could unlock a priced study by claiming failure.
 */
export async function submitCapacityCheck(
  check: CapacityCheckPush,
): Promise<{ id: string; fits: boolean; amps: number; nextStep: string }> {
  return crmRequest('/capacity-checks', {
    method: 'POST',
    body: JSON.stringify(check),
  })
}

/** Retry queued pushes whenever connectivity returns. */
export function registerSyncListener(): void {
  window.addEventListener('online', () => {
    void flushSyncQueue()
    void flushFindingActions()
    void flushReceiptQueue()
  })
}

// ─── Messages (work order agent-team, U5/U6/U7) — the technician's door onto the hub ─────────────────
//    Home -> "Messages", Job site -> "Job messages". The same hub as the office's Messages page, read through
//    the technician's own routes (routes/hubTechRoutes.ts): their Team thread, their Training thread and the
//    crew thread of each job they are on. Live calls - a message needs signal; with none the screen says
//    "Not sent, no signal. Tap to retry." and the words stay on the screen. A job's photo is the job's own
//    (uploadJobPhoto above, then named in photoIds); a Team photo is held on the message (attachments).

export async function fetchHubThreads(): Promise<TechThreadsResponse> {
  return crmRequest('/hub/threads', { method: 'GET' })
}

export async function fetchHubBadge(): Promise<TechBadge> {
  return crmRequest('/hub/badge', { method: 'GET' })
}

/** The crew thread of a job this technician is on, made the first time it is opened. */
export async function openJobThread(visitId: string): Promise<{ id: string }> {
  return crmRequest(`/hub/job/${encodeURIComponent(visitId)}/thread`, { method: 'POST', body: '{}' })
}

export async function fetchHubThread(threadId: string): Promise<TechThreadDetail> {
  return crmRequest(`/hub/threads/${encodeURIComponent(threadId)}/messages`, { method: 'GET' })
}

/**
 * Send a message. `clientMessageId` is the ONE id of this composed message, made when it was composed and sent again on
 * every retry: the office answers a repeat with the message it already made (200), never a second one.
 */
export async function sendHubMessage(
  threadId: string, input: { body: string; photoIds?: string[]; attachmentIds?: string[]; clientMessageId?: string },
): Promise<{ id: string }> {
  return crmRequest(`/hub/threads/${encodeURIComponent(threadId)}/messages`, { method: 'POST', body: JSON.stringify(input) })
}

// ─── Waiting for approval (was "Needs approval" before W2-D; work order agent-team, U10) — only for a person whose CRM login holds approve_drafts ─────
//    Messages -> "Waiting for approval (n)". The same cards as the office's Approve queue (routes/hubTechRoutes.ts).

export interface HubDecisionResult {
  card: ApprovalCardView
  send: { status: string; error: string | null } | null
}

/** The drafts waiting for a decision. `canApprove` is false (and the list empty) for everyone but an approver. */
export async function fetchHubApprovals(): Promise<ApprovalsResponse> {
  return crmRequest('/hub/approvals', { method: 'GET' })
}

export async function approveHubMessage(id: string): Promise<HubDecisionResult> {
  return crmRequest(`/hub/messages/${encodeURIComponent(id)}/approve`, { method: 'POST', body: '{}' })
}

export async function editApproveHubMessage(
  id: string, input: { body: string; subject?: string; to?: string | null; cc?: string[] },
): Promise<HubDecisionResult> {
  return crmRequest(`/hub/messages/${encodeURIComponent(id)}/edit-approve`, { method: 'POST', body: JSON.stringify(input) })
}

export async function rejectHubMessage(id: string, reason: string): Promise<HubDecisionResult> {
  return crmRequest(`/hub/messages/${encodeURIComponent(id)}/reject`, { method: 'POST', body: JSON.stringify({ reason }) })
}

export async function markHubThreadRead(threadId: string): Promise<void> {
  await crmRequest(`/hub/threads/${encodeURIComponent(threadId)}/read`, { method: 'POST', body: '{}' })
}

export async function editHubMessage(id: string, body: string): Promise<void> {
  await crmRequest(`/hub/messages/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ body }) })
}

/** Delete your own message: it leaves "Deleted", the text stays in the office's audit. */
export async function deleteHubMessage(id: string, reason?: string): Promise<void> {
  await crmRequest(`/hub/messages/${encodeURIComponent(id)}`, { method: 'DELETE', body: JSON.stringify(reason ? { reason } : {}) })
}

/** A photo on the technician's own Team thread: the picture as the raw body. Held on the message once sent. */
export async function uploadHubAttachment(threadId: string, blob: Blob): Promise<{ id: string; mimeType: string }> {
  const settings = getCrmSettings()
  if (!settings) throw new Error('CRM not configured')
  const response = await crmFetch(`${settings.baseUrl}/api/health-record/hub/threads/${encodeURIComponent(threadId)}/attachments`, {
    method: 'POST',
    headers: { 'Content-Type': blob.type || 'image/jpeg', Authorization: `Bearer ${settings.token}` },
    body: blob,
  })
  const body = (await response.json().catch(() => null)) as { success?: boolean; data?: { id: string; mimeType: string }; error?: { message?: string } } | null
  if (!response.ok || !body?.data) throw new CrmRequestError(body?.error?.message ?? `Photo upload failed (${response.status})`, body, response.status)
  return body.data
}

/** Take back a photo added and not sent. */
export async function removeHubAttachment(id: string): Promise<void> {
  await crmRequest(`/hub/attachments/${encodeURIComponent(id)}`, { method: 'DELETE', body: '{}' })
}

/** A Team photo's bytes. The token needs a header, which an <img> cannot send, so this is a fetch shown through a blob URL. */
export async function fetchHubAttachment(id: string): Promise<Blob> {
  const settings = getCrmSettings()
  if (!settings) throw new Error('CRM not configured')
  const response = await crmFetch(`${settings.baseUrl}/api/health-record/hub/attachments/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${settings.token}` },
  })
  if (!response.ok) throw new Error(`Photo failed to load (${response.status})`)
  return response.blob()
}

/** Where the live stream is and the header it needs (never the token in the address). Null when this phone is not connected. */
export function hubStreamRequest(): { url: string; headers: () => Record<string, string> } | null {
  const settings = getCrmSettings()
  if (!settings) return null
  return {
    url: `${settings.baseUrl}/api/health-record/hub/stream`,
    headers: (): Record<string, string> => {
      const now = getCrmSettings()
      return now ? { Authorization: `Bearer ${now.token}` } : {}
    },
  }
}

export interface HubPushKey {
  configured: boolean
  publicKey: string | null
  reason: string | null
  /** This person has SOME device subscribed. Whether THIS device is: fetchHubPushHere. */
  subscribed: boolean
}

export async function fetchHubPushKey(): Promise<HubPushKey> {
  return crmRequest('/hub/push/key', { method: 'GET' })
}

export async function subscribeHubPush(subscription: { endpoint: string; keys: { p256dh: string; auth: string } }): Promise<void> {
  await crmRequest('/hub/push/subscription', { method: 'POST', body: JSON.stringify(subscription) })
}

/** `removed: false` means that device is not this technician's, so the phone keeps its own subscription. */
export async function unsubscribeHubPush(endpoint: string): Promise<{ removed: boolean }> {
  return crmRequest('/hub/push/subscription', { method: 'DELETE', body: JSON.stringify({ endpoint }) })
}

/** Is THIS device (its address) on for this technician? The address goes in the body, never in the URL. */
export async function fetchHubPushHere(endpoint: string): Promise<boolean> {
  const answer = await crmRequest<{ subscribedHere: boolean }>('/hub/push/subscription/status', { method: 'POST', body: JSON.stringify({ endpoint }) })
  return answer.subscribedHere === true
}
