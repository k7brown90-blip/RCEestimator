/**
 * Commercial estimating, M3 slice 2: RCE labor units on the NECA page. "New RCE Labor Assembly" and "Add RCE labor unit", an assembly's
 * Open / Edit / Void (a reason is required), "Show voided", the one assembly form (attach through the NECA search, quantity per line,
 * Listed under, live hours, save payload), and the assemblies and RCE labor units in "Search NECA rows" in the order the server names.
 * Every name and number below is invented.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { renderWithProviders } from "../../test/renderWithProviders";
import { api } from "../../lib/api";
import { PIN_SESSION } from "../../test/sessions";
import { commercialApi } from "./commercialApi";
import { NecaPage } from "./NecaPage";
import { OverrideForm } from "./OverrideForm";
import { describeNecaChange } from "./describeNecaChange";
import { necaApi, type AssemblyLineView, type AssemblyView, type CompanyUnitView, type NecaEditionView, type NecaUnitView, type SearchAssembly } from "./necaApi";

afterEach(() => vi.restoreAllMocks());

const unit = (over: Partial<NecaUnitView> = {}): NecaUnitView => ({
  id: "u1", editionId: "e1", sectionId: "s1", headingId: "h1", headingTitle: "Sprocket Tube", stableKey: "26 05 33|sprocket tube|1/2-inch", rowLabel: "1/2-inch",
  fullDescription: "26 05 33 › Sprocket Tube › 1/2-inch", unitBasis: "E", divisor: 1, rawNormal: "1.00", rawDifficult: "1.20", rawVeryDifficult: "1.40",
  perUnitNormal: "1", perUnitDifficult: "1.2", perUnitVeryDifficult: "1.4", page: 12, printedPage: 11, sortOrder: 1, sectionCode: "26 05 33", sectionTitle: "Sprocket Raceways", division: 26, notes: null, revised: false,
  repeatOriginalKey: null, repeatConfirmed: null, repeatConfirmedBy: null, overrides: [], ...over,
});
const sprocket = unit();
const sprocketFeet = unit({ id: "u2", stableKey: "26 05 33|sprocket tube|run", rowLabel: "run", fullDescription: "26 05 33 › Sprocket Tube › run, per foot", unitBasis: "LF", rawNormal: "0.10", rawDifficult: "0.12", rawVeryDifficult: "0.14", perUnitNormal: "0.1", perUnitDifficult: "0.12", perUnitVeryDifficult: "0.14", sortOrder: 2 });
const whistle = unit({
  id: "u3", sectionId: "s2", headingId: "h2", headingTitle: "Whistle Cable", stableKey: "27 05 00|whistle cable|1-inch", rowLabel: "1-inch", fullDescription: "27 05 00 › Whistle Cable › 1-inch",
  sectionCode: "27 05 00", sectionTitle: "Whistle Cabling", division: 27, rawNormal: "0.20", rawDifficult: "0.24", rawVeryDifficult: "0.28", perUnitNormal: "0.2", perUnitDifficult: "0.24", perUnitVeryDifficult: "0.28", sortOrder: 3,
});

const line = (u: NecaUnitView, quantity: string, over: Partial<AssemblyLineView> = {}): AssemblyLineView => ({
  id: `l-${u.id}`, stableKey: u.stableKey, necaUnit: u, quantity, missing: false, overridden: false,
  perUnit: { normal: u.perUnitNormal, difficult: u.perUnitDifficult, veryDifficult: u.perUnitVeryDifficult },
  lineHours: { normal: "3", difficult: "3.6", veryDifficult: "4.2" }, blankColumns: [], ...over,
});

const assembly = (over: Partial<AssemblyView> = {}): AssemblyView => ({
  id: "a1", name: "Sprocket drop kit", notes: null,
  placement: { sectionId: "s1", headingId: "h1", sectionCode: "26 05 33", sectionTitle: "Sprocket Raceways", division: 26, headingTitle: "Sprocket Tube" },
  lines: [line(sprocket, "3"), line(sprocketFeet, "12.5", { lineHours: { normal: "1.25", difficult: "1.5", veryDifficult: "1.75" } })],
  totals: { normal: "4.25", difficult: "5.1", veryDifficult: "5.95", complete: true, lacking: [], missingLines: 0, missing: [] },
  voided: false, voidedAt: null, voidedBy: null, voidReason: null, createdBy: "Kyle", createdAt: "2026-12-06T12:00:00.000Z", updatedAt: "2026-12-06T12:00:00.000Z", ...over,
});

const companyUnit = (over: Partial<CompanyUnitView> = {}): CompanyUnitView => ({
  id: "c1", description: "Odd widget run", unitBasis: "E", divisor: 1, rawNormal: "1.00", rawDifficult: "1.20", rawVeryDifficult: null,
  perUnitNormal: "1", perUnitDifficult: "1.2", perUnitVeryDifficult: null, sourceNote: "Shop log, 2026", evidence: null,
  effectiveFrom: "2026-12-01T00:00:00.000Z", effectiveTo: null, createdBy: "Kyle", createdAt: "2026-12-01T00:00:00.000Z", ...over,
});

const activeEdition = (over: Partial<NecaEditionView> = {}): NecaEditionView => ({
  id: "e1", code: "SYN_1", title: "Synthetic Labor Units", status: "active", sourceFileName: "synthetic.pdf", sourceBytes: 2_000_000,
  importedAt: "2026-12-01T12:00:00.000Z", importedBy: "Kyle", approvedAt: "2026-12-01T12:00:00.000Z", approvedBy: "Kyle", retiredAt: null, retiredBy: null,
  parsed: true, pageCount: 40, parserRows: 100, independentRows: 100, countDifference: 0, unitCount: 100, unconfirmedRepeats: 0,
  job: null, approveBlockers: [], retireBlocker: null, ...over,
});

function page(opts: { assemblies?: AssemblyView[]; voided?: AssemblyView[]; units?: CompanyUnitView[]; editions?: NecaEditionView[] } = {}) {
  vi.spyOn(api, "session").mockResolvedValue(PIN_SESSION);
  vi.spyOn(commercialApi, "storageStatus").mockResolvedValue({ ready: true });
  vi.spyOn(necaApi, "editions").mockResolvedValue(opts.editions ?? [activeEdition()]);
  vi.spyOn(necaApi, "companyUnits").mockResolvedValue(opts.units ?? []);
  vi.spyOn(necaApi, "companyHistory").mockResolvedValue([]);
  vi.spyOn(necaApi, "assemblies").mockImplementation(async (voided = false) => (voided ? opts.voided ?? [] : opts.assemblies ?? []));
  // "Attach a NECA unit" opens on the section browser (the same one as Review), which reads the tree, the rows and the PDF.
  vi.spyOn(necaApi, "tree").mockResolvedValue({
    sections: [{ id: "s1", masterFormat: "26 05 33", title: "Sprocket Raceways", division: 26, parentMasterFormat: null, pageStart: 10, pageEnd: 20, rowCount: 2 }],
    headings: [{ id: "h1", sectionId: "s1", parentId: null, title: "Sprocket Tube", depth: 1, page: 12, kind: "heading" }],
    printedPages: { "12": 11 },
  });
  vi.spyOn(necaApi, "units").mockResolvedValue({ total: 2, units: [sprocket, sprocketFeet] });
  vi.spyOn(necaApi, "source").mockResolvedValue(new Blob(["%PDF-1.4"], { type: "application/pdf" }));
  renderWithProviders(<NecaPage />, { route: "/commercial/neca" });
}

const searchResult = (over: Partial<Awaited<ReturnType<typeof necaApi.search>>> = {}) => ({
  editionId: "e1", editionCode: "SYN_1", divisions: [26, 27], units: [sprocket, sprocketFeet, whistle], total: 3, truncated: false, assemblies: [], rceUnits: [], ...over,
});

/** Type into the search box inside `scope` and press its Search button (an assembly's attach panel is switched to "Search by words" first). */
async function searchIn(scope: HTMLElement, text: string) {
  const words = within(scope).queryByRole("button", { name: "Search by words" });
  if (words) fireEvent.click(words);
  fireEvent.change(await within(scope).findByLabelText("Search"), { target: { value: text } });
  fireEvent.click(within(scope).getByRole("button", { name: "Search" }));
}

