import { useState } from "react";
import type { FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  NECA_READ_ONLY_TEXT,
  NECA_RETIRED_READ_ONLY_TEXT,
  NECA_UNIT_BASES,
  NECA_UNIT_BASIS_LABELS,
  type NecaUnitBasis,
} from "../../../../shared/commercial/neca";
import { useCan } from "../../lib/session";
import { ActionButton } from "./ActionButton";
import { HoursFields } from "./HoursFields";
import { hoursToSend, type HoursDraft } from "./hoursDraft";
import { HoursLine } from "./HoursLine";
import { necaApi, type NecaEditionView, type NecaUnitView } from "./necaApi";
import { NecaBrowser, useNecaBrowser } from "./NecaBrowser";
import { NECA_KEY } from "./necaKeys";
import { pageLabel } from "./necaPages";
import { OverrideControls } from "./OverrideControls";
import { RepeatControls } from "./RepeatControls";

export interface ReviewTarget {
  /** The PDF page to show. */
  page: number;
  unitId?: string;
}

/**
 * Review: the NECA browser (the tree of sections and headings, the rows under the one picked, and the PDF page it was read from beside them -
 * the same browser an RCE Labor Assembly's "Browse by section" uses), with the row being corrected under the rows.
 *  - "Correct this row" / "Save" is the only way to change a row's numbers, and only while the edition is staged (the server refuses it otherwise).
 *  - A repeated row has "Confirm" / "Rename" right there (RepeatControls), and "Next unconfirmed repeat" walks through them, one click each.
 *  - On an active edition the selected row has "Add override" (OverrideControls, the same control the search uses).
 */
