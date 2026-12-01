import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  FILE_KIND_ACCEPT_TEXT,
  FILE_KIND_LABELS,
  FILE_KINDS,
  fileCheckLabel,
  formatBytes,
  MAX_UPLOAD_BYTES,
  mimeAllowedForKind,
  STORAGE_NOT_CONNECTED_TEXT,
  type BidFileKind,
} from "../../../../shared/commercial/constants";
import { commercialApi, UploadCancelled, type BidFileView } from "./commercialApi";
import { COMMERCIAL_PROJECTS_KEY, filesKey, historyKey, pollIntervalFor, STORAGE_STATUS_KEY } from "./commercialKeys";

const ACCEPT: Record<BidFileKind, string | undefined> = {
  DRAWINGS: ".pdf,application/pdf",
  SPECS: ".pdf,application/pdf",
  ADDENDUM: ".pdf,application/pdf",
  QUOTE: ".pdf,application/pdf,image/*",
  OTHER: undefined,
};

export interface LocalUpload {
  key: string;
  name: string;
  kind: BidFileKind;
  /** What the row says instead of the kind's name (a NECA edition's PDF is not a project file kind). */
  label?: string;
  bytes: number;
  progress: number;
  error: string | null;
  /** The last request ("complete") has gone out: the file is being stored, so the upload can no longer be cancelled. */
  finishing?: boolean;
}

/**
 * The project's files and THE upload control of the commercial module: "Upload files", with a kind picker. Later screens that
 * need a file (an addendum, a supplier quote) open this same control rather than adding their own (build plan rule 9).
 * A file goes up in ~16 MB parts (commercialApi.uploadFile); while it does, its row offers "Cancel upload".
 */