describe("the RCE labor units section", () => {
  it("is headed 'RCE labor units' with the two buttons, and lists each assembly labelled with where it is listed, its hours and how many units are attached", async () => {
    page({ assemblies: [assembly()], units: [companyUnit()] });
    const section = await screen.findByRole("region", { name: "RCE labor units" });
    expect(within(section).getByRole("heading", { name: "RCE labor units" })).toBeInTheDocument();
    expect(within(section).getByRole("button", { name: "New RCE Labor Assembly" })).toBeInTheDocument();
    expect(within(section).getByRole("button", { name: "Add RCE labor unit" })).toBeInTheDocument();
    const card = await within(section).findByTestId("rce-assembly");
    expect(card).toHaveTextContent("Sprocket drop kit");
    expect(card).toHaveTextContent("RCE Labor Assembly");
    expect(within(card).getByTestId("assembly-listed-under")).toHaveTextContent("Listed under: Section 26 05 33 Sprocket Raceways · Sprocket Tube");
    expect(within(card).getByTestId("hours-line")).toHaveTextContent("Hours for one assembly");
    expect(within(card).getByTestId("hours-line")).toHaveTextContent("4.25");
    expect(within(card).getByTestId("assembly-count")).toHaveTextContent("2 NECA units attached");
    expect(within(card).getByRole("button", { name: "Edit Sprocket drop kit" })).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Void Sprocket drop kit" })).toBeInTheDocument();
    // The own-hours unit is the other kind in the same list.
    expect(within(section).getByTestId("company-unit")).toHaveTextContent("RCE labor unit");
  });

  it("Open lists the attached units with their quantities and pages; a row that left the edition says so in words", async () => {
    const missing = line(sprocketFeet, "12.5", { missing: true, perUnit: { normal: null, difficult: null, veryDifficult: null }, lineHours: { normal: null, difficult: null, veryDifficult: null } });
    page({ assemblies: [assembly({ lines: [line(sprocket, "3"), missing], totals: { normal: null, difficult: null, veryDifficult: null, complete: false, lacking: [], missingLines: 1, missing: [{ lineId: missing.id, description: sprocketFeet.fullDescription }] } })] });
    const card = await screen.findByTestId("rce-assembly");
    // No under-counted number: every column is a dash, and the row that left the edition is named.
    expect(within(card).getByTestId("hours-line")).toHaveTextContent("Hours for one assembly");
    expect(within(card).getAllByText("—")).toHaveLength(3);
    expect(within(card).getByTestId("assembly-incomplete")).toHaveTextContent("Hours incomplete — 1 attached NECA row is not in the active edition: 26 05 33 › Sprocket Tube › run, per foot.");
    expect(within(card).queryAllByTestId("assembly-line")).toHaveLength(0);
    fireEvent.click(within(card).getByRole("button", { name: "Open Sprocket drop kit" }));
    const lines = within(card).getAllByTestId("assembly-line");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toHaveTextContent("26 05 33 › Sprocket Tube › 1/2-inch");
    expect(lines[0]).toHaveTextContent("Quantity: 3 each");
    expect(lines[0]).toHaveTextContent("Printed page 11");
    expect(lines[1]).toHaveTextContent("Quantity: 12.5 feet");
    expect(lines[1]).toHaveTextContent("This NECA row is not in the active edition — hours incomplete");
    fireEvent.click(within(card).getByRole("button", { name: "Close Sprocket drop kit" }));
    expect(within(card).queryAllByTestId("assembly-line")).toHaveLength(0);
  });

  it("says in words which column has no total because a row has no hours in it", async () => {
    page({ assemblies: [assembly({ totals: { normal: "4.25", difficult: null, veryDifficult: "5.95", complete: false, lacking: [{ column: "difficult", lineId: "l-u1", description: "26 05 33 › Sprocket Tube › 1/2-inch" }], missingLines: 0, missing: [] } })] });
    expect(await screen.findByTestId("assembly-incomplete")).toHaveTextContent("No Difficult total — 26 05 33 › Sprocket Tube › 1/2-inch has no Difficult hours.");
  });

  it("'Show voided' lists voided assemblies with who, when and why, and no Edit or Void", async () => {
    page({ assemblies: [], voided: [assembly({ id: "a9", name: "Old kit", voided: true, voidedAt: "2026-12-06T15:00:00.000Z", voidedBy: "Kyle", voidReason: "Wrong fittings" })] });
    const section = await screen.findByRole("region", { name: "RCE labor units" });
    expect(await within(section).findByText("No RCE Labor Assemblies yet.")).toBeInTheDocument();
    fireEvent.click(within(section).getByRole("button", { name: "Show voided" }));
    const old = await within(section).findByTestId("rce-assembly");
    expect(within(old).getByTestId("assembly-voided")).toHaveTextContent("by Kyle — Wrong fittings");
    expect(within(old).queryByRole("button", { name: /^Edit/ })).not.toBeInTheDocument();
    expect(within(old).queryByRole("button", { name: /^Void/ })).not.toBeInTheDocument();
    fireEvent.click(within(section).getByRole("button", { name: "Hide voided" }));
    expect(screen.queryByTestId("rce-assembly")).not.toBeInTheDocument();
  });

  it("'Show voided' says it is loading, and shows an error when the request fails - never 'No voided' before the data is in", async () => {
    page();
    let release: (rows: AssemblyView[]) => void = () => {};
    const gate = new Promise<AssemblyView[]>((resolve) => { release = resolve; });
    vi.spyOn(necaApi, "assemblies").mockImplementation((voided = false) => (voided ? gate : Promise.resolve([])));
    const section = await screen.findByRole("region", { name: "RCE labor units" });
    fireEvent.click(within(section).getByRole("button", { name: "Show voided" }));
    expect(await within(section).findByText("Loading voided assemblies…")).toBeInTheDocument();
    expect(within(section).queryByText("No voided RCE Labor Assemblies.")).not.toBeInTheDocument();
    release([]);
    expect(await within(section).findByText("No voided RCE Labor Assemblies.")).toBeInTheDocument();
  });

  it("shows the server's error when the voided list cannot be read", async () => {
    page();
    vi.spyOn(necaApi, "assemblies").mockImplementation((voided = false) => (voided ? Promise.reject(new Error("The voided list could not be loaded.")) : Promise.resolve([])));
    const section = await screen.findByRole("region", { name: "RCE labor units" });
    fireEvent.click(within(section).getByRole("button", { name: "Show voided" }));
    expect(await within(section).findByText("The voided list could not be loaded.")).toBeInTheDocument();
    expect(within(section).queryByText("No voided RCE Labor Assemblies.")).not.toBeInTheDocument();
  });
});

