/**
 * Time and payroll — TWO CLOCKS, KEPT SEPARATE (Kyle, 2026-09-11).
 *
 *   SHIFT CLOCK (payroll). Clock in / clock out, on the field app's MAIN
 *   screen, working whether or not a job is assigned. Payroll hours are
 *   clocked-in to clocked-out.
 *
 *   JOB CLOCK (job time). Arrive → Complete, or Pause on a multi-day job. Job
 *   hours are the sum of the arrive-to-leave sessions.
 *
 * The rules, verbatim intent:
 *
 *  1. Job time sits INSIDE the shift. Arrive while clocked out starts the shift
 *     too and says so on screen. Clocking out while a job clock runs pauses that
 *     job first and says so.
 *  2. Shift hours minus job hours is UNBILLED time (drive, shop, supply house) —
 *     company overhead, never job cost. Reported, never charged to a customer.
 *  3. A pay rate is FROZEN onto each entry when it closes. A raise changes
 *     tomorrow, never last month.
 *  4. Every hour is editable with a reason and a trail (TimeEdit).
 *  5. A clock still running after 12 hours is FLAGGED, STOPS ACCRUING, and the
 *     technician is asked to confirm the real end time. It cannot count again
 *     until someone answers.
 *  6. Rates are typed by Kyle, never defaulted. No rate = hours but NO cost, and
 *     every surface says "rate not set" rather than inventing a number.
 *  7. Commission: a hand-entered PERCENTAGE per technician on JOB PROFIT =
 *     revenue (the job's ladder plus any financing fee) − material − fees
 *     (permits, inspections, Synchrony's cut, Stripe's processing fee on each
 *     card payment) − LABOR AT TOTAL COST (every tech's hours × the rate frozen
 *     on the session × (1 + employer cost % from Settings)). Floored at $0: an
 *     underbid job pays no commission and the tech never owes money back.
 *     Overridable per job with a reason. (Kyle, 2026-10-08, decision 10 of the
 *     one-estimating-system plan — SUPERSEDES the 2026-09-11 "Labor is NOT
 *     subtracted" ruling: "If a tech bids a job and it is a wash then the
 *     company could end up paying a profit out of its capital." Labor is "the
 *     total cost that we pay because that all comes out of the field work.")
 *  8. Overtime is automatic under Tennessee rules, which means federal FLSA:
 *     over 40 hours in a fixed 7-day workweek at 1.5×. The premium (the extra
 *     0.5×) rides the hours that crossed 40, in the order worked, so the long
 *     job carries it. WEEKLY pay period, Monday through Sunday.
 */

import type { ShiftEntry, TimeEntry } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { logSystemEvent } from "./systemEvents";
import { costChainVisitIds, estimateOptionTotal, materialCostForJobs, type MaterialSource } from "./jobCosting";
import { fullBillOf } from "./stripePayments";
import { EXCLUDE_TEST_CUSTOMER_VIA_VISIT, EXCLUDE_TEST_VISIT } from "./accountSpine";
import { NOT_VOID_COMMISSION } from "./commissionVoid";
import { activeFinancingFeeFor, netFeeOf } from "./financingFee";
import { getEmployerCostPercent } from "./payrollSettings";
import { processingCostsForJobs } from "./jobProcessingCosts";

/** Rule 5: a clock still running after this many hours is flagged and stops accruing. */
export const RUNAWAY_HOURS = 12;
/** Rule 8: FLSA — over 40 hours in the fixed Monday–Sunday workweek at 1.5×. */
export const OVERTIME_THRESHOLD_MINUTES = 40 * 60;
export const OVERTIME_MULTIPLIER = 1.5;

const round2 = (n: number) => Math.round(n * 100) / 100;
const MINUTE = 60_000;

export class TimeError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "TimeError";
    this.statusCode = statusCode;
  }
}

/**
 * Rule 5, one predicate used everywhere: a flagged entry does not count until
 * somebody confirms the real end time. Expressed as a Prisma filter so no total
 * anywhere can forget it.
 */
const COUNTS = { OR: [{ flaggedAt: null }, { confirmedAt: { not: null } }] };

/** Minutes between two stamps, never below 1 — a punch is a punch. */
function minutesBetween(from: Date, to: Date): number {
  return Math.max(1, Math.round((to.getTime() - from.getTime()) / MINUTE));
}

// ─── The shift clock ─────────────────────────────────────────────────────────

/** The technician's open shift, flagged or not. */
export async function openShift(technicianId: string): Promise<ShiftEntry | null> {
  return prisma.shiftEntry.findFirst({
    where: { technicianId, endedAt: null },
    orderBy: { startedAt: "desc" },
  });
}

/** The technician's open job session (any visit, or one named visit). */
export async function openJobSession(technicianId: string, visitId?: string): Promise<TimeEntry | null> {
  return prisma.timeEntry.findFirst({
    where: { technicianId, endedAt: null, ...(visitId ? { visitId } : {}) },
    orderBy: { startedAt: "desc" },
  });
}

export async function startShift(
  technicianId: string,
  opts: { source: "field" | "office"; at?: Date; note?: string | null },
): Promise<ShiftEntry> {
  const already = await openShift(technicianId);
  if (already) {
    throw new TimeError(
      already.flaggedAt
        ? `A shift from ${already.startedAt.toISOString()} is still open and flagged — confirm when it really ended first.`
        : `Already clocked in since ${already.startedAt.toISOString()}.`,
      409,
    );
  }
  return prisma.shiftEntry.create({
    data: {
      technicianId,
      startedAt: opts.at ?? new Date(),
      source: opts.source,
      note: opts.note ?? null,
    },
  });
}

export interface EndShiftResult {
  shift: ShiftEntry;
  /** Rule 1: the job clock that was running and had to be paused first. */
  pausedJob: { visitId: string; minutes: number } | null;
  rateSet: boolean;
}

/**
 * Rule 1 — clocking out while a job clock runs PAUSES that job first and says
 * so. Rule 3 — the rate freezes here, from the technician's current hourlyRate.
 */
export async function endShift(
  technicianId: string,
  opts: { at?: Date; reason?: string | null } = {},
): Promise<EndShiftResult> {
  const shift = await openShift(technicianId);
  if (!shift) throw new TimeError("Not clocked in.", 409);
  const endedAt = opts.at ?? new Date();
  if (endedAt.getTime() <= shift.startedAt.getTime()) {
    throw new TimeError("A shift cannot end before it started.", 400);
  }

  // The job clock first — leaving the day means the work stopped.
  let pausedJob: EndShiftResult["pausedJob"] = null;
  const running = await openJobSession(technicianId);
  if (running) {
    const closed = await closeJobSession(running, endedAt, "clock_out");
    pausedJob = { visitId: closed.visitId, minutes: closed.minutes ?? 0 };
  }

  const rate = await currentRate(technicianId);
  const updated = await prisma.shiftEntry.update({
    where: { id: shift.id },
    data: {
      endedAt,
      minutes: minutesBetween(shift.startedAt, endedAt),
      rateApplied: rate,
      ...(opts.reason ? { note: opts.reason } : {}),
    },
  });
  return { shift: updated, pausedJob, rateSet: rate != null };
}

