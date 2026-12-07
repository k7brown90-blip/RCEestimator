/**
 * Commercial estimating, M2 (build plan 2026-11-29 section 10): the NECA screens. The editions list with "Import edition" and the
 * lifecycle buttons greyed WITH their reasons, import progress and its 2-second check, the staging report (counts, lists, repeated keys
 * with Confirm / Rename), Review (tree, rows, "Correct this row", the printed page), search (Divisions 26 and 27 first, "All divisions"),
 * overrides and RCE labor units. Every name and number below is invented.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { renderWithProviders } from "../../test/renderWithProviders";
import { api } from "../../lib/api";
import { OWNER_NO_GRANT, PIN_SESSION } from "../../test/sessions";
import { CRM_POWERS } from "../../../../shared/crmPowers";
import { NECA_IMPORT_NOT_RUNNING_TEXT, NECA_READ_ONLY_TEXT } from "../../../../shared/commercial/neca";
import { commercialApi, UploadCancelled } from "./commercialApi";
import { ProjectsPage } from "./ProjectsPage";
import { NecaPage } from "./NecaPage";
import { NecaEditionPage } from "./NecaEditionPage";
import { necaApi, type CompanyUnitView, type NecaEditionView, type NecaReport, type NecaUnitView, type OverrideView } from "./necaApi";
import { importStatusText, necaPollInterval } from "./necaKeys";
import { describeNecaChange } from "./describeNecaChange";

afterEach(() => vi.restoreAllMocks());

const POWER_REASON = CRM_POWERS.commercial_neca_import.reason;

const job = (over: Partial<NonNullable<NecaEditionView["job"]>> = {}): NonNullable<NecaEditionView["job"]> => ({
  id: "j1", kind: "neca.import", state: "done", progress: 100, message: "100 rows in 3 sections", createdAt: new Date().toISOString(), startedAt: null, finishedAt: null, ...over,
});

const edition = (over: Partial<NecaEditionView> = {}): NecaEditionView => ({
  id: "e1", code: "SYN_1", title: "Synthetic Labor Units", status: "staged", sourceFileName: "synthetic.pdf", sourceBytes: 2_000_000,
  importedAt: "2026-12-01T12:00:00.000Z", importedBy: "Kyle", approvedAt: null, approvedBy: null, retiredAt: null, retiredBy: null,
  parsed: true, pageCount: 40, parserRows: 100, independentRows: 100, countDifference: 0, unitCount: 100, unconfirmedRepeats: 0,
  job: job(), approveBlockers: [], retireBlocker: null, ...over,
});

const unit = (over: Partial<NecaUnitView> = {}): NecaUnitView => ({
  id: "u1", editionId: "e1", sectionId: "s1", headingId: "h1", headingTitle: "Sprocket Tube", stableKey: "26 05 33|sprocket tube|3/4-inch", rowLabel: "3/4-inch",
  fullDescription: "26 05 33 › Sprocket Tube › 3/4-inch", unitBasis: "C", divisor: 100, rawNormal: "1.25", rawDifficult: "1.50", rawVeryDifficult: "1.75",
  perUnitNormal: "0.0125", perUnitDifficult: "0.015", perUnitVeryDifficult: "0.0175", page: 12, printedPage: 11, sortOrder: 1, sectionCode: "26 05 33", sectionTitle: "Sprocket Raceways", division: 26, notes: null, revised: false,
  repeatOriginalKey: null, repeatConfirmed: null, repeatConfirmedBy: null, overrides: [], ...over,
});

const report = (over: Partial<NecaReport> = {}): NecaReport => ({
  parserRows: 100, independentRows: 100, pdfPages: 40, tablePages: 30, unitBasisCounts: { E: 70, C: 20, M: 10 }, rowsPerDivision: { "26": 90, "27": 10 },
  rowsPerSection: [{ sectionId: "s1", masterFormat: "26 05 33", title: "Sprocket Raceways", division: 26, rows: 90, pageStart: 10, pageEnd: 20 }],
  rowsWithBlankColumn: { count: 0, rows: [] }, nonAscendingRows: { count: 0, rows: [] }, rowsWithoutKnownUnit: { count: 0, rows: [] },
  lowConfidencePages: [], reviewLines: [], pagesWhereCountsDiffer: [], repeatedKeys: [], duplicateFinalKeys: 0, rowListLimit: 300,
  printedPages: { "12": 11, "13": 12, "61": 60, "78": 77, "103": 102, "104": 103 }, ...over,
});

const override = (over: Partial<OverrideView> = {}): OverrideView => ({
  id: "o1", necaUnitId: "u1", rawNormal: "1.10", rawDifficult: null, rawVeryDifficult: "1.60", perUnitNormal: "0.011", perUnitDifficult: null, perUnitVeryDifficult: "0.016",
  reason: "Crew speed on our last jobs", approvedBy: "Kyle", effectiveFrom: "2026-12-01T00:00:00.000Z", effectiveTo: null, createdAt: "2026-12-01T00:00:00.000Z", ...over,
});

const companyUnit = (over: Partial<CompanyUnitView> = {}): CompanyUnitView => ({
  id: "c1", description: "Odd widget run", unitBasis: "E", divisor: 1, rawNormal: "1.00", rawDifficult: "1.20", rawVeryDifficult: null,
  perUnitNormal: "1", perUnitDifficult: "1.2", perUnitVeryDifficult: null, sourceNote: "Shop log, 2026", evidence: null,
  effectiveFrom: "2026-12-01T00:00:00.000Z", effectiveTo: null, createdBy: "Kyle", createdAt: "2026-12-01T00:00:00.000Z", ...over,
});

function mockSession(session = PIN_SESSION) {
  vi.spyOn(api, "session").mockResolvedValue(session);
}

function quietNecaPage(editions: NecaEditionView[] = [], units: CompanyUnitView[] = []) {
  vi.spyOn(commercialApi, "storageStatus").mockResolvedValue({ ready: true });
  vi.spyOn(necaApi, "editions").mockResolvedValue(editions);
  vi.spyOn(necaApi, "companyUnits").mockResolvedValue(units);
  vi.spyOn(necaApi, "assemblies").mockResolvedValue([]);
  vi.spyOn(necaApi, "companyHistory").mockResolvedValue([]);
}

describe("the Commercial switch", () => {
  it("shows Projects and NECA labor units at the top of the Projects list, the NECA one linking to the NECA page", async () => {
    mockSession();
    vi.spyOn(commercialApi, "projects").mockResolvedValue([]);
    renderWithProviders(<ProjectsPage />, { route: "/commercial" });
    const nav = await screen.findByRole("navigation", { name: "Commercial" });
    expect(within(nav).getByRole("link", { name: "Projects" })).toHaveAttribute("href", "/commercial");
    expect(within(nav).getByRole("link", { name: "NECA labor units" })).toHaveAttribute("href", "/commercial/neca");
  });
});

describe("Editions", () => {
  it("lists each edition with its status, Open and Review, and says when none exists", async () => {
    mockSession();
    quietNecaPage([edition({ status: "active", approvedBy: "Kyle", approveBlockers: ["This edition is already active."] })]);
    renderWithProviders(<NecaPage />, { route: "/commercial/neca" });
    const row = await screen.findByTestId("edition-row");
    expect(within(row).getByText("SYN_1")).toBeInTheDocument();
    expect(within(row).getByTestId("edition-status")).toHaveTextContent("Active");
    // ONE button per edition: "Review" for one that is read, landing on its report with Review open.
    expect(within(row).getByRole("link", { name: "Review SYN_1" })).toHaveAttribute("href", "/commercial/neca/editions/e1?review=1");
    expect(within(row).queryByRole("link", { name: "Open SYN_1" })).not.toBeInTheDocument();
    expect(within(row).getByTestId("edition-import-status")).toHaveTextContent("100 rows read from 40 pages · parser 100 rows, independent count 100 (0% apart)");
  });

  it("says so when there is no edition yet", async () => {
    mockSession();
    quietNecaPage([]);
    renderWithProviders(<NecaPage />, { route: "/commercial/neca" });
    expect(await screen.findByText(/No edition yet/)).toBeInTheDocument();
  });

  it("greys 'Import edition' with the power's reason when the login does not hold the power, and enables it when it does", async () => {
    mockSession(OWNER_NO_GRANT);
    quietNecaPage([]);
    const { unmount } = renderWithProviders(<NecaPage />, { route: "/commercial/neca" });
    const button = await screen.findByRole("button", { name: "Import edition" });
    await waitFor(() => expect(button).toBeDisabled());
    expect(screen.getAllByText(POWER_REASON).length).toBeGreaterThan(0);
    unmount();
    vi.restoreAllMocks();
    mockSession(PIN_SESSION);
    quietNecaPage([]);
    renderWithProviders(<NecaPage />, { route: "/commercial/neca" });
    expect(await screen.findByRole("button", { name: "Import edition" })).toBeEnabled();
  });

  it("greys 'Approve edition' with every unmet condition printed beside it", async () => {
    mockSession();
    const blockers = ["2 repeated keys are still unconfirmed. Open Review and click \"Next unconfirmed repeat\" to confirm or relabel each one.", "The parser's row count (100) and the independent count (120) differ by 16.667%; they must agree within 1%."];
    quietNecaPage([edition({ approveBlockers: blockers, unconfirmedRepeats: 2 })]);
    renderWithProviders(<NecaPage />, { route: "/commercial/neca" });
    const approve = await screen.findByRole("button", { name: "Approve edition SYN_1" });
    expect(approve).toBeDisabled();
    expect(screen.getByText(blockers.join(" "))).toBeInTheDocument();
  });

  it("'Approve edition' asks first, then approves", async () => {
    mockSession();
    quietNecaPage([edition()]);
    const approve = vi.spyOn(necaApi, "approve").mockResolvedValue(edition({ status: "active" }));
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    renderWithProviders(<NecaPage />, { route: "/commercial/neca" });
    const button = await screen.findByRole("button", { name: "Approve edition SYN_1" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(approve).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(approve).toHaveBeenCalledWith("e1"));
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it("'Discard staged edition' asks first and is its own way out of a staged or failed import", async () => {
    mockSession();
    quietNecaPage([edition({ parsed: false, job: job({ state: "failed", message: "No labor rows were found in this PDF." }), approveBlockers: ["This edition is still being read from the PDF."] })]);
    const discard = vi.spyOn(necaApi, "discard").mockResolvedValue(undefined);
    vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    renderWithProviders(<NecaPage />, { route: "/commercial/neca" });
    expect(await screen.findByTestId("edition-import-status")).toHaveTextContent("Import failed — No labor rows were found in this PDF.");
    const button = screen.getByRole("button", { name: "Discard staged edition SYN_1" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(discard).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(discard).toHaveBeenCalledWith("e1"));
  });

  it("an active edition offers 'Retire edition' (asks first), greyed with the reason when something uses it", async () => {
    mockSession();
    quietNecaPage([edition({ status: "active", retireBlocker: "Draft bid Harbor Office uses this edition." })]);
    renderWithProviders(<NecaPage />, { route: "/commercial/neca" });
    expect(await screen.findByRole("button", { name: "Retire edition SYN_1" })).toBeDisabled();
    expect(screen.getByText("Draft bid Harbor Office uses this edition.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Approve edition/ })).not.toBeInTheDocument();
  });

  it("an active edition with nothing using it retires after asking", async () => {
    mockSession();
    quietNecaPage([edition({ status: "active" })]);
    const retire = vi.spyOn(necaApi, "retire").mockResolvedValue(edition({ status: "retired" }));
    vi.spyOn(window, "confirm").mockReturnValue(true);
    renderWithProviders(<NecaPage />, { route: "/commercial/neca" });
    const button = await screen.findByRole("button", { name: "Retire edition SYN_1" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(retire).toHaveBeenCalledWith("e1"));
  });

  it("shows import progress, and asks again every 2 seconds only while an import is moving (30 s when the worker is silent, never when settled)", () => {
    const now = Date.now();
    const running = edition({ parsed: false, job: job({ state: "running", progress: 30, message: "Reading page 12 of 40…" }) });
    expect(importStatusText(running, now)).toBe("Reading page 12 of 40… (30%)");
    expect(necaPollInterval([running], now)).toBe(2000);
    const queued = edition({ parsed: false, job: job({ state: "queued", progress: 0, createdAt: new Date(now).toISOString() }) });
    expect(importStatusText(queued, now)).toBe("Waiting to start");
    expect(necaPollInterval([queued], now)).toBe(2000);
    const silent = edition({ parsed: false, job: job({ state: "queued", progress: 0, createdAt: new Date(now - 120_000).toISOString() }) });
    expect(importStatusText(silent, now)).toBe(NECA_IMPORT_NOT_RUNNING_TEXT);
    expect(necaPollInterval([silent], now)).toBe(30_000);
    expect(necaPollInterval([edition()], now)).toBe(false);
    expect(necaPollInterval(undefined, now)).toBe(false);
  });

  it("'Import edition' needs the code and title, then uploads the PDF through the one upload loop and closes", async () => {
    mockSession();
    quietNecaPage([]);
    const upload = vi.spyOn(commercialApi, "uploadNecaEdition").mockImplementation(async (_input, _file, options) => {
      options?.onProgress?.(0.5);
      return edition();
    });
    renderWithProviders(<NecaPage />, { route: "/commercial/neca" });
    fireEvent.click(await screen.findByRole("button", { name: "Import edition" }));
    const form = await screen.findByRole("region", { name: "Import edition" });
    fireEvent.click(within(form).getByRole("button", { name: "Choose the PDF and upload" }));
    expect(await within(form).findByText(/Give the edition a code/)).toBeInTheDocument();
    fireEvent.change(within(form).getByLabelText("Edition code"), { target: { value: "SYN_2" } });
    fireEvent.change(within(form).getByLabelText("Title"), { target: { value: "Second synthetic" } });
    const file = new File(["%PDF-1.4 fake"], "manual.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByTestId("neca-upload-input"), { target: { files: [file] } });
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    expect(upload.mock.calls[0][0]).toEqual({ code: "SYN_2", title: "Second synthetic" });
    await waitFor(() => expect(screen.queryByRole("region", { name: "Import edition" })).not.toBeInTheDocument());
  });

  it("shows why an upload was refused (the PDF was already imported) with 'Dismiss' as the way out", async () => {
    mockSession();
    quietNecaPage([]);
    vi.spyOn(commercialApi, "uploadNecaEdition").mockRejectedValue(new Error("This PDF was already imported as the staged edition SYN_1. Open that edition, or discard it first to import the file again."));
    renderWithProviders(<NecaPage />, { route: "/commercial/neca" });
    fireEvent.click(await screen.findByRole("button", { name: "Import edition" }));
    const form = await screen.findByRole("region", { name: "Import edition" });
    fireEvent.change(within(form).getByLabelText("Edition code"), { target: { value: "SYN_2" } });
    fireEvent.change(within(form).getByLabelText("Title"), { target: { value: "Again" } });
    fireEvent.change(screen.getByTestId("neca-upload-input"), { target: { files: [new File(["x"], "manual.pdf", { type: "application/pdf" })] } });
    expect(await within(form).findByText(/already imported as the staged edition SYN_1/)).toBeInTheDocument();
    fireEvent.click(within(form).getByRole("button", { name: "Dismiss" }));
    expect(within(form).queryByText(/already imported/)).not.toBeInTheDocument();
  });

  it("a cancelled upload leaves no error behind", async () => {
    mockSession();
    quietNecaPage([]);
    vi.spyOn(commercialApi, "uploadNecaEdition").mockRejectedValue(new UploadCancelled());
    renderWithProviders(<NecaPage />, { route: "/commercial/neca" });
    fireEvent.click(await screen.findByRole("button", { name: "Import edition" }));
    const form = await screen.findByRole("region", { name: "Import edition" });
    fireEvent.change(within(form).getByLabelText("Edition code"), { target: { value: "SYN_2" } });
    fireEvent.change(within(form).getByLabelText("Title"), { target: { value: "Again" } });
    fireEvent.change(screen.getByTestId("neca-upload-input"), { target: { files: [new File(["x"], "manual.pdf", { type: "application/pdf" })] } });
    await waitFor(() => expect(within(form).queryByTestId("upload-row")).not.toBeInTheDocument());
    expect(within(form).queryByRole("alert")).not.toBeInTheDocument();
  });
});

function showEdition(route = "/commercial/neca/editions/e1") {
  return renderWithProviders(
    <Routes>
      <Route path="/commercial/neca/editions/:editionId" element={<NecaEditionPage />} />
      <Route path="/commercial/neca" element={<p>the NECA page</p>} />
    </Routes>,
    { route },
  );
}

function mockEditionPage(e: NecaEditionView, r: NecaReport | null) {
  vi.spyOn(necaApi, "edition").mockResolvedValue(e);
  vi.spyOn(necaApi, "report").mockResolvedValue({ edition: e, report: r });
  vi.spyOn(necaApi, "history").mockResolvedValue([]);
  vi.spyOn(necaApi, "tree").mockResolvedValue({
    sections: [{ id: "s1", masterFormat: "26 05 33", title: "Sprocket Raceways", division: 26, parentMasterFormat: null, pageStart: 10, pageEnd: 20, rowCount: 90 }],
    headings: [{ id: "h1", sectionId: "s1", parentId: null, title: "Sprocket Tube", depth: 1, page: 12, kind: "heading" }],
    printedPages: { "12": 11, "13": 12, "61": 60, "78": 77, "103": 102 },
  });
  vi.spyOn(necaApi, "source").mockResolvedValue(new Blob(["%PDF-1.4"], { type: "application/pdf" }));
}

describe("the staging report", () => {
  it("shows the counts side by side, the % difference, and duplicate final keys: 0", async () => {
    mockSession();
    mockEditionPage(edition({ parserRows: 13813, independentRows: 13804, countDifference: 0.00065 }), report({ parserRows: 13813, independentRows: 13804 }));
    showEdition();
    const counts = await screen.findByTestId("report-counts");
    expect(counts).toHaveTextContent("13,813");
    expect(counts).toHaveTextContent("13,804");
    expect(counts).toHaveTextContent("0.065%");
    expect(counts).toHaveTextContent("The two counts agree within 1%.");
    expect(screen.getByTestId("duplicate-final-keys")).toHaveTextContent("0");
  });

  it("lists blank-column rows, rows that do not rise and low-confidence pages, each page opening Review on that page", async () => {
    mockSession();
    const blank = { id: "u9", page: 103, printedPage: 102, stableKey: "k", rowLabel: "small", fullDescription: "26 05 34 › Cog Box › small" };
    mockEditionPage(edition(), report({
      rowsWithBlankColumn: { count: 1, rows: [blank] },
      nonAscendingRows: { count: 1, rows: [{ ...blank, id: "u10", page: 104, printedPage: 103, fullDescription: "26 05 34 › Cog Box › medium" }] },
      lowConfidencePages: [{ page: 61, confidence: 0.55, issues: ["a key printed more than once"] }],
    }));
    vi.spyOn(necaApi, "units").mockResolvedValue({ total: 0, units: [] });
    showEdition();
    expect(await screen.findByText("Rows with a blank column (1)")).toBeInTheDocument();
    expect(screen.getByText("Rows whose three columns do not rise (1)")).toBeInTheDocument();
    expect(screen.getByText("Low-confidence pages (1)")).toBeInTheDocument();
    expect(screen.getByTestId("low-confidence-page")).toHaveTextContent("confidence 0.55 — a key printed more than once");
    fireEvent.click(screen.getAllByRole("button", { name: "Open Printed page 102 in Review" })[0]);
    expect(await screen.findByRole("region", { name: "Review" })).toBeInTheDocument();
    await waitFor(() => expect(necaApi.units).toHaveBeenCalledWith("e1", { page: 103 }));
    expect(await screen.findByTitle("NECA manual, PDF page 103")).toBeInTheDocument();
    expect(screen.getByText("The printed page — Printed page 102")).toBeInTheDocument();
  });

  it("the staging report has no repeated-rows card (Kyle, 2026-12-06): repeats are settled in Review, which Approve's reason points to", async () => {
    mockSession();
    const repeated = {
      originalKey: "26 05 33|sprocket tube|1-inch",
      label: "possible missed sub-heading",
      rows: [
        { unitId: "a", page: 12, printedPage: 11, stableKey: "26 05 33|sprocket tube|1-inch", description: "26 05 33 › Sprocket Tube › 1-inch", confirmed: null, confirmedBy: null },
        { unitId: "b", page: 13, printedPage: 12, stableKey: "26 05 33|sprocket tube|1-inch|REPEAT-2", description: "26 05 33 › Sprocket Tube › 1-inch", confirmed: false, confirmedBy: null },
      ],
    };
    const blocker = "1 repeated key is still unconfirmed. Open Review and click \"Next unconfirmed repeat\" to confirm or relabel each one.";
    mockEditionPage(edition({ unconfirmedRepeats: 1, approveBlockers: [blocker] }), report({ repeatedKeys: [repeated] }));
    showEdition();
    expect(await screen.findByRole("region", { name: "Staging report" })).toBeInTheDocument();
    expect(screen.queryByText(/^Repeated rows/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Confirm the repeated row/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Rename the repeated row/ })).not.toBeInTheDocument();
    expect(screen.getAllByText(blocker).length).toBeGreaterThan(0);
  });

  it("an edition still importing says so, greys 'Review', and shows no report", async () => {
    mockSession();
    mockEditionPage(edition({ parsed: false, job: job({ state: "running", progress: 40, message: "Reading page 16 of 40…" }), approveBlockers: ["This edition is still being read from the PDF."] }), null);
    showEdition();
    expect(await screen.findByTestId("edition-import-status")).toHaveTextContent("Reading page 16 of 40… (40%)");
    expect(screen.getByRole("button", { name: "Review" })).toBeDisabled();
    expect(screen.getAllByText("This edition is still being read from the PDF.").length).toBeGreaterThan(0);
    expect(screen.queryByRole("region", { name: "Staging report" })).not.toBeInTheDocument();
  });
});

describe("Review", () => {
  it("opens from 'Review' on the list (?review=1): pick a section, pick a row, correct it, Save sends only what the form holds, and the printed page is beside it", async () => {
    mockSession();
    mockEditionPage(edition(), report());
    const rows = vi.spyOn(necaApi, "units").mockResolvedValue({ total: 1, units: [unit()] });
    const correct = vi.spyOn(necaApi, "correctUnit").mockResolvedValue(unit({ rawNormal: "1.50", perUnitNormal: "0.015" }));
    showEdition("/commercial/neca/editions/e1?review=1");
    const tree = await screen.findByTestId("section-tree");
    fireEvent.click(await within(tree).findByRole("button", { name: /26 05 33 Sprocket Raceways/ }));
    await waitFor(() => expect(rows).toHaveBeenCalledWith("e1", { sectionId: "s1" }));
    fireEvent.click(await within(tree).findByRole("button", { name: "Sprocket Tube" }));
    await waitFor(() => expect(rows).toHaveBeenCalledWith("e1", { headingId: "h1" }));
    fireEvent.click(await screen.findByRole("button", { name: /3\/4-inch/ }));
    expect(await screen.findByTitle("NECA manual, PDF page 12")).toBeInTheDocument();
    expect((await screen.findByTestId("pdf-frame")).getAttribute("src")).toMatch(/#page=12/);
    const form = await screen.findByRole("form", { name: "Correct this row" });
    fireEvent.change(within(form).getByLabelText("Normal"), { target: { value: "1.50" } });
    fireEvent.change(within(form).getByLabelText("Difficult"), { target: { value: "" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(correct).toHaveBeenCalledWith("u1", { rowLabel: "3/4-inch", unitBasis: "C", rawNormal: "1.50", rawDifficult: null, rawVeryDifficult: "1.75" }));
  });

  it("pages a big section: 'More rows' asks for the next 300, 'Previous rows' goes back", async () => {
    mockSession();
    mockEditionPage(edition(), report());
    const rows = vi.spyOn(necaApi, "units").mockResolvedValue({ total: 650, units: [unit()] });
    showEdition("/commercial/neca/editions/e1?review=1");
    fireEvent.click(await within(await screen.findByTestId("section-tree")).findByRole("button", { name: /26 05 33/ }));
    expect(await screen.findByText("1–300 of 650")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous rows" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "More rows" }));
    await waitFor(() => expect(rows).toHaveBeenLastCalledWith("e1", { sectionId: "s1", offset: 300 }));
    expect(await screen.findByText("301–600 of 650")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Previous rows" }));
    await waitFor(() => expect(rows).toHaveBeenLastCalledWith("e1", { sectionId: "s1" }));
  });

  it("goes to a typed page", async () => {
    mockSession();
    mockEditionPage(edition(), report());
    const rows = vi.spyOn(necaApi, "units").mockResolvedValue({ total: 0, units: [] });
    showEdition("/commercial/neca/editions/e1?review=1");
    const form = await screen.findByRole("form", { name: "Go to a page" });
    // Kyle types the PRINTED number; the viewer goes to the PDF page that prints it (PDF 78 prints 77).
    await within(await screen.findByTestId("section-tree")).findByRole("button", { name: /26 05 33/ });
    fireEvent.change(await within(form).findByLabelText("Printed page"), { target: { value: "77" } });
    fireEvent.click(within(form).getByRole("button", { name: "Go to page" }));
    await waitFor(() => expect(rows).toHaveBeenCalledWith("e1", { printedPage: 77 }));
    expect(await screen.findByTitle("NECA manual, PDF page 78")).toBeInTheDocument();
    expect(screen.getByTestId("pdf-frame").getAttribute("src")).toMatch(/#page=78/);
  });

  it("on an active edition Save is greyed with the read-only reason on screen", async () => {
    mockSession();
    mockEditionPage(edition({ status: "active" }), report());
    vi.spyOn(necaApi, "units").mockResolvedValue({ total: 1, units: [unit()] });
    showEdition("/commercial/neca/editions/e1?review=1");
    const tree = await screen.findByTestId("section-tree");
    fireEvent.click(await within(tree).findByRole("button", { name: /26 05 33/ }));
    fireEvent.click(await screen.findByRole("button", { name: /3\/4-inch/ }));
    const form = await screen.findByRole("form", { name: "Correct this row" });
    expect(within(form).getByRole("button", { name: "Save" })).toBeDisabled();
    expect(within(form).getByText(NECA_READ_ONLY_TEXT)).toBeInTheDocument();
    expect(within(form).getByLabelText("Normal")).toBeDisabled();
  });

  it("shows the server's refusal when a correction is not accepted", async () => {
    mockSession();
    mockEditionPage(edition(), report());
    vi.spyOn(necaApi, "units").mockResolvedValue({ total: 1, units: [unit()] });
    vi.spyOn(necaApi, "correctUnit").mockRejectedValue(new Error("Normal: \"abc\" is not a number of hours."));
    showEdition("/commercial/neca/editions/e1?review=1");
    fireEvent.click(await within(await screen.findByTestId("section-tree")).findByRole("button", { name: /26 05 33/ }));
    fireEvent.click(await screen.findByRole("button", { name: /3\/4-inch/ }));
    const form = await screen.findByRole("form", { name: "Correct this row" });
    fireEvent.change(within(form).getByLabelText("Normal"), { target: { value: "abc" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    expect(await within(form).findByRole("alert")).toHaveTextContent('"abc" is not a number of hours.');
  });
});

describe("Search", () => {
  const found = unit();

  it("opens on Divisions 26 and 27, 'All divisions' widens it, and the search sends exactly that", async () => {
    mockSession();
    quietNecaPage([edition({ status: "active", approvedAt: "2026-12-01T12:00:00.000Z" })]);
    const search = vi.spyOn(necaApi, "search").mockResolvedValue({ editionId: "e1", editionCode: "SYN_1", divisions: [26, 27], units: [found], total: 1, truncated: false });
    renderWithProviders(<NecaPage />, { route: "/commercial/neca" });
    expect(await screen.findByTestId("search-scope")).toHaveTextContent("Searching Divisions 26 and 27.");
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "sprocket 3/4" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(search).toHaveBeenCalledWith({ q: "sprocket 3/4", divisions: "default", editionId: undefined }));
    const result = await screen.findByTestId("search-result");
    expect(result).toHaveTextContent("26 05 33 › Sprocket Tube › 3/4-inch");
    expect(result).toHaveTextContent("1.25");
    expect(screen.getByTestId("search-count")).toHaveTextContent("1 row in SYN_1");
    fireEvent.click(screen.getByRole("button", { name: "All divisions" }));
    expect(screen.getByTestId("search-scope")).toHaveTextContent("Searching all divisions.");
    await waitFor(() => expect(search).toHaveBeenLastCalledWith({ q: "sprocket 3/4", divisions: "all", editionId: undefined }));
    expect(screen.getByRole("button", { name: "Back to Divisions 26 and 27" })).toBeInTheDocument();
  });

  it("says search reads an approved edition when none is active", async () => {
    mockSession();
    quietNecaPage([edition()]);
    renderWithProviders(<NecaPage />, { route: "/commercial/neca" });
    expect(await screen.findByText(/Search reads an approved edition/)).toBeInTheDocument();
  });

  it("offers an edition picker when several are active", async () => {
    mockSession();
    quietNecaPage([
      edition({ id: "e2", code: "NEW_ONE", status: "active", approvedAt: "2026-12-02T00:00:00.000Z" }),
      edition({ id: "e1", code: "OLD_ONE", status: "active", approvedAt: "2026-11-01T00:00:00.000Z" }),
    ]);
    renderWithProviders(<NecaPage />, { route: "/commercial/neca" });
    const picker = await screen.findByLabelText("Edition to search");
    expect(within(picker).getByRole("option", { name: "Newest (NEW_ONE)" })).toBeInTheDocument();
    expect(within(picker).getByRole("option", { name: "OLD_ONE" })).toBeInTheDocument();
  });

  it("'Add override' is greyed with the power's reason for a login without it; with it, the reason is required and the form saves", async () => {
    mockSession(OWNER_NO_GRANT);
    quietNecaPage([edition({ status: "active", approvedAt: "2026-12-01T12:00:00.000Z" })]);
    vi.spyOn(necaApi, "search").mockResolvedValue({ editionId: "e1", editionCode: "SYN_1", divisions: [26, 27], units: [found], total: 1, truncated: false });
    const first = renderWithProviders(<NecaPage />, { route: "/commercial/neca" });
    fireEvent.change(await screen.findByLabelText("Search"), { target: { value: "sprocket" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    const add = await screen.findByRole("button", { name: "Add override to 26 05 33 › Sprocket Tube › 3/4-inch" });
    await waitFor(() => expect(add).toBeDisabled());
    first.unmount();
    vi.restoreAllMocks();

    mockSession(PIN_SESSION);
    quietNecaPage([edition({ status: "active", approvedAt: "2026-12-01T12:00:00.000Z" })]);
    vi.spyOn(necaApi, "search").mockResolvedValue({ editionId: "e1", editionCode: "SYN_1", divisions: [26, 27], units: [found], total: 1, truncated: false });
    const added = vi.spyOn(necaApi, "addOverride").mockResolvedValue(override());
    renderWithProviders(<NecaPage />, { route: "/commercial/neca" });
    fireEvent.change(await screen.findByLabelText("Search"), { target: { value: "sprocket" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.click(await screen.findByRole("button", { name: "Add override to 26 05 33 › Sprocket Tube › 3/4-inch" }));
    const form = await screen.findByRole("form", { name: "Add override" });
    fireEvent.change(within(form).getByLabelText("Normal"), { target: { value: "1.10" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save override" }));
    expect(await within(form).findByText(/The reason is required/)).toBeInTheDocument();
    expect(added).not.toHaveBeenCalled();
    fireEvent.change(within(form).getByLabelText("Reason"), { target: { value: "Crew speed on our last jobs" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save override" }));
    await waitFor(() => expect(added).toHaveBeenCalledWith("u1", expect.objectContaining({ rawNormal: "1.10", rawDifficult: null, rawVeryDifficult: null, reason: "Crew speed on our last jobs" })));
  });

  it("an override shows labelled 'Override' under the NECA row (whose own numbers are unchanged), with Edit and Remove", async () => {
    mockSession();
    quietNecaPage([edition({ status: "active", approvedAt: "2026-12-01T12:00:00.000Z" })]);
    vi.spyOn(necaApi, "search").mockResolvedValue({ editionId: "e1", editionCode: "SYN_1", divisions: [26, 27], units: [{ ...found, overrides: [override()] }], total: 1, truncated: false });
    const removed = vi.spyOn(necaApi, "removeOverride").mockResolvedValue(undefined);
    vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    renderWithProviders(<NecaPage />, { route: "/commercial/neca" });
    fireEvent.change(await screen.findByLabelText("Search"), { target: { value: "sprocket" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    const item = await screen.findByTestId("override-item");
    expect(within(item).getByText("Override")).toBeInTheDocument();
    expect(within(item).getByText(/Reason: Crew speed on our last jobs/)).toBeInTheDocument();
    expect(within(screen.getByTestId("search-result")).getAllByText("1.25").length).toBeGreaterThan(0);
    fireEvent.click(within(item).getByRole("button", { name: /Edit override of/ }));
    expect(await screen.findByRole("form", { name: "Edit override" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    const remove = within(item).getByRole("button", { name: /Remove override of/ });
    await waitFor(() => expect(remove).toBeEnabled());
    fireEvent.click(remove);
    expect(removed).not.toHaveBeenCalled();
    fireEvent.click(remove);
    await waitFor(() => expect(removed).toHaveBeenCalledWith("o1"));
  });
});

describe("RCE labor units (own hours)", () => {
  it("'Add RCE labor unit' needs a source note, then saves; each unit is labelled 'RCE labor unit' with Edit and Remove", async () => {
    mockSession();
    quietNecaPage([], [companyUnit()]);
    const create = vi.spyOn(necaApi, "createCompanyUnit").mockResolvedValue(companyUnit({ id: "c2", description: "Another run" }));
    renderWithProviders(<NecaPage />, { route: "/commercial/neca" });
    const existing = await screen.findByTestId("company-unit");
    expect(existing).toHaveTextContent("RCE labor unit");
    expect(existing).toHaveTextContent("Odd widget run");
    expect(existing).toHaveTextContent("Source: Shop log, 2026");
    expect(within(existing).getByRole("button", { name: "Edit Odd widget run" })).toBeInTheDocument();
    expect(within(existing).getByRole("button", { name: "Remove Odd widget run" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Add RCE labor unit" }));
    const form = await screen.findByRole("form", { name: "Add RCE labor unit" });
    fireEvent.change(within(form).getByLabelText("Description"), { target: { value: "Another run" } });
    fireEvent.change(within(form).getByLabelText("Normal"), { target: { value: "2.00" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save RCE labor unit" }));
    expect(await within(form).findByText(/The source note is required/)).toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
    fireEvent.change(within(form).getByLabelText("Source note"), { target: { value: "Crew log, 2026" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save RCE labor unit" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0][0]).toMatchObject({ description: "Another run", unitBasis: "E", rawNormal: "2.00", rawDifficult: null, rawVeryDifficult: null, sourceNote: "Crew log, 2026" });
  });

  it("Edit opens the same form with the unit's values; Remove asks first", async () => {
    mockSession();
    quietNecaPage([], [companyUnit()]);
    const update = vi.spyOn(necaApi, "updateCompanyUnit").mockResolvedValue(companyUnit());
    const remove = vi.spyOn(necaApi, "removeCompanyUnit").mockResolvedValue(undefined);
    vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    renderWithProviders(<NecaPage />, { route: "/commercial/neca" });
    fireEvent.click(await screen.findByRole("button", { name: "Edit Odd widget run" }));
    const form = await screen.findByRole("form", { name: "Edit RCE labor unit" });
    expect(within(form).getByLabelText("Source note")).toHaveValue("Shop log, 2026");
    fireEvent.change(within(form).getByLabelText("Normal"), { target: { value: "1.10" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save RCE labor unit" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith("c1", expect.objectContaining({ rawNormal: "1.10", sourceNote: "Shop log, 2026" })));
    fireEvent.click(await screen.findByRole("button", { name: "Remove Odd widget run" }));
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Remove Odd widget run" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("c1"));
  });
});

describe("History wording", () => {
  it("writes each kind of NECA change as a sentence", () => {
    const row = (field: string, oldValue: string | null, newValue: string | null, extra: Partial<Parameters<typeof describeNecaChange>[0]> = {}) =>
      describeNecaChange({ entityType: "NecaUnit", field, oldValue, newValue, subject: null, ...extra });
    expect(row("rawNormal", "1.25", "1.50", { subject: "26 05 33 › Sprocket Tube › 3/4-inch" })).toBe("26 05 33 › Sprocket Tube › 3/4-inch: Normal hours: 1.25 → 1.50");
    expect(row("rawDifficult", "1.50", null)).toBe("Difficult hours: 1.50 → (blank)");
    expect(row("status", "staged", "active", { entityType: "NecaEdition" })).toBe("Edition status: staged → active");
    expect(row("override", null, "Normal 1.10 — why")).toBe("Added an override — Normal 1.10 — why");
    expect(row("override", "Normal 1.10 — why", null)).toBe("Removed an override — Normal 1.10 — why");
    expect(row("unit", null, "Odd widget run", { entityType: "CompanyUnit" })).toBe('Added the RCE labor unit "Odd widget run"');
    expect(row("unit", "Odd widget run", null, { entityType: "CompanyUnit" })).toBe('Removed the RCE labor unit "Odd widget run"');
    expect(row("rows", null, "100 rows in 3 sections read from 40 pages", { entityType: "NecaEdition" })).toBe("Import finished: 100 rows in 3 sections read from 40 pages");
  });
});

const repeatUnit = (over: Partial<NecaUnitView> = {}): NecaUnitView =>
  unit({ id: "r1", rowLabel: "1-inch", fullDescription: "26 05 33 › Sprocket Tube › 1-inch", page: 13, printedPage: 12, sortOrder: 10, repeatOriginalKey: "k", repeatConfirmed: false, stableKey: "k|REPEAT-2", ...over });

async function openReview(e: NecaEditionView = edition(), unitsResult: NecaUnitView[] = [unit()]) {
  mockSession();
  mockEditionPage(e, report());
  const rows = vi.spyOn(necaApi, "units").mockResolvedValue({ total: unitsResult.length, units: unitsResult });
  showEdition("/commercial/neca/editions/e1?review=1");
  fireEvent.click(await within(await screen.findByTestId("section-tree")).findByRole("button", { name: /26 05 33/ }));
  return rows;
}

describe("Review: repeated rows, overrides, pages and the viewer", () => {
  it("'Next unconfirmed repeat' jumps to the next repeat (its page in the viewer, the row selected); Confirm moves on to the next; the last says none is left", async () => {
    mockSession();
    mockEditionPage(edition({ unconfirmedRepeats: 2, approveBlockers: ["2 repeated keys are still unconfirmed."] }), report());
    const first = repeatUnit();
    const second = repeatUnit({ id: "r2", page: 61, printedPage: 60, sortOrder: 20 });
    const rows = vi.spyOn(necaApi, "units").mockImplementation(async (_id, params) => {
      if (params.flag === "unconfirmed") return rows.mock.calls.filter((c) => c[1].flag === "unconfirmed").length <= 1 ? { total: 2, units: [first, second] } : rows.mock.calls.filter((c) => c[1].flag === "unconfirmed").length === 2 ? { total: 1, units: [second] } : { total: 0, units: [] };
      return { total: 1, units: [params.page === 13 ? first : second] };
    });
    const confirm = vi.spyOn(necaApi, "confirmRepeat").mockResolvedValue(first);
    showEdition("/commercial/neca/editions/e1?review=1");
    fireEvent.click(await screen.findByRole("button", { name: /Next unconfirmed repeat \(2 left\)/ }));
    const panel = await screen.findByTestId("review-repeat");
    await waitFor(() => expect(screen.getByTestId("pdf-frame").getAttribute("src")).toMatch(/#page=13/));
    expect(screen.getByText("The printed page — Printed page 12")).toBeInTheDocument();
    // Confirm right there, beside the printed page - then the next repeat opens by itself.
    fireEvent.click(within(panel).getByRole("button", { name: /^Confirm the repeated row on printed page 12/ }));
    await waitFor(() => expect(confirm).toHaveBeenCalledWith("r1"));
    await waitFor(() => expect(screen.getByTestId("pdf-frame").getAttribute("src")).toMatch(/#page=61/));
    expect(screen.getByText("The printed page — Printed page 60")).toBeInTheDocument();
  });

  it("'Next unconfirmed repeat' steps forward from the row on screen without confirming anything, and wraps back to the first after the last", async () => {
    mockSession();
    mockEditionPage(edition({ unconfirmedRepeats: 2, approveBlockers: ["2 repeated keys are still unconfirmed."] }), report());
    const first = repeatUnit();
    const second = repeatUnit({ id: "r2", page: 61, printedPage: 60, sortOrder: 20 });
    vi.spyOn(necaApi, "units").mockImplementation(async (_id, params) => {
      if (params.flag === "unconfirmed") return { total: 2, units: [first, second] };
      return { total: 1, units: [params.page === 13 ? first : second] };
    });
    showEdition("/commercial/neca/editions/e1?review=1");
    const next = await screen.findByRole("button", { name: /Next unconfirmed repeat \(2 left\)/ });
    fireEvent.click(next);
    await waitFor(() => expect(screen.getByTestId("pdf-frame").getAttribute("src")).toMatch(/#page=13/));
    await screen.findByTestId("review-repeat");
    fireEvent.click(next);
    await waitFor(() => expect(screen.getByTestId("pdf-frame").getAttribute("src")).toMatch(/#page=61/));
    expect(screen.getByText("The printed page — Printed page 60")).toBeInTheDocument();
    fireEvent.click(next);
    await waitFor(() => expect(screen.getByTestId("pdf-frame").getAttribute("src")).toMatch(/#page=13/));
    expect(screen.getByText("That was the last one in the book; back to the first unconfirmed repeat.")).toBeInTheDocument();
  });

  it("saving a new label on an unconfirmed repeat confirms it and moves on to the next repeat on the same page; saving the hours alone does not", async () => {
    mockSession();
    mockEditionPage(edition({ unconfirmedRepeats: 2, approveBlockers: ["2 repeated keys are still unconfirmed."] }), report());
    const first = repeatUnit();
    const second = repeatUnit({ id: "r2", rowLabel: "2-inch", sortOrder: 11 });
    const rows = vi.spyOn(necaApi, "units").mockImplementation(async (_id, params) => (params.flag === "unconfirmed" ? { total: 1, units: [second] } : { total: 2, units: [first, second] }));
    const correct = vi.spyOn(necaApi, "correctUnit").mockResolvedValue(first);
    const confirm = vi.spyOn(necaApi, "confirmRepeat").mockResolvedValue(first);
    showEdition("/commercial/neca/editions/e1?review=1");
    fireEvent.click(await within(await screen.findByTestId("section-tree")).findByRole("button", { name: /26 05 33/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^1-inch/ }));
    let form = await screen.findByRole("form", { name: "Correct this row" });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(correct).toHaveBeenCalledTimes(1));
    expect(confirm).not.toHaveBeenCalled();
    form = screen.getByRole("form", { name: "Correct this row" });
    fireEvent.change(within(form).getByLabelText("Label"), { target: { value: "1-inch, heavy" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(confirm).toHaveBeenCalledWith("r1"));
    await waitFor(() => expect(rows.mock.calls.some((c) => c[1].flag === "unconfirmed")).toBe(true));
    await waitFor(() => expect(screen.getByRole("button", { name: /^2-inch/ })).toHaveAttribute("aria-pressed", "true"));
  });

  it("says why the jump is unavailable (nothing waiting, or the edition is approved) and says so when the list is empty", async () => {
    mockSession();
    mockEditionPage(edition({ unconfirmedRepeats: 0 }), report());
    vi.spyOn(necaApi, "units").mockResolvedValue({ total: 0, units: [] });
    showEdition("/commercial/neca/editions/e1?review=1");
    const button = await screen.findByRole("button", { name: /Next unconfirmed repeat/ });
    expect(button).toBeDisabled();
    expect(screen.getAllByText("No repeated row is waiting for you.").length).toBeGreaterThan(0);
  });

  it("a confirmed repeat offers 'Undo confirm' in Review", async () => {
    await openReview(edition(), [repeatUnit({ repeatConfirmed: true, repeatConfirmedBy: "Kyle" })]);
    const undo = vi.spyOn(necaApi, "unconfirmRepeat").mockResolvedValue(repeatUnit());
    fireEvent.click(await screen.findByRole("button", { name: /1-inch/ }));
    expect(await screen.findByText("Confirmed by Kyle")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Undo confirm of the repeated row on printed page 12/ }));
    await waitFor(() => expect(undo).toHaveBeenCalledWith("r1"));
  });

  it("'Add override' is also in Review, on an active edition's selected row", async () => {
    await openReview(edition({ status: "active", approvedBy: "Kyle" }));
    fireEvent.click(await screen.findByRole("button", { name: /3\/4-inch/ }));
    const add = await screen.findByRole("button", { name: "Add override to 26 05 33 › Sprocket Tube › 3/4-inch" });
    expect(add).toBeEnabled();
  });

  it("'Add override' in Review is greyed on a staged edition, with the reason on screen", async () => {
    await openReview(edition({ status: "staged" }));
    fireEvent.click(await screen.findByRole("button", { name: /3\/4-inch/ }));
    const greyed = await screen.findByRole("button", { name: "Add override to 26 05 33 › Sprocket Tube › 3/4-inch" });
    expect(greyed).toBeDisabled();
    expect(screen.getByText("An override can be added once the edition is approved (active).")).toBeInTheDocument();
  });

  it("names the unit in plain words with the printed letter, in the rows and the hours", async () => {
    await openReview();
    const list = await screen.findByTestId("review-rows");
    expect(await within(list).findByText(/per 100 \(C\)/)).toBeInTheDocument();
    fireEvent.click(within(list).getByRole("button", { name: /3\/4-inch/ }));
    expect((await screen.findAllByTestId("unit-words"))[0]).toHaveTextContent("Hours per 100 (C)");
  });

  it("'Go to page' says why when the page number is not usable", async () => {
    mockSession();
    mockEditionPage(edition(), report());
    vi.spyOn(necaApi, "units").mockResolvedValue({ total: 0, units: [] });
    showEdition("/commercial/neca/editions/e1?review=1");
    const form = await screen.findByRole("form", { name: "Go to a page" });
    await within(await screen.findByTestId("section-tree")).findByRole("button", { name: /26 05 33/ });
    fireEvent.change(within(form).getByLabelText("Printed page"), { target: { value: "abc" } });
    fireEvent.click(within(form).getByRole("button", { name: "Go to page" }));
    expect(await screen.findByText("Type the page number printed on the page, like 159.")).toBeInTheDocument();
    fireEvent.change(within(form).getByLabelText("Printed page"), { target: { value: "9999" } });
    fireEvent.click(within(form).getByRole("button", { name: "Go to page" }));
    expect(await screen.findByText("No page of this edition prints the number 9999.")).toBeInTheDocument();
  });

  it("does not fetch the PDF again after a save: the viewer keeps its place", async () => {
    mockSession();
    mockEditionPage(edition(), report());
    vi.spyOn(necaApi, "units").mockResolvedValue({ total: 1, units: [unit()] });
    const correct = vi.spyOn(necaApi, "correctUnit").mockResolvedValue(unit({ rawNormal: "1.50" }));
    showEdition("/commercial/neca/editions/e1?review=1");
    fireEvent.click(await within(await screen.findByTestId("section-tree")).findByRole("button", { name: /26 05 33/ }));
    fireEvent.click(await screen.findByRole("button", { name: /3\/4-inch/ }));
    const frame = await screen.findByTestId("pdf-frame");
    const form = await screen.findByRole("form", { name: "Correct this row" });
    fireEvent.change(within(form).getByLabelText("Normal"), { target: { value: "1.50" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(correct).toHaveBeenCalled());
    await screen.findByText("Saved.");
    expect(necaApi.source).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("pdf-frame")).toBe(frame); // the same element: never remounted
  });

  it("the header 'Review' always opens and shows Review; Review has its own 'Close review'", async () => {
    mockSession();
    mockEditionPage(edition(), report());
    vi.spyOn(necaApi, "units").mockResolvedValue({ total: 0, units: [] });
    showEdition();
    const header = await screen.findByRole("button", { name: "Review" });
    expect(screen.queryByRole("region", { name: "Review" })).not.toBeInTheDocument();
    fireEvent.click(header);
    expect(await screen.findByRole("region", { name: "Review" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review" })).toBeInTheDocument(); // still "Review", never "Close review" up there
    fireEvent.click(screen.getByRole("button", { name: "Close review" }));
    expect(screen.queryByRole("region", { name: "Review" })).not.toBeInTheDocument();
  });
});

describe("the report's lists and the search results", () => {
  it("'Show more' pages a list past the first rows, with a true count", async () => {
    mockSession();
    const row = (n: number) => ({ id: `u${n}`, page: 103, printedPage: 102, stableKey: `k${n}`, rowLabel: `r${n}`, fullDescription: `26 05 34 › Cog Box › r${n}` });
    mockEditionPage(edition(), report({ rowsWithBlankColumn: { count: 305, rows: [row(1), row(2)] } }));
    const more = vi.spyOn(necaApi, "units").mockResolvedValue({ total: 305, units: [unit({ id: "u3", fullDescription: "26 05 34 › Cog Box › r3" })] });
    showEdition();
    expect(await screen.findByText("Rows with a blank column (305)")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show more (303 more)" }));
    await waitFor(() => expect(more).toHaveBeenCalledWith("e1", { flag: "blank", offset: 2 }));
    expect(await screen.findByText("26 05 34 › Cog Box › r3")).toBeInTheDocument();
  });

  it("a search result names its section, division and printed page", async () => {
    mockSession();
    quietNecaPage([edition({ status: "active", approvedAt: "2026-12-01T12:00:00.000Z" })]);
    vi.spyOn(necaApi, "search").mockResolvedValue({ editionId: "e1", editionCode: "SYN_1", divisions: [26, 27], units: [unit()], total: 1, truncated: false });
    renderWithProviders(<NecaPage />, { route: "/commercial/neca" });
    fireEvent.change(await screen.findByLabelText("Search"), { target: { value: "sprocket" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByTestId("search-where")).toHaveTextContent("Section 26 05 33 Sprocket Raceways · Division 26 · Printed page 11");
  });
});
