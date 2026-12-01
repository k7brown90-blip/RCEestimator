import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCan } from "../../lib/session";
import { ActionButton } from "./ActionButton";
import { necaApi, type NecaEditionView } from "./necaApi";
import { NECA_KEY } from "./necaKeys";

/**
 * The lifecycle buttons of one edition - "Approve edition" and "Discard staged edition" while it is staged, "Retire edition" once it is
 * active. ONE component: the Editions list and the edition's own page both draw it (one tool for one task). Every one needs the power
 * commercial_neca_import and says why on screen when it is unavailable; "Approve edition" also names every unmet condition.
 * Each asks first.
 */
export function EditionActions({ edition, onDiscarded }: { edition: NecaEditionView; onDiscarded?: () => void }) {
  const queryClient = useQueryClient();
  const power = useCan("commercial_neca_import");
  const changed = () => { void queryClient.invalidateQueries({ queryKey: NECA_KEY }); };

  const approve = useMutation({ mutationFn: () => necaApi.approve(edition.id), onSuccess: changed });
  const retire = useMutation({ mutationFn: () => necaApi.retire(edition.id), onSuccess: changed });
  const discard = useMutation({ mutationFn: () => necaApi.discard(edition.id), onSuccess: () => { changed(); onDiscarded?.(); } });
  const error = [approve, retire, discard].find((m) => m.error)?.error as Error | undefined;
  const busy = approve.isPending || retire.isPending || discard.isPending;

  const ask = (text: string, go: () => void) => { if (window.confirm(text)) go(); };

  return (
    <div className="flex flex-wrap items-start gap-2">
      {edition.status === "staged" && (
        <>
          <ActionButton
            variant="primary"
            busy={busy}
            reason={!power.allowed ? power.reason : edition.approveBlockers.length ? edition.approveBlockers.join(" ") : null}
            ariaLabel={`Approve edition ${edition.code}`}
            onClick={() => ask(`Approve ${edition.code}? It becomes the active edition and can no longer be edited - only overrides can change what a bid uses.`, () => approve.mutate())}
          >
            {approve.isPending ? "Approving…" : "Approve edition"}
          </ActionButton>
          <ActionButton
            variant="danger"
            busy={busy}
            reason={!power.allowed ? power.reason : null}
            ariaLabel={`Discard staged edition ${edition.code}`}
            onClick={() => ask(`Discard the staged edition ${edition.code}? Its rows and the uploaded PDF are deleted. This cannot be undone.`, () => discard.mutate())}
          >
            {discard.isPending ? "Discarding…" : "Discard staged edition"}
          </ActionButton>
        </>
      )}
      {edition.status === "active" && (
        <ActionButton
          variant="danger"
          busy={busy}
          reason={!power.allowed ? power.reason : edition.retireBlocker}
          ariaLabel={`Retire edition ${edition.code}`}
          onClick={() => ask(`Retire ${edition.code}? It leaves search and can no longer be used for new bids. Bids already locked keep it.`, () => retire.mutate())}
        >
          {retire.isPending ? "Retiring…" : "Retire edition"}
        </ActionButton>
      )}
      {error && <p className="w-full text-sm text-red-700" role="alert">{error.message}</p>}
    </div>
  );
}