/** Rule 6: the rate Kyle typed, or null. Never a default. */
async function currentRate(technicianId: string): Promise<number | null> {
  const tech = await prisma.technician.findUnique({
    where: { id: technicianId },
    select: { hourlyRate: true },
  });
  return tech?.hourlyRate ?? null;
}

// ─── The job clock ───────────────────────────────────────────────────────────

export interface ArriveResult {
  entry: TimeEntry;
  /** Rule 1: the arrival auto-started the shift, and the UI has to say so. */
  startedShift: boolean;
  shift: ShiftEntry;
  /** A job clock running on ANOTHER visit was paused so this one could start. */
  pausedOther: { visitId: string; minutes: number } | null;
}

/**
 * Arrive on site. Rule 1: job time sits inside the shift, so arriving while
 * clocked out starts the shift too and reports startedShift so the screen can
 * say "Shift started too".
 */
export async function arrive(visitId: string, technicianId: string): Promise<ArriveResult> {
  const already = await openJobSession(technicianId, visitId);
  if (already) {
    throw new TimeError(
      already.flaggedAt
        ? `This job's clock has been running since ${already.startedAt.toISOString()} and is flagged — confirm when you really left first.`
        : `Already on this job since ${already.startedAt.toISOString()}.`,
      409,
    );
  }

  const at = new Date();
  let shift = await openShift(technicianId);
  let startedShift = false;
  if (!shift) {
    shift = await startShift(technicianId, { source: "field", at });
    startedShift = true;
  }

  // One job at a time: a clock still running somewhere else pauses here.
  let pausedOther: ArriveResult["pausedOther"] = null;
  const elsewhere = await openJobSession(technicianId);
  if (elsewhere) {
    const closed = await closeJobSession(elsewhere, at, "paused");
    pausedOther = { visitId: closed.visitId, minutes: closed.minutes ?? 0 };
  }

  const entry = await prisma.timeEntry.create({
    data: { visitId, technicianId, startedAt: at, shiftEntryId: shift.id },
  });
  return { entry, startedShift, shift, pausedOther };
}

export interface CloseJobResult {
  entry: TimeEntry;
  minutes: number;
  /** Everything banked on the visit, flagged entries excluded (rule 5). */
  laborMinutes: number;
  laborHours: number;
  rateSet: boolean;
}

async function endJob(
  visitId: string,
  technicianId: string,
  endedReason: "paused" | "completed" | "clock_out",
  opts: { at?: Date; reason?: string | null } = {},
): Promise<CloseJobResult> {
  const open = await openJobSession(technicianId, visitId);
  if (!open) throw new TimeError("The clock is not running on this job.", 409);
  const at = opts.at ?? new Date();
  const entry = await closeJobSession(open, at, endedReason, opts.reason ?? null);
  const totals = await recomputeVisitLabor(visitId);
  return {
    entry,
    minutes: entry.minutes ?? 0,
    laborMinutes: totals.laborMinutes,
    laborHours: totals.laborHours,
    rateSet: entry.rateApplied != null,
  };
}

/** Pause on a multi-day job — the session closes, the job stays open. */
export function pauseJob(visitId: string, technicianId: string, opts: { at?: Date; reason?: string | null } = {}) {
  return endJob(visitId, technicianId, "paused", opts);
}

/** Complete: the last session of this job for this tech. */
export function completeJob(visitId: string, technicianId: string, opts: { at?: Date; reason?: string | null } = {}) {
  return endJob(visitId, technicianId, "completed", opts);
}

/** Close one session, freezing the rate (rule 3). */
async function closeJobSession(
  entry: TimeEntry,
  endedAt: Date,
  endedReason: "paused" | "completed" | "clock_out" | "manual",
  note?: string | null,
): Promise<TimeEntry> {
  const rate = entry.technicianId ? await currentRate(entry.technicianId) : null;
  return prisma.timeEntry.update({
    where: { id: entry.id },
    data: {
      endedAt,
      minutes: minutesBetween(entry.startedAt, endedAt),
      endedReason,
      rateApplied: rate,
      ...(note ? { note } : {}),
    },
  });
}

/**
 * Visit.laborHours is what job profitability's labor line reads, so it is kept
 * as the sum of CLOSED, COUNTING sessions — exactly as the old clock-out did,
 * minus anything flagged and unanswered (rule 5).
 */
export async function recomputeVisitLabor(visitId: string): Promise<{ laborMinutes: number; laborHours: number }> {
  const total = await prisma.timeEntry.aggregate({
    where: { visitId, endedAt: { not: null }, OR: COUNTS.OR },
    _sum: { minutes: true },
  });
  const laborMinutes = Math.round(total._sum?.minutes ?? 0);
  const laborHours = Math.round((laborMinutes / 60) * 100) / 100;
  await prisma.visit.update({ where: { id: visitId }, data: { laborHours } });
  return { laborMinutes, laborHours };
}

// ─── Rule 5: the runaway sweep ───────────────────────────────────────────────

export interface FlaggedEntry {
  kind: "shift" | "job";
  id: string;
  technicianId: string | null;
  visitId: string | null;
  startedAt: string;
  hoursOpen: number;
  /**
   * Whose job it was: "Mike Corcoran — Diagnostic, 1007 Alpaca Dr". Kyle,
   * 2026-09-11: "it says job started but doesn't say which job." Nobody can
   * remember when they left a site they cannot name.
   */
  jobLabel: string | null;
}

/**
 * Cron sweep. Anything open longer than the cutoff is stamped flaggedAt: it
 * STOPS ACCRUING (every total filters it out), and the field app's main screen
 * asks the technician to confirm the real end time.
 */
export async function flagRunaways(opts: { hours?: number; now?: Date } = {}): Promise<{ shifts: number; sessions: number }> {
  const hours = opts.hours ?? RUNAWAY_HOURS;
  const now = opts.now ?? new Date();
  const cutoff = new Date(now.getTime() - hours * 60 * MINUTE);

  const [shifts, sessions] = await Promise.all([
    prisma.shiftEntry.findMany({
      where: { endedAt: null, flaggedAt: null, startedAt: { lt: cutoff } },
      select: { id: true, technicianId: true, startedAt: true },
    }),
    prisma.timeEntry.findMany({
      where: { endedAt: null, flaggedAt: null, startedAt: { lt: cutoff } },
      select: { id: true, technicianId: true, visitId: true, startedAt: true },
    }),
  ]);
  if (shifts.length === 0 && sessions.length === 0) return { shifts: 0, sessions: 0 };

  if (shifts.length > 0) {
    await prisma.shiftEntry.updateMany({ where: { id: { in: shifts.map((s) => s.id) } }, data: { flaggedAt: now } });
  }
  if (sessions.length > 0) {
    await prisma.timeEntry.updateMany({ where: { id: { in: sessions.map((s) => s.id) } }, data: { flaggedAt: now } });
  }
  logSystemEvent(
    "warn",
    "time",
    `Flagged ${shifts.length} shift(s) and ${sessions.length} job session(s) open past ${hours} hours — they stop accruing until the end time is confirmed`,
    { shiftIds: shifts.map((s) => s.id), sessionIds: sessions.map((s) => s.id), hours },
  );
  return { shifts: shifts.length, sessions: sessions.length };
}

