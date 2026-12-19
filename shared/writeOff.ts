/**
 * Write off an invoice balance (Grok team request, Kyle-approved 2026-12-13; plan
 * .claude/plans/2026-12-13-write-off-balance.md).
 *
 * A write-off closes an uncollectible balance WITHOUT counting as money: it is stored as a Payment
 * row with method "write_off", the same non-money pattern the retired 3% "discount" rows used. ONE
 * definition of the method word and of the fixed reason list, shared by the server (the route, the
 * stored text) and the CRM (the form, the row), so the two can never drift.
 *
 * The stored reason is the DISPLAY text: the list's label ("Small balance"), or "Other — <what the
 * person typed>". The row reads "Written off $4.87 · Small balance · 12/13/2026 · by Kyle".
 */

/** Payment.method of a write-off row. */
export const WRITE_OFF_METHOD = "write_off" as const;

export const WRITE_OFF_REASONS = [
  { key: "uncollectible", label: "Uncollectible" },
  { key: "customer_dispute", label: "Customer dispute" },
  { key: "small_balance", label: "Small balance" },
  { key: "courtesy", label: "Courtesy" },
  { key: "other", label: "Other" },
] as const;

export type WriteOffReasonKey = (typeof WRITE_OFF_REASONS)[number]["key"];

export const WRITE_OFF_REASON_KEYS = WRITE_OFF_REASONS.map((r) => r.key) as [WriteOffReasonKey, ...WriteOffReasonKey[]];

/** The "Other" text and the optional note are bounded like every other free-text field on a payment. */
export const WRITE_OFF_OTHER_MAX = 120;
export const WRITE_OFF_NOTE_MAX = 500;

/** What a closed-by-write-off invoice reads where "Paid in full" would otherwise show. */
export const CLOSED_WRITTEN_OFF_LABEL = "Closed — written off";

/** Is this Payment row a write-off? (method is the only marker.) */
export function isWriteOffMethod(method: string | null | undefined): boolean {
  return method === WRITE_OFF_METHOD;
}

/**
 * The text stored and shown for a chosen reason. "Other" needs the person's own words; every other
 * reason is the list's label. `ok: false` carries the sentence to show.
 */
export function writeOffReasonText(
  key: string,
  otherText?: string | null,
): { ok: true; text: string } | { ok: false; error: string } {
  const entry = WRITE_OFF_REASONS.find((r) => r.key === key);
  if (!entry) return { ok: false, error: "Pick a reason for the write-off." };
  if (entry.key !== "other") return { ok: true, text: entry.label };
  const other = (otherText ?? "").trim();
  if (!other) return { ok: false, error: "Say what the reason is — \"Other\" needs a few words." };
  if (other.length > WRITE_OFF_OTHER_MAX) return { ok: false, error: `Keep the reason under ${WRITE_OFF_OTHER_MAX} characters.` };
  return { ok: true, text: `Other — ${other}` };
}
