import { Link, Navigate, Route, Routes, useLocation, useParams } from "react-router-dom";
import { AppShell } from "./components/AppShell";
import { CrashBoundary } from "./components/CrashBoundary";
import { AccountDetailPage } from "./pages/AccountDetailPage";
import { AccountsPage } from "./pages/AccountsPage";
import { CalendarPage } from "./pages/CalendarPage";
import { DashboardPage } from "./pages/DashboardPage";
import { JobsPage } from "./pages/JobsPage";
import { LeadsPage } from "./pages/LeadsPage";
import { LeadFormPage } from "./pages/LeadFormPage";
import { PinLoginPage } from "./pages/PinLoginPage";
import { PropertyDetailPage } from "./pages/PropertyDetailPage";
import { SettingsPage } from "./pages/SettingsPage";
import { TeamPage } from "./pages/TeamPage";
import { TechnicianPage } from "./pages/TechnicianPage";
import { PriceBookIntakePage } from "./pages/PriceBookIntakePage";
import { FinancialsPage } from "./pages/FinancialsPage";
import { PresentationPage } from "./pages/PresentationPage";
import { EstimatesPage } from "./pages/EstimatesPage";
import { CampaignsPage } from "./pages/CampaignsPage";
import { VisitWorkspacePage } from "./pages/VisitWorkspacePage";
import { PriceBookCatalogPage } from "./pages/PriceBookCatalogPage";
import { SigningModePage } from "./pages/SigningModePage";
import { TrucksPage } from "./pages/TrucksPage";
import { PurchasingPage } from "./pages/PurchasingPage";
import { MessagesPage } from "./pages/MessagesPage";
import { ProjectsPage } from "./pages/commercial/ProjectsPage";
import { ProjectPage } from "./pages/commercial/ProjectPage";
import { NecaPage } from "./pages/commercial/NecaPage";
import { NecaEditionPage } from "./pages/commercial/NecaEditionPage";

/** PUNCHLIST C6: the shell's catch-all — an unknown path inside the app said nothing before this. */
function NotFoundPage() {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 text-center">
      <h1 className="text-lg font-semibold text-rce-text">Page not found</h1>
      <p className="text-sm text-rce-muted">There's nothing here. The link may be old or mistyped.</p>
      <Link to="/" className="btn btn-primary text-sm">
        Go home
      </Link>
    </div>
  );
}

function RequireAuth({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  const token = localStorage.getItem("rce_token");
  if (!token) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }
  return <>{children}</>;
}

/** Customers were renamed to Accounts; keep old links and bookmarks working. */
function RedirectCustomerToAccount() {
  const { customerId } = useParams();
  return <Navigate to={`/accounts/${customerId}`} replace />;
}

/**
 * Inventory became Purchasing & Stock (tab separation, 2026-09-20). The query string rides
 * along: a bookmarked `/inventory?po=…` is an open P.O. drawer, and a redirect that dropped it
 * would land on the page with the drawer closed.
 */
function RedirectInventoryToPurchasing() {
  const { search } = useLocation();
  return <Navigate to={{ pathname: "/purchasing", search }} replace />;
}

function App() {
  return (
    <Routes>
      <Route path="/login" element={<PinLoginPage />} />
      <Route
        path="*"
        element={
          <RequireAuth>
            <AppShell>
              <CrashBoundary>
              <Routes>
                <Route path="/" element={<Navigate to="/dashboard" replace />} />
                <Route path="/dashboard" element={<DashboardPage />} />
                <Route path="/jobs" element={<JobsPage />} />
                <Route path="/calendar" element={<CalendarPage />} />
                <Route path="/leads" element={<LeadsPage />} />
                {/* Messages (work order agent-team, U3): every conversation, and what is waiting for approval. */}
                <Route path="/messages" element={<MessagesPage />} />
                <Route path="/leads/new" element={<LeadFormPage />} />
                <Route path="/leads/:leadId/edit" element={<LeadFormPage />} />
                <Route path="/accounts" element={<AccountsPage />} />
                <Route path="/accounts/:accountId" element={<AccountDetailPage />} />
                <Route path="/customers" element={<Navigate to="/accounts" replace />} />
                <Route path="/customers/:customerId" element={<RedirectCustomerToAccount />} />
                <Route path="/properties/:propertyId" element={<PropertyDetailPage />} />
                <Route path="/visits/:visitId" element={<VisitWorkspacePage />} />
                <Route path="/estimates" element={<EstimatesPage />} />
                {/* Invoices merged into Financials (Kyle, 2026-09-07). Route kept so old
                    links and bookmarks land on the Payments received card. */}
                <Route path="/invoices" element={<Navigate to="/financials" replace />} />
                <Route path="/campaigns" element={<CampaignsPage />} />
                {/* Still routable — reached from an account or a visit, never from the nav.
                    The full-move ruling removed the standalone ENTRY POINT, not the screen. */}
                <Route path="/estimate-intake" element={<PriceBookIntakePage />} />
                {/* Reviewing the estimate WITH the customer (Kyle, 2026-08-19):
                    "The presentation screen effectively replaces the review button
                     as it is the review with the customer." */}
                <Route path="/present/:draftId" element={<PresentationPage />} />
                {/* In-person signing: a full-screen view inside the operator session.
                    No device lock — Kyle vetoed it 2026-08-18. */}
                <Route path="/sign-in-person/:estimateId" element={<SigningModePage />} />
                {/* The book itself (Kyle, 2026-08-30, Option A): items, prices,
                    categories — edited in place, with the workbook's math. */}
                <Route path="/price-book" element={<PriceBookCatalogPage />} />
                <Route path="/team" element={<TeamPage />} />
                {/* Selecting a member opens their pay week (Kyle, 2026-09-11). */}
                <Route path="/team/:technicianId" element={<TechnicianPage />} />
                <Route path="/financials" element={<FinancialsPage />} />
                <Route path="/trucks" element={<TrucksPage />} />
                {/* Buying and what is on hand (tab separation, 2026-09-20): the Purchases card
                    and receipt review moved here from Financials, beside the stock on every
                    truck and in the warehouse, the tool register and the POs to land
                    (Kyle, 2026-09-09: "We need an inventory tab"). */}
                <Route path="/purchasing" element={<PurchasingPage />} />
                <Route path="/inventory" element={<RedirectInventoryToPurchasing />} />
                <Route path="/settings" element={<SettingsPage />} />
                {/* Commercial estimating (build plan 2026-11-29 M1): the project list and one project. */}
                <Route path="/commercial" element={<ProjectsPage />} />
                <Route path="/commercial/projects" element={<Navigate to="/commercial" replace />} />
                <Route path="/commercial/projects/:projectId" element={<ProjectPage />} />
                {/* Commercial estimating M2: the NECA labor-unit editions, and one edition (report, Review, History). */}
                <Route path="/commercial/neca" element={<NecaPage />} />
                <Route path="/commercial/neca/editions/:editionId" element={<NecaEditionPage />} />
                {/* PUNCHLIST C6: an unknown path inside the shell used to render an empty card —
                    nothing said the URL was wrong or offered a way back. */}
                <Route path="*" element={<NotFoundPage />} />
              </Routes>
              </CrashBoundary>
            </AppShell>
          </RequireAuth>
        }
      />
    </Routes>
  );
}

export default App;
