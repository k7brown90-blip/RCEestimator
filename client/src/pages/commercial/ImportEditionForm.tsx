import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MAX_UPLOAD_BYTES, STORAGE_NOT_CONNECTED_TEXT } from "../../../../shared/commercial/constants";
import { NECA_EDITION_CODE_PATTERN, NECA_EDITION_CODE_TEXT } from "../../../../shared/commercial/neca";
import { useCan } from "../../lib/session";
import { ActionButton } from "./ActionButton";
import { commercialApi, UploadCancelled } from "./commercialApi";
import { UploadingRow, type LocalUpload } from "./FilesPanel";
import { NECA_KEY } from "./necaKeys";
import { STORAGE_STATUS_KEY } from "./commercialKeys";

const ROW_BASE = { key: "neca", kind: "OTHER", label: "NECA manual" } as const;

/**
 * "Import edition": the edition's code and title, then "Choose the PDF and upload". The PDF goes up through the SAME multipart upload the
 * project files use (commercialApi.uploadNecaEdition -> the one upload loop), and its row is the same UploadingRow with "Cancel upload".
 * When the last part is stored the staged edition appears in the list and the import runs in the background, its progress shown there.
 */
export function ImportEditionForm({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const power = useCan("commercial_neca_import");
  const picker = useRef<HTMLInputElement>(null);
  const controller = useRef<AbortController | null>(null);
  const [code, setCode] = useState("");
  const [title, setTitle] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [upload, setUpload] = useState<LocalUpload | null>(null);

  const { data: storageStatus } = useQuery({ queryKey: STORAGE_STATUS_KEY, queryFn: commercialApi.storageStatus, staleTime: 30_000, retry: false });
  const storageReady = storageStatus?.ready !== false;

  useEffect(() => () => controller.current?.abort(), []);

  const uploading = upload !== null && !upload.error;
  const missing = !NECA_EDITION_CODE_PATTERN.test(code.trim()) ? NECA_EDITION_CODE_TEXT : !title.trim() ? "Give the edition a title." : null;
  const blocked = !power.allowed ? power.reason : !storageReady ? STORAGE_NOT_CONNECTED_TEXT : null;

  const refuse = (file: File, error: string) => setUpload({ ...ROW_BASE, name: file.name, bytes: file.size, progress: 0, error });

  const begin = async (file: File) => {
    if (file.size === 0) { refuse(file, "That file is empty."); return; }
    if (file.size > MAX_UPLOAD_BYTES) { refuse(file, "That file is over the 500 MB limit."); return; }
    if (file.type && file.type !== "application/pdf") { refuse(file, `The NECA manual must be a PDF. This file is ${file.type}.`); return; }
    const abort = new AbortController();
    controller.current = abort;
    setUpload({ ...ROW_BASE, name: file.name, bytes: file.size, progress: 0, error: null });
    try {
      await commercialApi.uploadNecaEdition({ code: code.trim(), title: title.trim() }, file, {
        onProgress: (fraction) => setUpload((u) => (u ? { ...u, progress: fraction } : u)),
        onCompleting: () => setUpload((u) => (u ? { ...u, finishing: true } : u)),
        signal: abort.signal,
      });
      await queryClient.invalidateQueries({ queryKey: NECA_KEY });
      setUpload(null);
      onClose();
    } catch (err) {
      if (err instanceof UploadCancelled || abort.signal.aborted) { setUpload(null); return; }
      setUpload((u) => (u ? { ...u, error: (err as Error).message } : u));
    } finally {
      controller.current = null;
    }
  };

  const choose = () => {
    if (missing) { setProblem(missing); return; }
    setProblem(null);
    picker.current?.click();
  };

  return (
    <section className="card space-y-3 p-4" aria-label="Import edition">
      <h2 className="text-lg font-semibold">Import edition</h2>
      <p className="text-sm text-rce-muted">
        Upload the NECA Manual of Labor Units PDF. It is read in the background into a staged edition you review and approve; nothing is used by a bid until you approve it.
      </p>
      <div className="grid gap-3 md:grid-cols-2">
        <label className="text-sm font-medium">
          Edition code
          <input className="field mt-1" value={code} onChange={(e) => setCode(e.target.value)} maxLength={40} placeholder="NECA_2019_2020" disabled={uploading} />
        </label>
        <label className="text-sm font-medium">
          Title
          <input className="field mt-1" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="Manual of Labor Units, 2019-2020 edition" disabled={uploading} />
        </label>
      </div>
      {problem && <p className="text-sm text-red-700" role="alert">{problem}</p>}
      <div className="flex flex-wrap items-start gap-2">
        <ActionButton variant="primary" reason={blocked} onClick={choose} busy={uploading}>Choose the PDF and upload</ActionButton>
        <button className="btn btn-secondary" type="button" onClick={onClose} disabled={uploading}>Close</button>
        <input
          ref={picker}
          type="file"
          accept=".pdf,application/pdf"
          hidden
          data-testid="neca-upload-input"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (picker.current) picker.current.value = "";
            if (file) void begin(file);
          }}
        />
      </div>
      {upload && (
        <ul>
          <UploadingRow upload={upload} onDismiss={() => setUpload(null)} onCancel={() => controller.current?.abort()} />
        </ul>
      )}
    </section>
  );
}
