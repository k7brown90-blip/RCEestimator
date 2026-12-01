/**
 * Commercial estimating (build plan M1): this module's calls to the CRM server, kept out of lib/api.ts. Every call goes
 * through the CRM (C0 ruling 1d) - the browser never talks to the bucket.
 */
import { apiBase, authHeaders, request } from "../../lib/api";
import {
  UPLOAD_PART_RETRIES,
  type BidFileKind,
  type ComJobStateName,
  type ComProjectStatus,
  type ComWorkType,
} from "../../../../shared/commercial/constants";

export interface ComProjectView {
  id: string;
  name: string;
  addressLine1: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  workType: ComWorkType;
  ownerName: string | null;
  architectName: string | null;
  occupancyNote: string | null;
  notes: string | null;
  status: ComProjectStatus;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  fileCount: number | null;
}

export type ComProjectInput = Partial<Pick<ComProjectView,
  "name" | "addressLine1" | "city" | "state" | "postalCode" | "workType" | "ownerName" | "architectName" | "occupancyNote" | "notes">>;

export interface ComJobView {
  id: string;
  kind: string;
  subjectType: string;
  subjectId: string;
  state: ComJobStateName;
  progress: number;
  message: string | null;
  result: unknown;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface BidFileView {
  id: string;
  projectId: string;
  category: BidFileKind;
  originalName: string;
  bytes: number;
  mime: string;
  uploadedBy: string;
  createdAt: string;
  job: ComJobView | null;
}

export type { NecaEditionView } from "./necaApi";
import type { NecaEditionView } from "./necaApi";

export interface ComHistoryRow {
  id: string;
  field: string;
  oldValue: string | null;
  newValue: string | null;
  by: string;
  at: string;
}

export interface UploadStarted {
  uploadId: string;
  partBytes: number;
  totalParts: number;
}

/** The person pressed "Cancel upload". Not an error to show. */
export class UploadCancelled extends Error {
  constructor() {
    super("Upload cancelled.");
    this.name = "UploadCancelled";
  }
}

/** A part the server refused or could not receive. `retryable` is true for a dropped connection or a server-side failure. */
export class PartError extends Error {
  readonly retryable: boolean;
  constructor(message: string, retryable: boolean) {
    super(message);
    this.name = "PartError";
    this.retryable = retryable;
  }
}

/**
 * The ONE upload loop: send the file in parts (each part retried), then complete; a cancel or a failure tells the server to abort.
 * A project file (`commercialApi.uploadFile`) and a NECA edition's PDF (`commercialApi.uploadNecaEdition`) both run through it -
 * they differ only in how the upload is started and what "complete" hands back.
 */
async function runUpload<T>(
  file: File,
  start: () => Promise<UploadStarted>,
  complete: (uploadId: string) => Promise<T>,
  options: { onProgress?: (fraction: number) => void; signal?: AbortSignal; onCompleting?: () => void },
): Promise<T> {
  const { onProgress, signal, onCompleting } = options;
  if (signal?.aborted) throw new UploadCancelled();
  const started = await start();
  const abortQuietly = () => commercialApi.abortUpload(started.uploadId).catch(() => undefined);
  try {
    let sentBytes = 0;
    for (let n = 1, at = 0; at < file.size; n += 1, at += started.partBytes) {
      if (signal?.aborted) throw new UploadCancelled(); // cancelled between parts: send no more
      const blob = file.slice(at, at + started.partBytes);
      for (let attempt = 1; ; attempt += 1) {
        try {
          await commercialApi.uploadPart(started.uploadId, n, blob, (loaded) => onProgress?.((sentBytes + loaded) / file.size), signal);
          break;
        } catch (err) {
          if (err instanceof UploadCancelled || signal?.aborted) throw new UploadCancelled();
          const retryable = !(err instanceof PartError) || err.retryable;
          if (!retryable || attempt >= UPLOAD_PART_RETRIES) throw err;
        }
      }
      sentBytes += blob.size;
      onProgress?.(sentBytes / file.size);
    }
    // Once "Cancel upload" is pressed, "complete" is never sent - not the first time and not on a retry.
    if (signal?.aborted) throw new UploadCancelled();
    // "Complete" is safe to repeat (the server hands back the same file), so it is retried like a part.
    for (let attempt = 1; ; attempt += 1) {
      if (signal?.aborted) throw new UploadCancelled();
      if (attempt === 1) onCompleting?.(); // from here the row is "Finishing…" and can no longer be cancelled
      try {
        return await complete(started.uploadId);
      } catch (err) {
        if (attempt >= UPLOAD_PART_RETRIES || !(err instanceof Error) || /Session expired/.test(err.message)) throw err;
      }
    }
  } catch (err) {
    await abortQuietly();
    throw err;
  }
}

export const commercialApi = {
  projects: (archived: boolean) => request<ComProjectView[]>(`/commercial/projects${archived ? "?archived=1" : ""}`),
  project: (id: string) => request<ComProjectView>(`/commercial/projects/${id}`),
  createProject: (input: ComProjectInput) => request<ComProjectView>("/commercial/projects", { method: "POST", body: JSON.stringify(input) }),
  updateProject: (id: string, input: ComProjectInput) =>
    request<ComProjectView>(`/commercial/projects/${id}`, { method: "PATCH", body: JSON.stringify(input) }),
  archiveProject: (id: string) => request<ComProjectView>(`/commercial/projects/${id}/archive`, { method: "POST" }),
  restoreProject: (id: string) => request<ComProjectView>(`/commercial/projects/${id}/restore`, { method: "POST" }),
  history: (id: string) => request<ComHistoryRow[]>(`/commercial/projects/${id}/history`),
  files: (projectId: string) => request<BidFileView[]>(`/commercial/projects/${projectId}/files`),
  removeFile: (fileId: string) => request<void>(`/commercial/files/${fileId}`, { method: "DELETE" }),

  /** Is the file bucket set up? (GET /commercial/storage-status.) The Files panel greys "Upload files" when it is not. */
  storageStatus: () => request<{ ready: boolean }>("/commercial/storage-status"),

  /** "Change kind" on a file's row. Same kinds and type rules as upload; the server answers 415 with the reason when the file's type does not fit. */
  changeFileKind: (fileId: string, kind: BidFileKind) =>
    request<BidFileView>(`/commercial/files/${fileId}`, { method: "PATCH", body: JSON.stringify({ kind }) }),

  startUpload: (projectId: string, input: { kind: BidFileKind; name: string; type: string; totalBytes: number }) =>
    request<UploadStarted>(`/commercial/projects/${projectId}/uploads`, { method: "POST", body: JSON.stringify(input) }),

  completeUpload: (uploadId: string) => request<BidFileView>(`/commercial/uploads/${uploadId}/complete`, { method: "POST" }),

  /** Cancel: the server aborts the bucket's multipart upload; nothing is stored. */
  abortUpload: (uploadId: string) => request<void>(`/commercial/uploads/${uploadId}`, { method: "DELETE" }),

  /**
   * One part of a file: its bytes are the request body (application/octet-stream), the part number is in the path. XMLHttpRequest rather
   * than fetch so the page can show how far along the part is, and so "Cancel upload" can stop it mid-flight.
   */
  uploadPart: (uploadId: string, partNumber: number, blob: Blob, onProgress?: (loaded: number) => void, signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted) { reject(new UploadCancelled()); return; }
      const xhr = new XMLHttpRequest();
      xhr.open("PUT", `${apiBase()}/commercial/uploads/${uploadId}/parts/${partNumber}`);
      for (const [k, v] of Object.entries(authHeaders())) xhr.setRequestHeader(k, v);
      // Always octet-stream: a part of a JSON file would otherwise be read (and cut off) by the server's JSON parser.
      xhr.setRequestHeader("Content-Type", "application/octet-stream");
      xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(e.loaded); };
      const onAbort = () => xhr.abort();
      signal?.addEventListener("abort", onAbort, { once: true });
      const finish = () => signal?.removeEventListener("abort", onAbort);
      xhr.onabort = () => { finish(); reject(new UploadCancelled()); };
      xhr.onerror = () => { finish(); reject(new PartError("The upload could not be sent. Check the connection and try again.", true)); };
      xhr.onload = () => {
        finish();
        let body: unknown = null;
        try { body = JSON.parse(xhr.responseText); } catch { body = null; }
        if (xhr.status >= 200 && xhr.status < 300) { resolve(); return; }
        if (xhr.status === 401) {
          localStorage.removeItem("rce_token");
          window.location.href = "/login";
          reject(new Error("Session expired"));
          return;
        }
        // A network-ish or server-side refusal (502, 503, 504, 5xx) is worth another try; a 4xx is the server saying no.
        reject(new PartError((body as { error?: string } | null)?.error ?? `The upload failed (${xhr.status}).`, xhr.status >= 500));
      };
      xhr.send(blob);
    }),

  /**
   * The one upload door: start, send each ~16 MB part in order (each part is retried up to 3 times), then complete. No single
   * request lasts long. If the person cancels (`signal`), the parts stop and the server is told to abort - nothing is stored. If the
   * upload fails for good, the server is told to abort too, so a failed upload leaves nothing behind.
   */
  uploadFile: (
    projectId: string,
    kind: BidFileKind,
    file: File,
    options: { onProgress?: (fraction: number) => void; signal?: AbortSignal; onCompleting?: () => void } = {},
  ): Promise<BidFileView> =>
    runUpload(
      file,
      () => commercialApi.startUpload(projectId, { kind, name: file.name, type: file.type || "application/octet-stream", totalBytes: file.size }),
      (uploadId) => commercialApi.completeUpload(uploadId),
      options,
    ),

  /**
   * A NECA edition's source PDF: the same upload loop, started at POST /commercial/neca/uploads (power commercial_neca_import). "Complete"
   * creates the staged edition and queues its import, and hands the edition back.
   */
  uploadNecaEdition: (
    input: { code: string; title: string },
    file: File,
    options: { onProgress?: (fraction: number) => void; signal?: AbortSignal; onCompleting?: () => void } = {},
  ): Promise<NecaEditionView> =>
    runUpload(
      file,
      () =>
        request<UploadStarted>("/commercial/neca/uploads", {
          method: "POST",
          body: JSON.stringify({ code: input.code, title: input.title, name: file.name, type: file.type || "application/pdf", totalBytes: file.size }),
        }),
      (uploadId) => request<NecaEditionView>(`/commercial/uploads/${uploadId}/complete`, { method: "POST" }),
      options,
    ),

  /** Download through the CRM (the session goes in the header, never the URL) and hand the browser a saved file. */
  downloadFile: async (file: Pick<BidFileView, "id" | "originalName">): Promise<void> => {
    const response = await fetch(`${apiBase()}/commercial/files/${file.id}/download`, { headers: authHeaders() });
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { error?: string } | null;
      throw new Error(body?.error ?? `The download failed (${response.status}).`);
    }
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = file.originalName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  },
};