/** Flagged and still unanswered, for the field app's red banner and the Team tab. */
export async function flaggedFor(technicianId: string, now: Date = new Date()): Promise<FlaggedEntry[]> {
  const [shifts, sessions] = await Promise.all([
    prisma.shiftEntry.findMany({
      where: { technicianId, flaggedAt: { not: null }, confirmedAt: null },
      orderBy: { startedAt: "asc" },
    }),
    prisma.timeEntry.findMany({
      where: { technicianId, flaggedAt: { not: null }, confirmedAt: null },
      orderBy: { startedAt: "asc" },
      include: {
        visit: {
          select: {
            jobType: true, purpose: true,
            customer: { select: { name: true } },
            property: { select: { addressLine1: true, city: true } },
          },
        },
      },
    }),
  ]);
  const open = (startedAt: Date) => Math.round(((now.getTime() - startedAt.getTime()) / (60 * MINUTE)) * 10) / 10;
  return [
    ...shifts.map((s): FlaggedEntry => ({
      kind: "shift", id: s.id, technicianId: s.technicianId, visitId: null,
      startedAt: s.startedAt.toISOString(), hoursOpen: open(s.startedAt), jobLabel: null,
    })),
    ...sessions.map((s): FlaggedEntry => ({
      kind: "job", id: s.id, technicianId: s.technicianId, visitId: s.visitId,
      startedAt: s.startedAt.toISOString(), hoursOpen: open(s.startedAt),
      jobLabel: [
        s.visit?.customer?.name,
        s.visit?.jobType || s.visit?.purpose,
        [s.visit?.property?.addressLine1, s.visit?.property?.city].filter(Boolean).join(", ") || null,
      ].filter(Boolean).join(" — ") || null,
    })),
  ].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

/** The answer to rule 5's question: close the flagged entry at the real time. */
export async function confirmEntry(
  kind: "shift" | "job",
  id: string,
  input: { endedAt: Date; actor: string; reason: string },
): Promise<ShiftEntry | TimeEntry> {
  if (kind === "shift") {
    const before = await prisma.shiftEntry.findUnique({ where: { id } });
    if (!before) throw new TimeError("Shift not found.", 404);
    if (!before.flaggedAt) throw new TimeError("That shift is not flagged — edit it instead.", 400);
    assertRealEnd(before.startedAt, input.endedAt);
    const rate = before.rateApplied ?? (await currentRate(before.technicianId));
    const after = await prisma.shiftEntry.update({
      where: { id },
      data: {
        endedAt: input.endedAt,
        minutes: minutesBetween(before.startedAt, input.endedAt),
        rateApplied: rate,
        confirmedAt: new Date(),
      },
    });
    await writeTimeEdit("shift", after.id, null, input.actor, input.reason, before, after);
    return after;
  }
  const before = await prisma.timeEntry.findUnique({ where: { id } });
  if (!before) throw new TimeError("Job session not found.", 404);
  if (!before.flaggedAt) throw new TimeError("That session is not flagged — edit it instead.", 400);
  assertRealEnd(before.startedAt, input.endedAt);
  const rate = before.rateApplied ?? (before.technicianId ? await currentRate(before.technicianId) : null);
  const after = await prisma.timeEntry.update({
    where: { id },
    data: {
      endedAt: input.endedAt,
      minutes: minutesBetween(before.startedAt, input.endedAt),
      endedReason: before.endedReason ?? "manual",
      rateApplied: rate,
      confirmedAt: new Date(),
    },
  });
  await writeTimeEdit("job", null, after.id, input.actor, input.reason, before, after);
  await recomputeVisitLabor(after.visitId);
  return after;
}

function assertRealEnd(startedAt: Date, endedAt: Date): void {
  if (endedAt.getTime() <= startedAt.getTime()) throw new TimeError("The end time has to come after the start.", 400);
  if (endedAt.getTime() > Date.now() + 5 * MINUTE) throw new TimeError("That end time is in the future.", 400);
}

// ─── Rule 4: edits with a reason and a trail ─────────────────────────────────

async function writeTimeEdit(
  kind: "shift" | "job",
  shiftEntryId: string | null,
  timeEntryId: string | null,
  actor: string,
  reason: string,
  before: unknown,
  after: unknown,
): Promise<void> {
  await prisma.timeEdit.create({
    data: {
      kind,
      shiftEntryId,
      timeEntryId,
      actor,
      reason,
      beforeJson: JSON.stringify(before),
      afterJson: JSON.stringify(after),
    },
  });
}

export interface TimeEditInput {
  startedAt?: Date;
  endedAt?: Date | null;
  note?: string | null;
  actor: string;
  reason: string;
}

export async function editShift(id: string, input: TimeEditInput): Promise<ShiftEntry> {
  const before = await prisma.shiftEntry.findUnique({ where: { id } });
  if (!before) throw new TimeError("Shift not found.", 404);
  const startedAt = input.startedAt ?? before.startedAt;
  const endedAt = input.endedAt === undefined ? before.endedAt : input.endedAt;
  if (endedAt && endedAt.getTime() <= startedAt.getTime()) {
    throw new TimeError("The end time has to come after the start.", 400);
  }
  // Rule 3: a rate already frozen stays frozen. Only a newly closed entry takes
  // today's rate — a raise changes tomorrow, never last month.
  const rateApplied = endedAt
    ? before.rateApplied ?? (await currentRate(before.technicianId))
    : null;
  const after = await prisma.shiftEntry.update({
    where: { id },
    data: {
      startedAt,
      endedAt,
      minutes: endedAt ? minutesBetween(startedAt, endedAt) : null,
      rateApplied,
      ...(input.note !== undefined ? { note: input.note } : {}),
      // A hand-corrected entry has been answered for (rule 5).
      ...(before.flaggedAt && endedAt ? { confirmedAt: new Date() } : {}),
    },
  });
  await writeTimeEdit("shift", id, null, input.actor, input.reason, before, after);
  return after;
}

export async function editJobSession(id: string, input: TimeEditInput): Promise<TimeEntry> {
  const before = await prisma.timeEntry.findUnique({ where: { id } });
  if (!before) throw new TimeError("Job session not found.", 404);
  const startedAt = input.startedAt ?? before.startedAt;
  const endedAt = input.endedAt === undefined ? before.endedAt : input.endedAt;
  if (endedAt && endedAt.getTime() <= startedAt.getTime()) {
    throw new TimeError("The end time has to come after the start.", 400);
  }
  const rateApplied = endedAt
    ? before.rateApplied ?? (before.technicianId ? await currentRate(before.technicianId) : null)
    : null;
  const after = await prisma.timeEntry.update({
    where: { id },
    data: {
      startedAt,
      endedAt,
      minutes: endedAt ? minutesBetween(startedAt, endedAt) : null,
      rateApplied,
      ...(endedAt && !before.endedReason ? { endedReason: "manual" } : {}),
      ...(input.note !== undefined ? { note: input.note } : {}),
      ...(before.flaggedAt && endedAt ? { confirmedAt: new Date() } : {}),
    },
  });
  await writeTimeEdit("job", null, id, input.actor, input.reason, before, after);
  await recomputeVisitLabor(after.visitId);
  return after;
}

export async function deleteShift(id: string, input: { actor: string; reason: string }): Promise<void> {
  const before = await prisma.shiftEntry.findUnique({ where: { id } });
  if (!before) throw new TimeError("Shift not found.", 404);
  await writeTimeEdit("shift", id, null, input.actor, input.reason, before, { deleted: true });
  await prisma.shiftEntry.delete({ where: { id } });
}

export async function deleteJobSession(id: string, input: { actor: string; reason: string }): Promise<void> {
  const before = await prisma.timeEntry.findUnique({ where: { id } });
  if (!before) throw new TimeError("Job session not found.", 404);
  await writeTimeEdit("job", null, id, input.actor, input.reason, before, { deleted: true });
  await prisma.timeEntry.delete({ where: { id } });
  await recomputeVisitLabor(before.visitId);
}

// ─── Office-entered time ─────────────────────────────────────────────────────

export async function createShift(input: {
  technicianId: string;
  startedAt: Date;
  endedAt?: Date | null;
  note?: string | null;
  source?: "field" | "office";
}): Promise<ShiftEntry> {
  if (input.endedAt && input.endedAt.getTime() <= input.startedAt.getTime()) {
    throw new TimeError("The end time has to come after the start.", 400);
  }
  const rate = input.endedAt ? await currentRate(input.technicianId) : null;
  return prisma.shiftEntry.create({
    data: {
      technicianId: input.technicianId,
      startedAt: input.startedAt,
      endedAt: input.endedAt ?? null,
      minutes: input.endedAt ? minutesBetween(input.startedAt, input.endedAt) : null,
      rateApplied: rate,
      source: input.source ?? "office",
      note: input.note ?? null,
    },
  });
}

export async function createJobSession(input: {
  visitId: string;
  technicianId: string;
  startedAt: Date;
  endedAt?: Date | null;
  note?: string | null;
}): Promise<TimeEntry> {
  if (input.endedAt && input.endedAt.getTime() <= input.startedAt.getTime()) {
    throw new TimeError("The end time has to come after the start.", 400);
  }
  const rate = input.endedAt ? await currentRate(input.technicianId) : null;
  const entry = await prisma.timeEntry.create({
    data: {
      visitId: input.visitId,
      technicianId: input.technicianId,
      startedAt: input.startedAt,
      endedAt: input.endedAt ?? null,
      minutes: input.endedAt ? minutesBetween(input.startedAt, input.endedAt) : null,
      endedReason: input.endedAt ? "manual" : null,
      rateApplied: rate,
      note: input.note ?? null,
    },
  });
  await recomputeVisitLabor(input.visitId);
  return entry;
}

// ─── Rule 8: the workweek ────────────────────────────────────────────────────

/** Monday 00:00 local through Sunday 23:59:59.999 local — the fixed pay period. */
export function weekOf(date: Date): { start: Date; end: Date } {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  // getDay(): 0 = Sunday. Monday is the first day of the pay week.
  const shift = (start.getDay() + 6) % 7;
  start.setDate(start.getDate() - shift);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 6);
  end.setHours(23, 59, 59, 999);
  return { start, end };
}