export function ReviewPanel({ edition, target, onClose }: { edition: NecaEditionView; target: ReviewTarget | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const power = useCan("commercial_neca_import");
  const browser = useNecaBrowser(edition.id, target, target?.unitId ?? null);
  const [nextNote, setNextNote] = useState<string | null>(null);
  const [seenTarget, setSeenTarget] = useState(target);

  // A page opened from the staging report (again) moves Review to it.
  if (target !== seenTarget) {
    setSeenTarget(target);
    if (target) browser.showPage(target.page);
  }

  const selected = browser.selected;

  /** Steps FORWARD from the row on screen (`from`) to the next unconfirmed repeat in reading order, and back to the first after the last. */
  const jumpToNextRepeat = async (from: NecaUnitView | null) => {
    setNextNote(null);
    const next = await necaApi.units(edition.id, { flag: "unconfirmed" });
    const after = from ? next.units.find((r) => r.sortOrder > from.sortOrder) : undefined;
    const u = after ?? next.units[0];
    if (!u) {
      setNextNote("No repeated row is waiting for you.");
      void queryClient.invalidateQueries({ queryKey: NECA_KEY });
      return;
    }
    if (from && u.id === from.id) setNextNote("This is the only unconfirmed repeat left.");
    else if (from && !after) setNextNote("That was the last one in the book; back to the first unconfirmed repeat.");
    browser.showRow(u);
  };
  const nextReason = edition.status !== "staged" ? "Repeated rows are confirmed before the edition is approved." : edition.unconfirmedRepeats === 0 ? "No repeated row is waiting for you." : null;

  return (
    <section className="card space-y-3 p-4" aria-label="Review">
      <NecaBrowser
        browser={browser}
        heading={<h2 className="text-lg font-semibold">Review</h2>}
        actions={
          <>
            <ActionButton variant="primary" reason={nextReason} onClick={() => void jumpToNextRepeat(selected)}>
              Next unconfirmed repeat{edition.unconfirmedRepeats > 0 && edition.status === "staged" ? ` (${edition.unconfirmedRepeats} left)` : ""}
            </ActionButton>
            <button className="btn btn-secondary" type="button" onClick={onClose}>Close review</button>
          </>
        }
        notice={nextNote && <p className="text-sm text-rce-muted">{nextNote}</p>}
        renderSelected={(unit) => (
          <CorrectRow
            key={unit.id}
            edition={edition}
            unit={unit}
            powerReason={power.allowed ? null : power.reason}
            onRepeatDone={() => void jumpToNextRepeat(unit)}
            onChanged={() => { void queryClient.invalidateQueries({ queryKey: NECA_KEY }); }}
          />
        )}
      />
    </section>
  );
}

function CorrectRow({ edition, unit, powerReason, onRepeatDone, onChanged }: {
  edition: NecaEditionView;
  unit: NecaUnitView;
  powerReason: string | null;
  onRepeatDone: () => void;
  onChanged: () => void;
}) {
  const [label, setLabel] = useState(unit.rowLabel);
  const [basis, setBasis] = useState<NecaUnitBasis | "">((unit.unitBasis as NecaUnitBasis | null) ?? "");
  const [hours, setHours] = useState<HoursDraft>({ rawNormal: unit.rawNormal ?? "", rawDifficult: unit.rawDifficult ?? "", rawVeryDifficult: unit.rawVeryDifficult ?? "" });
  // A new label on an unconfirmed repeat IS telling it apart, so Save also confirms it and Review moves on to the next repeat (Kyle,
  // 2026-12-06: Save, then Confirm, then re-finding the page for every row was too many steps). "Undo confirm" still reverses the confirm.
  const save = useMutation({
    mutationFn: async () => {
      await necaApi.correctUnit(unit.id, { rowLabel: label.trim(), unitBasis: basis === "" ? null : basis, ...hoursToSend(hours) });
      const settles = unit.repeatConfirmed === false && label.trim() !== unit.rowLabel;
      if (settles) await necaApi.confirmRepeat(unit.id);
      return settles;
    },
    onSuccess: (settles) => { onChanged(); if (settles) onRepeatDone(); },
  });
  const locked = edition.status === "staged" ? null : edition.status === "retired" ? NECA_RETIRED_READ_ONLY_TEXT : NECA_READ_ONLY_TEXT;
  const submit = (e: FormEvent) => { e.preventDefault(); if (!locked) save.mutate(); };
  const overrideAddReason = edition.status === "active" ? null : edition.status === "staged" ? "An override can be added once the edition is approved (active)." : "This edition is retired, so it can take no new override.";

  return (
    <div className="space-y-3">
      <form className="space-y-3 rounded-md border border-rce-border bg-rce-surface p-3" onSubmit={submit} aria-label="Correct this row">
        <h3 className="font-semibold">Correct this row</h3>
        <p className="break-words text-xs text-rce-muted">{unit.fullDescription} · {pageLabel(unit.printedPage, unit.page)}</p>
        <label className="block text-sm font-medium">Label
          <input className="field mt-1" value={label} onChange={(e) => setLabel(e.target.value)} disabled={!!locked || save.isPending} maxLength={500} />
        </label>
        <label className="block text-sm font-medium">Unit basis
          <select className="field mt-1" value={basis} onChange={(e) => setBasis(e.target.value as NecaUnitBasis | "")} disabled={!!locked || save.isPending}>
            <option value="">(no unit printed)</option>
            {NECA_UNIT_BASES.map((b) => <option key={b} value={b}>{NECA_UNIT_BASIS_LABELS[b]}</option>)}
          </select>
        </label>
        <HoursFields idPrefix={`correct-${unit.id}`} value={hours} onChange={setHours} disabled={!!locked || save.isPending} />
        <div>
          <p className="text-xs font-semibold text-rce-muted">Worked out by the server after you save</p>
          <HoursLine hours={unit} unit={unit.unitBasis} />
        </div>
        {save.error && <p className="text-sm text-red-700" role="alert">{(save.error as Error).message}</p>}
        {save.isSuccess && !save.isPending && <p className="text-sm text-green-800">Saved.</p>}
        <ActionButton type="submit" variant="primary" reason={locked} busy={save.isPending}>{save.isPending ? "Saving…" : "Save"}</ActionButton>
      </form>

      {unit.repeatOriginalKey !== null && (
        <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3" data-testid="review-repeat">
          <h3 className="font-semibold">This row repeats</h3>
          <p className="text-xs">
            The manual prints this row more than once, so this later copy was given its own number. Look at the printed page. If it needs a different label, change the Label above and click Save: that confirms it too and moves on to the next repeat. If it is right as printed, click Confirm.
          </p>
          <RepeatControls
            unitId={unit.id}
            confirmed={unit.repeatConfirmed === true}
            confirmedBy={unit.repeatConfirmedBy}
            stableKey={unit.stableKey}
            readOnly={locked}
            label={`the repeated row on ${pageLabel(unit.printedPage, unit.page).toLowerCase()}`}
            onDone={onRepeatDone}
          />
        </div>
      )}

      <div className="space-y-2 rounded-md border border-rce-border p-3">
        <h3 className="font-semibold">Override</h3>
        <p className="text-xs text-rce-muted">A company override of this row's hours, with a reason. NECA's own numbers above never change.</p>
        <OverrideControls unit={unit} powerReason={powerReason} addReason={overrideAddReason} onChanged={onChanged} />
      </div>
    </div>
  );
}
