/**
 * Commercial estimating module, M1 - the words and limits the server and the CRM share (blueprint engineering rule 1:
 * shared types live here so both sides update together). Nothing here computes money; the decimal helper arrives with
 * the first money column (M2).
 */

/** Who opens the module (build plan ruling G3): the owner PIN, and a CRM login whose role is owner, admin or office. */
export const COMMERCIAL_ROLES = ["owner", "admin", "office"] as const;

export const COMMERCIAL_ACCESS_DENIED_AI =
  "Commercial estimating is for the owner, admin and office logins. The AI admin sign-in cannot open it.";
export const COMMERCIAL_ACCESS_DENIED_ROLE =
  "Commercial estimating is for the owner, admin and office logins. Kyle can change your login's role under Team → CRM login.";

/**
 * Does the menu show the Commercial entry? While the session is loading or could not be read (null) it shows: the server's
 * guard is the authority and a hiccup reading the session must not hide the module. Only a KNOWN session that may not open
 * it (a tech login, the AI admin) hides it.
 */
export function commercialEntryVisible(session: { kind: string; role: string } | null | undefined): boolean {
  return !session || canOpenCommercial(session);
}

/** The session fields the CRM already holds (client/src/lib/types.ts SessionView) - enough to decide, no server call. */
export function canOpenCommercial(session: { kind: string; role: string } | null | undefined): boolean {
  if (!session) return false;
  if (session.kind === "kyle-pin") return true;
  if (session.kind === "user") return (COMMERCIAL_ROLES as readonly string[]).includes(session.role);
  return false;
}

export const WORK_TYPES = ["NEW_CONSTRUCTION", "REMODEL", "MIXED"] as const;
export type ComWorkType = (typeof WORK_TYPES)[number];
export const WORK_TYPE_LABELS: Record<ComWorkType, string> = {
  NEW_CONSTRUCTION: "New construction",
  REMODEL: "Remodel",
  MIXED: "New construction and remodel",
};

export const PROJECT_STATUSES = ["ACTIVE", "ARCHIVED"] as const;
export type ComProjectStatus = (typeof PROJECT_STATUSES)[number];

export const FILE_KINDS = ["DRAWINGS", "SPECS", "ADDENDUM", "QUOTE", "OTHER"] as const;
export type BidFileKind = (typeof FILE_KINDS)[number];
export const FILE_KIND_LABELS: Record<BidFileKind, string> = {
  DRAWINGS: "Drawings",
  SPECS: "Specs",
  ADDENDUM: "Addendum",
  QUOTE: "Quote",
  OTHER: "Other",
};

/** Largest single upload (build plan M1: 500 MB). */
export const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;

/**
 * A file goes up in parts of this size (the last one is whatever is left), each part its own request, so no one request has to
 * last long (Node's 300 s request limit, Railway's proxy). The server tells the page the size it expects when the upload starts.
 */
export const UPLOAD_PART_BYTES = 16 * 1024 * 1024;

/** A part that fails is sent again up to this many times before the upload is given up. */
export const UPLOAD_PART_RETRIES = 3;

/** What the page says when the bucket's five settings are not all in place. */
export const STORAGE_NOT_CONNECTED_TEXT = "File storage is not connected yet.";

/** What a file's check says when the stored file could not be read back (the bucket failed, not the PDF). */
export const STORAGE_READ_BACK_TEXT = "The file could not be read back from storage.";

/** An upload whose "complete" claimed it and then never finished (the program died) is cleaned up by the sweep after this long. */
export const UPLOAD_COMPLETING_STALE_MS = 60 * 60_000;

/** The plain sentence for any refusal from the bucket. The details go to the system log, never to the screen. */
export const STORAGE_REFUSED_TEXT = "File storage refused the file. Try again, or tell the office if it keeps happening.";

/** What each kind accepts: Drawings, Specs and Addendum are PDFs; a Quote is a PDF or a picture; Other is anything. */
export function mimeAllowedForKind(kind: BidFileKind, mime: string): boolean {
  const m = mime.toLowerCase().split(";")[0].trim();
  if (kind === "OTHER") return true;
  if (kind === "QUOTE") return m === "application/pdf" || m.startsWith("image/");
  return m === "application/pdf";
}

export const FILE_KIND_ACCEPT_TEXT: Record<BidFileKind, string> = {
  DRAWINGS: "a PDF",
  SPECS: "a PDF",
  ADDENDUM: "a PDF",
  QUOTE: "a PDF or a picture",
  OTHER: "any file",
};

export const JOB_STATES = ["queued", "running", "done", "failed"] as const;
export type ComJobStateName = (typeof JOB_STATES)[number];
export const FILE_CHECK_JOB = "file.check";

/** How often the page asks for a running job's progress (build plan ruling G2). */
export const JOB_POLL_MS = 2000;

/** A check still waiting this long means the worker is not picking jobs up: the row says so and the page asks far less often. */
export const CHECKER_SILENT_AFTER_MS = 60_000;
export const JOB_SLOW_POLL_MS = 30_000;
export const CHECKER_NOT_RUNNING_TEXT = "Stored — the file checker is not running right now; it will be checked when it is back.";

/** How long the worker lets a check run, and how long it lets one wait, before it fails the job on screen. */
export const FILE_CHECK_EXPIRE_SECONDS = 180;
export const QUEUED_JOB_FAIL_AFTER_MS = 10 * 60_000;
/** An upload nobody has touched this long is aborted by the worker's sweep. */
export const UPLOAD_ABANDON_AFTER_MS = 24 * 60 * 60_000;

/** True when a check has been waiting to start for longer than CHECKER_SILENT_AFTER_MS. */
export function checkerSilent(job: { state: string; createdAt: string } | null | undefined, nowMs: number = Date.now()): boolean {
  if (!job || job.state !== "queued") return false;
  const created = Date.parse(job.createdAt);
  return Number.isFinite(created) && nowMs - created > CHECKER_SILENT_AFTER_MS;
}

/** The words on a file's row for its check job. Same text on the server's message and the CRM's fallback. */
export function fileCheckLabel(job: { state: string; message: string | null; createdAt?: string } | null | undefined, nowMs: number = Date.now()): string {
  if (!job) return "Checking…";
  if (job.state === "queued" && job.createdAt && checkerSilent({ state: job.state, createdAt: job.createdAt }, nowMs)) return CHECKER_NOT_RUNNING_TEXT;
  if (job.state === "queued" || job.state === "running") return "Checking…";
  if (job.state === "failed") return job.message ? `Check failed — ${job.message}` : "Check failed";
  return job.message ?? "Received";
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** The project fields an edit may change (the same list the History panel names). */
export const PROJECT_FIELD_LABELS: Record<string, string> = {
  name: "Name",
  addressLine1: "Street address",
  city: "City",
  state: "State",
  postalCode: "ZIP code",
  workType: "Work type",
  ownerName: "Owner",
  architectName: "Architect",
  occupancyNote: "Occupancy note",
  notes: "Notes",
  status: "Status",
  files: "Files",
  fileKind: "File kind",
  project: "Project",
};