export function FilesPanel({ projectId, archived }: { projectId: string; archived: boolean }) {
  const queryClient = useQueryClient();
  const picker = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<BidFileKind>("DRAWINGS");
  const [uploads, setUploads] = useState<LocalUpload[]>([]);
  const uploadsRef = useRef<LocalUpload[]>([]);
  uploadsRef.current = uploads;
  const controllers = useRef(new Map<string, AbortController>());
  const [removeError, setRemoveError] = useState<string | null>(null);

  const { data: files = [], isLoading, error } = useQuery({
    queryKey: filesKey(projectId),
    queryFn: () => commercialApi.files(projectId),
    // The worker moves a file's check queued -> running -> done: ask every 2 seconds while one is moving, every 30 seconds when
    // one has waited over a minute to start (the checker is not running), and not at all once every check is done or failed.
    refetchInterval: (q) => pollIntervalFor(q.state.data),
  });

  // Whether the bucket is set up. Unknown (still asking, or the question failed) leaves the control enabled: the server decides.
  const { data: storageStatus } = useQuery({
    queryKey: STORAGE_STATUS_KEY,
    queryFn: commercialApi.storageStatus,
    staleTime: 30_000,
    retry: false,
  });
  const storageReady = storageStatus?.ready !== false;

  // A clock for the "checker is not running" wording: it only ticks while some check is still waiting to start.
  const [now, setNow] = useState(() => Date.now());
  const anyQueued = files.some((f) => f.job?.state === "queued");
  useEffect(() => {
    if (!anyQueued) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, [anyQueued]);

  // Leaving the page cancels what is still going up, so nothing keeps sending (and nothing half-stored is left to the sweep).
  useEffect(() => {
    const live = controllers.current;
    return () => { for (const c of live.values()) c.abort(); };
  }, []);

  const refreshAll = () => {
    void queryClient.invalidateQueries({ queryKey: filesKey(projectId) });
    void queryClient.invalidateQueries({ queryKey: historyKey(projectId) });
    void queryClient.invalidateQueries({ queryKey: COMMERCIAL_PROJECTS_KEY });
  };

  const remove = useMutation({
    mutationFn: (fileId: string) => commercialApi.removeFile(fileId),
    onSuccess: () => { setRemoveError(null); refreshAll(); },
    onError: (err) => setRemoveError((err as Error).message),
  });

  const patchUpload = (key: string, patch: Partial<LocalUpload>) =>
    setUploads((list) => list.map((u) => (u.key === key ? { ...u, ...patch } : u)));

  /** One file at a time, so the bandwidth goes to one and a failure names the file it belongs to. */
  const uploadAll = async (picked: File[], chosenKind: BidFileKind) => {
    for (const file of picked) {
      const key = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const refusal = refusalFor(file, chosenKind);
      const controller = new AbortController();
      controllers.current.set(key, controller);
      setUploads((list) => [...list, { key, name: file.name, kind: chosenKind, bytes: file.size, progress: 0, error: refusal }]);
      if (refusal) { controllers.current.delete(key); continue; }
      try {
        if (controller.signal.aborted) continue; // cancelled while it was still waiting its turn
        await commercialApi.uploadFile(projectId, chosenKind, file, {
          onProgress: (fraction) => patchUpload(key, { progress: fraction }),
          onCompleting: () => patchUpload(key, { finishing: true }),
          signal: controller.signal,
        });
        // The stored file is on the list before the "uploading" row goes, so the file never disappears and reappears.
        void queryClient.invalidateQueries({ queryKey: historyKey(projectId) });
        void queryClient.invalidateQueries({ queryKey: COMMERCIAL_PROJECTS_KEY });
        await queryClient.invalidateQueries({ queryKey: filesKey(projectId) });
        setUploads((list) => list.filter((u) => u.key !== key));
      } catch (err) {
        if (err instanceof UploadCancelled || controller.signal.aborted) continue; // the row is already gone; nothing was stored
        patchUpload(key, { error: (err as Error).message });
      } finally {
        controllers.current.delete(key);
      }
    }
  };

  /** "Cancel upload": stop sending parts, tell the server to abort, drop the row. Nothing is stored. */
  const cancelUpload = (key: string) => {
    if (uploadsRef.current.find((u) => u.key === key)?.finishing) return; // already being stored: Remove file is its way out
    controllers.current.get(key)?.abort();
    setUploads((list) => list.filter((u) => u.key !== key));
  };

  const onPicked = (list: FileList | null) => {
    const picked = list ? Array.from(list) : [];
    if (picker.current) picker.current.value = ""; // so choosing the same file again still fires
    if (picked.length > 0) void uploadAll(picked, kind);
  };

  const confirmRemove = (file: BidFileView) => {
    if (window.confirm(`Remove "${file.originalName}"? It is deleted from storage and cannot be undone.`)) remove.mutate(file.id);
  };

  const [downloadError, setDownloadError] = useState<string | null>(null);
  const download = (file: BidFileView) => {
    setDownloadError(null);
    commercialApi.downloadFile(file).catch((err: Error) => setDownloadError(err.message));
  };

  const changeKind = async (file: BidFileView, next: BidFileKind) => {
    await commercialApi.changeFileKind(file.id, next);
    refreshAll();
  };

  const uploadDisabled = archived || !storageReady;
  return (
    <section className="card p-4" aria-label="Files">
      <h2 className="text-lg font-semibold">Files</h2>

      <div className="mt-3 flex flex-wrap items-end gap-3">
        <label className="text-sm font-medium">
          Kind
          <select className="field mt-1 w-48" value={kind} onChange={(e) => setKind(e.target.value as BidFileKind)} disabled={uploadDisabled}>
            {FILE_KINDS.map((k) => <option key={k} value={k}>{FILE_KIND_LABELS[k]}</option>)}
          </select>
        </label>
        <button className="btn btn-primary" type="button" onClick={() => picker.current?.click()} disabled={uploadDisabled}>
          Upload files
        </button>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          accept={ACCEPT[kind]}
          data-testid="upload-input"
          onChange={(e) => onPicked(e.target.files)}
        />
      </div>
      <p className="mt-2 text-xs text-rce-muted" data-testid="upload-help">
        {archived
          ? "This project is archived. Restore it to add files."
          : !storageReady
            ? STORAGE_NOT_CONNECTED_TEXT
            : `${FILE_KIND_LABELS[kind]} must be ${FILE_KIND_ACCEPT_TEXT[kind]}. Up to 500 MB each.`}
      </p>

      {downloadError && <p className="mt-2 text-sm text-red-600" role="alert">{downloadError}</p>}
      {removeError && <p className="mt-2 text-sm text-red-600" role="alert">{removeError}</p>}
      {isLoading && <p className="mt-3 text-sm text-rce-muted">Loading…</p>}
      {error ? <p className="mt-3 text-sm text-red-600" role="alert">{(error as Error).message}</p> : null}

      <ul className="mt-3 divide-y divide-rce-border">
        {uploads.map((u) => (
          <UploadingRow
            key={u.key}
            upload={u}
            onDismiss={() => setUploads((list) => list.filter((x) => x.key !== u.key))}
            onCancel={() => cancelUpload(u.key)}
          />
        ))}
        {files.map((f) => (
          <FileRow
            key={f.id}
            file={f}
            now={now}
            removing={remove.isPending && remove.variables === f.id}
            onDownload={() => download(f)}
            onRemove={() => confirmRemove(f)}
            onChangeKind={(next) => changeKind(f, next)}
          />
        ))}
      </ul>
      {!isLoading && files.length === 0 && uploads.length === 0 && (
        <p className="mt-3 text-sm text-rce-muted">No files yet. Pick a kind and click "Upload files".</p>
      )}
    </section>
  );
}

function refusalFor(file: File, kind: BidFileKind): string | null {
  if (file.size === 0) return "That file is empty.";
  if (file.size > MAX_UPLOAD_BYTES) return "That file is over the 500 MB limit.";
  if (file.type && !mimeAllowedForKind(kind, file.type)) return `${FILE_KIND_LABELS[kind]} must be ${FILE_KIND_ACCEPT_TEXT[kind]}. This file is ${file.type}.`;
  return null;
}

/**
 * A file on its way up, or one that could not be sent. It has no row on the server yet. While it is going up the row offers
 * "Cancel upload" (stops the parts, aborts on the server, the row disappears); once it failed, its only exit is "Dismiss".
 */
export function UploadingRow({ upload, onDismiss, onCancel }: { upload: LocalUpload; onDismiss: () => void; onCancel: () => void }) {
  const percent = Math.round(upload.progress * 100);
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-3" data-testid="upload-row">
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{upload.name}</p>
        <p className="text-xs text-rce-muted">{upload.label ?? FILE_KIND_LABELS[upload.kind]} · {formatBytes(upload.bytes)}</p>
        {upload.error ? (
          <p className="text-sm text-red-700" role="alert">Not uploaded — {upload.error}</p>
        ) : upload.finishing ? (
          <p className="text-sm text-rce-muted" data-testid="upload-status">Finishing… storing the file</p>
        ) : (
          <p className="text-sm text-rce-muted" data-testid="upload-status">Uploading… {percent}%</p>
        )}
      </div>
      {upload.error
        ? <button className="btn btn-secondary" type="button" onClick={onDismiss}>Dismiss</button>
        : upload.finishing ? null : <button className="btn btn-secondary" type="button" onClick={onCancel} aria-label={`Cancel upload of ${upload.name}`}>Cancel upload</button>}
    </li>
  );
}

