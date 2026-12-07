import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { dayOf } from "../../../../shared/calendarDay";
import { NECA_UNIT_BASES, NECA_UNIT_BASIS_LABELS, type NecaUnitBasis } from "../../../../shared/commercial/neca";
import { ActionButton } from "./ActionButton";
import { HoursFields } from "./HoursFields";
import { hoursToSend, type HoursDraft } from "./hoursDraft";
import { necaApi, type CompanyUnitInput, type CompanyUnitView } from "./necaApi";
import { ASSEMBLIES_KEY, ASSEMBLIES_VOIDED_KEY, COMPANY_HISTORY_KEY, COMPANY_UNITS_KEY, NECA_KEY } from "./necaKeys";
import { NecaHistoryList } from "./necaHistory";
import { OPEN_FORM_REASON, useRceEditor } from "./rceEditor";
import { RceAssemblyCard } from "./RceAssemblyCard";
import { RceAssemblyForm } from "./RceAssemblyForm";
import { RceUnitCard } from "./RceUnitCard";

/** The calendar day the stored date means (the same `dayOf` the server reads it by) - never the UTC date of an evening timestamp. */
const dateOf = (iso: string | null) => (iso ? dayOf(iso) : "");

/**
 * RCE labor units (Kyle, 2026-12-06): the one list of labor that is ours, listed beside NECA's rows. Two kinds, labelled on every row:
 * an "RCE Labor Assembly" (NECA units attached with fixed quantities; its hours are the sum, locked to NECA) and an "RCE labor unit" (hours
 * of its own, used only where NECA has no row; the source note is required). "New RCE Labor Assembly" and "Add RCE labor unit" open the two
 * forms; each assembly has Open, Edit and Void; each own-hours unit has Edit and Remove (the same buttons show on a search result and open
 * the form HERE). Only one form is open at a time: while one is, every other New / Add / Edit / Void button is greyed with the reason.
 * "Show voided" lists the voided assemblies; "Show RCE labor units history" lists both kinds' changes.
 * Click path from the Dashboard: Commercial (menu), "NECA labor units", then this section.
 */
