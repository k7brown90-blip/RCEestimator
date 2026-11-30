import { useState } from "react";
import type { FormEvent } from "react";
import { WORK_TYPES, WORK_TYPE_LABELS, type ComWorkType } from "../../../../shared/commercial/constants";
import type { ComProjectInput, ComProjectView } from "./commercialApi";

/**
 * The one project form: "New project" on the Projects list and "Edit" on a project both open it (one tool for one task).
 * It reports what was typed; the page owns the save, so a failed save keeps the typed text.
 */
interface Draft {
  name: string;
  addressLine1: string;
  city: string;
  state: string;
  postalCode: string;
  workType: ComWorkType;
  ownerName: string;
  architectName: string;
  occupancyNote: string;
  notes: string;
}

function draftOf(project: ComProjectView | null): Draft {
  return {
    name: project?.name ?? "",
    addressLine1: project?.addressLine1 ?? "",
    city: project?.city ?? "",
    state: project?.state ?? "TN",
    postalCode: project?.postalCode ?? "",
    workType: project?.workType ?? "NEW_CONSTRUCTION",
    ownerName: project?.ownerName ?? "",
    architectName: project?.architectName ?? "",
    occupancyNote: project?.occupancyNote ?? "",
    notes: project?.notes ?? "",
  };
}

export function ProjectForm({ project, saving, error, onSave, onCancel }: {
  project: ComProjectView | null;
  saving: boolean;
  error: string | null;
  onSave: (input: ComProjectInput) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(project));
  const [nameMissing, setNameMissing] = useState(false);
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!draft.name.trim()) {
      setNameMissing(true);
      return;
    }
    setNameMissing(false);
    onSave({
      name: draft.name.trim(),
      addressLine1: draft.addressLine1.trim() || null,
      city: draft.city.trim() || null,
      state: draft.state.trim() || null,
      postalCode: draft.postalCode.trim() || null,
      workType: draft.workType,
      ownerName: draft.ownerName.trim() || null,
      architectName: draft.architectName.trim() || null,
      occupancyNote: draft.occupancyNote.trim() || null,
      notes: draft.notes.trim() || null,
    });
  };

  return (
    <form className="card space-y-3 p-4" onSubmit={submit} aria-label={project ? "Edit project" : "New project"}>
      <h2 className="text-lg font-semibold">{project ? "Edit project" : "New project"}</h2>
      <div className="grid gap-3 md:grid-cols-2">
        <label className="text-sm font-medium md:col-span-2">
          Project name
          <input className="field mt-1" value={draft.name} onChange={(e) => set({ name: e.target.value })} maxLength={200} autoFocus />
          {nameMissing && <span className="mt-1 block text-xs font-normal text-red-700">Give the project a name.</span>}
        </label>
        <label className="text-sm font-medium md:col-span-2">
          Street address
          <input className="field mt-1" value={draft.addressLine1} onChange={(e) => set({ addressLine1: e.target.value })} maxLength={200} />
        </label>
        <label className="text-sm font-medium">
          City
          <input className="field mt-1" value={draft.city} onChange={(e) => set({ city: e.target.value })} maxLength={100} />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="text-sm font-medium">
            State
            <input className="field mt-1" value={draft.state} onChange={(e) => set({ state: e.target.value })} maxLength={50} />
          </label>
          <label className="text-sm font-medium">
            ZIP code
            <input className="field mt-1" value={draft.postalCode} onChange={(e) => set({ postalCode: e.target.value })} maxLength={20} />
          </label>
        </div>
        <label className="text-sm font-medium">
          Work type
          <select className="field mt-1" value={draft.workType} onChange={(e) => set({ workType: e.target.value as ComWorkType })}>
            {WORK_TYPES.map((w) => <option key={w} value={w}>{WORK_TYPE_LABELS[w]}</option>)}
          </select>
        </label>
        <label className="text-sm font-medium">
          Owner
          <input className="field mt-1" value={draft.ownerName} onChange={(e) => set({ ownerName: e.target.value })} maxLength={200} />
        </label>
        <label className="text-sm font-medium">
          Architect
          <input className="field mt-1" value={draft.architectName} onChange={(e) => set({ architectName: e.target.value })} maxLength={200} />
        </label>
        <label className="text-sm font-medium">
          Occupancy note
          <input className="field mt-1" value={draft.occupancyNote} onChange={(e) => set({ occupancyNote: e.target.value })} maxLength={500} />
        </label>
        <label className="text-sm font-medium md:col-span-2">
          Notes
          <textarea className="field mt-1 min-h-24" value={draft.notes} onChange={(e) => set({ notes: e.target.value })} maxLength={5000} />
        </label>
      </div>
      {error && <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800" role="alert">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button className="btn btn-primary" type="submit" disabled={saving}>{saving ? "Saving…" : "Save"}</button>
        <button className="btn btn-secondary" type="button" onClick={onCancel} disabled={saving}>Cancel</button>
      </div>
    </form>
  );
}
