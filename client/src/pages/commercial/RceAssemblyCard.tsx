import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { HOURS_COLUMN_WORDS, quantityUnitShort, RCE_ASSEMBLY_LABEL } from "../../../../shared/commercial/assemblyHours";
import { ActionButton } from "./ActionButton";
import { HoursLine } from "./HoursLine";
import { necaApi, type AssemblyLineView, type AssemblyView } from "./necaApi";
import { NECA_KEY } from "./necaKeys";
import { pageLabel } from "./necaPages";
import { OPEN_FORM_REASON, useRceEditor } from "./rceEditor";
import { ASSEMBLY_MISSING_TEXT, incompleteSentences, listedUnder } from "./assemblyText";

/** The assembly's hours for ONE assembly, in the same three-column line a NECA row uses. */
export function AssemblyHoursLine({ assembly }: { assembly: Pick<AssemblyView, "totals"> }) {
  const t = assembly.totals;
  return (
    <HoursLine
      hours={{ rawNormal: t.normal, rawDifficult: t.difficult, rawVeryDifficult: t.veryDifficult, perUnitNormal: null, perUnitDifficult: null, perUnitVeryDifficult: null }}
      unit="E"
      label="Hours for one assembly"
    />
  );
}

function AttachedLine({ line }: { line: AssemblyLineView }) {
  const u = line.necaUnit;
  return (
    <li className="space-y-1 py-2" data-testid="assembly-line">
      <p className="break-words text-sm font-medium">{u.fullDescription}</p>
      <p className="text-xs text-rce-muted">
        {u.sectionCode ? `Section ${u.sectionCode} ${u.sectionTitle ?? ""}` : "Section not named"} · {pageLabel(u.printedPage, u.page)}
      </p>
      <p className="text-sm" data-testid="assembly-line-quantity">Quantity: {line.quantity} {quantityUnitShort(u.unitBasis)}</p>
      {line.missing ? (
        <p className="text-sm text-red-700" role="alert">{ASSEMBLY_MISSING_TEXT}</p>
      ) : (
        <p className="text-xs text-rce-muted">
          Hours for this line: {(["normal", "difficult", "veryDifficult"] as const).map((c) => `${HOURS_COLUMN_WORDS[c]} ${line.lineHours[c] ?? "—"}`).join(" · ")}
          {line.overridden ? " · an override is in effect" : ""}
        </p>
      )}
    </li>
  );
}

/**
 * One RCE Labor Assembly as it shows beside NECA rows - on the NECA page's list and in "Search NECA rows". Name, where it is listed, the
 * hours for ONE assembly, how many NECA units are attached, and "Open" (the attached units with their quantities). With `actions` it also
 * carries "Edit" (opens the one assembly form in the RCE labor units section) and "Void" (a reason is required; asked for right here) -
 * the list and "Search NECA rows" both pass it. While any form is open both are greyed with the reason; the inline Void reason box is itself
 * the open form while it shows (so Edit, here and everywhere, is greyed until it is voided or cancelled). A voided assembly shows who
 * voided it, when and why.
 */
export function RceAssemblyCard({ assembly, actions = false }: { assembly: AssemblyView; actions?: boolean }) {
  const queryClient = useQueryClient();
  const editor = useRceEditor();
  const blocked = editor.open ? OPEN_FORM_REASON : null;
  const [open, setOpen] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  // The void box is registered as THE open form, so nothing else can be opened (or thrown away) under it. It shows only on the card that
  // opened it, and only while that registration stands (if the editor was closed from elsewhere, the box goes with it).
  const mine = editor.open?.kind === "void" && editor.open.id === assembly.id;
  const voidIt = useMutation({
    mutationFn: (why: string) => necaApi.voidAssembly(assembly.id, why),
    onSuccess: () => { setVoiding(false); setReason(""); editor.close(); void queryClient.invalidateQueries({ queryKey: NECA_KEY }); },
  });
  const sentences = incompleteSentences(assembly.totals);
  const n = assembly.lines.length;

  const askVoid = () => {
    if (!reason.trim()) { setProblem("Say why this RCE Labor Assembly is being voided."); return; }
    setProblem(null);
    voidIt.mutate(reason.trim());
  };

  return (
    <li className="space-y-2 py-3" data-testid="rce-assembly">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="break-words font-medium">
            {assembly.name} <span className="ml-1 rounded bg-rce-accentBg px-2 py-0.5 text-xs font-semibold">{RCE_ASSEMBLY_LABEL}</span>
          </p>
          <p className="text-xs text-rce-muted" data-testid="assembly-listed-under">Listed under: {listedUnder(assembly)}</p>
          {assembly.notes && <p className="text-xs text-rce-muted">{assembly.notes}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <button className="btn btn-secondary" type="button" aria-expanded={open} aria-label={`${open ? "Close" : "Open"} ${assembly.name}`} onClick={() => setOpen((v) => !v)}>{open ? "Close" : "Open"}</button>
          {actions && !assembly.voided && (
            <>
              <ActionButton ariaLabel={`Edit ${assembly.name}`} reason={blocked} onClick={() => editor.start({ kind: "assembly", id: assembly.id })}>Edit</ActionButton>
              <ActionButton variant="danger" ariaLabel={`Void ${assembly.name}`} reason={blocked} onClick={() => { editor.start({ kind: "void", id: assembly.id }); setReason(""); setProblem(null); voidIt.reset(); setVoiding(true); }}>Void</ActionButton>
            </>
          )}
        </div>
      </div>
      <AssemblyHoursLine assembly={assembly} />
      <p className="text-xs text-rce-muted" data-testid="assembly-count">{n} NECA {n === 1 ? "unit" : "units"} attached</p>
      {sentences.map((s) => <p key={s} className="text-sm text-amber-800" data-testid="assembly-incomplete">{s}</p>)}
      {assembly.voided && (
        <p className="text-sm text-red-700" data-testid="assembly-voided">
          Voided {assembly.voidedAt ? new Date(assembly.voidedAt).toLocaleDateString() : ""} by {assembly.voidedBy ?? "—"} — {assembly.voidReason ?? "no reason recorded"}
        </p>
      )}
      {open && (
        <ul className="divide-y divide-rce-border rounded-md border border-rce-border bg-rce-surface px-3" aria-label={`Units attached to ${assembly.name}`}>
          {assembly.lines.map((l) => <AttachedLine key={l.id} line={l} />)}
        </ul>
      )}
      {voiding && mine && (
        <div className="space-y-2 rounded-md border border-rce-border bg-rce-surface p-3" role="group" aria-label={`Void ${assembly.name}`}>
          <label className="block text-sm font-medium">
            Why is this RCE Labor Assembly being voided?
            <textarea className="field mt-1 min-h-16" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={2000} disabled={voidIt.isPending} />
          </label>
          {(problem || voidIt.error) && <p className="text-sm text-red-700" role="alert">{problem ?? (voidIt.error as Error).message}</p>}
          <div className="flex gap-2">
            <button className="btn btn-danger" type="button" onClick={askVoid} disabled={voidIt.isPending}>{voidIt.isPending ? "Voiding…" : "Void this RCE Labor Assembly"}</button>
            <button className="btn btn-secondary" type="button" onClick={() => { setVoiding(false); setReason(""); setProblem(null); voidIt.reset(); editor.close(); }} disabled={voidIt.isPending}>Cancel</button>
          </div>
        </div>
      )}
    </li>
  );
}