export interface PayrollEntryView {
  kind: "shift" | "job";
  id: string;
  startedAt: string;
  endedAt: string | null;
  minutes: number | null;
  /**
   * The rate this entry is paid at. Frozen on the entry when the technician had
   * a rate at the time it closed; otherwise the technician's CURRENT rate, so
   * that work recorded before a rate existed is not worth nothing forever
   * (Kyle, 2026-09-11: "No labor or pay tracked after pay and commissions were
   * set."). Null only when no rate has ever been set.
   */
  rateApplied: number | null;
  /** True when the rate came off the entry, false when it is the current rate. */
  rateFrozen?: boolean;
  /** How the minutes split once the week crossed 40 (rule 8, in the order worked). */
  regularMinutes: number;
  overtimeMinutes: number;
  /** regular pay + the 0.5× premium this entry carries; null when no rate is set. */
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

export interface PayrollWeek {
  technicianId: string;
  technicianName: string;
  weekStart: string;
  weekEnd: string;
  shiftMinutes: number;
  jobMinutes: number;
  /**
   * Job minutes that fell outside every shift and are paid anyway (the payroll
   * floor). Nonzero means the day clock was missed — worth showing so it gets
   * fixed, but never a reason to withhold pay.
   */
  impliedMinutes: number;
  /** Rule 2: paid time − job time. Company overhead, never a job cost. */
  unbilledMinutes: number;
  regularMinutes: number;
  overtimeMinutes: number;
  /** The technician's CURRENT rate, or null (rule 6). */
  rate: number | null;
  rateSet: boolean;
  /** Straight time on every hour worked, at each entry's own rate. */
  regularPay: number;
  /** The extra 0.5× on the hours past 40 only (1.5× = regularPay's straight time + this). */
  overtimePremium: number;
  commissions: number;
  total: number;
  openEntries: number;
  flagged: FlaggedEntry[];
  shifts: PayrollEntryView[];
  sessions: PayrollEntryView[];
  commissionRows: Array<{
    id: string; visitId: string | null; visitLabel: string | null; basis: string;
    percent: number | null; amount: number; note: string | null; reason: string | null;
    earnedAt: string; paidAt: string | null;
  }>;
}

/** [fromMs, toMs], half-open, used only for the payroll-floor arithmetic below. */
type Interval = [number, number];

/** One stretch of payable time: a closed shift, or job time no shift covered. */
export interface PayableSegment {
  /** The ShiftEntry id, or null when this is job time outside every shift. */
  shiftId: string | null;
  startedAt: number;
  minutes: number;
  rateApplied: number | null;
}

/** The fields the payroll math reads off a ShiftEntry or TimeEntry row. */
export interface PayableEntry {
  id: string;
  startedAt: Date;
  endedAt: Date | null;
  minutes: number | null;
  rateApplied: number | null;
  flaggedAt: Date | null;
  confirmedAt: Date | null;
}

/**
 * Rule 5 as a predicate on a loaded row (the Prisma-filter twin is COUNTS
 * above): closed, with minutes, and either never flagged or answered for.
 */
export function entryCounts(e: Pick<PayableEntry, "flaggedAt" | "confirmedAt" | "endedAt" | "minutes">): boolean {
  return e.endedAt != null && e.minutes != null && (e.flaggedAt == null || e.confirmedAt != null);
}

/**
 * The payroll floor (2026-09-11). A payable segment is a closed shift, PLUS any
 * job time that fell outside every shift. A tech who works a logged job but
 * never punched the day clock still gets paid for those hours — without the
 * floor his week reads zero pay even with a rate on file, which is exactly what
 * Kyle saw: "No labor or pay tracked after pay and commissions were set."
 *
 * Job time INSIDE a shift adds nothing: it is already paid by the shift (rule 1
 * — job time sits inside the shift). Shift hours + job hours would pay the same
 * minutes twice; this is the one place that arithmetic lives, and the Team week
 * and the P&L (services/payrollLedger.ts) both read it.
 *
 * `fallbackRate` is the technician's CURRENT rate, used only for an entry that
 * closed before any rate existed (Kyle, 2026-09-11) — a frozen rate always wins.
 */
export function payableSegments(
  shiftRows: PayableEntry[],
  sessionRows: PayableEntry[],
  fallbackRate: number | null,
): PayableSegment[] {
  const shiftWindows = mergeIntervals(
    shiftRows.filter(entryCounts).map((s) => [s.startedAt.getTime(), s.endedAt!.getTime()] as Interval),
  );
  return [
    ...shiftRows.filter(entryCounts).map((s) => ({
      shiftId: s.id,
      startedAt: s.startedAt.getTime(),
      minutes: s.minutes ?? 0,
      rateApplied: s.rateApplied ?? fallbackRate,
    })),
    ...sessionRows.filter(entryCounts).flatMap((e) =>
      subtractIntervals([e.startedAt.getTime(), e.endedAt!.getTime()], shiftWindows).map(([from, to]) => ({
        shiftId: null,
        startedAt: from,
        minutes: Math.round((to - from) / 60_000),
        rateApplied: e.rateApplied ?? fallbackRate,
      })),
    ),
  ]
    .filter((seg) => seg.minutes > 0)
    .sort((a, b) => a.startedAt - b.startedAt);
}

/** A segment after the 40-hour walk: how its minutes split, and what it pays. */
export interface AttributedSegment extends PayableSegment {
  regularMinutes: number;
  overtimeMinutes: number;
  /** regular pay + the 0.5× premium on this segment's overtime minutes; 0 when no rate is set. */
  pay: number;
  /** The premium alone, so a caller can report it apart from straight time. */
  overtimePremium: number;
}

export interface WorkweekAttribution {
  regularMinutes: number;
  overtimeMinutes: number;
  /** Straight time on EVERY minute worked, at each segment's own rate — UNROUNDED; callers round at the edge. */
  regularPay: number;
  /** The extra 0.5× on the minutes past 40 only — UNROUNDED. */
  overtimePremium: number;
  segments: AttributedSegment[];
}

/**
 * Rule 8, the attribution. Walk ONE WORKWEEK's payable segments in the order
 * they were worked; everything past the 40-hour line is overtime, so the premium
 * rides the hours that crossed it — the long job carries it, not an average.
 * Each segment pays at ITS OWN frozen rate (rule 3). Pure: the caller decides
 * which week's segments these are, and the week must be whole — a week cut at a
 * month or year boundary would put the 40-hour line in the wrong place.
 */
export function attributeWorkweek(segments: PayableSegment[]): WorkweekAttribution {
  let running = 0;
  let regularMinutes = 0;
  let overtimeMinutes = 0;
  let regularPay = 0;
  let overtimePremium = 0;
  const out: AttributedSegment[] = [];
  for (const seg of [...segments].sort((a, b) => a.startedAt - b.startedAt)) {
    const reg = Math.max(0, Math.min(seg.minutes, OVERTIME_THRESHOLD_MINUTES - running));
    const ot = seg.minutes - reg;
    running += seg.minutes;
    regularMinutes += reg;
    overtimeMinutes += ot;
    let pay = 0;
    let premium = 0;
    if (seg.rateApplied != null) {
      // 1.5× on an overtime hour is its straight time PLUS the 0.5× premium.
      // Before 2026-09-21 the straight time on the hours past 40 was dropped
      // (regularPay covered the first 40 only), so a 46-hour week at $20 read
      // $860 while its own shift rows summed to $980.
      const straight = ((reg + ot) / 60) * seg.rateApplied;
      premium = (ot / 60) * seg.rateApplied * (OVERTIME_MULTIPLIER - 1);
      pay = straight + premium;
      regularPay += straight;
      overtimePremium += premium;
    }
    out.push({ ...seg, regularMinutes: reg, overtimeMinutes: ot, pay, overtimePremium: premium });
  }
  return { regularMinutes, overtimeMinutes, regularPay, overtimePremium, segments: out };
}

function mergeIntervals(spans: Interval[]): Interval[] {
  const sorted = [...spans].filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]);
  const out: Interval[] = [];
  for (const span of sorted) {
    const last = out[out.length - 1];
    if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
    else out.push([...span]);
  }
  return out;
}