export function RceLaborUnitsPanel() {
  const queryClient = useQueryClient();
  const editor = useRceEditor();
  const formRef = useRef<HTMLDivElement>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [showVoided, setShowVoided] = useState(false);
  const { data: units = [], isLoading, isSuccess: unitsLoaded, error } = useQuery({ queryKey: COMPANY_UNITS_KEY, queryFn: necaApi.companyUnits });
  const { data: assemblies = [], isLoading: assembliesLoading, isSuccess: assembliesLoaded, error: assembliesError } = useQuery({ queryKey: ASSEMBLIES_KEY, queryFn: () => necaApi.assemblies(false) });
  const voidedQuery = useQuery({ queryKey: ASSEMBLIES_VOIDED_KEY, queryFn: () => necaApi.assemblies(true), enabled: showVoided });
  // Close the form only once the lists have been read again, so a quick re-Edit never opens (and saves back) the old values.
  const changed = () => queryClient.invalidateQueries({ queryKey: NECA_KEY });

  const open = editor.open;
  const addingAssembly = open?.kind === "assembly" && open.id === null;
  const addingUnit = open?.kind === "unit" && open.id === null;
  const blocked = open ? OPEN_FORM_REASON : null;
  // Whoever opens a form (this section's buttons or a search result's Edit), the form is brought into view.
  const openKey = open && open.kind !== "void" ? `${open.kind}:${open.id ?? "new"}` : "";
  useEffect(() => { if (openKey) formRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" }); }, [openKey]);

  // The record behind the open form disappeared (voided or removed in another tab): close the form and say so. Never leave every button
  // greyed with no form in sight.
  const openId = open?.id ?? null;
  const openKind = open?.kind ?? null;
  useEffect(() => {
    if (openId === null) return;
    if ((openKind === "assembly" || openKind === "void") && assembliesLoaded && !assemblies.some((a) => a.id === openId)) {
      editor.close("This RCE Labor Assembly was voided elsewhere — the form was closed.");
    } else if (openKind === "unit" && unitsLoaded && !units.some((u) => u.id === openId)) {
      editor.close("This RCE labor unit was removed elsewhere — the form was closed.");
    }
  }, [openId, openKind, assemblies, units, assembliesLoaded, unitsLoaded, editor]);

  const create = useMutation({ mutationFn: necaApi.createCompanyUnit, onSuccess: async () => { await changed(); editor.close(); } });
  const update = useMutation({ mutationFn: (v: { id: string; input: CompanyUnitInput }) => necaApi.updateCompanyUnit(v.id, v.input), onSuccess: async () => { await changed(); editor.close(); } });

  return (
    <section className="card space-y-3 p-4" aria-label="RCE labor units">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-semibold">RCE labor units</h2>
          <p className="text-sm text-rce-muted">Labor of our own, listed beside NECA's rows: assemblies built from NECA units, and units with hours of their own where NECA has no row.</p>
        </div>
        <div className="flex flex-wrap items-start gap-2">
          <ActionButton variant="primary" reason={blocked} onClick={() => editor.start({ kind: "assembly", id: null })}>New RCE Labor Assembly</ActionButton>
          <ActionButton variant="primary" reason={blocked} onClick={() => editor.start({ kind: "unit", id: null })}>Add RCE labor unit</ActionButton>
        </div>
      </div>

      {editor.notice && <p className="text-sm text-amber-800" role="status" data-testid="editor-notice">{editor.notice}</p>}
      {addingAssembly && <div ref={formRef}><RceAssemblyForm assembly={null} onSaved={() => editor.close()} onCancel={() => editor.close()} /></div>}
      {addingUnit && (
        <div ref={formRef}>
          <CompanyUnitForm
            unit={null}
            saving={create.isPending}
            error={create.error ? (create.error as Error).message : null}
            onSave={(input) => create.mutate(input)}
            onCancel={() => { create.reset(); editor.close(); }}
          />
        </div>
      )}

      <h3 className="text-sm font-semibold">RCE Labor Assemblies</h3>
      {assembliesLoading && <p className="text-sm text-rce-muted">Loading…</p>}
      {assembliesError ? <p className="text-sm text-red-600" role="alert">{(assembliesError as Error).message}</p> : null}
      {!assembliesLoading && !assembliesError && assemblies.length === 0 && !addingAssembly && <p className="text-sm text-rce-muted">No RCE Labor Assemblies yet.</p>}
      <ul className="divide-y divide-rce-border" aria-label="RCE Labor Assemblies">
        {assemblies.map((a) =>
          open?.kind === "assembly" && open.id === a.id ? (
            <li key={a.id} className="py-3"><div ref={formRef}><RceAssemblyForm assembly={a} onSaved={() => editor.close()} onCancel={() => editor.close()} /></div></li>
          ) : (
            <RceAssemblyCard key={a.id} assembly={a} actions />
          ),
        )}
      </ul>
      <button className="underline text-sm" type="button" aria-expanded={showVoided} onClick={() => setShowVoided((v) => !v)}>{showVoided ? "Hide voided" : "Show voided"}</button>
      {showVoided && (
        voidedQuery.isPending ? <p className="text-sm text-rce-muted">Loading voided assemblies…</p>
        : voidedQuery.error ? <p className="text-sm text-red-600" role="alert">{(voidedQuery.error as Error).message}</p>
        : (voidedQuery.data ?? []).length === 0 ? <p className="text-sm text-rce-muted">No voided RCE Labor Assemblies.</p>
        : <ul className="divide-y divide-rce-border" aria-label="Voided RCE Labor Assemblies">{(voidedQuery.data ?? []).map((a) => <RceAssemblyCard key={a.id} assembly={a} />)}</ul>
      )}

      <h3 className="text-sm font-semibold">RCE labor units with hours of their own</h3>
      {isLoading && <p className="text-sm text-rce-muted">Loading…</p>}
      {error ? <p className="text-sm text-red-600" role="alert">{(error as Error).message}</p> : null}
      {!isLoading && !error && units.length === 0 && !addingUnit && <p className="text-sm text-rce-muted">No RCE labor units yet.</p>}
      <ul className="divide-y divide-rce-border">
        {units.map((u) => (
          <RceUnitCard key={u.id} unit={u} testId="company-unit">
            {open?.kind === "unit" && open.id === u.id && (
              <div ref={formRef}>
                <CompanyUnitForm
                  unit={u}
                  saving={update.isPending}
                  error={update.error ? (update.error as Error).message : null}
                  onSave={(input) => update.mutate({ id: u.id, input })}
                  onCancel={() => { update.reset(); editor.close(); }}
                />
              </div>
            )}
          </RceUnitCard>
        ))}
      </ul>
      <button className="underline text-sm" type="button" onClick={() => setShowHistory((v) => !v)}>{showHistory ? "Hide RCE labor units history" : "Show RCE labor units history"}</button>
      {showHistory && <NecaHistoryList title="RCE labor units history" queryKey={COMPANY_HISTORY_KEY} load={necaApi.companyHistory} />}
    </section>
  );
}

/** The one RCE labor unit form (own hours): "Add RCE labor unit" and a unit's "Edit" both open it. The source note is required. */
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
    <form className="space-y-3 rounded-md border border-rce-border bg-rce-surface p-3" onSubmit={submit} aria-label={unit ? "Edit RCE labor unit" : "Add RCE labor unit"}>
      <h3 className="text-sm font-semibold">{unit ? "Edit RCE labor unit" : "Add RCE labor unit"}</h3>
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
        <button className="btn btn-primary" type="submit" disabled={saving}>{saving ? "Saving…" : "Save RCE labor unit"}</button>
        <button className="btn btn-secondary" type="button" onClick={onCancel} disabled={saving}>Cancel</button>
      </div>
    </form>
  );
}
