import { useState } from "react";
import type { ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { effectivePerUnit, HOURS_COLUMNS, HOURS_COLUMN_WORDS, lineHours, quantityUnitWords, sumHours, type HoursTriple } from "../../../../shared/commercial/assemblyHours";
import { ActionButton } from "./ActionButton";
import { necaApi, type AssemblyInput, type AssemblyView, type NecaUnitView } from "./necaApi";
import { NecaBrowser, useNecaBrowser } from "./NecaBrowser";
import { ASSEMBLIES_KEY, NECA_EDITIONS_KEY, NECA_KEY } from "./necaKeys";
import { NecaSearchBox } from "./NecaSearchBox";
import { NecaUnitSummary } from "./NecaUnitSummary";
import { ASSEMBLY_MISSING_TEXT, incompleteSentences, PICK_PLACEMENT_TEXT } from "./assemblyText";
import { AssemblyHoursLine } from "./RceAssemblyCard";

interface FormLine {
  unit: NecaUnitView;
  quantity: string;
  /** Carried from the saved assembly: the row is not in the active edition any more, so it has to come off before saving. */
  missing: boolean;
}

/** "Browse by section": the same NECA browser as Review (sections and headings, the rows, the PDF page beside them), on the newest active edition. */
function AttachBrowse({ editionId, editionCode, rowNote, renderSelected }: {
  editionId: string;
  editionCode: string;
  rowNote: (u: NecaUnitView) => string | null;
  renderSelected: (u: NecaUnitView) => ReactNode;
}) {
  const browser = useNecaBrowser(editionId);
  return (
    <div className="space-y-3" data-testid="attach-browse">
      <NecaBrowser
        browser={browser}
        heading={<h4 className="text-sm font-semibold">Browse {editionCode} by section — click a row to attach it</h4>}
        rowNote={rowNote}
        renderSelected={renderSelected}
      />
    </div>
  );
}

const placementKey = (u: { sectionId: string; headingId: string | null }) => `${u.sectionId}|${u.headingId ?? ""}`;
const placementLabel = (u: NecaUnitView) => `Section ${u.sectionCode ?? "?"} ${u.sectionTitle ?? ""} · ${u.headingTitle ?? "no heading"}`;

/** Same rules as the server's (it checks again): a number above zero, at most 100,000, at most four decimal places. */
function quantityProblem(text: string): string | null {
  const q = text.trim();
  if (!/^\d+(\.\d+)?$/.test(q)) return "type the quantity as a number.";
  if (q.includes(".") && q.length - q.indexOf(".") - 1 > 4) return "use at most 4 decimal places in the quantity.";
  const n = Number(q);
  if (n <= 0) return "the quantity must be more than zero.";
  if (n > 100000) return "the quantity cannot be more than 100,000.";
  return null;
}

/**
 * THE RCE Labor Assembly form - "New RCE Labor Assembly" on the NECA page and a saved assembly's "Edit" (on the list or on a search result)
 * both open it (the markup panel's "Create assembly" will too: two doors, one tool). Name; the attached NECA units, each with a fixed
 * quantity in single units and its own hours shown live; "Attach a NECA unit" (the NECA search of the NEWEST active edition, rows get
 * "Attach to this assembly"); where it is listed (a heading of an attached unit - on an edit whose saved heading is gone, left empty until
 * picked); the hours totals, which are only ever worked out from the attached units (nothing here types hours); notes. Not a <form>
 * element, because the NECA search box inside it is one.
 */
export function RceAssemblyForm({ assembly, onSaved, onCancel }: { assembly: AssemblyView | null; onSaved: () => void; onCancel: () => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(assembly?.name ?? "");
  const [notes, setNotes] = useState(assembly?.notes ?? "");
  const [lines, setLines] = useState<FormLine[]>(() => (assembly?.lines ?? []).map((l) => ({ unit: l.necaUnit, quantity: l.quantity, missing: l.missing })));
  const [listedUnderKey, setListedUnderKey] = useState<string>(assembly ? placementKey(assembly.placement) : "");
  const [attaching, setAttaching] = useState(false);
  /** How "Attach a NECA unit" finds rows: the section browser with the PDF beside it (Kyle's way, 2026-12-07), or the word search. */
  const [finder, setFinder] = useState<"browse" | "words">("browse");
  const [problem, setProblem] = useState<string | null>(null);
  // An assembly's rows come from the NEWEST active edition only (its hours are read from that edition) - the browser opens on it.
  const { data: editions = [], isLoading: editionsLoading } = useQuery({ queryKey: NECA_EDITIONS_KEY, queryFn: necaApi.editions });
  const newest = editions.filter((e) => e.status === "active").sort((a, b) => (b.approvedAt ?? "").localeCompare(a.approvedAt ?? ""))[0] ?? null;

  const save = useMutation({
    mutationFn: (input: AssemblyInput) => (assembly ? necaApi.updateAssembly(assembly.id, input) : necaApi.createAssembly(input)),
    onSuccess: async (saved) => {
      // What the server saved goes straight into the list the screen reads, and the form closes only once the lists have been read again:
      // an Edit opened a moment later shows the saved values, never the old ones.
      queryClient.setQueryData<AssemblyView[]>(ASSEMBLIES_KEY, (old) => (old ? (old.some((x) => x.id === saved.id) ? old.map((x) => (x.id === saved.id ? saved : x)) : [...old, saved]) : old));
      await queryClient.invalidateQueries({ queryKey: NECA_KEY });
      onSaved();
    },
  });

  // "Listed under": one choice per distinct heading among the attached units. A new assembly starts on the first unit's heading; a saved one
  // keeps its saved heading, and when that is not among them (a newer edition) NOTHING is chosen for the person - they pick.
  const options = [...new Map(lines.map((l) => [placementKey(l.unit), l.unit])).entries()].map(([key, unit]) => ({ key, unit }));
  const chosen = options.find((o) => o.key === listedUnderKey) ?? (assembly ? null : options[0] ?? null);
  const needsPick = lines.length > 0 && chosen === null;

  const now = new Date();
  const missingCount = lines.filter((l) => l.missing).length;
  const badQuantity = lines.some((l) => !l.missing && quantityProblem(l.quantity) !== null);
  const perLine = lines.map((l) => {
    if (l.missing || quantityProblem(l.quantity)) return null;
    return lineHours(effectivePerUnit(l.unit, now).perUnit, l.quantity.trim());
  });
  // No partial totals: a row that is gone, or a quantity that is not a number yet, leaves every column blank.
  const countable = missingCount === 0 && !badQuantity && lines.length > 0;
  const previewTotals: AssemblyView["totals"] = {
    ...(countable ? sumHours(perLine as HoursTriple[]) : { normal: null, difficult: null, veryDifficult: null }),
    complete: false,
    missingLines: missingCount,
    missing: lines.filter((l) => l.missing).map((l) => ({ lineId: l.unit.id, description: l.unit.fullDescription })),
    lacking: countable
      ? lines.flatMap((l) => {
          const per = effectivePerUnit(l.unit, now).perUnit;
          return HOURS_COLUMNS.filter((c) => per[c] === null).map((c) => ({ column: c, lineId: l.unit.id, description: l.unit.fullDescription }));
        })
      : [],
  };

  const attachedIndex = (u: NecaUnitView) => lines.findIndex((l) => l.unit.id === u.id || l.unit.stableKey === u.stableKey);
  // Any change to the lines clears an earlier save message ("Attach at least one NECA unit." must not stay up once one is attached).
  const attach = (u: NecaUnitView) => { setProblem(null); setLines((all) => [...all, { unit: u, quantity: "1", missing: false }]); };
  const setQuantity = (index: number, quantity: string) => { setProblem(null); setLines((all) => all.map((l, i) => (i === index ? { ...l, quantity } : l))); };
  const remove = (index: number) => { setProblem(null); setLines((all) => all.filter((_, i) => i !== index)); };

  const submit = () => {
    if (!name.trim()) { setProblem("Give the RCE Labor Assembly a name."); return; }
    if (lines.length === 0) { setProblem("Attach at least one NECA unit."); return; }
    for (const l of lines) {
      const bad = quantityProblem(l.quantity);
      if (bad) { setProblem(`${l.unit.fullDescription}: ${bad}`); return; }
    }
    if (!chosen) { setProblem(PICK_PLACEMENT_TEXT); return; }
    setProblem(null);
    save.mutate({
      name: name.trim(),
      notes: notes.trim() || null,
      lines: lines.map((l) => ({ necaUnitId: l.unit.id, quantity: l.quantity.trim() })),
      sectionId: chosen.unit.sectionId,
      headingId: chosen.unit.headingId,
    });
  };

  /**
   * "Attach to this assembly" for one NECA row, the same under both ways of finding it. Once attached, the row's quantity is set right
   * there, where the person clicked - the list at the top of the form is often scrolled out of sight. Same line, same value as that list.
   */
  const attachControls = (u: NecaUnitView) => {
    const index = attachedIndex(u);
    const line = index === -1 ? null : lines[index];
    return (
      <>
        <ActionButton onClick={() => attach(u)} reason={line ? "Attached — set its quantity below." : null}>Attach to this assembly</ActionButton>
        {line && (
          <div className="space-y-1 rounded-md bg-green-50 p-2" data-testid="attached-here">
            <div className="flex flex-wrap items-end gap-2">
              <label className="text-sm font-medium">
                Attached — quantity ({quantityUnitWords(u.unitBasis)})
                <input
                  className="field mt-1 w-32 text-right"
                  inputMode="decimal"
                  value={line.quantity}
                  onChange={(e) => setQuantity(index, e.target.value)}
                  disabled={save.isPending}
                  aria-label={`Attached quantity (${quantityUnitWords(u.unitBasis)}) of ${u.fullDescription}`}
                />
              </label>
              <button className="btn btn-secondary" type="button" onClick={() => remove(index)} disabled={save.isPending} aria-label={`Take ${u.fullDescription} off this assembly`}>Take off this assembly</button>
            </div>
            {!line.missing && <p className="text-sm">Line hours: {hoursWords(perLine[index])}</p>}
          </div>
        )}
      </>
    );
  };

  const title = assembly ? "Edit RCE Labor Assembly" : "New RCE Labor Assembly";
  const saveReason = missingCount > 0
    ? `Remove the ${missingCount === 1 ? "NECA row that is" : "NECA rows that are"} not in the active edition first.`
    : needsPick ? PICK_PLACEMENT_TEXT : null;
  const sentences = incompleteSentences(previewTotals);
  const hoursWords = (h: HoursTriple | null) => (h === null ? "enter a quantity" : HOURS_COLUMNS.map((c) => `${HOURS_COLUMN_WORDS[c]} ${h[c] ?? "—"}`).join(" · "));

  return (
    <div className="space-y-3 rounded-md border border-rce-border bg-rce-surface p-3" role="form" aria-label={title}>
      <h3 className="text-sm font-semibold">{title}</h3>
      <label className="block text-sm font-medium">
        Name
        <input className="field mt-1" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } }} maxLength={200} disabled={save.isPending} placeholder="for example: Junction box, 4-inch square, with cover" />
      </label>

      <div className="space-y-2">
        <p className="text-sm font-medium">NECA units attached</p>
        {lines.length === 0 && <p className="text-sm text-rce-muted">None yet. Click "Attach a NECA unit" and search for the rows this assembly is made of.</p>}
        <ul className="divide-y divide-rce-border" aria-label="Attached NECA units">
          {lines.map((l, i) => (
            <li key={l.unit.id} className="space-y-1 py-2" data-testid="form-line">
              <p className="break-words text-sm font-medium">{l.unit.fullDescription}</p>
              <p className="text-xs text-rce-muted">{placementLabel(l.unit)}</p>
              {l.missing ? (
                <p className="text-sm text-red-700" role="alert">{ASSEMBLY_MISSING_TEXT}</p>
              ) : (
                <p className="text-sm" data-testid="form-line-hours">Line hours: {hoursWords(perLine[i])}</p>
              )}
              <div className="flex flex-wrap items-end gap-2">
                <label className="text-sm font-medium">
                  Quantity ({quantityUnitWords(l.unit.unitBasis)})
                  <input
                    className="field mt-1 w-32 text-right"
                    inputMode="decimal"
                    value={l.quantity}
                    onChange={(e) => setQuantity(i, e.target.value)}
                    disabled={save.isPending}
                    aria-label={`Quantity (${quantityUnitWords(l.unit.unitBasis)}) of ${l.unit.fullDescription}`}
                  />
                </label>
                <button className="btn btn-secondary" type="button" onClick={() => remove(i)} disabled={save.isPending} aria-label={`Remove ${l.unit.fullDescription}`}>Remove</button>
              </div>
            </li>
          ))}
        </ul>
        <button className="btn btn-secondary" type="button" aria-expanded={attaching} onClick={() => setAttaching((v) => !v)}>{attaching ? "Done attaching" : "Attach a NECA unit"}</button>
      </div>

      {attaching && (
        <div className="space-y-3 rounded-md border border-rce-border p-3" aria-label="Attach a NECA unit" role="group">
          <div className="flex flex-wrap gap-2" role="group" aria-label="How to find the NECA row">
            <button className={`btn ${finder === "browse" ? "btn-primary" : "btn-secondary"}`} type="button" aria-pressed={finder === "browse"} onClick={() => setFinder("browse")}>Browse by section (with the PDF)</button>
            <button className={`btn ${finder === "words" ? "btn-primary" : "btn-secondary"}`} type="button" aria-pressed={finder === "words"} onClick={() => setFinder("words")}>Search by words</button>
          </div>
          {/* Both finders stay mounted (the one not in use is hidden), so switching back keeps the picked section, row and PDF page. */}
          <div hidden={finder !== "browse"}>
            {editionsLoading
              ? <p className="text-sm text-rce-muted">Loading…</p>
              : newest
                ? <AttachBrowse editionId={newest.id} editionCode={newest.code} rowNote={(u) => (attachedIndex(u) === -1 ? null : "attached")} renderSelected={(u) => (
                    <div className="space-y-2 rounded-md border border-rce-border bg-rce-surface p-3" data-testid="browse-selected">
                      <NecaUnitSummary unit={u} />
                      {attachControls(u)}
                    </div>
                  )} />
                : <p className="text-sm text-rce-muted">Browsing reads an approved edition. None is active yet - import one under Commercial → NECA labor units and click "Approve edition".</p>}
          </div>
          <div hidden={finder !== "words"} className="space-y-3">
            <>
              <h4 className="text-sm font-semibold">Search NECA rows to attach</h4>
              <NecaSearchBox
                newestEditionOnly
                placeholder="for example: 4-inch square box"
                renderUnit={(u) => (
                  <li key={u.id} className="space-y-2 py-3" data-testid="attach-result">
                    <NecaUnitSummary unit={u} />
                    {attachControls(u)}
                  </li>
                )}
              />
            </>
          </div>
        </div>
      )}

      {lines.length > 0 && (
        <label className="block text-sm font-medium">
          Listed under
          <select className="field mt-1" value={chosen?.key ?? ""} onChange={(e) => setListedUnderKey(e.target.value)} disabled={save.isPending}>
            {chosen === null && <option value="" disabled>— pick a heading —</option>}
            {options.map((o) => <option key={o.key} value={o.key}>{placementLabel(o.unit)}</option>)}
          </select>
          {needsPick
            ? <span className="mt-1 block text-sm font-normal text-red-700" role="alert">{PICK_PLACEMENT_TEXT}</span>
            : <span className="mt-1 block text-xs font-normal text-rce-muted">The assembly shows with the NECA rows under this heading.</span>}
        </label>
      )}

      <div className="space-y-1" data-testid="assembly-preview">
        <p className="text-xs text-rce-muted">Worked out from the attached units — never typed.</p>
        <AssemblyHoursLine assembly={{ totals: previewTotals }} />
        {badQuantity && missingCount === 0 && <p className="text-sm text-amber-800">Hours show once every quantity is a number above zero.</p>}
        {sentences.map((s) => <p key={s} className="text-sm text-amber-800">{s}</p>)}
      </div>

      <label className="block text-sm font-medium">
        Notes (optional)
        <textarea className="field mt-1 min-h-16" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} disabled={save.isPending} />
      </label>

      {(problem || save.error) && <p className="text-sm text-red-700" role="alert">{problem ?? (save.error as Error).message}</p>}
      <div className="flex flex-wrap items-start gap-2">
        <ActionButton variant="primary" onClick={submit} reason={saveReason} busy={save.isPending}>{save.isPending ? "Saving…" : "Save RCE Labor Assembly"}</ActionButton>
        <button className="btn btn-secondary" type="button" onClick={onCancel} disabled={save.isPending}>Cancel</button>
      </div>
    </div>
  );
}