/** The parts of `span` that no interval in `covers` (already merged) overlaps. */
function subtractIntervals(span: Interval, covers: Interval[]): Interval[] {
  let [cursor, end] = span;
  const gaps: Interval[] = [];
  for (const [from, to] of covers) {
    if (to <= cursor) continue;
    if (from >= end) break;
    if (from > cursor) gaps.push([cursor, from]);
    cursor = Math.max(cursor, to);
    if (cursor >= end) break;
  }
  if (cursor < end) gaps.push([cursor, end]);
  return gaps;
}

export async function payrollForWeek(technicianId: string, weekStart: Date): Promise<PayrollWeek> {
  const { start, end } = weekOf(weekStart);
  const tech = await prisma.technician.findUnique({
    where: { id: technicianId },
    select: { id: true, name: true, hourlyRate: true },
  });
  if (!tech) throw new TimeError("Technician not found.", 404);

  const [shiftRows, sessionRows, commissionRows, flagged] = await Promise.all([
    prisma.shiftEntry.findMany({
      where: { technicianId, startedAt: { gte: start, lte: end } },
      orderBy: { startedAt: "asc" },
    }),
    // Hours on a test job are practice, not payroll — they must not become real
    // money through the floor below (Kyle, 2026-09-11: "No incorporation into
    // financial tracking at all.").
    prisma.timeEntry.findMany({
      where: { technicianId, startedAt: { gte: start, lte: end }, ...EXCLUDE_TEST_CUSTOMER_VIA_VISIT },
      orderBy: { startedAt: "asc" },
      include: {
        visit: {
          select: {
            id: true, jobType: true, purpose: true,
            customer: { select: { name: true } },
            property: { select: { addressLine1: true } },
          },
        },
      },
    }),
    prisma.commission.findMany({
      where: { technicianId, earnedAt: { gte: start, lte: end }, ...NOT_VOID_COMMISSION, ...EXCLUDE_TEST_VISIT },
      orderBy: { earnedAt: "asc" },
      include: {
        visit: { select: { id: true, customer: { select: { name: true } }, property: { select: { addressLine1: true } } } },
      },
    }),
    flaggedFor(technicianId),
  ]);

  const counts = entryCounts;

  // The payroll floor and the 40-hour walk — the SAME two functions the P&L's
  // payroll line runs (services/payrollLedger.ts), so the Team week and the
  // company total can never disagree about what a week pays.
  const segments = payableSegments(shiftRows, sessionRows, tech.hourlyRate);
  const walk = attributeWorkweek(segments);
  const { regularMinutes, overtimeMinutes } = walk;
  let regularPay = walk.regularPay;
  let overtimePremium = walk.overtimePremium;
  /** shift id → how that shift's minutes landed either side of the 40-hour line. */
  const split = new Map<string, { reg: number; ot: number }>();
  for (const seg of walk.segments) {
    if (seg.shiftId) split.set(seg.shiftId, { reg: seg.regularMinutes, ot: seg.overtimeMinutes });
  }

  /** Job minutes no shift covered — paid, and reported so the gap is visible. */
  const impliedMinutes = segments.reduce((sum, seg) => sum + (seg.shiftId ? 0 : seg.minutes), 0);

  const shifts: PayrollEntryView[] = shiftRows.map((s) => {
    const { reg, ot } = split.get(s.id) ?? { reg: 0, ot: 0 };
    const rate = s.rateApplied ?? tech.hourlyRate;
    return {
      kind: "shift",
      id: s.id,
      startedAt: s.startedAt.toISOString(),
      endedAt: s.endedAt?.toISOString() ?? null,
      minutes: s.minutes,
      rateApplied: rate,
      rateFrozen: s.rateApplied != null,
      regularMinutes: reg,
      overtimeMinutes: ot,
      pay: rate == null ? null : round2((reg / 60) * rate + (ot / 60) * rate * OVERTIME_MULTIPLIER),
      source: s.source,
      note: s.note,
      flagged: s.flaggedAt != null,
      confirmed: s.confirmedAt != null,
      open: s.endedAt == null,
    };
  });

  const sessions: PayrollEntryView[] = sessionRows.map((e) => ({
    kind: "job",
    id: e.id,
    startedAt: e.startedAt.toISOString(),
    endedAt: e.endedAt?.toISOString() ?? null,
    minutes: e.minutes,
    rateApplied: e.rateApplied ?? tech.hourlyRate,
    rateFrozen: e.rateApplied != null,
    regularMinutes: counts(e) ? e.minutes ?? 0 : 0,
    overtimeMinutes: 0,
    pay: (e.rateApplied ?? tech.hourlyRate) != null && e.minutes != null
      ? round2((e.minutes / 60) * (e.rateApplied ?? tech.hourlyRate)!)
      : null,
    note: e.note,
    visitId: e.visitId,
    visitLabel: e.visit
      ? `${e.visit.customer.name} — ${e.visit.property.addressLine1}`
      : e.visitId,
    endedReason: e.endedReason,
    flagged: e.flaggedAt != null,
    confirmed: e.confirmedAt != null,
    open: e.endedAt == null,
  }));

  const shiftMinutes = shiftRows.filter(counts).reduce((sum, s) => sum + (s.minutes ?? 0), 0);
  const jobMinutes = sessionRows.filter(counts).reduce((sum, s) => sum + (s.minutes ?? 0), 0);
  const commissions = round2(commissionRows.reduce((sum, c) => sum + c.amount, 0));

  regularPay = round2(regularPay);
  overtimePremium = round2(overtimePremium);

  return {
    technicianId: tech.id,
    technicianName: tech.name,
    weekStart: start.toISOString(),
    weekEnd: end.toISOString(),
    shiftMinutes,
    jobMinutes,
    impliedMinutes,
    // Rule 2, measured against the payroll floor: paid time minus job time. Job
    // time outside a shift now raises the floor instead of going unpaid, so this
    // can no longer go negative on its own.
    unbilledMinutes: Math.max(0, shiftMinutes + impliedMinutes - jobMinutes),
    regularMinutes,
    overtimeMinutes,
    rate: tech.hourlyRate ?? null,
    rateSet: tech.hourlyRate != null,
    regularPay,
    overtimePremium,
    commissions,
    total: round2(regularPay + overtimePremium + commissions),
    openEntries:
      shiftRows.filter((s) => s.endedAt == null).length + sessionRows.filter((s) => s.endedAt == null).length,
    flagged,
    shifts,
    sessions,
    commissionRows: commissionRows.map((c) => ({
      id: c.id,
      visitId: c.visitId,
      visitLabel: c.visit ? `${c.visit.customer.name} — ${c.visit.property.addressLine1}` : null,
      basis: c.basis,
      percent: c.percent,
      amount: c.amount,
      note: c.note,
      reason: c.reason,
      earnedAt: c.earnedAt.toISOString(),
      paidAt: c.paidAt?.toISOString() ?? null,
    })),
  };
}