describe("Void", () => {
  it("asks for a reason right on the row, will not send without one, and sends the reason", async () => {
    page({ assemblies: [assembly()] });
    const voidIt = vi.spyOn(necaApi, "voidAssembly").mockResolvedValue(assembly({ voided: true }));
    const card = await screen.findByTestId("rce-assembly");
    fireEvent.click(within(card).getByRole("button", { name: "Void Sprocket drop kit" }));
    const ask = within(card).getByRole("group", { name: "Void Sprocket drop kit" });
    fireEvent.click(within(ask).getByRole("button", { name: "Void this RCE Labor Assembly" }));
    expect(await within(ask).findByRole("alert")).toHaveTextContent("Say why this RCE Labor Assembly is being voided.");
    expect(voidIt).not.toHaveBeenCalled();
    fireEvent.change(within(ask).getByLabelText("Why is this RCE Labor Assembly being voided?"), { target: { value: "Wrong fittings" } });
    fireEvent.click(within(ask).getByRole("button", { name: "Void this RCE Labor Assembly" }));
    await waitFor(() => expect(voidIt).toHaveBeenCalledWith("a1", "Wrong fittings"));
  });

  it("shows the server's refusal inside the void form", async () => {
    page({ assemblies: [assembly()] });
    vi.spyOn(necaApi, "voidAssembly").mockRejectedValue(new Error("This RCE Labor Assembly was already voided on 2026-12-06."));
    const card = await screen.findByTestId("rce-assembly");
    fireEvent.click(within(card).getByRole("button", { name: "Void Sprocket drop kit" }));
    const ask = within(card).getByRole("group", { name: "Void Sprocket drop kit" });
    fireEvent.change(within(ask).getByLabelText("Why is this RCE Labor Assembly being voided?"), { target: { value: "x" } });
    fireEvent.click(within(ask).getByRole("button", { name: "Void this RCE Labor Assembly" }));
    expect(await within(ask).findByRole("alert")).toHaveTextContent("already voided");
  });
});

