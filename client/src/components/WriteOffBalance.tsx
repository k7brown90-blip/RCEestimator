/**
 * "Write off balance…" — close an uncollectible balance without counting it as money
 * (Grok team request, Kyle-approved 2026-12-13; services/writeOff.ts holds every rule).
 *
 *   "The only way to stop the 'balance still open' reminder emails was to record a fake $4.87 cash
 *    payment. That overstates revenue and cash collected, sends the customer a payment receipt, and
 *    makes the ledger wrong."
 *
 * WHERE: the "Take payment" card (PaymentPanel) on the invoice drawer, the job drawer, the visit
 * workspace and the signing page. Click path from the Dashboard: Invoices -> the invoice -> Take
 * payment -> "Write off balance…" -> Amount, Reason, Note -> "Write off".
 *
 * WHEN: only while the balance is above $0 and no financing fee is in progress (the balance then
 * carries the fee and only the Synchrony payment may close it). Without the `write_off_balances`
 * power the button is GREYED with the reason, never hidden (CLAUDE.md click-through rule 5).
 *
 * The form: Amount (prefilled with the balance; less is fine, more is not), Reason (a fixed list —
 * "Other" needs a few words), an optional Note, "Write off" and "Cancel". Nothing is sent to the
 * customer. The row lands in the payment list as "Written off $4.87 · Small balance · 12/13/2026 ·
 * by Kyle", with "Reverse…" on it.
 */

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import type { PaymentInfo } from "../lib/api";
import { useCan } from "../lib/session";
import { money } from "../lib/utils";
import { financingInProgress } from "./SynchronyFinancing";
import { MONEY_QUERY_KEYS } from "./VoidPaymentButton";
import { WRITE_OFF_NOTE_MAX, WRITE_OFF_OTHER_MAX, WRITE_OFF_REASONS, type WriteOffReasonKey } from "../../../shared/writeOff";

const round2 = (n: number) => Math.round(n * 100) / 100;

export function WriteOffBalance({ info, queryKey }: { info: PaymentInfo; queryKey: readonly unknown[] }) {
  const queryClient = useQueryClient();
  const power = useCan("write_off_balances");
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState<WriteOffReasonKey | "">("");
  const [otherText, setOtherText] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);

  const balance = round2(info.balance);

  const save = useMutation({
    mutationFn: () =>
      api.writeOffBalance({
        estimateId: info.estimateId,
        amount: round2(Number(amount)),
        reason: reason as WriteOffReasonKey,
        ...(reason === "other" ? { otherText: otherText.trim() } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      }),
    onSuccess: () => {
      setOpen(false); setAmount(""); setReason(""); setOtherText(""); setNote(""); setError(null);
      void queryClient.invalidateQueries({ queryKey: [...queryKey] });
      for (const key of MONEY_QUERY_KEYS) void queryClient.invalidateQueries({ queryKey: key });
    },
    onError: (err) => setError((err as Error).message),
  });

  // Nothing to write off: the invoice is paid up, or the fee still owns the balance.
  if (!(balance > 0.009) || financingInProgress(info)) return null;

  const cents = round2(Number(amount));
  const overBalance = cents > balance;
  const otherMissing = reason === "other" && !otherText.trim();
  const ready = cents > 0 && !overBalance && reason !== "" && !otherMissing && !save.isPending;

  const begin = () => { setError(null); setAmount(balance.toFixed(2)); setOpen(true); };
  const cancel = () => { setOpen(false); setError(null); };

  return (
    <div className="mt-3">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="btn btn-secondary text-sm"
          disabled={!power.allowed}
          title={power.allowed
            ? "Close an uncollectible balance. It is not a payment: nothing is sent to the customer and reminders stop."
            : power.reason ?? undefined}
          onClick={begin}
        >
          Write off balance…
        </button>
        {!power.allowed && <span className="text-xs text-rce-muted">{power.reason}</span>}
      </div>

      {open && (
        <div className="mt-2 space-y-2 rounded-lg border border-rce-border p-3" role="group" aria-label="Write off balance">
          <p className="text-sm font-medium">Write off part or all of the {money(balance)} still owing on Invoice {info.number}</p>
          <p className="text-xs text-rce-muted">
            This is not a payment — it is not counted as money collected, no receipt goes out, nothing is sent to the customer and the
            balance reminders stop. You can reverse it afterwards.
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-xs text-rce-soft">
              Amount
              <input
                className="field mt-0.5 block w-28"
                type="number"
                step="0.01"
                min="0"
                value={amount}
                aria-label="Amount to write off"
                onChange={(e) => setAmount(e.target.value)}
              />
            </label>
            <label className="text-xs text-rce-soft">
              Reason
              <select
                className="field mt-0.5 block"
                value={reason}
                aria-label="Reason for the write-off"
                onChange={(e) => setReason(e.target.value as WriteOffReasonKey | "")}
              >
                <option value="">Choose a reason…</option>
                {WRITE_OFF_REASONS.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
              </select>
            </label>
            {reason === "other" && (
              <label className="min-w-0 flex-1 text-xs text-rce-soft">
                What is the reason?
                <input
                  className="field mt-0.5 block w-full"
                  value={otherText}
                  maxLength={WRITE_OFF_OTHER_MAX}
                  aria-label="Other reason"
                  placeholder="A few words"
                  onChange={(e) => setOtherText(e.target.value)}
                />
              </label>
            )}
          </div>
          <label className="block text-xs text-rce-soft">
            Note (optional)
            <input
              className="field mt-0.5 block w-full"
              value={note}
              maxLength={WRITE_OFF_NOTE_MAX}
              aria-label="Write-off note"
              placeholder="What happened — shown on the invoice's record"
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          {overBalance && (
            <p className="text-xs text-red-700">More than the {money(balance)} still owing — the most you can write off is {money(balance)}.</p>
          )}
          {otherMissing && <p className="text-xs text-amber-800">"Other" needs a few words saying why.</p>}
          {error && <p className="text-xs text-red-700">{error}</p>}
          <div className="flex gap-2">
            <button type="button" className="btn btn-primary text-sm" disabled={!ready} onClick={() => save.mutate()}>
              {save.isPending ? "Writing off…" : "Write off"}
            </button>
            <button type="button" className="btn text-sm" onClick={cancel}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * The payment-list text of a write-off row: "Written off $4.87 · Small balance · 12/13/2026 · by Kyle"
 * (plus the note, when there is one). One definition for the Take-payment card and the Financials ledger.
 */
export function writeOffRowText(p: { amount: number; paidAt?: string | null; writeOffReason?: string | null; writeOffBy?: string | null; note?: string | null }): string {
  return [
    `Written off ${money(p.amount)}`,
    p.writeOffReason || null,
    p.paidAt ? new Date(p.paidAt).toLocaleDateString() : null,
    p.writeOffBy ? `by ${p.writeOffBy}` : null,
  ].filter(Boolean).join(" · ") + (p.note ? ` — ${p.note}` : "");
}
