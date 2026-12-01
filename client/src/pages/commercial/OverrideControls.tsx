import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { OVERRIDE_LABEL } from "../../../../shared/commercial/neca";
import { ActionButton } from "./ActionButton";
import { HoursLine } from "./HoursLine";
import { necaApi, type NecaUnitView, type OverrideInput, type OverrideView } from "./necaApi";
import { OverrideForm } from "./OverrideForm";

/**
 * The ONE override control of a NECA row: "Add override" and, under it, each override labelled "Override" with "Edit override" and
 * "Remove override". The search results and Review both draw it (one tool for one task). `blockedReason` is why adding or editing is
 * unavailable (no power, or the edition is not active) and is printed beside the greyed buttons; removing is never blocked by the
 * edition (it is the way out), only by the power.
 */
export function OverrideControls({ unit, powerReason, addReason, onChanged }: {
  unit: NecaUnitView;
  /** Why the login may not use overrides at all (the power's sentence), or null. */
  powerReason: string | null;
  /** Why "Add override" / "Edit override" is unavailable even for a login with the power (the edition is not active), or null. */
  addReason: string | null;
  onChanged: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<OverrideView | null>(null);
  const add = useMutation({ mutationFn: (input: OverrideInput) => necaApi.addOverride(unit.id, input), onSuccess: () => { setAdding(false); onChanged(); } });
  const update = useMutation({ mutationFn: (v: { id: string; input: OverrideInput }) => necaApi.updateOverride(v.id, v.input), onSuccess: () => { setEditing(null); onChanged(); } });
  const remove = useMutation({ mutationFn: (id: string) => necaApi.removeOverride(id), onSuccess: onChanged });
  const removeError = remove.error as Error | null;
  const changeReason = powerReason ?? addReason;

  const askRemove = (o: OverrideView) => {
    if (window.confirm(`Remove this override of ${unit.fullDescription}? The NECA row is not affected.`)) remove.mutate(o.id);
  };

  return (
    <div className="space-y-2" data-testid="override-controls">
      <ActionButton reason={changeReason} onClick={() => { setAdding(true); setEditing(null); }} busy={adding} ariaLabel={`Add override to ${unit.fullDescription}`}>Add override</ActionButton>
      {unit.overrides.map((o) => (
        <div key={o.id} className="rounded-md border border-amber-300 bg-amber-50 p-2" data-testid="override-item">
          <p className="text-sm font-semibold">{OVERRIDE_LABEL}</p>
          <HoursLine hours={o} unit={unit.unitBasis} />
          <p className="mt-1 text-xs">Reason: {o.reason} · approved by {o.approvedBy}</p>
          {editing?.id === o.id ? (
            <OverrideForm
              unitLabel={unit.fullDescription}
              unitBasis={unit.unitBasis}
              override={o}
              saving={update.isPending}
              error={update.error ? (update.error as Error).message : null}
              onSave={(input) => update.mutate({ id: o.id, input })}
              onCancel={() => { update.reset(); setEditing(null); }}
            />
          ) : (
            <div className="mt-2 flex flex-wrap gap-2">
              <ActionButton reason={changeReason} onClick={() => { setEditing(o); setAdding(false); }} ariaLabel={`Edit override of ${unit.fullDescription}`}>Edit override</ActionButton>
              <ActionButton variant="danger" reason={powerReason} busy={remove.isPending} onClick={() => askRemove(o)} ariaLabel={`Remove override of ${unit.fullDescription}`}>Remove override</ActionButton>
            </div>
          )}
        </div>
      ))}
      {removeError && <p className="text-sm text-red-700" role="alert">{removeError.message}</p>}
      {adding && (
        <OverrideForm
          unitLabel={unit.fullDescription}
          unitBasis={unit.unitBasis}
          override={null}
          saving={add.isPending}
          error={add.error ? (add.error as Error).message : null}
          onSave={(input) => add.mutate(input)}
          onCancel={() => { add.reset(); setAdding(false); }}
        />
      )}
    </div>
  );
}