// ─── The job's own time, for the Jobs tab ────────────────────────────────────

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
    /** True when a counted session of theirs closed with no rate — `cost` is then partial or null. */
    rateMissing: boolean;
    assigned: boolean;
  }>;
  sessions: PayrollEntryView[];
  totalMinutes: number;
  totalHours: number;
  /** Null when any counted session has no rate — the surface says "rate not set". */
  laborCost: number | null;
  anyRateMissing: boolean;
}

export async function jobTime(visitId: string): Promise<JobTimeView> {
  // The consultation's sessions count on the job it won (Kyle, 2026-09-21) — the one chain
  // rule (jobCosting.costChainVisitIds); with Complete work now the chain is the job alone.
  const chain = await costChainVisitIds(visitId);
  const [rows, assignments] = await Promise.all([
    prisma.timeEntry.findMany({ where: { visitId: { in: chain } }, orderBy: { startedAt: "asc" } }),
    prisma.visitAssignment.findMany({
      where: { visitId },
      include: { technician: { select: { id: true, name: true, hourlyRate: true } } },
    }),
  ]);
  const techIds = [...new Set(rows.map((r) => r.technicianId).filter((id): id is string => Boolean(id)))];
  const techs = techIds.length === 0
    ? []
    : await prisma.technician.findMany({ where: { id: { in: techIds } }, select: { id: true, name: true, hourlyRate: true } });
  const nameById = new Map<string, { name: string; hourlyRate: number | null }>();
  for (const t of techs) nameById.set(t.id, { name: t.name, hourlyRate: t.hourlyRate });
  for (const a of assignments) nameById.set(a.technician.id, { name: a.technician.name, hourlyRate: a.technician.hourlyRate });

  const counts = (e: typeof rows[number]) =>
    e.endedAt != null && e.minutes != null && (e.flaggedAt == null || e.confirmedAt != null);

  const perTech = new Map<string, { minutes: number; cost: number; missing: boolean }>();
  let totalMinutes = 0;
  let laborCost = 0;
  let anyRateMissing = false;
  for (const r of rows) {
    if (!counts(r)) continue;
    const mins = r.minutes ?? 0;
    totalMinutes += mins;
    const key = r.technicianId ?? "unassigned";
    const bucket = perTech.get(key) ?? { minutes: 0, cost: 0, missing: false };
    bucket.minutes += mins;
    if (r.rateApplied == null) {
      bucket.missing = true;
      anyRateMissing = true;
    } else {
      bucket.cost += (mins / 60) * r.rateApplied;
      laborCost += (mins / 60) * r.rateApplied;
    }
    perTech.set(key, bucket);
  }
  // Assigned techs with no hours yet still belong on the job's list.
  for (const a of assignments) if (!perTech.has(a.technicianId)) perTech.set(a.technicianId, { minutes: 0, cost: 0, missing: false });

  const assignedIds = new Set(assignments.map((a) => a.technicianId));
  return {
    visitId,
    technicians: [...perTech.entries()].map(([technicianId, b]) => {
      const t = nameById.get(technicianId);
      return {
        technicianId,
        name: t?.name ?? (technicianId === "unassigned" ? "Unattributed (legacy punch)" : technicianId),
        minutes: b.minutes,
        hours: Math.round((b.minutes / 60) * 100) / 100,
        rate: t?.hourlyRate ?? null,
        rateSet: t?.hourlyRate != null,
        cost: b.missing && b.cost === 0 ? null : round2(b.cost),
        rateMissing: b.missing,
        assigned: assignedIds.has(technicianId),
      };
    }),
    sessions: rows.map((e) => ({
      kind: "job",
      id: e.id,
      startedAt: e.startedAt.toISOString(),
      endedAt: e.endedAt?.toISOString() ?? null,
      minutes: e.minutes,
      rateApplied: e.rateApplied,
      regularMinutes: counts(e) ? e.minutes ?? 0 : 0,
      overtimeMinutes: 0,
      pay: e.rateApplied != null && e.minutes != null ? round2((e.minutes / 60) * e.rateApplied) : null,
      note: e.note,
      visitId: e.visitId,
      visitLabel: nameById.get(e.technicianId ?? "")?.name ?? null,
      endedReason: e.endedReason,
      flagged: e.flaggedAt != null,
      confirmed: e.confirmedAt != null,
      open: e.endedAt == null,
    })),
    totalMinutes,
    totalHours: Math.round((totalMinutes / 60) * 100) / 100,
    laborCost: anyRateMissing && laborCost === 0 ? null : round2(laborCost),
    anyRateMissing,
  };
}

