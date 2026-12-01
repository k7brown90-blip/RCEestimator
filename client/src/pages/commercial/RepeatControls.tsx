import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { necaApi } from "./necaApi";
import { NECA_KEY } from "./necaKeys";

/**
 * The ONE control for a repeated key (ruling G12): "Confirm" (it is as printed), "Rename" (give it its own name), and "Undo confirm" once done.
 * The staging report's list and Review (beside the printed page) both draw it, so there is a single way to do the job. Each button waits only for ITS
 * OWN request, never for another row's. `readOnly` is the sentence shown when the edition can no longer be changed (the buttons grey with it).
 */
export function RepeatControls({ unitId, confirmed, confirmedBy, stableKey, readOnly, label, onDone }: {
  unitId: string;
  confirmed: boolean;
  confirmedBy: string | null;
  stableKey: string;
  readOnly: string | null;
  /** What the buttons' accessible names refer to ("the repeated row on printed page 159"). */
  label: string;
  /** Called after a Confirm or a Rename succeeds (Review moves on to the next unconfirmed repeat). */
  onDone?: () => void;
}) {
  const queryClient = useQueryClient();
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState("");
  const changed = () => { void queryClient.invalidateQueries({ queryKey: NECA_KEY }); };

  const confirm = useMutation({ mutationFn: () => necaApi.confirmRepeat(unitId), onSuccess: () => { changed(); onDone?.(); } });
  const rename = useMutation({ mutationFn: (key: string) => necaApi.renameRepeat(unitId, key), onSuccess: () => { setRenaming(false); changed(); onDone?.(); } });
  const undo = useMutation({ mutationFn: () => necaApi.unconfirmRepeat(unitId), onSuccess: changed });
  const error = (confirm.error ?? rename.error ?? undo.error) as Error | null;

  return (
    <span className="flex flex-wrap items-start gap-2" data-testid="repeat-controls">
      {confirmed ? (
        <>
          <strong className="text-sm text-green-800">Confirmed{confirmedBy ? ` by ${confirmedBy}` : ""}</strong>
          <button className="btn btn-secondary" type="button" onClick={() => undo.mutate()} disabled={!!readOnly || undo.isPending} title={readOnly ?? undefined} aria-label={`Undo confirm of ${label}`}>
            {undo.isPending ? "Undoing…" : "Undo confirm"}
          </button>
        </>
      ) : (
        <>
          <button className="btn btn-primary" type="button" onClick={() => confirm.mutate()} disabled={!!readOnly || confirm.isPending} title={readOnly ?? undefined} aria-label={`Confirm ${label}`}>
            {confirm.isPending ? "Confirming…" : "Confirm"}
          </button>
          <button className="btn btn-secondary" type="button" onClick={() => { setRenaming(true); setDraft(stableKey); rename.reset(); }} disabled={!!readOnly || renaming} title={readOnly ?? undefined} aria-label={`Rename ${label}`}>Rename</button>
        </>
      )}
      {readOnly && <span className="w-full text-xs text-amber-800">{readOnly}</span>}
      {renaming && (
        <form
          className="w-full space-y-2 rounded-md border border-rce-border bg-white p-2"
          onSubmit={(e) => { e.preventDefault(); rename.mutate(draft.trim()); }}
          aria-label="Rename repeated key"
        >
          <p className="text-xs text-rce-muted">
            This is the name the row is stored under, so it does not clash with the row above it that has the same name. It does not change the printed manual or the hours.
          </p>
          <label className="block text-xs font-medium">New name
            <input className="field mt-1 font-mono text-xs" value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={500} />
          </label>
          <span className="flex gap-2">
            <button className="btn btn-primary" type="submit" disabled={rename.isPending || !draft.trim()}>{rename.isPending ? "Saving…" : "Save new name"}</button>
            <button className="btn btn-secondary" type="button" onClick={() => setRenaming(false)} disabled={rename.isPending}>Cancel</button>
          </span>
        </form>
      )}
      {error && <span className="w-full text-sm text-red-700" role="alert">{error.message}</span>}
    </span>
  );
}
