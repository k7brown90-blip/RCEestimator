/**
 * Commercial estimating, M1 review fixes (client side): uploading in parts with retries, "Cancel upload", "Change kind", the
 * "checker is not running" row and the slower polling, "Upload files" greyed when storage is not connected, the menu entry while the
 * session is unknown, and no Commercial card in Settings.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { renderWithProviders } from "../../test/renderWithProviders";
import { api } from "../../lib/api";
import { AppShell } from "../../components/AppShell";
import { AI_ADMIN_SESSION, OWNER_NO_GRANT, PIN_SESSION } from "../../test/sessions";
import { commercialApi, PartError, UploadCancelled, type BidFileView, type ComJobView, type ComProjectView } from "./commercialApi";
import { ProjectPage } from "./ProjectPage";
import { FileRow } from "./FilesPanel";
import { pollIntervalFor } from "./commercialKeys";
import { describeChange } from "./describeChange";
import {
  CHECKER_NOT_RUNNING_TEXT,
  JOB_POLL_MS,
  JOB_SLOW_POLL_MS,
  STORAGE_NOT_CONNECTED_TEXT,
  UPLOAD_PART_RETRIES,
} from "../../../../shared/commercial/constants";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const project = (): ComProjectView => ({
  id: "p1", name: "Harbor Medical Office", addressLine1: "1 Example Way", city: "Exampleton", state: "TN", postalCode: "37000",
  workType: "NEW_CONSTRUCTION", ownerName: null, architectName: null, occupancyNote: null, notes: null,
  status: "ACTIVE", createdAt: "2026-11-30T12:00:00.000Z", createdBy: "Kyle", updatedAt: "2026-11-30T12:00:00.000Z", fileCount: 0,
});

const job = (over: Partial<ComJobView> = {}): ComJobView => ({
  id: "j1", kind: "file.check", subjectType: "BidFile", subjectId: "f1", state: "queued", progress: 0, message: null, result: null,
  createdAt: new Date().toISOString(), startedAt: null, finishedAt: null, ...over,
});

const file = (over: Partial<BidFileView> = {}): BidFileView => ({
  id: "f1", projectId: "p1", category: "DRAWINGS", originalName: "E-sheets.pdf", bytes: 2_500_000,
  mime: "application/pdf", uploadedBy: "Kyle", createdAt: "2026-11-30T12:00:00.000Z", job: job(), ...over,
});

function showProject() {
  vi.spyOn(api, "session").mockResolvedValue(PIN_SESSION);
  return renderWithProviders(
    <Routes><Route path="/commercial/projects/:projectId" element={<ProjectPage />} /></Routes>,
    { route: "/commercial/projects/p1" },
  );
}

function mockProjectCalls(files: BidFileView[] = []) {
  vi.spyOn(commercialApi, "project").mockResolvedValue(project());
  vi.spyOn(commercialApi, "files").mockResolvedValue(files);
  vi.spyOn(commercialApi, "history").mockResolvedValue([]);
}

describe("Upload files: cancelling, and storage that is not set up", () => {
  it("a row that is uploading offers 'Cancel upload': it stops the upload, the row goes away, and nothing is shown as stored", async () => {
    mockProjectCalls();
    vi.spyOn(commercialApi, "storageStatus").mockResolvedValue({ ready: true });
    let signal: AbortSignal | undefined;
    const upload = vi.spyOn(commercialApi, "uploadFile").mockImplementation(
      (_p, _k, _f, options) => new Promise<BidFileView>((_resolve, reject) => {
        signal = options?.signal;
        options?.onProgress?.(0.25);
        options?.signal?.addEventListener("abort", () => reject(new UploadCancelled()));
      }),
    );
    showProject();
    await screen.findByRole("button", { name: "Upload files" });
    fireEvent.change(screen.getByTestId("upload-input"), { target: { files: [new File(["%PDF-1.4 x"], "big.pdf", { type: "application/pdf" })] } });
    expect(await screen.findByTestId("upload-status")).toHaveTextContent("Uploading… 25%");
    fireEvent.click(screen.getByRole("button", { name: "Cancel upload of big.pdf" }));
    expect(signal?.aborted).toBe(true);
    await waitFor(() => expect(screen.queryByTestId("upload-row")).toBeNull());
    expect(screen.queryByText(/Not uploaded/)).toBeNull();
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it("once the last request is out the row says 'Finishing…' and has no 'Cancel upload'; the stored file then takes its place without the row vanishing first", async () => {
    mockProjectCalls();
    vi.spyOn(commercialApi, "storageStatus").mockResolvedValue({ ready: true });
    let finish: (f: BidFileView) => void = () => undefined;
    vi.spyOn(commercialApi, "uploadFile").mockImplementation(
      (_p, _k, _f, options) => new Promise<BidFileView>((resolve) => { options?.onProgress?.(1); options?.onCompleting?.(); finish = resolve; }),
    );
    showProject();
    await screen.findByRole("button", { name: "Upload files" });
    fireEvent.change(screen.getByTestId("upload-input"), { target: { files: [new File(["%PDF-1.4 x"], "big.pdf", { type: "application/pdf" })] } });
    expect(await screen.findByText(/Finishing…/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Cancel upload/ })).toBeNull();
    expect(screen.getByTestId("upload-row")).toBeInTheDocument();
    finish(file());
    await waitFor(() => expect(screen.queryByTestId("upload-row")).toBeNull());
  });

  it("a failed row has 'Dismiss' instead of 'Cancel upload'", async () => {
    mockProjectCalls();
    vi.spyOn(commercialApi, "storageStatus").mockResolvedValue({ ready: true });
    vi.spyOn(commercialApi, "uploadFile").mockRejectedValue(new Error("File storage refused the file. Try again, or tell the office if it keeps happening."));
    showProject();
    await screen.findByRole("button", { name: "Upload files" });
    fireEvent.change(screen.getByTestId("upload-input"), { target: { files: [new File(["x"], "a.pdf", { type: "application/pdf" })] } });
    expect(await screen.findByText(/Not uploaded — File storage refused the file/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Cancel upload/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeInTheDocument();
  });

  it("greys 'Upload files' with 'File storage is not connected yet.' when storage is not set up", async () => {
    mockProjectCalls();
    vi.spyOn(commercialApi, "storageStatus").mockResolvedValue({ ready: false });
    showProject();
    expect(await screen.findByText(STORAGE_NOT_CONNECTED_TEXT)).toBeInTheDocument();
    expect(STORAGE_NOT_CONNECTED_TEXT).toBe("File storage is not connected yet.");
    expect(screen.getByRole("button", { name: "Upload files" })).toBeDisabled();
  });

  it("leaves 'Upload files' on while storage status is still being asked, and when storage is set up", async () => {
    mockProjectCalls();
    vi.spyOn(commercialApi, "storageStatus").mockImplementation(() => new Promise(() => undefined));
    showProject();
    expect(await screen.findByRole("button", { name: "Upload files" })).toBeEnabled();
    expect(screen.queryByText(STORAGE_NOT_CONNECTED_TEXT)).toBeNull();
  });

  it("leaves 'Upload files' on when the status call itself fails (the server decides on the upload)", async () => {
    mockProjectCalls();
    vi.spyOn(commercialApi, "storageStatus").mockRejectedValue(new Error("status unreadable"));
    showProject();
    expect(await screen.findByRole("button", { name: "Upload files" })).toBeEnabled();
  });
});

describe("Change kind", () => {
  function openPicker(f: BidFileView, onChangeKind: (kind: string) => Promise<void>) {
    renderWithProviders(<ul><FileRow file={f} removing={false} onDownload={() => undefined} onRemove={() => undefined} onChangeKind={onChangeKind as never} /></ul>);
    fireEvent.click(screen.getByRole("button", { name: `Change kind of ${f.originalName}` }));
    return screen.getByLabelText(`New kind for ${f.originalName}`) as HTMLSelectElement;
  }

  it("opens a picker with the same five kinds, and 'Save kind' sends the one picked", async () => {
    const onChangeKind = vi.fn().mockResolvedValue(undefined);
    const select = openPicker(file(), onChangeKind);
    expect([...select.options].map((o) => o.value)).toEqual(["DRAWINGS", "SPECS", "ADDENDUM", "QUOTE", "OTHER"]);
    expect(screen.getByRole("button", { name: "Save kind" })).toBeDisabled(); // nothing changed yet
    fireEvent.change(select, { target: { value: "SPECS" } });
    fireEvent.click(screen.getByRole("button", { name: "Save kind" }));
    await waitFor(() => expect(onChangeKind).toHaveBeenCalledWith("SPECS"));
    await waitFor(() => expect(screen.queryByLabelText("New kind for E-sheets.pdf")).toBeNull()); // the picker closes
  });

  it("greys the kinds the file's type cannot be, with the reason in the option (the same rules as upload)", () => {
    const select = openPicker(file({ category: "QUOTE", mime: "image/png", originalName: "photo.png" }), vi.fn().mockResolvedValue(undefined));
    const byValue = Object.fromEntries([...select.options].map((o) => [o.value, o]));
    for (const k of ["DRAWINGS", "SPECS", "ADDENDUM"]) {
      expect(byValue[k].disabled).toBe(true);
      expect(byValue[k].textContent).toContain("must be a PDF");
    }
    expect(byValue.QUOTE.disabled).toBe(false);
    expect(byValue.OTHER.disabled).toBe(false);
  });

  it("shows the server's reason on the row when the change is refused, and keeps the picker open", async () => {
    const onChangeKind = vi.fn().mockRejectedValue(new Error("Drawings must be a PDF. This file is image/png."));
    const select = openPicker(file(), onChangeKind);
    fireEvent.change(select, { target: { value: "OTHER" } });
    fireEvent.click(screen.getByRole("button", { name: "Save kind" }));
    expect(await screen.findByText("Drawings must be a PDF. This file is image/png.")).toBeInTheDocument();
    expect(screen.getByLabelText("New kind for E-sheets.pdf")).toBeInTheDocument();
  });

  it("'Cancel' closes the picker without sending anything", () => {
    const onChangeKind = vi.fn();
    openPicker(file(), onChangeKind);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByLabelText("New kind for E-sheets.pdf")).toBeNull();
    expect(onChangeKind).not.toHaveBeenCalled();
  });

  it("on the project page, 'Change kind' -> pick -> 'Save kind' calls the CRM; the history then reads 'Kind of …: Specs → Drawings'", async () => {
    mockProjectCalls([file({ category: "SPECS", job: job({ state: "done", message: "Received — 3 pages" }) })]);
    vi.spyOn(commercialApi, "storageStatus").mockResolvedValue({ ready: true });
    const change = vi.spyOn(commercialApi, "changeFileKind").mockResolvedValue(file({ category: "DRAWINGS" }));
    showProject();
    fireEvent.click(await screen.findByRole("button", { name: "Change kind of E-sheets.pdf" }));
    fireEvent.change(screen.getByLabelText("New kind for E-sheets.pdf"), { target: { value: "DRAWINGS" } });
    fireEvent.click(screen.getByRole("button", { name: "Save kind" }));
    await waitFor(() => expect(change).toHaveBeenCalledWith("f1", "DRAWINGS"));
    expect(describeChange({ field: "fileKind", oldValue: "E-sheets.pdf: Specs", newValue: "E-sheets.pdf: Drawings" })).toBe("Kind of E-sheets.pdf: Specs → Drawings");
  });
});

describe("a check that is waiting, and how often the panel asks", () => {
  const silent = () => new Date(Date.now() - 90_000).toISOString();

  it("a queued check older than a minute reads 'Stored — the file checker is not running…'; a younger one, a running, done or failed one do not", () => {
    expect(CHECKER_NOT_RUNNING_TEXT).toBe("Stored — the file checker is not running right now; it will be checked when it is back.");
    const { unmount } = renderWithProviders(<ul><FileRow file={file({ job: job({ state: "queued", createdAt: silent() }) })} removing={false} onDownload={() => undefined} onRemove={() => undefined} /></ul>);
    expect(screen.getByTestId("file-status")).toHaveTextContent(CHECKER_NOT_RUNNING_TEXT);
    unmount();
    const fresh = renderWithProviders(<ul><FileRow file={file({ job: job({ state: "queued", createdAt: new Date(Date.now() - 20_000).toISOString() }) })} removing={false} onDownload={() => undefined} onRemove={() => undefined} /></ul>);
    expect(screen.getByTestId("file-status")).toHaveTextContent("Checking…");
    fresh.unmount();
    for (const j of [job({ state: "running", createdAt: silent() }), job({ state: "done", message: "Received", createdAt: silent() }), job({ state: "failed", message: "Nope.", createdAt: silent() })]) {
      const r = renderWithProviders(<ul><FileRow file={file({ job: j })} removing={false} onDownload={() => undefined} onRemove={() => undefined} /></ul>);
      expect(screen.getByTestId("file-status").textContent).not.toContain("not running");
      r.unmount();
    }
  });

  it("asks every 2 seconds while a check is moving, every 30 seconds once one has waited over a minute, and never when all are done or failed", () => {
    expect(JOB_POLL_MS).toBe(2000);
    expect(JOB_SLOW_POLL_MS).toBe(30_000);
    expect(pollIntervalFor(undefined)).toBe(false);
    expect(pollIntervalFor([file({ job: job({ state: "queued" }) })])).toBe(2000);
    expect(pollIntervalFor([file({ job: job({ state: "running" }) })])).toBe(2000);
    expect(pollIntervalFor([file({ job: job({ state: "queued", createdAt: silent() }) })])).toBe(30_000);
    expect(pollIntervalFor([file({ job: job({ state: "done" }) }), file({ id: "f2", job: job({ state: "failed" }) })])).toBe(false);
  });

  it("on the page, a check queued over a minute shows the sentence and the panel stops asking every 2 seconds", async () => {
    vi.spyOn(commercialApi, "project").mockResolvedValue(project());
    vi.spyOn(commercialApi, "storageStatus").mockResolvedValue({ ready: true });
    vi.spyOn(commercialApi, "history").mockResolvedValue([]);
    const files = vi.spyOn(commercialApi, "files").mockResolvedValue([file({ job: job({ state: "queued", createdAt: silent() }) })]);
    showProject();
    expect(await screen.findByTestId("file-status")).toHaveTextContent(CHECKER_NOT_RUNNING_TEXT);
    await new Promise((r) => setTimeout(r, 2600)); // longer than one fast tick
    expect(files).toHaveBeenCalledTimes(1);
  }, 10_000);
});

describe("uploading a file in parts (commercialApi.uploadFile)", () => {
  const started = { uploadId: "u1", partBytes: 4, totalParts: 3 };
  const bytes = (n: number) => new File([new Uint8Array(n)], "set.pdf", { type: "application/pdf" });

  it("sends each part in order, reports progress, then completes", async () => {
    vi.spyOn(commercialApi, "startUpload").mockResolvedValue(started);
    const sent: Array<[number, number]> = [];
    vi.spyOn(commercialApi, "uploadPart").mockImplementation(async (_id, n, blob) => { sent.push([n, blob.size]); });
    const complete = vi.spyOn(commercialApi, "completeUpload").mockResolvedValue(file());
    const abort = vi.spyOn(commercialApi, "abortUpload").mockResolvedValue(undefined);
    const progress: number[] = [];
    const result = await commercialApi.uploadFile("p1", "DRAWINGS", bytes(10), { onProgress: (f) => progress.push(f) });
    expect(result.id).toBe("f1");
    expect(sent).toEqual([[1, 4], [2, 4], [3, 2]]);
    expect(progress[progress.length - 1]).toBe(1);
    expect(complete).toHaveBeenCalledWith("u1");
    expect(abort).not.toHaveBeenCalled();
    expect(commercialApi.startUpload).toHaveBeenCalledWith("p1", { kind: "DRAWINGS", name: "set.pdf", type: "application/pdf", totalBytes: 10 });
  });

  it("retries a failed part up to 3 times, then carries on", async () => {
    expect(UPLOAD_PART_RETRIES).toBe(3);
    vi.spyOn(commercialApi, "startUpload").mockResolvedValue({ uploadId: "u1", partBytes: 4, totalParts: 1 });
    const part = vi.spyOn(commercialApi, "uploadPart")
      .mockRejectedValueOnce(new PartError("The upload could not be sent.", true))
      .mockRejectedValueOnce(new PartError("File storage refused the file.", true))
      .mockResolvedValue(undefined);
    vi.spyOn(commercialApi, "completeUpload").mockResolvedValue(file());
    const abort = vi.spyOn(commercialApi, "abortUpload").mockResolvedValue(undefined);
    await commercialApi.uploadFile("p1", "DRAWINGS", bytes(4));
    expect(part).toHaveBeenCalledTimes(3);
    expect(abort).not.toHaveBeenCalled();
  });

  it("gives up after 3 failed tries of one part, shows the reason, and aborts so nothing is stored", async () => {
    vi.spyOn(commercialApi, "startUpload").mockResolvedValue({ uploadId: "u1", partBytes: 4, totalParts: 1 });
    const part = vi.spyOn(commercialApi, "uploadPart").mockRejectedValue(new PartError("File storage refused the file. Try again, or tell the office if it keeps happening.", true));
    const complete = vi.spyOn(commercialApi, "completeUpload");
    const abort = vi.spyOn(commercialApi, "abortUpload").mockResolvedValue(undefined);
    await expect(commercialApi.uploadFile("p1", "DRAWINGS", bytes(4))).rejects.toThrow("File storage refused the file.");
    expect(part).toHaveBeenCalledTimes(3);
    expect(complete).not.toHaveBeenCalled();
    expect(abort).toHaveBeenCalledWith("u1");
  });

  it("does not retry a part the server refused outright (a 4xx), and aborts", async () => {
    vi.spyOn(commercialApi, "startUpload").mockResolvedValue({ uploadId: "u1", partBytes: 4, totalParts: 1 });
    const part = vi.spyOn(commercialApi, "uploadPart").mockRejectedValue(new PartError("Parts must be sent in order. Part 1 comes next.", false));
    const abort = vi.spyOn(commercialApi, "abortUpload").mockResolvedValue(undefined);
    await expect(commercialApi.uploadFile("p1", "DRAWINGS", bytes(4))).rejects.toThrow("Parts must be sent in order");
    expect(part).toHaveBeenCalledTimes(1);
    expect(abort).toHaveBeenCalledWith("u1");
  });

  it("stops sending parts when cancelled, and calls abort", async () => {
    vi.spyOn(commercialApi, "startUpload").mockResolvedValue(started);
    const controller = new AbortController();
    const part = vi.spyOn(commercialApi, "uploadPart").mockImplementation(async (_id, n) => { if (n === 1) controller.abort(); });
    const complete = vi.spyOn(commercialApi, "completeUpload");
    const abort = vi.spyOn(commercialApi, "abortUpload").mockResolvedValue(undefined);
    await expect(commercialApi.uploadFile("p1", "DRAWINGS", bytes(10), { signal: controller.signal })).rejects.toBeInstanceOf(UploadCancelled);
    expect(part).toHaveBeenCalledTimes(1);
    expect(complete).not.toHaveBeenCalled();
    expect(abort).toHaveBeenCalledWith("u1");
  });

  it("never sends 'complete' once Cancel upload was pressed - not when the last part had already gone, and not on a retry", async () => {
    vi.spyOn(commercialApi, "startUpload").mockResolvedValue({ uploadId: "u1", partBytes: 4, totalParts: 1 });
    const lastPart = new AbortController();
    vi.spyOn(commercialApi, "uploadPart").mockImplementation(async () => { lastPart.abort(); }); // cancelled while the last part finished
    const complete = vi.spyOn(commercialApi, "completeUpload").mockResolvedValue(file());
    const abort = vi.spyOn(commercialApi, "abortUpload").mockResolvedValue(undefined);
    await expect(commercialApi.uploadFile("p1", "DRAWINGS", bytes(4), { signal: lastPart.signal })).rejects.toBeInstanceOf(UploadCancelled);
    expect(complete).not.toHaveBeenCalled();
    expect(abort).toHaveBeenCalledWith("u1");

    // A first "complete" fails; the person cancels before the retry: the retry is not sent.
    const retry = new AbortController();
    vi.spyOn(commercialApi, "uploadPart").mockResolvedValue(undefined);
    complete.mockReset();
    complete.mockImplementation(async () => { retry.abort(); throw new Error("network"); });
    await expect(commercialApi.uploadFile("p1", "DRAWINGS", bytes(4), { signal: retry.signal })).rejects.toBeInstanceOf(UploadCancelled);
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it("tells the page just before it sends 'complete' (from then on the upload can no longer be cancelled)", async () => {
    vi.spyOn(commercialApi, "startUpload").mockResolvedValue({ uploadId: "u1", partBytes: 4, totalParts: 1 });
    vi.spyOn(commercialApi, "uploadPart").mockResolvedValue(undefined);
    const order: string[] = [];
    vi.spyOn(commercialApi, "completeUpload").mockImplementation(async () => { order.push("complete"); return file(); });
    await commercialApi.uploadFile("p1", "DRAWINGS", bytes(4), { onCompleting: () => order.push("completing") });
    expect(order).toEqual(["completing", "complete"]);
  });

  it("sends one part as PUT application/octet-stream to the part's path, and a 5xx is worth another try", async () => {
    const calls: Array<{ method: string; url: string; headers: Record<string, string>; body: unknown }> = [];
    class FakeXhr {
      status = 0;
      responseText = "";
      upload: { onprogress: ((e: unknown) => void) | null } = { onprogress: null };
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      private rec = { method: "", url: "", headers: {} as Record<string, string>, body: null as unknown };
      open(method: string, url: string) { this.rec.method = method; this.rec.url = url; }
      setRequestHeader(k: string, v: string) { this.rec.headers[k] = v; }
      abort() { this.onabort?.(); }
      send(body: unknown) {
        this.rec.body = body;
        calls.push(this.rec);
        this.status = calls.length === 1 ? 502 : 200;
        this.responseText = calls.length === 1 ? JSON.stringify({ error: "File storage refused the file." }) : "{}";
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    const blob = new Blob(["abcd"]);
    await expect(commercialApi.uploadPart("u9", 2, blob)).rejects.toMatchObject({ name: "PartError", retryable: true, message: "File storage refused the file." });
    await commercialApi.uploadPart("u9", 2, blob);
    expect(calls[0].method).toBe("PUT");
    expect(calls[0].url).toMatch(/\/commercial\/uploads\/u9\/parts\/2$/);
    expect(calls[0].headers["Content-Type"]).toBe("application/octet-stream");
    expect(calls[0].body).toBe(blob);
  });
});

describe("the Commercial menu entry while the session is unknown", () => {
  it("shows while the session is still loading", () => {
    vi.spyOn(api, "leads").mockResolvedValue([]);
    vi.spyOn(api, "session").mockImplementation(() => new Promise(() => undefined)); // never answers
    renderWithProviders(<AppShell><p>page</p></AppShell>, { route: "/dashboard" });
    expect(screen.getByRole("link", { name: "Commercial" })).toHaveAttribute("href", "/commercial");
  });

  it("shows when the session could not be read", async () => {
    vi.spyOn(api, "leads").mockResolvedValue([]);
    const session = vi.spyOn(api, "session").mockRejectedValue(new Error("session unreadable"));
    renderWithProviders(<AppShell><p>page</p></AppShell>, { route: "/dashboard" });
    await waitFor(() => expect(session).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.getByRole("link", { name: "Commercial" })).toBeInTheDocument();
  });

  it("hides only once the session is known and may not open it: a tech login and the AI admin", async () => {
    vi.spyOn(api, "leads").mockResolvedValue([]);
    vi.spyOn(api, "session").mockResolvedValue({ ...OWNER_NO_GRANT, role: "tech" });
    const tech = renderWithProviders(<AppShell><p>page</p></AppShell>, { route: "/dashboard" });
    await waitFor(() => expect(screen.getByTestId("signed-in-as")).toBeInTheDocument());
    expect(screen.queryByRole("link", { name: "Commercial" })).toBeNull();
    tech.unmount();

    vi.spyOn(api, "session").mockResolvedValue(AI_ADMIN_SESSION);
    renderWithProviders(<AppShell><p>page</p></AppShell>, { route: "/dashboard" });
    await waitFor(() => expect(screen.getByTestId("signed-in-as")).toBeInTheDocument());
    expect(screen.queryByRole("link", { name: "Commercial" })).toBeNull();
  });
});

describe("the Settings page has no Commercial card (that card group belongs to a later step)", () => {
  it("has no CommercialSettingsSection module and SettingsPage does not mention commercial estimating", () => {
    expect(Object.keys(import.meta.glob("./CommercialSettingsSection.tsx"))).toHaveLength(0);
    const sources = import.meta.glob("../SettingsPage.tsx", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
    const page = Object.values(sources)[0];
    expect(page).toBeTruthy();
    expect(page).not.toMatch(/commercial/i);
  });
});
