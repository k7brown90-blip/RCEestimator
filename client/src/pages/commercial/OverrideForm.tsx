import { useState } from "react";
import type { FormEvent } from "react";
import { dayOf } from "../../../../shared/calendarDay";
import type { OverrideInput, OverrideView } from "./necaApi";
import { HoursFields } from "./HoursFields";
import { hoursToSend, type HoursDraft } from "./hoursDraft";

/** The calendar day the stored date means (the same `dayOf` the server reads it by) - never the UTC date of an evening timestamp. */
const dateOf = (iso: string | null) => (iso ? dayOf(iso) : "");

/**
 * The one override form: "Add override" on a NECA row and "Edit" on an override both open it. A reason is required. The NECA row's own
 * numbers are never touched; the values entered here are in the same unit basis as the row they override.
 */
export function OverrideForm({ unitLabel, unitBasis, override, saving, error, onSave, onCancel }: {
  unitLabel: string;
  unitBasis: string | null;
  override: OverrideView | null;
  saving: boolean;
  error: string | null;
  onSave: (input: OverrideInput) => void;
  onCancel: () => void;
}) {
  const [hours, setHours] = useState<HoursDraft>({
    rawNormal: override?.rawNormal ?? "",
    rawDifficult: override?.rawDifficult ?? "",
    rawVeryDifficult: override?.rawVeryDifficult ?? "",
  });
  const [reason, setReason] = useState(override?.reason ?? "");
  const [from, setFrom] = useState(dateOf(override?.effectiveFrom ?? null));
  const [to, setTo] = useState(dateOf(override?.effectiveTo ?? null));
  const [problem, setProblem] = useState<string | null>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const sent = hoursToSend(hours);
    if (!reason.trim()) { setProblem("The reason is required - say why this row's hours are overridden."); return; }
    if (sent.rawNormal === null && sent.rawDifficult === null && sent.rawVeryDifficult === null) { setProblem("Enter at least one of the three hours columns."); return; }
    setProblem(null);
    onSave({ ...sent, reason: reason.trim(), effectiveFrom: from || null, effectiveTo: to || null });
  };

  return (
    <form className="mt-2 space-y-3 rounded-md border border-rce-border bg-rce-surface p-3" onSubmit={submit} aria-label={override ? "Edit override" : "Add override"}>
      <h3 className="text-sm font-semibold">{override ? "Edit override" : "Add override"} of {unitLabel}</h3>
      <p className="text-xs text-rce-muted">Hours are in the row's own unit{unitBasis ? ` (${unitBasis})` : ""}. NECA's numbers stay as printed.</p>
      <HoursFields idPrefix={`override-${override?.id ?? "new"}`} value={hours} onChange={setHours} disabled={saving} />
      <label className="block text-sm font-medium">
        Reason
        <textarea className="field mt-1 min-h-16" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={2000} disabled={saving} />
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className="text-sm font-medium">Effective from
          <input type="date" className="field mt-1" value={from} onChange={(e) => setFrom(e.target.value)} disabled={saving} />
        </label>
        <label className="text-sm font-medium">Effective to (optional)
          <input type="date" className="field mt-1" value={to} onChange={(e) => setTo(e.target.value)} disabled={saving} />
        </label>
      </div>
      {(problem || error) && <p className="text-sm text-red-700" role="alert">{problem ?? error}</p>}
      <div className="flex gap-2">
        <button className="btn btn-primary" type="submit" disabled={saving}>{saving ? "Saving…" : "Save override"}</button>
        <button className="btn btn-secondary" type="button" onClick={onCancel} disabled={saving}>Cancel</button>
      </div>
    </form>
  );
}
