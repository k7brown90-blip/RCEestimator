import { useMemo, useState } from "react";
import { PageHeader } from "../../components/PageHeader";
import { CommercialAccess } from "./CommercialAccess";
import { CommercialTabs } from "./CommercialTabs";
import { RceLaborUnitsPanel } from "./RceLaborUnitsPanel";
import { EditionsPanel } from "./EditionsPanel";
import { NecaSearchPanel } from "./NecaSearchPanel";
import { RceEditorContext, type OpenForm } from "./rceEditor";

/**
 * Commercial -> NECA labor units (build plan M2). The editions ("Import edition", Open / Review, Approve / Discard / Retire), the
 * search of the active edition, and the RCE labor units. Click path from the Dashboard: Commercial (menu), then "NECA labor units".
 */
export function NecaPage() {
  // The one open form of the RCE labor units section, shared with the search results' Edit buttons.
  const [open, setOpen] = useState<OpenForm | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const editor = useMemo(
    () => ({
      open,
      notice,
      start: (form: OpenForm) => { setNotice(null); setOpen(form); },
      close: (why?: string) => { setNotice(why ?? null); setOpen(null); },
    }),
    [open, notice],
  );
  return (
    <CommercialAccess>
      <RceEditorContext.Provider value={editor}>
      <div className="space-y-5 pb-24">
        <PageHeader title="Commercial" subtitle="NECA labor units: the published hours every commercial bid reads." />
        <CommercialTabs />
        <EditionsPanel />
        <NecaSearchPanel />
        <RceLaborUnitsPanel />
      </div>
      </RceEditorContext.Provider>
    </CommercialAccess>
  );
}
