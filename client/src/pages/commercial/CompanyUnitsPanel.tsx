import { useState } from "react";
import type { FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { COMPANY_UNIT_LABEL, NECA_UNIT_BASES, NECA_UNIT_BASIS_LABELS, type NecaUnitBasis } from "../../../../shared/commercial/neca";
import { HoursFields } from "./HoursFields";
import { hoursToSend, type HoursDraft } from "./hoursDraft";
import { HoursLine } from "./HoursLine";
import { necaApi, type CompanyUnitInput, type CompanyUnitView } from "./necaApi";
import { COMPANY_HISTORY_KEY, COMPANY_UNITS_KEY, NECA_KEY } from "./necaKeys";
import { NecaHistoryList } from "./necaHistory";

const dateOf = (iso: string | null) => (iso ? iso.slice(0, 10) : "");

/**
 * Company units, only where NECA has no row: "Add company unit" (source note required), "Edit" and "Remove" on each. They are shown labelled
 * "Company unit". One form serves Add and Edit.
 */
export function CompanyUnitsPanel() {
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const { data: units = [], isLoading, error } = useQuery({ queryKey: COMPANY_UNITS_KEY, queryFn: necaApi.companyUnits });
  const changed = () => { void queryClient.invalidateQueries({ queryKey: NECA_KEY }); };

  const create = useMutation({ mutationFn: necaApi.createCompanyUnit, onSuccess: () => { setAdding(false); changed(); } });
  const update = useMutation({ mutationFn: (v: { id: string; input: CompanyUnitInput }) => necaApi.updateCompanyUnit(v.id, v.input), onSuccess: () => { setEditing(null); changed(); } });
  const remove = useMutation({ mutationFn: (id: string) => necaApi.removeCompanyUnit(id), onSuccess: changed });
  const askRemove = (u: CompanyUnitView) => {
    if (window.confirm(`Remove the company unit "${u.description}"? This cannot be undone (the removal is kept in History).`)) remove.mutate(u.id);
  };

  return (
    <section className="card space-y-3 p-4" aria-label="Company units">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Company units</h2>
          <p className="text-sm text-rce-muted">Hours of our own, used only where NECA has no row. Each needs a source note.</p>
        </div>
        <button className="btn btn-primary" type="button" onClick={() => { setAdding(true); setEditing(null); }} disabled={adding}>Add company unit</button>
      </div>
      {adding && (
        <CompanyUnitForm
          unit={null}
          saving={create.isPending}
          error={create.error ? (create.error as Error).message : null}
          onSave={(input) => create.mutate(input)}
          onCancel={() => { create.reset(); setAdding(false); }}
        />
      )}
      {isLoading && <p className="text-sm text-rce-muted">Loading…</p>}
      {error ? <p className="text-sm text-red-600" role="alert">{(error as Error).message}</p> : null}
      {remove.error ? <p className="text-sm text-red-700" role="alert">{(remove.error as Error).message}</p> : null}
      {!isLoading && !error && units.length === 0 && !adding && <p className="text-sm text-rce-muted">No company units yet.</p>}
      <ul className="divide-y divide-rce-border">
        {units.map((u) => (
          <li key={u.id} className="space-y-2 py-3" data-testid="company-unit">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <p className="break-words font-medium">
                  {u.description} <span className="ml-1 rounded bg-rce-accentBg px-2 py-0.5 text-xs font-semibold">{COMPANY_UNIT_LABEL}</span>
                </p>
                <p className="text-xs text-rce-muted">Source: {u.sourceNote}{u.evidence ? ` · Evidence: ${u.evidence}` : ""} · added by {u.createdBy}</p>
              </div>
              <div className="flex gap-2">
                <button className="btn btn-secondary" type="button" onClick={() => { setEditing(u.id); setAdding(false); }} aria-label={`Edit ${u.description}`} disabled={editing === u.id}>Edit</button>
                <button className="btn btn-danger" type="button" onClick={() => askRemove(u)} aria-label={`Remove ${u.description}`} disabled={remove.isPending}>Remove</button>
              </div>
            </div>
            <HoursLine hours={u} unit={u.unitBasis} />
            {editing === u.id && (
              <CompanyUnitForm
                unit={u}
                saving={update.isPending}
                error={update.error ? (update.error as Error).message : null}
                onSave={(input) => update.mutate({ id: u.id, input })}
                onCancel={() => { update.reset(); setEditing(null); }}
              />
            )}
          </li>
        ))}
      </ul>
      <button className="underline text-sm" type="button" onClick={() => setShowHistory((v) => !v)}>{showHistory ? "Hide company unit history" : "Show company unit history"}</button>
      {showHistory && <NecaHistoryList title="Company unit history" queryKey={COMPANY_HISTORY_KEY} load={necaApi.companyHistory} />}
    </section>
  );
}

/** The one company unit form: "Add company unit" and a unit's "Edit" both open it. The source note is required. */
export function CompanyUnitForm({ unit, saving, error, onSave, onCancel }: {
  unit: CompanyUnitView | null;
  saving: boolean;
  error: string | null;
  onSave: (input: CompanyUnitInput) => void;
  onCancel: () => void;
}) {
  const [description, setDescription] = useState(unit?.description ?? "");
  const [basis, setBasis] = useState<NecaUnitBasis>((unit?.unitBasis as NecaUnitBasis | undefined) ?? "E");
  const [hours, setHours] = useState<HoursDraft>({
    rawNormal: unit?.rawNormal ?? "",
    rawDifficult: unit?.rawDifficult ?? "",
    rawVeryDifficult: unit?.rawVeryDifficult ?? "",
  });
  const [sourceNote, setSourceNote] = useState(unit?.sourceNote ?? "");
  const [evidence, setEvidence] = useState(unit?.evidence ?? "");
  const [from, setFrom] = useState(dateOf(unit?.effectiveFrom ?? null));
  const [to, setTo] = useState(dateOf(unit?.effectiveTo ?? null));
  const [problem, setProblem] = useState<string | null>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const sent = hoursToSend(hours);
    if (!description.trim()) { setProblem("The description is required."); return; }
    if (!sourceNote.trim()) { setProblem("The source note is required - say where these hours come from."); return; }
    if (sent.rawNormal === null && sent.rawDifficult === null && sent.rawVeryDifficult === null) { setProblem("Enter at least one of the three hours columns."); return; }
    setProblem(null);
    onSave({ description: description.trim(), unitBasis: basis, ...sent, sourceNote: sourceNote.trim(), evidence: evidence.trim() || null, effectiveFrom: from || null, effectiveTo: to || null });
  };

  return (
    <form className="space-y-3 rounded-md border border-rce-border bg-rce-surface p-3" onSubmit={submit} aria-label={unit ? "Edit company unit" : "Add company unit"}>
      <h3 className="text-sm font-semibold">{unit ? "Edit company unit" : "Add company unit"}</h3>
      <label className="block text-sm font-medium">
        Description
        <input className="field mt-1" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} disabled={saving} />
      </label>
      <label className="block text-sm font-medium">
        Unit
        <select className="field mt-1" value={basis} onChange={(e) => setBasis(e.target.value as NecaUnitBasis)} disabled={saving}>
          {NECA_UNIT_BASES.map((b) => <option key={b} value={b}>{NECA_UNIT_BASIS_LABELS[b]}</option>)}
        </select>
      </label>
      <HoursFields idPrefix={`company-${unit?.id ?? "new"}`} value={hours} onChange={setHours} disabled={saving} />
      <label className="block text-sm font-medium">
        Source note
        <textarea className="field mt-1 min-h-16" value={sourceNote} onChange={(e) => setSourceNote(e.target.value)} maxLength={2000} disabled={saving} placeholder="Where these hours come from" />
      </label>
      <label className="block text-sm font-medium">
        Evidence (optional)
        <input className="field mt-1" value={evidence} onChange={(e) => setEvidence(e.target.value)} maxLength={2000} disabled={saving} placeholder="A job number, invoice or log entry" />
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
        <button className="btn btn-primary" type="submit" disabled={saving}>{saving ? "Saving…" : "Save company unit"}</button>
        <button className="btn btn-secondary" type="button" onClick={onCancel} disabled={saving}>Cancel</button>
      </div>
    </form>
  );
}
