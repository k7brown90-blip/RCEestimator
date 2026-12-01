import { PageHeader } from "../../components/PageHeader";
import { CommercialAccess } from "./CommercialAccess";
import { CommercialTabs } from "./CommercialTabs";
import { CompanyUnitsPanel } from "./CompanyUnitsPanel";
import { EditionsPanel } from "./EditionsPanel";
import { NecaSearchPanel } from "./NecaSearchPanel";

/**
 * Commercial -> NECA labor units (build plan M2). The editions ("Import edition", Open / Review, Approve / Discard / Retire), the
 * search of the active edition, and the company units. Click path from the Dashboard: Commercial (menu), then "NECA labor units".
 */
export function NecaPage() {
  return (
    <CommercialAccess>
      <div className="space-y-5 pb-24">
        <PageHeader title="Commercial" subtitle="NECA labor units: the published hours every commercial bid reads." />
        <CommercialTabs />
        <EditionsPanel />
        <NecaSearchPanel />
        <CompanyUnitsPanel />
      </div>
    </CommercialAccess>
  );
}