/**
 * One stored file: its name, kind, size, the check's status, and its three controls - "Download", "Change kind" and "Remove file".
 * "Change kind" opens a small picker with the same kinds as upload; a kind the file's type cannot be is greyed with the reason.
 */
export function FileRow({ file, removing, onDownload, onRemove, onChangeKind, now }: {
  file: BidFileView;
  removing: boolean;
  onDownload: () => void;
  onRemove: () => void;
  onChangeKind?: (kind: BidFileKind) => Promise<void>;
  /** The current time, so "the checker is not running" shows once a check has waited over a minute. */
  now?: number;
}) {
  const failed = file.job?.state === "failed";
  const checking = !file.job || file.job.state === "queued" || file.job.state === "running";
  const [picking, setPicking] = useState(false);
  const [nextKind, setNextKind] = useState<BidFileKind>(file.category);
  const [saving, setSaving] = useState(false);
  const [kindError, setKindError] = useState<string | null>(null);

  const openPicker = () => { setNextKind(file.category); setKindError(null); setPicking(true); };
  const saveKind = async () => {
    if (!onChangeKind) return;
    setSaving(true);
    setKindError(null);
    try {
      await onChangeKind(nextKind);
      setPicking(false);
    } catch (err) {
      setKindError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-3" data-testid="file-row">
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{file.originalName}</p>
        <p className="text-xs text-rce-muted">
          {FILE_KIND_LABELS[file.category]} · {formatBytes(file.bytes)} · added by {file.uploadedBy}
        </p>
        <p className={`text-sm ${failed ? "text-red-700" : checking ? "text-rce-muted" : "text-green-800"}`} data-testid="file-status">
          {fileCheckLabel(file.job, now ?? Date.now())}
        </p>
        {picking && (
          <div className="mt-2 flex flex-wrap items-end gap-2" role="group" aria-label={`Change kind of ${file.originalName}`}>
            <label className="text-sm font-medium">
              New kind
              <select className="field mt-1 w-56" value={nextKind} onChange={(e) => setNextKind(e.target.value as BidFileKind)} aria-label={`New kind for ${file.originalName}`}>
                {FILE_KINDS.map((k) => {
                  const fits = mimeAllowedForKind(k, file.mime);
                  return <option key={k} value={k} disabled={!fits}>{FILE_KIND_LABELS[k]}{fits ? "" : ` — must be ${FILE_KIND_ACCEPT_TEXT[k]}`}</option>;
                })}
              </select>
            </label>
            <button className="btn btn-primary" type="button" onClick={() => void saveKind()} disabled={saving || nextKind === file.category}>
              {saving ? "Saving…" : "Save kind"}
            </button>
            <button className="btn btn-secondary" type="button" onClick={() => setPicking(false)} disabled={saving}>Cancel</button>
          </div>
        )}
        {kindError && <p className="mt-1 text-sm text-red-700" role="alert">{kindError}</p>}
      </div>
      <div className="flex gap-2">
        <button className="btn btn-secondary" type="button" onClick={onDownload} aria-label={`Download ${file.originalName}`}>Download</button>
        {onChangeKind && (
          <button className="btn btn-secondary" type="button" onClick={openPicker} disabled={picking} aria-label={`Change kind of ${file.originalName}`}>Change kind</button>
        )}
        <button className="btn btn-danger" type="button" onClick={onRemove} disabled={removing} aria-label={`Remove file ${file.originalName}`}>
          {removing ? "Removing…" : "Remove file"}
        </button>
      </div>
    </li>
  );
}
