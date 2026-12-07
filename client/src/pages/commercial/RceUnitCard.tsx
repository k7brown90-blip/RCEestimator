import type { ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { COMPANY_UNIT_LABEL } from "../../../../shared/commercial/neca";
import { ActionButton } from "./ActionButton";
import { HoursLine } from "./HoursLine";
import { necaApi, type CompanyUnitView } from "./necaApi";
import { NECA_KEY } from "./necaKeys";
import { OPEN_FORM_REASON, useRceEditor } from "./rceEditor";

/**
 * One RCE labor unit (hours of its own) as it shows in the RCE labor units list AND in "Search NECA rows": the same Edit (opens the one
 * form in the section) and Remove (asks first). Greyed with the reason while a form is open. `children` is where the section puts the edit
 * form under the row being edited.
 */
export function RceUnitCard({ unit, testId, children }: { unit: CompanyUnitView; testId: string; children?: ReactNode }) {
  const queryClient = useQueryClient();
  const editor = useRceEditor();
  const blocked = editor.open ? OPEN_FORM_REASON : null;
  const remove = useMutation({ mutationFn: () => necaApi.removeCompanyUnit(unit.id), onSuccess: () => { void queryClient.invalidateQueries({ queryKey: NECA_KEY }); } });
  const askRemove = () => {
    if (window.confirm(`Remove the RCE labor unit "${unit.description}"? This cannot be undone (the removal is kept in History).`)) remove.mutate();
  };
  return (
    <li className="space-y-2 py-3" data-testid={testId}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="break-words font-medium">
            {unit.description} <span className="ml-1 rounded bg-rce-accentBg px-2 py-0.5 text-xs font-semibold">{COMPANY_UNIT_LABEL}</span>
          </p>
          <p className="text-xs text-rce-muted">Source: {unit.sourceNote}{unit.evidence ? ` · Evidence: ${unit.evidence}` : ""} · added by {unit.createdBy}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <ActionButton ariaLabel={`Edit ${unit.description}`} reason={blocked} onClick={() => editor.start({ kind: "unit", id: unit.id })}>Edit</ActionButton>
          <ActionButton variant="danger" ariaLabel={`Remove ${unit.description}`} reason={blocked} busy={remove.isPending} onClick={askRemove}>Remove</ActionButton>
        </div>
      </div>
      <HoursLine hours={unit} unit={unit.unitBasis} />
      {remove.error ? <p className="text-sm text-red-700" role="alert">{(remove.error as Error).message}</p> : null}
      {children}
    </li>
  );
}