// ─── Rule 7: commission on JOB PROFIT ────────────────────────────────────────

/** Receipt categories and card-spend kinds that ARE job fees (Kyle, 2026-09-11). */
export const FEE_CATEGORIES = ["permit", "inspection"] as const;

/** One technician's labor on the job, at total cost — its own visible row (decision 10). */
export interface CommissionLaborRow {
  technicianId: string;
  name: string;
  hours: number;
  /** Hours × the rate frozen on each session (jobTime's costing); null when a counted session has no rate. */
  wage: number | null;
  rateMissing: boolean;
  /** wage × (1 + employer cost % / 100); null when the wage or the percent is missing. */
  total: number | null;
}

export interface CommissionBasis {
  visitId: string;
  revenue: number | null;
  materialCost: number;
  materialSource: MaterialSource;
  fees: number;
  /**
   * "card": a permit / inspection card charge on the job's P.O.s. "synchrony" (2026-10-09, decision
   * 10): Synchrony's cut on a financed balance the job collected. "stripe" (Unit 6D, decision 10):
   * Stripe's processing fee on one card payment of the job's invoice, read off the payment's own
   * balance transaction (treasury.stripeFeeForSession). Each a fee of the job, shown as its own row
   * so the basis stays "shown rather than asserted".
   */
  feeRows: Array<{ kind: "card" | "synchrony" | "stripe"; id: string; label: string; category: string; amount: number }>;
  /**
   * Card payments whose Stripe fee could NOT be read (not settled yet, key scope, Stripe down) —
   * each with the reason. While any exist `profit` is null: a fee that cannot be read is MISSING,
   * never $0 (rule 6).
   */
  feeProblems: Array<{ paymentId: string; amount: number; reason: string }>;
  /** The financing fee counted into `revenue` (decision 10: "Financing fee counts as revenue"); 0 when none. */
  financingFee: number;
  /** LABOR AT TOTAL COST (Kyle, 2026-10-08) — one row per technician who worked the job's cost chain. */
  laborRows: CommissionLaborRow[];
  /** Sum of the rows' wages; null when any worked row has no rate. */
  laborWage: number | null;
  /** Settings → Payroll "Employer cost on top of wages (%)"; null until Kyle sets it. */
  employerCostPercent: number | null;
  employerCostSet: boolean;
  /** Sum of the rows' totals; 0 with no hours; null when a rate or the employer cost % is missing. */
  laborCost: number | null;
  /** Why `profit` is null, in words for the screen; empty when it computes. */
  missing: string[];
  /**
   * revenue − material − fees − labor at total cost (Kyle, 2026-10-08, decision 10; supersedes the
   * "Labor is NOT subtracted" ruling). May be NEGATIVE — shown as such; the commission is taken on
   * `commissionableProfit`. Null while anything the math needs is missing.
   */
  profit: number | null;
  /** max(0, profit): an underbid job pays no commission and the tech never owes money back. */
  commissionableProfit: number | null;
}

/**
 * The math behind a commission, shown rather than asserted — every term its own
 * row (decision 10, Kyle 2026-10-08):
 *
 *   revenue (+ financing fee) − material − fees (permit/inspection card charges,
 *   Synchrony's cut, Stripe's processing fee per card payment) − labor at total
 *   cost (every tech's hours × frozen rate × (1 + employer cost %)) = profit,
 *   floored at $0 for the commission.
 *
 * Revenue rides the SAME ladder the Jobs tab uses (typed Visit.revenue, else the
 * legacy accepted option, else the signed issued estimate's full bill through
 * fullBillOf), material rides materialCostForJobs and labor rides jobTime —
 * imported, not re-derived, so this can never disagree with the job card.
 */
