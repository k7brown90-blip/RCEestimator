/**
 * Commercial estimating, M1 (build plan 2026-11-29): the Projects list, one project (Edit, Archive project, Restore, History),
 * the one "Upload files" control and a file row's states (Checking… -> Received — N pages | the failure reason), "Remove file"
 * asking first, the 2-second progress check (ruling G2), and who sees the menu entry (ruling G3).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { renderWithProviders } from "../../test/renderWithProviders";
import { api } from "../../lib/api";
import { AppShell } from "../../components/AppShell";
import { AI_ADMIN_SESSION, OWNER_NO_GRANT, PIN_SESSION } from "../../test/sessions";
import { commercialApi, type BidFileView, type ComJobView, type ComProjectView } from "./commercialApi";
import { ProjectsPage } from "./ProjectsPage";
import { ProjectPage } from "./ProjectPage";
import { FileRow } from "./FilesPanel";
import { anyJobActive } from "./commercialKeys";
import { describeChange } from "./describeChange";
import { CHECKER_NOT_RUNNING_TEXT, COMMERCIAL_ACCESS_DENIED_AI } from "../../../../shared/commercial/constants";

afterEach(() => vi.restoreAllMocks());

const project = (over: Partial<ComProjectView> = {}): ComProjectView => ({
  id: "p1", name: "Harbor Medical Office", addressLine1: "1 Example Way", city: "Exampleton", state: "TN", postalCode: "37000",
  workType: "NEW_CONSTRUCTION", ownerName: "Example Owner LLC", architectName: null, occupancyNote: null, notes: null,
  status: "ACTIVE", createdAt: "2026-11-30T12:00:00.000Z", createdBy: "Kyle", updatedAt: "2026-11-30T12:00:00.000Z", fileCount: 0, ...over,
});

const job = (over: Partial<ComJobView> = {}): ComJobView => ({
  id: "j1", kind: "file.check", subjectType: "BidFile", subjectId: "f1", state: "queued", progress: 0, message: null, result: null,
  createdAt: new Date().toISOString(), startedAt: null, finishedAt: null, ...over,
});

const file = (over: Partial<BidFileView> = {}): BidFileView => ({
  id: "f1", projectId: "p1", category: "DRAWINGS", originalName: "E-sheets.pdf", bytes: 2_500_000,
  mime: "application/pdf", uploadedBy: "Kyle", createdAt: "2026-11-30T12:00:00.000Z", job: job(), ...over,
});

function mockSession(session = PIN_SESSION) {
  vi.spyOn(api, "session").mockResolvedValue(session);
}

function showProject(route = "/commercial/projects/p1") {
  return renderWithProviders(
    <Routes><Route path="/commercial/projects/:projectId" element={<ProjectPage />} /></Routes>,
    { route },
  );
}

describe("Projects list", () => {
  it("lists active projects with 'New project' and a 'Show archived' tick", async () => {
    mockSession();
    const list = vi.spyOn(commercialApi, "projects").mockResolvedValue([project({ fileCount: 2 })]);
    renderWithProviders(<ProjectsPage />, { route: "/commercial" });
    expect(await screen.findByText("Harbor Medical Office")).toBeInTheDocument();
    expect(screen.getByText(/1 Example Way · Exampleton, TN 37000/)).toBeInTheDocument();
    expect(screen.getByText(/2 files/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New project" })).toBeInTheDocument();
    expect(list).toHaveBeenCalledWith(false);
    expect(screen.getByRole("link", { name: "Open Harbor Medical Office" })).toHaveAttribute("href", "/commercial/projects/p1");
  });

  it("'New project' opens the form, insists on a name, and saves what was typed", async () => {
    mockSession();
    vi.spyOn(commercialApi, "projects").mockResolvedValue([]);
    const create = vi.spyOn(commercialApi, "createProject").mockResolvedValue(project({ id: "p9" }));
    renderWithProviders(
      <Routes>
        <Route path="/commercial" element={<ProjectsPage />} />
        <Route path="/commercial/projects/:projectId" element={<p>the project page</p>} />
      </Routes>,
      { route: "/commercial" },
    );
    expect(await screen.findByText(/No projects yet/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "New project" }));
    const form = screen.getByRole("form", { name: "New project" });

    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    expect(await within(form).findByText("Give the project a name.")).toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();

    fireEvent.change(within(form).getByLabelText(/^Project name/), { target: { value: "  Harbor Medical Office " } });
    fireEvent.change(within(form).getByLabelText("Street address"), { target: { value: "1 Example Way" } });
    fireEvent.change(within(form).getByLabelText("Work type"), { target: { value: "REMODEL" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0][0]).toMatchObject({ name: "Harbor Medical Office", addressLine1: "1 Example Way", workType: "REMODEL", city: null });
    expect(await screen.findByText("the project page")).toBeInTheDocument();
  });

  it("'Show archived' lists archived projects, each with 'Restore'", async () => {
    mockSession();
    const list = vi.spyOn(commercialApi, "projects").mockImplementation(async (archived) => (archived ? [project({ status: "ARCHIVED" })] : []));
    const restore = vi.spyOn(commercialApi, "restoreProject").mockResolvedValue(project());
    renderWithProviders(<ProjectsPage />, { route: "/commercial" });
    await screen.findByText(/No projects yet/);
    fireEvent.click(screen.getByLabelText("Show archived"));
    expect(await screen.findByText("Archived projects")).toBeInTheDocument();
    expect(list).toHaveBeenCalledWith(true);
    fireEvent.click(await screen.findByRole("button", { name: "Restore Harbor Medical Office" }));
    await waitFor(() => expect(restore).toHaveBeenCalledWith("p1"));
  });

  it("tells the AI admin in a plain sentence instead of showing the list", async () => {
    mockSession(AI_ADMIN_SESSION);
    const list = vi.spyOn(commercialApi, "projects").mockResolvedValue([]);
    renderWithProviders(<ProjectsPage />, { route: "/commercial" });
    expect(await screen.findByText(COMMERCIAL_ACCESS_DENIED_AI)).toBeInTheDocument();
    expect(list).not.toHaveBeenCalled();
  });
});

describe("One project", () => {
  function mockProjectCalls(p = project()) {
    vi.spyOn(commercialApi, "project").mockResolvedValue(p);
    vi.spyOn(commercialApi, "files").mockResolvedValue([]);
    vi.spyOn(commercialApi, "storageStatus").mockResolvedValue({ ready: true });
    vi.spyOn(commercialApi, "history").mockResolvedValue([
      { id: "h2", field: "name", oldValue: "Old name", newValue: "Harbor Medical Office", by: "Casey", at: "2026-11-30T13:00:00.000Z" },
      { id: "h1", field: "project", oldValue: null, newValue: "Old name", by: "Kyle", at: "2026-11-30T12:00:00.000Z" },
    ]);
  }

  it("shows the facts, the Files panel with 'Upload files', and the History panel", async () => {
    mockSession();
    mockProjectCalls();
    showProject();
    expect(await screen.findByRole("heading", { name: "Harbor Medical Office" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Archive project" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Upload files" })).toBeInTheDocument();
    const history = await screen.findByRole("region", { name: "History" });
    const rows = within(history).getAllByTestId("history-row");
    expect(rows[0].textContent).toContain("Name: Old name → Harbor Medical Office");
    expect(rows[0].textContent).toContain("Casey");
    expect(rows[1].textContent).toContain('Created the project "Old name"');
  });

  it("'Edit' changes the name and saves only through the one form", async () => {
    mockSession();
    mockProjectCalls();
    const update = vi.spyOn(commercialApi, "updateProject").mockResolvedValue(project({ name: "Harbor Clinic" }));
    showProject();
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    const form = screen.getByRole("form", { name: "Edit project" });
    fireEvent.change(within(form).getByLabelText(/^Project name/), { target: { value: "Harbor Clinic" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0][0]).toBe("p1");
    expect(update.mock.calls[0][1]).toMatchObject({ name: "Harbor Clinic" });
    await waitFor(() => expect(screen.queryByRole("form", { name: "Edit project" })).toBeNull());
  });

  it("'Archive project' asks first, then archives", async () => {
    mockSession();
    mockProjectCalls();
    const archive = vi.spyOn(commercialApi, "archiveProject").mockResolvedValue(project({ status: "ARCHIVED" }));
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    showProject();
    const button = await screen.findByRole("button", { name: "Archive project" });
    fireEvent.click(button);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(archive).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(archive).toHaveBeenCalledWith("p1"));
  });

  it("an archived project offers 'Restore project' and greys the upload control with the reason on screen", async () => {
    mockSession();
    mockProjectCalls(project({ status: "ARCHIVED" }));
    const restore = vi.spyOn(commercialApi, "restoreProject").mockResolvedValue(project());
    showProject();
    fireEvent.click(await screen.findByRole("button", { name: "Restore project" }));
    await waitFor(() => expect(restore).toHaveBeenCalledWith("p1"));
    expect(screen.getByRole("button", { name: "Upload files" })).toBeDisabled();
    expect(screen.getByText("This project is archived. Restore it to add files.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Archive project" })).toBeNull();
  });

  it("'Upload files' with a kind picked sends each chosen file once, with that kind", async () => {
    mockSession();
    mockProjectCalls();
    let finish: (f: BidFileView) => void = () => undefined;
    const upload = vi.spyOn(commercialApi, "uploadFile").mockImplementation(
      (_p, _k, _f, options) => new Promise<BidFileView>((resolve) => { options?.onProgress?.(0.4); finish = resolve; }),
    );
    showProject();
    await screen.findByRole("button", { name: "Upload files" });
    fireEvent.change(screen.getByLabelText("Kind"), { target: { value: "SPECS" } });
    const pdf = new File(["%PDF-1.4 test"], "specs.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByTestId("upload-input"), { target: { files: [pdf] } });
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    expect(upload.mock.calls[0].slice(0, 3)).toEqual(["p1", "SPECS", pdf]);
    expect(await screen.findByTestId("upload-status")).toHaveTextContent("Uploading… 40%");
    finish(file());
    await waitFor(() => expect(screen.queryByTestId("upload-row")).toBeNull());
  });

  it("refuses the wrong type for the kind before sending anything, with a Dismiss exit", async () => {
    mockSession();
    mockProjectCalls();
    const upload = vi.spyOn(commercialApi, "uploadFile");
    showProject();
    await screen.findByRole("button", { name: "Upload files" });
    const png = new File(["x"], "photo.png", { type: "image/png" });
    fireEvent.change(screen.getByTestId("upload-input"), { target: { files: [png] } });
    expect(await screen.findByText(/Not uploaded — Drawings must be a PDF/)).toBeInTheDocument();
    expect(upload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByTestId("upload-row")).toBeNull();
  });

  it("shows the server's reason when an upload fails", async () => {
    mockSession();
    mockProjectCalls();
    vi.spyOn(commercialApi, "uploadFile").mockRejectedValue(new Error("File storage is not set up yet."));
    showProject();
    await screen.findByRole("button", { name: "Upload files" });
    fireEvent.change(screen.getByTestId("upload-input"), { target: { files: [new File(["x"], "a.pdf", { type: "application/pdf" })] } });
    expect(await screen.findByText("Not uploaded — File storage is not set up yet.")).toBeInTheDocument();
  });
});

describe("a file's row", () => {
  const renderRow = (f: BidFileView, handlers: { onRemove?: () => void; onDownload?: () => void; onChangeKind?: (kind: string) => Promise<void>; now?: number } = {}) =>
    renderWithProviders(
      <ul>
        <FileRow
          file={f}
          removing={false}
          now={handlers.now}
          onDownload={handlers.onDownload ?? (() => undefined)}
          onRemove={handlers.onRemove ?? (() => undefined)}
          onChangeKind={handlers.onChangeKind as never ?? (async () => undefined)}
        />
      </ul>,
    );

  it("shows the name, kind and size, and no hash", () => {
    renderRow(file());
    const row = screen.getByTestId("file-row");
    expect(row).toHaveTextContent("E-sheets.pdf");
    expect(row).toHaveTextContent("Drawings");
    expect(row).toHaveTextContent("2.4 MB");
    expect(row.textContent).not.toMatch(/sha256|sha-256|[0-9a-f]{12}/i);
  });

  it.each([
    ["queued", job({ state: "queued" }), "Checking…"],
    ["running", job({ state: "running", progress: 20 }), "Checking…"],
    ["no job yet", null, "Checking…"],
    ["done", job({ state: "done", progress: 100, message: "Received — 12 pages" }), "Received — 12 pages"],
    ["failed", job({ state: "failed", message: "This PDF is password-protected." }), "Check failed — This PDF is password-protected."],
  ])("reads the status for %s", (_name, j, expected) => {
    renderRow(file({ job: j }));
    expect(screen.getByTestId("file-status")).toHaveTextContent(expected);
  });

  it("has 'Download', 'Change kind' and 'Remove file' on the row itself", () => {
    renderRow(file());
    expect(screen.getByRole("button", { name: "Change kind of E-sheets.pdf" })).toBeInTheDocument();
  });

  it("shows 'the file checker is not running' once a check has waited over a minute to start", () => {
    const longAgo = new Date(Date.now() - 61_000).toISOString();
    renderRow(file({ job: job({ state: "queued", createdAt: longAgo }) }));
    expect(screen.getByTestId("file-status")).toHaveTextContent(CHECKER_NOT_RUNNING_TEXT);
    expect(CHECKER_NOT_RUNNING_TEXT).toBe("Stored — the file checker is not running right now; it will be checked when it is back.");
  });

  it("keeps saying 'Checking…' for a check that has waited less than a minute", () => {
    renderRow(file({ job: job({ state: "queued", createdAt: new Date(Date.now() - 20_000).toISOString() }) }));
    expect(screen.getByTestId("file-status")).toHaveTextContent("Checking…");
  });

  it("does not claim the checker is down for a check that is running, done or failed", () => {
    const longAgo = new Date(Date.now() - 600_000).toISOString();
    for (const j of [job({ state: "running", createdAt: longAgo }), job({ state: "done", message: "Received", createdAt: longAgo }), job({ state: "failed", message: "Nope.", createdAt: longAgo })]) {
      const { unmount } = renderRow(file({ job: j }));
      expect(screen.getByTestId("file-status").textContent).not.toContain("not running");
      unmount();
    }
  });

  it("has 'Download' and 'Remove file' on the row itself", () => {
    const onRemove = vi.fn();
    const onDownload = vi.fn();
    renderRow(file(), { onRemove, onDownload });
    fireEvent.click(screen.getByRole("button", { name: "Download E-sheets.pdf" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove file E-sheets.pdf" }));
    expect(onDownload).toHaveBeenCalledTimes(1);
    expect(onRemove).toHaveBeenCalledTimes(1);
  });
});

describe("Remove file and the progress check", () => {
  it("'Remove file' asks first and removes only on yes", async () => {
    mockSession();
    vi.spyOn(commercialApi, "project").mockResolvedValue(project());
    vi.spyOn(commercialApi, "history").mockResolvedValue([]);
    vi.spyOn(commercialApi, "storageStatus").mockResolvedValue({ ready: true });
    vi.spyOn(commercialApi, "files").mockResolvedValue([file({ job: job({ state: "done", message: "Received — 3 pages" }) })]);
    const remove = vi.spyOn(commercialApi, "removeFile").mockResolvedValue(undefined);
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    showProject();
    const button = await screen.findByRole("button", { name: "Remove file E-sheets.pdf" });
    fireEvent.click(button);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("E-sheets.pdf"));
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(remove).toHaveBeenCalledWith("f1"));
  });

  it("asks the server again every 2 seconds while a check is queued or running, and stops when it is done", async () => {
    mockSession();
    vi.spyOn(commercialApi, "project").mockResolvedValue(project());
    vi.spyOn(commercialApi, "history").mockResolvedValue([]);
    vi.spyOn(commercialApi, "storageStatus").mockResolvedValue({ ready: true });
    const files = vi.spyOn(commercialApi, "files")
      .mockResolvedValueOnce([file({ job: job({ state: "queued" }) })])
      .mockResolvedValueOnce([file({ job: job({ state: "running", progress: 20 }) })])
      .mockResolvedValue([file({ job: job({ state: "done", progress: 100, message: "Received — 3 pages" }) })]);
    showProject();
    await waitFor(() => expect(screen.getByTestId("file-status")).toHaveTextContent("Checking…"));
    await waitFor(() => expect(screen.getByTestId("file-status")).toHaveTextContent("Received — 3 pages"), { timeout: 7000 });
    expect(files).toHaveBeenCalledTimes(3);
    // Done: no further asking.
    await new Promise((r) => setTimeout(r, 2500));
    expect(files).toHaveBeenCalledTimes(3);
  }, 15_000);

  it("anyJobActive is true only while a check is queued or running", () => {
    expect(anyJobActive(undefined)).toBe(false);
    expect(anyJobActive([])).toBe(false);
    expect(anyJobActive([file({ job: null })])).toBe(false);
    expect(anyJobActive([file({ job: job({ state: "queued" }) })])).toBe(true);
    expect(anyJobActive([file({ job: job({ state: "running" }) })])).toBe(true);
    expect(anyJobActive([file({ job: job({ state: "done" }) }), file({ id: "f2", job: job({ state: "failed" }) })])).toBe(false);
  });
});

describe("History wording", () => {
  it("names what changed", () => {
    expect(describeChange({ field: "project", oldValue: null, newValue: "Harbor" })).toBe('Created the project "Harbor"');
    expect(describeChange({ field: "city", oldValue: null, newValue: "Exampleton" })).toBe("City: (blank) → Exampleton");
    expect(describeChange({ field: "workType", oldValue: "REMODEL", newValue: "MIXED" })).toBe("Work type: Remodel → New construction and remodel");
    expect(describeChange({ field: "status", oldValue: "ACTIVE", newValue: "ARCHIVED" })).toBe("Archived the project");
    expect(describeChange({ field: "status", oldValue: "ARCHIVED", newValue: "ACTIVE" })).toBe("Restored the project");
    expect(describeChange({ field: "files", oldValue: null, newValue: "a.pdf (Drawings)" })).toBe("Added the file a.pdf (Drawings)");
    expect(describeChange({ field: "files", oldValue: "a.pdf (Drawings)", newValue: null })).toBe("Removed the file a.pdf (Drawings)");
  });
});

describe("the Commercial menu entry", () => {
  function shell(session: Parameters<typeof mockSession>[0]) {
    vi.spyOn(api, "leads").mockResolvedValue([]);
    mockSession(session);
    renderWithProviders(<AppShell><p>page</p></AppShell>, { route: "/dashboard" });
  }

  it("is on the menu for the owner PIN and for owner, admin and office logins", async () => {
    shell(PIN_SESSION);
    expect(await screen.findByRole("link", { name: "Commercial" })).toHaveAttribute("href", "/commercial");
  });

  it.each(["owner", "admin", "office"])("shows for a %s login", async (role) => {
    shell({ ...OWNER_NO_GRANT, role });
    expect(await screen.findByRole("link", { name: "Commercial" })).toBeInTheDocument();
  });

  it("is not on the menu for a tech login or the AI admin", async () => {
    shell({ ...OWNER_NO_GRANT, role: "tech" });
    await waitFor(() => expect(screen.getByTestId("signed-in-as")).toBeInTheDocument());
    expect(screen.queryByRole("link", { name: "Commercial" })).toBeNull();
  });

  it("is not on the menu for the AI admin", async () => {
    shell(AI_ADMIN_SESSION);
    await waitFor(() => expect(screen.getByTestId("signed-in-as")).toBeInTheDocument());
    expect(screen.queryByRole("link", { name: "Commercial" })).toBeNull();
  });
});