describe("the RCE Labor Assembly form", () => {
  it("attaches NECA units through the search, labels each quantity with its unit, defaults Listed under to the first unit's heading, previews the hours and saves the payload", async () => {
    page();
    vi.spyOn(necaApi, "search").mockResolvedValue(searchResult());
    const create = vi.spyOn(necaApi, "createAssembly").mockResolvedValue(assembly());
    fireEvent.click(await screen.findByRole("button", { name: "New RCE Labor Assembly" }));
    const form = await screen.findByRole("form", { name: "New RCE Labor Assembly" });
    expect(within(form).getByText(/None yet/)).toBeInTheDocument();
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "  Sprocket drop kit " } });

    fireEvent.click(within(form).getByRole("button", { name: "Attach a NECA unit" }));
    const attach = within(form).getByRole("group", { name: "Attach a NECA unit" });
    await searchIn(attach, "sprocket");
    const results = await within(attach).findAllByTestId("attach-result");
    expect(results).toHaveLength(3);
    // Its own heading and placeholder, so the two search boxes on the page cannot be mixed up.
    expect(within(attach).getByRole("heading", { name: "Search NECA rows to attach" })).toBeInTheDocument();
    expect(within(attach).getByPlaceholderText("for example: 4-inch square box")).toBeInTheDocument();
    fireEvent.click(within(results[0]).getByRole("button", { name: "Attach to this assembly" }));
    // Attached: greyed WITH the reason, and the quantity is set right on that row (the list at the top can be scrolled out of sight).
    const first = within(attach).getAllByTestId("attach-result")[0];
    expect(first).toHaveTextContent("Attached — set its quantity below.");
    expect(within(first).getByRole("button", { name: "Attach to this assembly" })).toBeDisabled();
    const inRow = within(first).getByRole("textbox", { name: /^Attached quantity \(each\)/ });
    expect(inRow).toHaveValue("1");
    fireEvent.change(inRow, { target: { value: "2" } });
    expect(within(within(form).getAllByTestId("form-line")[0]).getByRole("textbox", { name: /Quantity \(each\)/ })).toHaveValue("2");
    expect(within(first).getByText(/^Line hours:/)).toBeInTheDocument();
    fireEvent.click(within(within(attach).getAllByTestId("attach-result")[1]).getByRole("button", { name: "Attach to this assembly" }));
    fireEvent.click(within(within(attach).getAllByTestId("attach-result")[2]).getByRole("button", { name: "Attach to this assembly" }));

    const lines = within(form).getAllByTestId("form-line");
    expect(lines).toHaveLength(3);
    // The quantity is labelled with the unit: each for the E row, feet for the LF row.
    const q1 = within(lines[0]).getByRole("textbox", { name: /Quantity \(each\)/ });
    const q2 = within(lines[1]).getByRole("textbox", { name: /Quantity \(feet\)/ });
    expect(q1).toHaveValue("2");
    fireEvent.change(q1, { target: { value: "3" } });
    fireEvent.change(q2, { target: { value: "12.5" } });
    // Each line shows its own hours live: per-unit x quantity.
    expect(within(lines[0]).getByTestId("form-line-hours")).toHaveTextContent("Line hours: Normal 3 · Difficult 3.6 · Very difficult 4.2");
    expect(within(lines[1]).getByTestId("form-line-hours")).toHaveTextContent("Line hours: Normal 1.25 · Difficult 1.5 · Very difficult 1.75");
    fireEvent.change(q2, { target: { value: "abc" } });
    expect(within(lines[1]).getByTestId("form-line-hours")).toHaveTextContent("Line hours: enter a quantity");
    expect(within(form).getByTestId("assembly-preview")).not.toHaveTextContent("4.45");
    fireEvent.change(q2, { target: { value: "12.5" } });
    // Hours preview: 1.00 x 3 + 0.10 x 12.5 + 0.20 x 1 = 4.45 Normal.
    expect(within(form).getByTestId("assembly-preview")).toHaveTextContent("4.45");

    // Listed under: one choice per distinct heading among the attached units; the first unit's heading is the default.
    const listed = within(form).getByLabelText(/Listed under/);
    expect(listed).toHaveValue("s1|h1");
    expect(within(listed).getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Section 26 05 33 Sprocket Raceways · Sprocket Tube",
      "Section 27 05 00 Whistle Cabling · Whistle Cable",
    ]);
    fireEvent.change(listed, { target: { value: "s2|h2" } });
    fireEvent.change(within(form).getByLabelText("Notes (optional)"), { target: { value: "Standard kit" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save RCE Labor Assembly" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0][0]).toEqual({
      name: "Sprocket drop kit",
      notes: "Standard kit",
      lines: [{ necaUnitId: "u1", quantity: "3" }, { necaUnitId: "u2", quantity: "12.5" }, { necaUnitId: "u3", quantity: "1" }],
      sectionId: "s2",
      headingId: "h2",
    });
  });

  it("'Attach a NECA unit' opens on Browse by section: pick a section, click a row, the PDF moves to its page, attach it and set its quantity there", async () => {
    page();
    const create = vi.spyOn(necaApi, "createAssembly").mockResolvedValue(assembly());
    fireEvent.click(await screen.findByRole("button", { name: "New RCE Labor Assembly" }));
    const form = await screen.findByRole("form", { name: "New RCE Labor Assembly" });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Sprocket drop kit" } });
    fireEvent.click(within(form).getByRole("button", { name: "Attach a NECA unit" }));
    const attach = within(form).getByRole("group", { name: "Attach a NECA unit" });
    expect(within(attach).getByRole("button", { name: "Browse by section (with the PDF)" })).toHaveAttribute("aria-pressed", "true");
    const browse = within(attach).getByTestId("attach-browse");
    expect(within(browse).getByText(/Browse SYN_1 by section/)).toBeInTheDocument();
    expect(within(browse).getByLabelText("Find a section")).toBeInTheDocument();

    // "Back to all sections" is greyed with its reason until a section is opened or the list is filtered; then it puts the full list back.
    const back = within(browse).getByRole("button", { name: "Back to all sections" });
    expect(back).toBeDisabled();
    expect(within(browse).getByText("Showing all sections.")).toBeInTheDocument();
    fireEvent.click(await within(browse).findByRole("button", { name: /26 05 33 Sprocket Raceways/ }));
    expect(within(browse).getByRole("button", { name: "Sprocket Tube" })).toBeInTheDocument();
    expect(back).toBeEnabled();
    fireEvent.click(back);
    expect(within(browse).queryByRole("button", { name: "Sprocket Tube" })).not.toBeInTheDocument();
    fireEvent.change(within(browse).getByLabelText("Find a section"), { target: { value: "zzz" } });
    expect(within(browse).getByText("No section matches.")).toBeInTheDocument();
    fireEvent.click(back);
    expect(within(browse).getByLabelText("Find a section")).toHaveValue("");
    fireEvent.click(within(browse).getByRole("button", { name: /26 05 33 Sprocket Raceways/ }));
    await waitFor(() => expect(necaApi.units).toHaveBeenCalledWith("e1", { sectionId: "s1" }));
    fireEvent.click(await within(browse).findByRole("button", { name: /^1\/2-inch/ }));
    expect(await within(browse).findByText("The printed page — Printed page 11")).toBeInTheDocument();

    const picked = within(browse).getByTestId("browse-selected");
    expect(picked).toHaveTextContent("26 05 33 › Sprocket Tube › 1/2-inch");
    fireEvent.click(within(picked).getByRole("button", { name: "Attach to this assembly" }));
    expect(within(picked).getByRole("button", { name: "Attach to this assembly" })).toBeDisabled();
    // The row list marks it, and its quantity is set right there.
    expect(within(browse).getByRole("button", { name: /^1\/2-inch attached/ })).toBeInTheDocument();
    fireEvent.change(within(picked).getByRole("textbox", { name: /^Attached quantity \(each\)/ }), { target: { value: "4" } });
    expect(within(within(form).getAllByTestId("form-line")[0]).getByRole("textbox", { name: /Quantity \(each\)/ })).toHaveValue("4");

    fireEvent.click(within(form).getByRole("button", { name: "Save RCE Labor Assembly" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0][0]).toEqual({ name: "Sprocket drop kit", notes: null, lines: [{ necaUnitId: "u1", quantity: "4" }], sectionId: "s1", headingId: "h1" });
  });

  it("the attach search shows NECA rows only (no assemblies inside an assembly)", async () => {
    page();
    vi.spyOn(necaApi, "search").mockResolvedValue(searchResult({ assemblies: [{ ...assembly(), beforeUnitId: "u1" }], rceUnits: [companyUnit()] }));
    fireEvent.click(await screen.findByRole("button", { name: "New RCE Labor Assembly" }));
    const form = await screen.findByRole("form", { name: "New RCE Labor Assembly" });
    fireEvent.click(within(form).getByRole("button", { name: "Attach a NECA unit" }));
    await searchIn(within(form).getByRole("group", { name: "Attach a NECA unit" }), "sprocket");
    expect(await within(form).findAllByTestId("attach-result")).toHaveLength(3);
    expect(within(form).queryByTestId("rce-assembly")).not.toBeInTheDocument();
    expect(within(form).queryByTestId("search-rce-unit")).not.toBeInTheDocument();
  });

  it("Remove takes a line off; a missing name, no units or a bad quantity are refused on the screen before anything is sent", async () => {
    page();
    vi.spyOn(necaApi, "search").mockResolvedValue(searchResult());
    const create = vi.spyOn(necaApi, "createAssembly").mockResolvedValue(assembly());
    fireEvent.click(await screen.findByRole("button", { name: "New RCE Labor Assembly" }));
    const form = await screen.findByRole("form", { name: "New RCE Labor Assembly" });
    fireEvent.click(within(form).getByRole("button", { name: "Save RCE Labor Assembly" }));
    expect(await within(form).findByRole("alert")).toHaveTextContent("Give the RCE Labor Assembly a name.");
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Kit" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save RCE Labor Assembly" }));
    expect(await within(form).findByRole("alert")).toHaveTextContent("Attach at least one NECA unit.");
    fireEvent.click(within(form).getByRole("button", { name: "Attach a NECA unit" }));
    await searchIn(within(form).getByRole("group", { name: "Attach a NECA unit" }), "sprocket");
    fireEvent.click(within((await within(form).findAllByTestId("attach-result"))[0]).getByRole("button", { name: "Attach to this assembly" }));
    // Attaching clears the earlier "Attach at least one" message - it must not stay up once a unit is on the assembly.
    expect(within(form).queryByText("Attach at least one NECA unit.")).not.toBeInTheDocument();
    fireEvent.change(within(form).getByRole("textbox", { name: /Quantity \(each\)/ }), { target: { value: "0" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save RCE Labor Assembly" }));
    expect(await within(form).findByRole("alert")).toHaveTextContent("the quantity must be more than zero.");
    expect(create).not.toHaveBeenCalled();
    fireEvent.click(within(form).getByRole("button", { name: /^Remove / }));
    expect(within(form).queryAllByTestId("form-line")).toHaveLength(0);
  });

  it("shows the server's refusal (a duplicate name) inside the form", async () => {
    page();
    vi.spyOn(necaApi, "search").mockResolvedValue(searchResult());
    vi.spyOn(necaApi, "createAssembly").mockRejectedValue(new Error('An RCE Labor Assembly named "Kit" already exists — open it and edit it instead.'));
    fireEvent.click(await screen.findByRole("button", { name: "New RCE Labor Assembly" }));
    const form = await screen.findByRole("form", { name: "New RCE Labor Assembly" });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Kit" } });
    fireEvent.click(within(form).getByRole("button", { name: "Attach a NECA unit" }));
    await searchIn(within(form).getByRole("group", { name: "Attach a NECA unit" }), "sprocket");
    fireEvent.click(within((await within(form).findAllByTestId("attach-result"))[0]).getByRole("button", { name: "Attach to this assembly" }));
    fireEvent.click(within(form).getByRole("button", { name: "Save RCE Labor Assembly" }));
    expect(await within(form).findByRole("alert")).toHaveTextContent('An RCE Labor Assembly named "Kit" already exists — open it and edit it instead.');
  });

  it("Edit opens the same form with the saved name, lines and place, and saves to the same assembly", async () => {
    page({ assemblies: [assembly({ notes: "Use for new homes" })] });
    const update = vi.spyOn(necaApi, "updateAssembly").mockResolvedValue(assembly());
    fireEvent.click(await screen.findByRole("button", { name: "Edit Sprocket drop kit" }));
    const form = await screen.findByRole("form", { name: "Edit RCE Labor Assembly" });
    expect(within(form).getByLabelText("Name")).toHaveValue("Sprocket drop kit");
    expect(within(form).getByLabelText("Notes (optional)")).toHaveValue("Use for new homes");
    expect(within(form).getAllByTestId("form-line")).toHaveLength(2);
    expect(within(form).getByLabelText(/Listed under/)).toHaveValue("s1|h1");
    fireEvent.change(within(form).getByRole("textbox", { name: /Quantity \(feet\)/ }), { target: { value: "20" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save RCE Labor Assembly" }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0][0]).toBe("a1");
    expect(update.mock.calls[0][1]).toEqual({
      name: "Sprocket drop kit",
      notes: "Use for new homes",
      lines: [{ necaUnitId: "u1", quantity: "3" }, { necaUnitId: "u2", quantity: "20" }],
      sectionId: "s1",
      headingId: "h1",
    });
  });

  it("will not save while a line's NECA row is not in the active edition, and says why on the screen", async () => {
    const gone = line(sprocketFeet, "12.5", { missing: true });
    page({ assemblies: [assembly({ lines: [line(sprocket, "3"), gone], totals: { normal: null, difficult: null, veryDifficult: null, complete: false, lacking: [], missingLines: 1, missing: [{ lineId: gone.id, description: sprocketFeet.fullDescription }] } })] });
    const update = vi.spyOn(necaApi, "updateAssembly").mockResolvedValue(assembly());
    fireEvent.click(await screen.findByRole("button", { name: "Edit Sprocket drop kit" }));
    const form = await screen.findByRole("form", { name: "Edit RCE Labor Assembly" });
    const save = within(form).getByRole("button", { name: "Save RCE Labor Assembly" });
    expect(save).toBeDisabled();
    expect(form).toHaveTextContent("Remove the NECA row that is not in the active edition first.");
    expect(within(form).getAllByText("This NECA row is not in the active edition — hours incomplete").length).toBeGreaterThan(0);
    fireEvent.click(within(form).getByRole("button", { name: `Remove ${sprocketFeet.fullDescription}` }));
    expect(within(form).getByRole("button", { name: "Save RCE Labor Assembly" })).toBeEnabled();
    expect(update).not.toHaveBeenCalled();
  });
});

describe("Search NECA rows with assemblies", () => {
  it("shows each assembly just before the NECA row the server names, after the rows when it names none, then the RCE labor units, and says so in the count", async () => {
    page();
    const before: SearchAssembly = { ...assembly({ id: "a1", name: "Kit before the second row" }), beforeUnitId: "u2" };
    const after: SearchAssembly = { ...assembly({ id: "a2", name: "Kit after the rows" }), beforeUnitId: null };
    vi.spyOn(necaApi, "search").mockResolvedValue(searchResult({ assemblies: [before, after], rceUnits: [companyUnit()] }));
    const panel = await screen.findByRole("region", { name: "Search NECA rows" });
    await searchIn(panel, "sprocket");
    await within(panel).findAllByTestId("search-result");
    const order = [...panel.querySelectorAll('[data-testid="search-result"], [data-testid="rce-assembly"], [data-testid="search-rce-unit"]')].map((el) => {
      const kind = el.getAttribute("data-testid");
      return kind === "search-result" ? `row: ${el.querySelector('[data-testid="neca-unit-description"]')?.textContent}` : kind === "rce-assembly" ? `assembly: ${el.querySelector("p")?.textContent?.split(" RCE Labor Assembly")[0]}` : "rce unit";
    });
    expect(order).toEqual([
      "row: 26 05 33 › Sprocket Tube › 1/2-inch",
      "assembly: Kit before the second row",
      "row: 26 05 33 › Sprocket Tube › run, per foot",
      "row: 27 05 00 › Whistle Cable › 1-inch",
      "assembly: Kit after the rows",
      "rce unit",
    ]);
    expect(screen.getByTestId("search-count")).toHaveTextContent("3 rows in SYN_1. 2 RCE Labor Assemblies and 1 RCE labor unit also match.");
    const found = within(panel).getAllByTestId("rce-assembly")[0];
    expect(found).toHaveTextContent("RCE Labor Assembly");
    expect(within(found).getByTestId("hours-line")).toHaveTextContent("4.25");
    fireEvent.click(within(found).getByRole("button", { name: "Open Kit before the second row" }));
    expect(within(found).getAllByTestId("assembly-line")).toHaveLength(2);
    expect(within(panel).getByTestId("search-rce-unit")).toHaveTextContent("RCE labor unit");
  });

  it("an assembly can match when no NECA row does", async () => {
    page();
    vi.spyOn(necaApi, "search").mockResolvedValue(searchResult({ units: [], total: 0, assemblies: [{ ...assembly(), beforeUnitId: null }] }));
    const panel = await screen.findByRole("region", { name: "Search NECA rows" });
    await searchIn(panel, "drop kit");
    expect(await within(panel).findByTestId("rce-assembly")).toBeInTheDocument();
    expect(screen.getByTestId("search-count")).toHaveTextContent("No NECA rows match. 1 RCE Labor Assembly also matches.");
  });
});

const perHundred = unit({
  id: "u4", stableKey: "26 05 33|sprocket tube|3/4-inch", rowLabel: "3/4-inch", fullDescription: "26 05 33 › Sprocket Tube › 3/4-inch", unitBasis: "C", divisor: 100,
  rawNormal: "1.25", rawDifficult: "1.50", rawVeryDifficult: "1.75", perUnitNormal: "0.0125", perUnitDifficult: "0.015", perUnitVeryDifficult: "0.0175", sortOrder: 4,
});
const perThousand = unit({
  id: "u5", stableKey: "26 05 33|sprocket tube|1-inch", rowLabel: "1-inch", fullDescription: "26 05 33 › Sprocket Tube › 1-inch", unitBasis: "M", divisor: 1000,
  rawNormal: "12.00", rawDifficult: "15.00", rawVeryDifficult: "18.00", perUnitNormal: "0.012", perUnitDifficult: "0.015", perUnitVeryDifficult: "0.018", sortOrder: 5,
});

describe("quantities are single units, said plainly on per-100 and per-1,000 rows", () => {
  it("labels the quantity of a C row and an M row with what NECA lists them per, and the open card says the same", async () => {
    const saved = assembly({ lines: [line(perHundred, "50"), line(perThousand, "2000")] });
    page({ assemblies: [saved] });
    const card = await screen.findByTestId("rce-assembly");
    fireEvent.click(within(card).getByRole("button", { name: "Open Sprocket drop kit" }));
    const lines = within(card).getAllByTestId("assembly-line-quantity");
    expect(lines[0]).toHaveTextContent("Quantity: 50 single units (NECA per 100)");
    expect(lines[1]).toHaveTextContent("Quantity: 2000 single units (NECA per 1,000)");
    fireEvent.click(within(card).getByRole("button", { name: "Edit Sprocket drop kit" }));
    const form = await screen.findByRole("form", { name: "Edit RCE Labor Assembly" });
    expect(within(form).getByRole("textbox", { name: /^Quantity \(single units — NECA lists this row per 100\)/ })).toHaveValue("50");
    expect(within(form).getByRole("textbox", { name: /^Quantity \(single units — NECA lists this row per 1,000\)/ })).toHaveValue("2000");
    // 50 single units x 0.0125 = 0.625 Normal; 2000 x 0.012 = 24.
    const hours = within(form).getAllByTestId("form-line-hours");
    expect(hours[0]).toHaveTextContent("Line hours: Normal 0.625 · Difficult 0.75 · Very difficult 0.875");
    expect(hours[1]).toHaveTextContent("Line hours: Normal 24 · Difficult 30 · Very difficult 36");
  });
});

describe("the attach search reads the newest active edition only", () => {
  it("sends the newest edition's id and offers no Edition picker, while the page's own search keeps its picker", async () => {
    const older = activeEdition({ id: "e0", code: "SYN_0", approvedAt: "2026-11-01T12:00:00.000Z" });
    page({ editions: [older, activeEdition()] });
    const search = vi.spyOn(necaApi, "search").mockResolvedValue(searchResult());
    expect(await screen.findAllByLabelText("Edition to search")).toHaveLength(1); // the page's own search
    fireEvent.click(await screen.findByRole("button", { name: "New RCE Labor Assembly" }));
    const form = await screen.findByRole("form", { name: "New RCE Labor Assembly" });
    fireEvent.click(within(form).getByRole("button", { name: "Attach a NECA unit" }));
    const attach = within(form).getByRole("group", { name: "Attach a NECA unit" });
    expect(within(attach).queryByLabelText("Edition to search")).not.toBeInTheDocument();
    await searchIn(attach, "sprocket");
    await waitFor(() => expect(search).toHaveBeenCalledWith({ q: "sprocket", divisions: "default", editionId: "e1" }));
  });
});

describe("Listed under on an edit whose saved heading is gone", () => {
  it("starts empty, says why, greys Save until a heading is picked, then saves the picked one", async () => {
    const moved = assembly({ placement: { sectionId: "s-old", headingId: "h-old", sectionCode: "26 05 33", sectionTitle: "Sprocket Raceways", division: 26, headingTitle: "Sprocket Tube" } });
    page({ assemblies: [moved] });
    const update = vi.spyOn(necaApi, "updateAssembly").mockResolvedValue(assembly());
    fireEvent.click(await screen.findByRole("button", { name: "Edit Sprocket drop kit" }));
    const form = await screen.findByRole("form", { name: "Edit RCE Labor Assembly" });
    const listed = within(form).getByLabelText(/Listed under/);
    expect(listed).toHaveValue("");
    expect(within(form).getAllByText("Pick where this is listed — the saved heading is no longer among the attached units' headings.").length).toBeGreaterThan(0);
    const save = within(form).getByRole("button", { name: "Save RCE Labor Assembly" });
    expect(save).toBeDisabled();
    fireEvent.change(listed, { target: { value: "s1|h1" } });
    expect(within(form).getByRole("button", { name: "Save RCE Labor Assembly" })).toBeEnabled();
    fireEvent.click(within(form).getByRole("button", { name: "Save RCE Labor Assembly" }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0][1]).toMatchObject({ sectionId: "s1", headingId: "h1" });
  });
});

describe("Edit and Void / Remove on a search result, and one open form at a time", () => {
  const found = (): SearchAssembly => ({ ...assembly({ id: "a1" }), beforeUnitId: "u1" });

  it("a search result carries Edit and Void; Edit opens the ONE form in the RCE labor units section and brings it into view", async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    page({ assemblies: [assembly()] });
    vi.spyOn(necaApi, "search").mockResolvedValue(searchResult({ assemblies: [found()] }));
    const panel = await screen.findByRole("region", { name: "Search NECA rows" });
    await searchIn(panel, "sprocket");
    const result = await within(panel).findByTestId("rce-assembly");
    expect(within(result).getByRole("button", { name: "Void Sprocket drop kit" })).toBeInTheDocument();
    fireEvent.click(within(result).getByRole("button", { name: "Edit Sprocket drop kit" }));
    const section = screen.getByRole("region", { name: "RCE labor units" });
    const form = await within(section).findByRole("form", { name: "Edit RCE Labor Assembly" });
    expect(within(form).getByLabelText("Name")).toHaveValue("Sprocket drop kit");
    expect(screen.getAllByRole("form", { name: "Edit RCE Labor Assembly" })).toHaveLength(1);
    await waitFor(() => expect(scroll).toHaveBeenCalled());
  });

  it("while a form is open every other New, Add, Edit and Void button is greyed with the reason, and nothing is discarded; Cancel gives them back", async () => {
    page({ assemblies: [assembly(), assembly({ id: "a2", name: "Whistle pull" })], units: [companyUnit()] });
    vi.spyOn(necaApi, "search").mockResolvedValue(searchResult({ assemblies: [found()], rceUnits: [companyUnit()] }));
    const panel = await screen.findByRole("region", { name: "Search NECA rows" });
    await searchIn(panel, "sprocket");
    await within(panel).findByTestId("rce-assembly");
    const section = screen.getByRole("region", { name: "RCE labor units" });
    fireEvent.click(within(section).getByRole("button", { name: "New RCE Labor Assembly" }));
    const form = await within(section).findByRole("form", { name: "New RCE Labor Assembly" });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Half typed" } });
    const greyed = [
      within(section).getByRole("button", { name: "New RCE Labor Assembly" }),
      within(section).getByRole("button", { name: "Add RCE labor unit" }),
      within(section).getByRole("button", { name: "Edit Whistle pull" }),
      within(section).getByRole("button", { name: "Void Whistle pull" }),
      within(section).getByRole("button", { name: "Edit Odd widget run" }),
      within(section).getByRole("button", { name: "Remove Odd widget run" }),
      within(panel).getByRole("button", { name: "Edit Sprocket drop kit" }),
      within(panel).getByRole("button", { name: "Void Sprocket drop kit" }),
      within(panel).getByRole("button", { name: "Edit Odd widget run" }),
      within(panel).getByRole("button", { name: "Remove Odd widget run" }),
    ];
    for (const b of greyed) expect(b).toBeDisabled();
    expect(within(panel).getAllByText("Finish or cancel the open form first").length).toBeGreaterThanOrEqual(4);
    // Clicking a greyed Edit does nothing: the half-typed form is still there.
    fireEvent.click(within(panel).getByRole("button", { name: "Edit Sprocket drop kit" }));
    expect(within(screen.getByRole("form", { name: "New RCE Labor Assembly" })).getByLabelText("Name")).toHaveValue("Half typed");
    fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));
    for (const b of [within(section).getByRole("button", { name: "Add RCE labor unit" }), within(section).getByRole("button", { name: "Edit Whistle pull" }), within(panel).getByRole("button", { name: "Edit Sprocket drop kit" })]) expect(b).toBeEnabled();
  });

  it("an RCE labor unit in the search has Edit (opens the one form in the section) and Remove (asks first)", async () => {
    page({ units: [companyUnit()] });
    vi.spyOn(necaApi, "search").mockResolvedValue(searchResult({ units: [], total: 0, rceUnits: [companyUnit()] }));
    const remove = vi.spyOn(necaApi, "removeCompanyUnit").mockResolvedValue(undefined);
    vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    const panel = await screen.findByRole("region", { name: "Search NECA rows" });
    await searchIn(panel, "widget");
    const result = await within(panel).findByTestId("search-rce-unit");
    fireEvent.click(within(result).getByRole("button", { name: "Remove Odd widget run" }));
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(within(result).getByRole("button", { name: "Remove Odd widget run" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("c1"));
    fireEvent.click(within(result).getByRole("button", { name: "Edit Odd widget run" }));
    expect(await screen.findByRole("form", { name: "Edit RCE labor unit" })).toBeInTheDocument();
  });
});

describe("the history", () => {
  it("one control, 'Show RCE labor units history', covers both kinds", async () => {
    page();
    vi.spyOn(necaApi, "companyHistory").mockResolvedValue([
      { id: "h1", entityType: "RceLaborAssembly", field: "voided", oldValue: "Old kit", newValue: "Wrong fittings", by: "Kyle", at: "2026-12-06T15:00:00.000Z", subject: "Old kit" },
    ]);
    fireEvent.click(await screen.findByRole("button", { name: "Show RCE labor units history" }));
    expect(await screen.findByText('Voided the RCE Labor Assembly "Old kit" — Wrong fittings')).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "RCE labor units history" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hide RCE labor units history" })).toBeInTheDocument();
  });

  it("words an assembly's create, rename, notes, lines, placement and void", () => {
    const row = (field: string, oldValue: string | null, newValue: string | null) => describeNecaChange({ entityType: "RceLaborAssembly", field, oldValue, newValue, subject: "Kit" });
    expect(row("assembly", null, "Kit")).toBe('Created the RCE Labor Assembly "Kit"');
    expect(row("name", "Kit", "Kit B")).toBe("Renamed the RCE Labor Assembly: Kit → Kit B");
    expect(row("notes", null, "Use for homes")).toBe("Kit: Notes: (blank) → Use for homes");
    expect(row("lines", null, "A × 2")).toBe("Kit: Attached units: A × 2");
    expect(row("lines", "A × 2", "A × 3")).toBe("Kit: Attached units changed: A × 2 → A × 3");
    expect(row("placement", "Section 26 05 33 X · Y", "Section 27 05 00 Z · W")).toBe("Kit: Listed under: Section 26 05 33 X · Y → Section 27 05 00 Z · W");
    expect(row("voided", "Kit", "Wrong fittings")).toBe('Voided the RCE Labor Assembly "Kit" — Wrong fittings');
  });
});

describe("the section can never lock up", () => {
  it("the Void reason box is itself the open form: Edit and the New / Add buttons are greyed until it is cancelled", async () => {
    page({ assemblies: [assembly()], units: [companyUnit()] });
    const card = await screen.findByTestId("rce-assembly");
    fireEvent.click(within(card).getByRole("button", { name: "Void Sprocket drop kit" }));
    const ask = within(card).getByRole("group", { name: "Void Sprocket drop kit" });
    fireEvent.change(within(ask).getByLabelText("Why is this RCE Labor Assembly being voided?"), { target: { value: "half typed" } });
    expect(within(card).getByRole("button", { name: "Edit Sprocket drop kit" })).toBeDisabled();
    expect(within(card).getByRole("button", { name: "Void Sprocket drop kit" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "New RCE Labor Assembly" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Remove Odd widget run" })).toBeDisabled();
    expect(within(card).getAllByText("Finish or cancel the open form first").length).toBeGreaterThan(0);
    // Nothing was discarded, and the void box's own buttons work.
    expect(within(ask).getByLabelText("Why is this RCE Labor Assembly being voided?")).toHaveValue("half typed");
    expect(within(ask).getByRole("button", { name: "Void this RCE Labor Assembly" })).toBeEnabled();
    fireEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(within(card).queryByRole("group", { name: "Void Sprocket drop kit" })).not.toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Edit Sprocket drop kit" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "New RCE Labor Assembly" })).toBeEnabled();
  });

  it("a successful void closes the box and gives the buttons back", async () => {
    page({ assemblies: [assembly()] });
    vi.spyOn(necaApi, "voidAssembly").mockResolvedValue(assembly({ voided: true }));
    const card = await screen.findByTestId("rce-assembly");
    fireEvent.click(within(card).getByRole("button", { name: "Void Sprocket drop kit" }));
    const ask = within(card).getByRole("group", { name: "Void Sprocket drop kit" });
    fireEvent.change(within(ask).getByLabelText("Why is this RCE Labor Assembly being voided?"), { target: { value: "Wrong fittings" } });
    fireEvent.click(within(ask).getByRole("button", { name: "Void this RCE Labor Assembly" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "New RCE Labor Assembly" })).toBeEnabled());
  });

  it("when the record behind the open form disappears (voided in another tab) the form closes itself and says so", async () => {
    let rows: AssemblyView[] = [assembly()];
    page({ assemblies: rows });
    vi.spyOn(necaApi, "assemblies").mockImplementation(async (voided = false) => (voided ? [] : rows));
    fireEvent.click(await screen.findByRole("button", { name: "Edit Sprocket drop kit" }));
    expect(await screen.findByRole("form", { name: "Edit RCE Labor Assembly" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New RCE Labor Assembly" })).toBeDisabled();
    // Another tab voids it; the list is read again (the window regains focus).
    rows = [];
    await act(async () => { window.dispatchEvent(new Event("visibilitychange")); window.dispatchEvent(new Event("focus")); });
    expect(await screen.findByTestId("editor-notice")).toHaveTextContent("This RCE Labor Assembly was voided elsewhere — the form was closed.");
    expect(screen.queryByRole("form", { name: "Edit RCE Labor Assembly" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New RCE Labor Assembly" })).toBeEnabled();
  });
});

describe("after a save, Edit opens the saved values", () => {
  it("the form stays until the list has been read again, then a quick re-Edit shows the new quantity (not the old one)", async () => {
    let rows: AssemblyView[] = [assembly()];
    page({ assemblies: rows });
    let release: () => void = () => {};
    let hold = false;
    vi.spyOn(necaApi, "assemblies").mockImplementation(async (voided = false) => {
      if (voided) return [];
      if (hold) await new Promise<void>((resolve) => { release = resolve; });
      return rows;
    });
    const saved = assembly({ lines: [line(sprocket, "3"), line(sprocketFeet, "20")] });
    vi.spyOn(necaApi, "updateAssembly").mockImplementation(async () => { rows = [saved]; return saved; });
    fireEvent.click(await screen.findByRole("button", { name: "Edit Sprocket drop kit" }));
    const form = await screen.findByRole("form", { name: "Edit RCE Labor Assembly" });
    fireEvent.change(within(form).getByRole("textbox", { name: /Quantity \(feet\)/ }), { target: { value: "20" } });
    hold = true;
    fireEvent.click(within(form).getByRole("button", { name: "Save RCE Labor Assembly" }));
    // The re-read is still pending: the form has not closed (so no stale Edit can be opened under it).
    await waitFor(() => expect(necaApi.updateAssembly).toHaveBeenCalled());
    await waitFor(() => expect(release).not.toBe(undefined));
    expect(screen.getByRole("form", { name: "Edit RCE Labor Assembly" })).toBeInTheDocument();
    hold = false;
    await act(async () => { release(); });
    await waitFor(() => expect(screen.queryByRole("form", { name: "Edit RCE Labor Assembly" })).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Edit Sprocket drop kit" }));
    const again = await screen.findByRole("form", { name: "Edit RCE Labor Assembly" });
    expect(within(again).getByRole("textbox", { name: /Quantity \(feet\)/ })).toHaveValue("20");
  });
});

describe("effective dates show the day they mean", () => {
  it("an override stamped 8 PM Central on Dec 6 (stored Dec 7 02:00Z) shows Dec 6, and a picked date at UTC midnight shows that date", () => {
    const stamped = { id: "o1", necaUnitId: "u1", rawNormal: "1.10", rawDifficult: null, rawVeryDifficult: null, perUnitNormal: "0.011", perUnitDifficult: null, perUnitVeryDifficult: null, reason: "r", approvedBy: "Kyle", effectiveFrom: "2026-12-07T02:00:00.000Z", effectiveTo: "2026-12-31T00:00:00.000Z", createdAt: "2026-12-07T02:00:00.000Z" };
    render(<OverrideForm unitLabel="x" unitBasis="E" override={stamped} saving={false} error={null} onSave={() => {}} onCancel={() => {}} />);
    expect(screen.getByLabelText("Effective from")).toHaveValue("2026-12-06");
    expect(screen.getByLabelText("Effective to (optional)")).toHaveValue("2026-12-31");
  });

  it("an RCE labor unit's Edit form shows the same day, and saving it unchanged sends that day back", async () => {
    page({ units: [companyUnit({ effectiveFrom: "2026-12-07T02:00:00.000Z" })] });
    const update = vi.spyOn(necaApi, "updateCompanyUnit").mockResolvedValue(companyUnit());
    fireEvent.click(await screen.findByRole("button", { name: "Edit Odd widget run" }));
    const form = await screen.findByRole("form", { name: "Edit RCE labor unit" });
    expect(within(form).getByLabelText("Effective from")).toHaveValue("2026-12-06");
    fireEvent.click(within(form).getByRole("button", { name: "Save RCE labor unit" }));
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][1]).toMatchObject({ effectiveFrom: "2026-12-06" });
  });
});