export async function commissionBasisForJob(visitId: string): Promise<CommissionBasis> {
  const visit = await prisma.visit.findUnique({
    where: { id: visitId },
    select: {
      id: true, revenue: true,
      estimates: { include: { options: true }, orderBy: { createdAt: "desc" } },
    },
  });
  if (!visit) throw new TimeError("Job not found.", 404);

  const issued = await prisma.issuedEstimate.findFirst({
    where: { voidedAt: null, signedAt: { not: null }, OR: [{ jobVisitId: visitId }, { visitId }] },
    orderBy: { createdAt: "desc" },
    include: { options: true, lines: { select: { option: true, materialCost: true } } },
  });

  const { acceptedTotal } = estimateOptionTotal(visit.estimates[0]?.options ?? []);
  const signedRevenue = issued
    ? fullBillOf({
      total: issued.total,
      tripCharge: issued.tripCharge,
      selectedOptions: issued.selectedOptions,
      comboCapJson: issued.comboCapJson,
      discountJson: issued.discountJson,
      warrantyJson: issued.warrantyJson,
      optionsSubtotals: issued.options.map((o) => ({ option: o.option, subtotal: o.subtotal })),
    })
    : null;
  // THE FINANCING FEE IS REVENUE (Kyle, 2026-10-08, decision 10; services/financingFee.ts): the
  // live fee on the signed invoice rides on top of whichever rung answered, the same way GET /jobs,
  // the account summary and job profitability add it.
  const fee = issued ? await activeFinancingFeeFor(prisma, [issued.changeOrderForId ?? issued.id]) : null;
  // The fee less the deposit discount (2026-11-28): what financing adds to the job's revenue.
  const financingFee = fee ? netFeeOf(fee) : 0;
  const base = visit.revenue ?? acceptedTotal ?? signedRevenue ?? null;
  const revenue = base == null ? null : round2(base + financingFee);

  const materials = await materialCostForJobs([{ visitId }]);
  const material = materials.get(visitId)!;

  // Fees = permit and inspection card charges on this job's P.O.s, counted
  // once. The charge is the money (Kyle, 2026-09-19); a permit receipt is proof
  // of a charge, never a fee of its own. The consultation's P.O.s are the
  // job's too (Kyle, 2026-09-21) — the same chain materialCostForJobs walks.
  const spends = await prisma.cardSpend.findMany({
    where: {
      kind: { in: [...FEE_CATEGORIES] },
      status: { not: "ignored" },
      purchaseOrder: { jobId: { in: await costChainVisitIds(visitId) } },
    },
    select: { id: true, merchantName: true, amount: true, kind: true },
  });
  const feeRows: CommissionBasis["feeRows"] = spends.map((s) => ({ kind: "card" as const, id: s.id, label: s.merchantName, category: s.kind, amount: s.amount }));
  // SYNCHRONY'S CUT is a fee of the job (decision 10: "Deducted: ... Synchrony's cut") — one row
  // per live Synchrony payment on the signed invoice, from the figure captured at recording.
  // STRIPE'S PROCESSING FEE on each card payment of the job's invoice is a fee of the job (decision
  // 10: "card processing fees on the job's payments"), read off that payment's own balance
  // transaction — the same figure the P&L's Stripe-fees line reads. A fee that cannot be read is a
  // PROBLEM the basis shows and refuses to compute around — never $0.
  // BOTH come from services/jobProcessingCosts.ts (Kyle, 2026-10-09, ruling 6): the ONE attribution
  // of a payment's processing cost to a job, shared with GET /jobs, the account summary and job
  // profitability, so the commission card and the job card can never disagree about them.
  const processing = (await processingCostsForJobs([{ visitId, rootEstimateId: issued ? issued.changeOrderForId ?? issued.id : null }])).get(visitId)!;
  for (const s of processing.synchronyRows) {
    feeRows.push({ kind: "synchrony" as const, id: s.paymentId, label: `Synchrony's cut${s.planNumber ? ` — Plan ${s.planNumber}` : ""}`, category: "financing", amount: s.amount });
  }
  for (const c of processing.cardFeeRows) {
    const paidOn = c.paidAt ? c.paidAt.toLocaleDateString("en-US") : "";
    feeRows.push({
      kind: "stripe" as const, id: c.paymentId, category: "card_processing", amount: c.fee,
      label: `Card processing fee — $${c.paymentAmount.toFixed(2)} ${c.kind} paid by card${paidOn ? ` ${paidOn}` : ""}${c.refunded ? " (later refunded — Stripe keeps its fee)" : ""}`,
    });
  }
  const feeProblems: CommissionBasis["feeProblems"] = processing.cardFeesPending.map((p) => ({ paymentId: p.paymentId, amount: p.amount, reason: p.reason }));
  const fees = round2(feeRows.reduce((sum, f) => sum + f.amount, 0));

  // LABOR AT TOTAL COST (Kyle, 2026-10-08, decision 10). Hours and wages are jobTime's own costing —
  // every session on the cost chain at the rate frozen when it closed (rule 3: that IS what the
  // hours cost) — never re-derived here. On top of the wage rides the employer cost % from Settings
  // (payrollSettings.ts). A missing rate or a missing percent is MISSING, never $0 (rule 6); with
  // no hours on the job there is nothing to burden and labor is $0 whatever the percent.
  const [time, employerCostPercent] = await Promise.all([jobTime(visitId), getEmployerCostPercent()]);
  const employerCostSet = employerCostPercent != null;
  const missing: string[] = [];
  const laborRows: CommissionLaborRow[] = time.technicians
    .filter((t) => t.minutes > 0)
    .map((t) => {
      const wage = t.rateMissing ? null : round2(t.cost ?? 0);
      if (t.rateMissing) missing.push(`${t.name} has hours on this job with no hourly rate set`);
      const total = wage == null || !employerCostSet ? null : round2(wage * (1 + employerCostPercent / 100));
      return { technicianId: t.technicianId, name: t.name, hours: t.hours, wage, rateMissing: t.rateMissing, total };
    });
  const anyWageMissing = laborRows.some((r) => r.wage == null);
  const laborWage = anyWageMissing ? null : round2(laborRows.reduce((s, r) => s + (r.wage ?? 0), 0));
  if (laborWage != null && laborWage > 0 && !employerCostSet) {
    missing.push("employer cost % not set — Settings → Payroll → \"Employer cost on top of wages (%)\"");
  }
  const laborCost = laborWage == null
    ? null
    : laborWage === 0
      ? 0
      : employerCostSet ? round2(laborRows.reduce((s, r) => s + (r.total ?? 0), 0)) : null;

  for (const fp of feeProblems) missing.push(`the card processing fee on the $${fp.amount.toFixed(2)} card payment could not be read: ${fp.reason}`);
  // HOURS STILL PENDING ARE MISSING, NEVER $0 (review finding, 2026-10-09). jobTime's counts() keeps
  // a session still running (no end) and a runaway-flagged session nobody has confirmed OUT of the
  // labor rows — right for the hours ledger, but silent here: the profit would read too high and
  // "Record commission" would be live while a tech is still clocked in. Each one is named, so the
  // profit stays null until the hours settle (rule 6: anything missing is said in words).
  const pendingSessions: string[] = [];
  for (const s of time.sessions) {
    const who = s.visitLabel ?? "A technician";
    if (s.open) pendingSessions.push(`${who} is still clocked in on this job — the hours are not final`);
    else if (s.flagged && !s.confirmed) pendingSessions.push(`${who} has a flagged session on this job awaiting confirmation`);
  }
  for (const p of new Set(pendingSessions)) missing.push(p);
  if (revenue == null) missing.unshift("no revenue is recorded on this job yet");

  const profit = revenue == null || laborCost == null || feeProblems.length > 0 || pendingSessions.length > 0
    ? null
    : round2(revenue - material.materialCost - fees - laborCost);

  return {
    visitId,
    revenue,
    materialCost: material.materialCost,
    materialSource: material.materialSource,
    fees,
    feeRows,
    feeProblems,
    financingFee,
    laborRows,
    laborWage,
    employerCostPercent,
    employerCostSet,
    laborCost,
    missing,
    profit,
    commissionableProfit: profit == null ? null : Math.max(0, profit),
  };
}

export interface CommissionQuote extends CommissionBasis {
  technicianId: string;
  percent: number | null;
  percentSet: boolean;
  /** percent × profit, or null when the percent was never typed (rule 6's sibling). */
  amount: number | null;
}

/**
 * What this job would pay the technician at their hand-entered percentage.
 * Never invents a percentage: with none on file the amount is null and the
 * surface says so.
 */
export async function commissionForJob(visitId: string, technicianId: string, percentOverride?: number | null): Promise<CommissionQuote> {
  const basis = await commissionBasisForJob(visitId);
  const tech = await prisma.technician.findUnique({
    where: { id: technicianId },
    select: { commissionPercent: true },
  });
  if (!tech) throw new TimeError("Technician not found.", 404);
  const percent = percentOverride ?? tech.commissionPercent ?? null;
  return {
    ...basis,
    technicianId,
    percent,
    percentSet: percent != null,
    // A job that lost money pays no commission; it never claws one back (decision 10: floored at $0).
    amount: percent == null || basis.commissionableProfit == null ? null : round2(basis.commissionableProfit * (percent / 100)),
  };
}
