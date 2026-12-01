/**
 * Commercial estimating, M1 review fix 1 - uploads in parts. A file never depends on ONE long request (Node's request limit is
 * 300 s and Railway's proxy has its own): the CRM sends it as ~16 MB parts, each its own short request, and this module keeps
 * an S3 multipart upload (and a ComUpload row) alive between them.
 *
 *   POST   /projects/:projectId/uploads          start: project, kind, name, type, totalBytes -> { uploadId, partBytes, totalParts }
 *   POST   /neca/uploads                         start, for a NECA edition's source PDF (M2; power commercial_neca_import): code, title,
 *                                                name, type, totalBytes. The same parts / complete / cancel routes below carry it - there
 *                                                is ONE uploader. Stored under neca/; complete creates the staged NecaEdition + history +
 *                                                an import ComJob in one transaction instead of a BidFile.
 *   PUT    /uploads/:uploadId/parts/:partNumber  one part, application/octet-stream, streamed to the bucket (never held whole)
 *   POST   /uploads/:uploadId/complete           join the parts, then BidFile + history + ComJob in ONE transaction, then queue the check
 *   DELETE /uploads/:uploadId                    cancel: abort the bucket's multipart upload; nothing is stored
 *
 * Mounted by routes.ts, so it sits behind the same router-level requireCommercialAccess; there is no public route here.
 * The browser never talks to the bucket (C0 ruling 1d): every byte of every part passes through the CRM's login check.
 *
 * Every path that WRITES what an upload protects, and its guard:
 *   ComUpload create   start      - project active, kind/type rules, total 1..500 MB
 *   ComUpload progress part       - part number must equal nextPartNumber (in order), size must be exactly what the upload expects,
 *                                   received + part <= total and <= the 500 MB cap; recorded only if nextPartNumber is unchanged
 *   ComUpload completing complete - claims `open -> completing` with a conditional update BEFORE touching storage; cancel claims
 *                                   `open -> aborted` the same way, so exactly one of them wins and only the winner touches storage
 *   ComUpload completed complete  - `completing -> completed` inside the same transaction that creates the BidFile
 *   ComUpload aborted  cancel / a failed complete that still owns the row / the worker's sweep (sweep.ts)
 *   BidFile create     complete   - the only place a BidFile is created (target PROJECT)
 *   NecaEdition create complete   - the only place an edition is created (target NECA); refused, with the reason, when the PDF's sha256
 *                                   matches a staged or active edition or the code is taken - and then the stored object is removed
 *
 * sha256: Node's hash cannot be saved between requests, so the running hash lives in this program's memory (committed per part,
 * only after the part succeeded). If the program restarted mid-upload the hash is lost and BidFile.sha256 stays null; the
 * worker's file.check then computes it from storage (jobs.ts).
 */
import { createHash, randomUUID, type Hash } from "node:crypto";
import { Transform } from "node:stream";
import express from "express";
import { Prisma, type ComUpload } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { actorNameOf } from "../lib/actorName";
import { asyncHandler, readParam } from "../lib/routeHelpers";
import {
  FILE_KIND_ACCEPT_TEXT,
  FILE_KIND_LABELS,
  FILE_KINDS,
  MAX_UPLOAD_BYTES,
  mimeAllowedForKind,
  STORAGE_REFUSED_TEXT,
  UPLOAD_PART_BYTES,
} from "../../shared/commercial/constants";
import { NECA_EDITION_CODE_PATTERN, NECA_EDITION_CODE_TEXT, NECA_IMPORT_JOB, NECA_MAX_UPLOAD_BYTES, NECA_OVER_LIMIT_TEXT } from "../../shared/commercial/neca";
import { CRM_POWERS } from "../../shared/crmPowers";
import { hasKylePower, requireKylePower } from "../middleware/kylePowers";
import { writeHistory } from "./history";
import { createJob, hashStored, queueFileCheck, queueNecaImport } from "./jobs";
import { fileViewFor } from "./fileView";
import { necaEditionView } from "./necaViews";
import { getStorage, STORAGE_NOT_SET_UP_MESSAGE } from "./storage";
import { guardStorage } from "./storageGuard";
import { cleanupQuietly, logStorageError } from "./storageLog";

export const uploadRouter = express.Router();

let maxUploadBytes = MAX_UPLOAD_BYTES;
/** Tests lower the cap so the "over the limit" paths do not need a 500 MB upload. `undefined` restores the real cap. */
export function setMaxUploadBytesForTests(bytes: number | undefined): void {
  maxUploadBytes = bytes ?? MAX_UPLOAD_BYTES;
}

let partBytes = UPLOAD_PART_BYTES;
/** Tests use tiny parts. `undefined` restores 16 MB. */
export function setPartBytesForTests(bytes: number | undefined): void {
  partBytes = bytes ?? UPLOAD_PART_BYTES;
}

const OVER_LIMIT_TEXT = "That file is over the 500 MB limit.";

class TooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TooLargeError";
  }
}

interface StoredPart {
  n: number;
  etag: string;
  bytes: number;
}

function partsOf(upload: ComUpload): StoredPart[] {
  try {
    const parsed: unknown = JSON.parse(upload.partsJson);
    return Array.isArray(parsed) ? (parsed as StoredPart[]) : [];
  } catch {
    return [];
  }
}

/** The file's name as the person's computer gave it, without folders or control characters. */
export function cleanFileName(raw: string): string {
  const base = raw.replace(/[\\/]+/g, "/").split("/").pop() ?? "";
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 255);
  return cleaned || "file";
}

// ─── The running sha256, in this program's memory ──────────────────────────────────────────────────

interface HeldHash {
  hash: Hash;
  /** How many bytes the hash has seen; it is only trusted when this equals the upload's receivedBytes. */
  bytes: number;
  touchedAt: number;
}
const heldHashes = new Map<string, HeldHash>();
const HELD_HASH_TTL_MS = 25 * 60 * 60_000;

function forgetStaleHashes(): void {
  const cutoff = Date.now() - HELD_HASH_TTL_MS;
  for (const [id, held] of heldHashes) if (held.touchedAt < cutoff) heldHashes.delete(id);
}

/** Tests call this to act out "the web program restarted mid-upload": every running hash is lost. */
export function forgetHeldHashesForTests(): void {
  heldHashes.clear();
}

/**
 * Parts being received right now, so two requests cannot feed the same upload at once. `settled` resolves once the part is
 * RECORDED (or failed), so a resend of the same part that arrives meanwhile can wait and then be answered from the row.
 */
const partsInFlight = new Map<string, { n: number; settled: Promise<void> }>();

// ─── Start ─────────────────────────────────────────────────────────────────────────────────────────

const startSchema = z.object({
  kind: z.enum(FILE_KINDS, "Pick a kind: Drawings, Specs, Addendum, Quote or Other."),
  name: z.string().min(1, "The file has no name.").max(1000),
  type: z.string().max(200).optional(),
  totalBytes: z.number("The file's size is missing.").int("The file's size must be a whole number of bytes.").min(0),
});

uploadRouter.post("/projects/:projectId/uploads", asyncHandler(async (req, res) => {
  const storage = getStorage();
  if (!storage) {
    res.status(503).json({ error: STORAGE_NOT_SET_UP_MESSAGE });
    return;
  }
  const project = await prisma.comProject.findUnique({ where: { id: readParam(req, "projectId") } });
  if (!project) { res.status(404).json({ error: "That project was not found." }); return; }
  if (project.status !== "ACTIVE") {
    res.status(409).json({ error: "This project is archived. Restore it before adding files." });
    return;
  }
  const body = startSchema.parse(req.body);
  const originalName = cleanFileName(body.name);
  const claimed = (body.type ?? "").split(";")[0].trim().toLowerCase();
  const mime = /^[a-z0-9][\w.+-]*\/[\w.+-]+$/.test(claimed) ? claimed : "application/octet-stream";
  if (!mimeAllowedForKind(body.kind, mime)) {
    res.status(415).json({ error: `${FILE_KIND_LABELS[body.kind]} must be ${FILE_KIND_ACCEPT_TEXT[body.kind]}. This file is ${mime}.` });
    return;
  }
  if (body.totalBytes === 0) { res.status(400).json({ error: "That file is empty." }); return; }
  if (body.totalBytes > maxUploadBytes) { res.status(413).json({ error: OVER_LIMIT_TEXT }); return; }

  const storageKey = `projects/${project.id}/${randomUUID()}`;
  const by = await actorNameOf(req);
  await beginUpload(res, storage, storageKey, mime, { projectId: project.id, target: "PROJECT", category: body.kind, originalName, mime, totalBytes: body.totalBytes, createdBy: by });
}));

/** The shared tail of both starts: open the bucket's multipart upload, record the ComUpload row (or give the bucket's upload back), answer. */
async function beginUpload(
  res: express.Response,
  storage: NonNullable<ReturnType<typeof getStorage>>,
  storageKey: string,
  mime: string,
  data: Omit<Parameters<typeof prisma.comUpload.create>[0]["data"], "storageKey" | "s3UploadId">,
): Promise<void> {
  const s3UploadId = await guardStorage("starting an upload", () => storage.createMultipartUpload(storageKey, { contentType: mime }), { storageKey });
  let upload: ComUpload;
  try {
    upload = await prisma.comUpload.create({ data: { ...data, storageKey, s3UploadId } as Prisma.ComUploadUncheckedCreateInput });
  } catch (err) {
    await cleanupQuietly("abandoning an upload that could not be recorded", () => storage.abortMultipartUpload(storageKey, s3UploadId), { storageKey });
    throw err;
  }
  forgetStaleHashes();
  res.status(201).json({ uploadId: upload.id, partBytes, totalParts: Math.ceil(upload.totalBytes / partBytes) });
}

const necaStartSchema = z.object({
  code: z.string().trim().regex(NECA_EDITION_CODE_PATTERN, NECA_EDITION_CODE_TEXT),
  title: z.string().trim().min(1, "Give the edition a title.").max(200, "Keep the title under 200 characters."),
  name: z.string().min(1, "The file has no name.").max(1000),
  type: z.string().max(200).optional(),
  totalBytes: z.number("The file's size is missing.").int("The file's size must be a whole number of bytes.").min(0),
});

/** Start the upload of a NECA edition's source PDF. Needs the commercial_neca_import power; the route is mounted behind requireCommercialAccess like every other. */
uploadRouter.post("/neca/uploads", requireKylePower("commercial_neca_import"), asyncHandler(async (req, res) => {
  const storage = getStorage();
  if (!storage) {
    res.status(503).json({ error: STORAGE_NOT_SET_UP_MESSAGE });
    return;
  }
  const parsed = necaStartSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Check the edition code, title and file." }); return; }
  const body = parsed.data;
  const claimed = (body.type ?? "").split(";")[0].trim().toLowerCase();
  const originalName = cleanFileName(body.name);
  if (claimed !== "application/pdf") {
    res.status(415).json({ error: `The NECA manual must be a PDF. This file is ${claimed || "of an unknown type"}.` });
    return;
  }
  if (body.totalBytes === 0) { res.status(400).json({ error: "That file is empty." }); return; }
  // The manual is about 25 MB: the NECA upload has its own, smaller cap (the 500 MB limit is for drawings).
  if (body.totalBytes > Math.min(maxUploadBytes, NECA_MAX_UPLOAD_BYTES)) { res.status(413).json({ error: body.totalBytes > maxUploadBytes ? OVER_LIMIT_TEXT : NECA_OVER_LIMIT_TEXT }); return; }
  // The code is checked again when the upload completes (the database's unique index is the real guard); this is the early answer.
  if (await prisma.necaEdition.findUnique({ where: { code: body.code }, select: { id: true } })) {
    res.status(409).json({ error: `An edition with the code ${body.code} already exists. Use a different code, or discard that edition first.` });
    return;
  }
  const by = await actorNameOf(req);
  await beginUpload(res, storage, `neca/${randomUUID()}`, "application/pdf", {
    projectId: null,
    target: "NECA",
    necaCode: body.code,
    necaTitle: body.title,
    category: "OTHER",
    originalName,
    mime: "application/pdf",
    totalBytes: body.totalBytes,
    createdBy: by,
  });
}));

// ─── One part ──────────────────────────────────────────────────────────────────────────────────────

/** `n` is the part being sent. null when the request is not a usable part number. */
function partNumberOf(req: express.Request): number | null {
  const n = Number(readParam(req, "partNumber"));
  return Number.isInteger(n) && n >= 1 && n <= 10_000 ? n : null;
}

uploadRouter.put("/uploads/:uploadId/parts/:partNumber", asyncHandler(async (req, res) => {
  const storage = getStorage();
  if (!storage) {
    res.status(503).json({ error: STORAGE_NOT_SET_UP_MESSAGE });
    return;
  }
  let upload = await prisma.comUpload.findUnique({ where: { id: readParam(req, "uploadId") } });
  if (!upload) { res.status(404).json({ error: "That upload was not found." }); return; }
  if (refuseWithoutNecaPower(req, res, upload)) return;
  if (upload.state !== "open") { res.status(409).json({ error: "This upload is no longer open. Start the upload again." }); return; }
  const n = partNumberOf(req);
  if (n === null) { res.status(400).json({ error: "That is not a part number." }); return; }
  if (req.readableEnded || req.body !== undefined) {
    // A body parser already read this request, so the part is gone. The CRM never sends a part that way.
    res.status(415).json({ error: "Send the part as application/octet-stream." });
    return;
  }
  const flying = partsInFlight.get(upload.id);
  if (flying) {
    if (flying.n !== n) { res.status(409).json({ error: "Another part of this upload is still being sent." }); return; }
    // The same part is still being received or recorded (the page sent it again): wait for it, then judge by the row.
    await flying.settled;
    upload = await prisma.comUpload.findUnique({ where: { id: upload.id } });
    if (!upload) { res.status(404).json({ error: "That upload was not found." }); return; }
    if (upload.state !== "open") { res.status(409).json({ error: "This upload is no longer open. Start the upload again." }); return; }
  }
  const declared = Number(req.headers["content-length"]);
  const hasDeclared = req.headers["content-length"] !== undefined && Number.isFinite(declared);

  // A part that was already received (the answer was lost and the page sent it again): say so, take no bytes.
  const parts = partsOf(upload);
  const already = parts.find((p) => p.n === n);
  if (already && n === upload.nextPartNumber - 1 && (!hasDeclared || declared === already.bytes)) {
    req.resume();
    res.json({ receivedBytes: upload.receivedBytes, nextPartNumber: upload.nextPartNumber, partNumber: n, alreadyReceived: true });
    return;
  }
  if (n !== upload.nextPartNumber) {
    res.status(409).json({ error: `Parts must be sent in order. Part ${upload.nextPartNumber} comes next.` });
    return;
  }

  const expected = Math.min(partBytes, upload.totalBytes - upload.receivedBytes);
  if (expected <= 0) { res.status(409).json({ error: "Every part of this file has already arrived." }); return; }
  if (upload.receivedBytes + expected > maxUploadBytes || upload.totalBytes > maxUploadBytes) {
    res.setHeader("Connection", "close");
    res.status(413).json({ error: OVER_LIMIT_TEXT });
    return;
  }
  if (hasDeclared && declared !== expected) {
    res.setHeader("Connection", "close");
    res.status(declared > expected ? 413 : 400).json({ error: `Part ${n} should be ${expected} bytes; this one is ${declared}.` });
    return;
  }
  if (partsInFlight.has(upload.id)) {
    res.status(409).json({ error: "Another part of this upload is still being sent." });
    return;
  }
  const row = upload; // not null from here on

  // The hash is extended on a COPY and committed only if the part is stored, so a failed part (sent again) cannot pollute it.
  const held = heldHashes.get(row.id);
  const trusted = held && held.bytes === row.receivedBytes ? held : null;
  if (held && !trusted) heldHashes.delete(row.id);
  const partHash: Hash | null = trusted ? trusted.hash.copy() : n === 1 ? createHash("sha256") : null;

  let bytes = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > expected) {
        callback(new TooLargeError(`Part ${n} is larger than the ${expected} bytes this upload expects.`));
        return;
      }
      partHash?.update(chunk);
      callback(null, chunk);
    },
  });

  let releasePart: () => void = () => undefined;
  partsInFlight.set(row.id, { n, settled: new Promise<void>((resolve) => { releasePart = resolve; }) });
  let etag: string;
  let clientGone = false;
  // The in-flight mark is cleared only AFTER the part is recorded (the finally below), so a resend arriving meanwhile waits for the
  // row instead of being refused.
  try {
    // request -> byte counter + hash -> bucket. Written by hand rather than with stream.pipeline, which would destroy the request
    // (and its socket) when the bucket fails, leaving no way to answer; here either side failing lets the other go, and we answer.
    const piped = new Promise<void>((resolve, reject) => {
      let settled = false;
      const settle = (err?: unknown) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve();
      };
      req.once("error", (err) => { meter.destroy(err); settle(err); });
      req.once("close", () => {
        if (req.complete) return;
        clientGone = true;
        meter.destroy(new Error("The part was cut off."));
        settle(new Error("The part was cut off."));
      });
      meter.once("error", (err) => { req.unpipe(meter); req.resume(); settle(err); });
      meter.once("finish", () => settle());
      meter.once("close", () => settle(new Error("The part stream closed early.")));
      req.pipe(meter);
    });
    const stored = storage.uploadPart(row.storageKey, row.s3UploadId, n, meter, expected).catch((err: unknown) => {
      req.unpipe(meter);
      req.resume();
      meter.destroy();
      throw err;
    });
    const [pipedResult, storedResult] = await Promise.allSettled([piped, stored]);
    if (pipedResult.status === "rejected" || storedResult.status === "rejected") {
      const reasons = [pipedResult, storedResult].filter((r): r is PromiseRejectedResult => r.status === "rejected").map((r) => r.reason as unknown);
      if (reasons.some((r) => r instanceof TooLargeError)) {
        res.setHeader("Connection", "close");
        res.status(413).json({ error: `Part ${n} is larger than this upload expects.` });
        return;
      }
      if (clientGone) return; // the page went away mid-part; nobody is listening, nothing was recorded
      const failure = reasons.find((r) => !(r instanceof Error && /closed early|cut off/.test(r.message))) ?? reasons[0];
      logStorageError(`storing part ${n} of an upload`, failure, { uploadId: row.id, partNumber: n });
      res.status(502).json({ error: STORAGE_REFUSED_TEXT });
      return;
    }
    etag = storedResult.value;
    if (bytes !== expected) {
      res.status(400).json({ error: `Part ${n} was cut short: ${bytes} of ${expected} bytes arrived. Send it again.` });
      return;
    }

    const recorded = await prisma.comUpload.updateMany({
      where: { id: row.id, state: "open", nextPartNumber: n, receivedBytes: row.receivedBytes },
      data: { receivedBytes: { increment: bytes }, nextPartNumber: n + 1, partsJson: JSON.stringify([...parts, { n, etag, bytes }]) },
    });
    if (recorded.count === 0) {
      res.status(409).json({ error: "This upload changed while the part was arriving. Start the upload again." });
      return;
    }
    if (partHash) heldHashes.set(row.id, { hash: partHash, bytes: row.receivedBytes + bytes, touchedAt: Date.now() });
    res.json({ receivedBytes: row.receivedBytes + bytes, nextPartNumber: n + 1, partNumber: n });
  } finally {
    partsInFlight.delete(row.id);
    releasePart();
  }
}));

// ─── Complete ──────────────────────────────────────────────────────────────────────────────────────

class UploadConflict extends Error {
  readonly statusCode = 409;
}

/** A NECA edition's upload carries the commercial_neca_import power on every route that touches it, not only the start. */
function refuseWithoutNecaPower(req: express.Request, res: express.Response, upload: ComUpload): boolean {
  if (upload.target !== "NECA" || hasKylePower(req, "commercial_neca_import")) return false;
  res.status(403).json({ error: CRM_POWERS.commercial_neca_import.reason });
  return true;
}

/** The edition could not be recorded: the PDF was already imported (a staged or active edition has its sha256) or the code is taken. */
class NecaRefused extends Error {
  readonly statusCode = 409;
}

const ALREADY_FINISHED_TEXT = "This upload already finished — use Remove file.";
const ARCHIVED_WHILE_UPLOADING_TEXT = "This project was archived while the file was uploading. Restore it before adding files.";

uploadRouter.post("/uploads/:uploadId/complete", asyncHandler(async (req, res) => {
  const storage = getStorage();
  if (!storage) {
    res.status(503).json({ error: STORAGE_NOT_SET_UP_MESSAGE });
    return;
  }
  const upload = await prisma.comUpload.findUnique({ where: { id: readParam(req, "uploadId") } });
  if (!upload) { res.status(404).json({ error: "That upload was not found." }); return; }
  if (refuseWithoutNecaPower(req, res, upload)) return;
  const fileId = upload.storageKey.split("/").pop() ?? "";

  if (upload.state === "completed") {
    // The answer to an earlier "complete" was lost and the page asked again: hand back the same file (or edition).
    if (upload.target === "NECA") {
      const edition = await prisma.necaEdition.findUnique({ where: { id: fileId } });
      if (!edition) { res.status(409).json({ error: "That edition was discarded after it was uploaded." }); return; }
      res.json(await necaEditionView(edition));
      return;
    }
    const file = await prisma.bidFile.findUnique({ where: { id: fileId } });
    if (!file) { res.status(409).json({ error: "That file was removed after it was uploaded." }); return; }
    res.json(await fileViewFor(file));
    return;
  }
  if (upload.state === "completing") { res.status(409).json({ error: "This upload is being finished already." }); return; }
  if (upload.state === "aborted") { res.status(409).json({ error: "This upload was cancelled." }); return; }
  if (upload.receivedBytes !== upload.totalBytes) {
    res.status(409).json({ error: `Only ${upload.receivedBytes} of ${upload.totalBytes} bytes have arrived. Send the missing parts first.` });
    return;
  }
  if (upload.totalBytes > maxUploadBytes) { res.status(413).json({ error: OVER_LIMIT_TEXT }); return; }

  const parts = partsOf(upload);
  if (parts.length !== upload.nextPartNumber - 1) { res.status(409).json({ error: "The list of parts does not match. Start the upload again." }); return; }

  // CLAIM the row before touching storage. Cancel claims it the other way (open -> aborted); whichever conditional update lands first
  // wins, and only the winner calls the bucket.
  const claim = await prisma.comUpload.updateMany({ where: { id: upload.id, state: "open" }, data: { state: "completing" } });
  if (claim.count === 0) {
    const now = await prisma.comUpload.findUnique({ where: { id: upload.id } });
    res.status(409).json({ error: now?.state === "aborted" ? "This upload was cancelled." : "This upload is being finished already." });
    return;
  }
  /** Give the row up while it is still ours (completing -> `next`). True when this attempt really owned it. */
  const release = async (next: "open" | "aborted"): Promise<boolean> =>
    (await prisma.comUpload.updateMany({ where: { id: upload.id, state: "completing" }, data: { state: next } })).count > 0;

  // The project may have been archived while the file was going up. (A NECA edition's PDF belongs to no project.)
  const project = upload.projectId ? await prisma.comProject.findUnique({ where: { id: upload.projectId }, select: { status: true } }) : null;
  if (upload.target !== "NECA" && (!project || project.status !== "ACTIVE")) {
    await cleanupQuietly("abandoning an upload for an archived project", () => storage.abortMultipartUpload(upload.storageKey, upload.s3UploadId), { uploadId: upload.id });
    await release("aborted");
    heldHashes.delete(upload.id);
    res.status(409).json({ error: ARCHIVED_WHILE_UPLOADING_TEXT });
    return;
  }

  try {
    await guardStorage("finishing an upload", () => storage.completeMultipartUpload(
      upload.storageKey,
      upload.s3UploadId,
      parts.map((p) => ({ partNumber: p.n, etag: p.etag })),
    ), { uploadId: upload.id });
  } catch (err) {
    await release("open"); // the bucket refused: nothing was joined, so the page may try again
    throw err;
  }
  /** The bucket now holds the finished object. If this attempt still owns the row, nobody else can point at it: take it back out. */
  const discardObject = async (): Promise<void> => {
    if (!(await release("aborted"))) return; // another attempt owns the row now; never delete an object its record may point at
    await cleanupQuietly("removing a stored file that could not be recorded", () => storage.delete(upload.storageKey), { storageKey: upload.storageKey });
    heldHashes.delete(upload.id);
  };
  let head;
  try {
    head = await guardStorage("checking a finished upload", () => storage.head(upload.storageKey), { uploadId: upload.id });
  } catch (err) {
    await discardObject();
    throw err;
  }
  if (!head || head.bytes !== upload.totalBytes) {
    await discardObject();
    res.status(409).json({ error: "The stored file is not the size that was sent. Upload it again." });
    return;
  }

  const held = heldHashes.get(upload.id);
  let sha256 = held && held.bytes === upload.totalBytes ? held.hash.copy().digest("hex") : null;
  const by = await actorNameOf(req);

  if (upload.target === "NECA") {
    // An edition is judged by its fingerprint, so one that lost its running hash (the program restarted mid-upload) reads the object back.
    if (!sha256) {
      try {
        sha256 = await guardStorage("fingerprinting a finished upload", () => hashStored(storage, upload.storageKey), { uploadId: upload.id });
      } catch (err) {
        await discardObject();
        throw err;
      }
    }
    const fingerprint = sha256;
    let necaCreated;
    try {
      necaCreated = await prisma.$transaction(async (tx) => {
        const claimed = await tx.comUpload.updateMany({ where: { id: upload.id, state: "completing" }, data: { state: "completed" } });
        if (claimed.count === 0) throw new UploadConflict("This upload was finished or cancelled by someone else.");
        const same = await tx.necaEdition.findFirst({ where: { sourceFileSha256: fingerprint, status: { in: ["staged", "active"] } } });
        if (same) {
          throw new NecaRefused(`This PDF was already imported as the ${same.status === "active" ? "active" : "staged"} edition ${same.code}. Open that edition, or discard it first to import the file again.`);
        }
        const code = upload.necaCode ?? "";
        if (await tx.necaEdition.findUnique({ where: { code }, select: { id: true } })) {
          throw new NecaRefused(`An edition with the code ${code} already exists. Use a different code, or discard that edition first.`);
        }
        const edition = await tx.necaEdition.create({
          data: {
            id: fileId,
            code,
            title: upload.necaTitle ?? code,
            sourceFileSha256: fingerprint,
            sourceFileName: upload.originalName,
            sourceBytes: upload.totalBytes,
            storageKey: upload.storageKey,
            importedBy: upload.createdBy,
          },
        });
        await writeHistory(
          [{ entityType: "NecaEdition", entityId: edition.id, field: "edition", oldValue: null, newValue: `${edition.code} (${upload.originalName}) uploaded for import` }],
          by,
          tx,
        );
        const job = await createJob({ kind: NECA_IMPORT_JOB, subjectType: "NecaEdition", subjectId: edition.id }, tx);
        return { edition, job };
      });
    } catch (err) {
      // UploadConflict: the row was taken from us, so the object is not ours to delete. Anything else (a refusal, a failure): nothing was
      // recorded, so the object belongs to no edition - discardObject removes it only if this attempt still owns the row.
      if (!(err instanceof UploadConflict)) await discardObject();
      // Two uploads finishing together with the same code: the database's unique index refuses the second, with the same sentence as the check.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        throw new NecaRefused(`An edition with the code ${upload.necaCode ?? ""} already exists. Use a different code, or discard that edition first.`);
      }
      throw err;
    }
    heldHashes.delete(upload.id);
    const queued = await queueNecaImport(necaCreated.job);
    res.status(201).json(await necaEditionView(necaCreated.edition, queued));
    return;
  }
  const projectId = upload.projectId;
  if (!projectId) {
    await discardObject();
    res.status(409).json({ error: "This upload belongs to no project." });
    return;
  }

  let created;
  try {
    created = await prisma.$transaction(async (tx) => {
      const claimed = await tx.comUpload.updateMany({ where: { id: upload.id, state: "completing" }, data: { state: "completed" } });
      if (claimed.count === 0) throw new UploadConflict("This upload was finished or cancelled by someone else.");
      const file = await tx.bidFile.create({
        data: {
          id: fileId,
          projectId,
          category: upload.category,
          storageKey: upload.storageKey,
          sha256,
          bytes: upload.totalBytes,
          mime: upload.mime,
          originalName: upload.originalName,
          uploadedBy: upload.createdBy,
        },
      });
      await writeHistory(
        [{ entityType: "ComProject", entityId: projectId, field: "files", oldValue: null, newValue: `${upload.originalName} (${FILE_KIND_LABELS[upload.category]})` }],
        by,
        tx,
      );
      const job = await createJob({ kind: "file.check", subjectType: "BidFile", subjectId: file.id }, tx);
      return { file, job };
    });
  } catch (err) {
    // UploadConflict: the row was taken from us, so the object is not ours to delete. Any other failure: nothing was recorded, so the
    // object belongs to no file - but it is deleted only if this attempt still owns the row (discardObject checks).
    if (!(err instanceof UploadConflict)) await discardObject();
    throw err;
  }
  heldHashes.delete(upload.id);
  // After the commit: a queue that is down fails the job on screen ("The file checker could not be reached."); the file stands.
  const job = await queueFileCheck(created.job);
  res.status(201).json(await fileViewFor(created.file, job));
}));

// ─── Cancel ────────────────────────────────────────────────────────────────────────────────────────

uploadRouter.delete("/uploads/:uploadId", asyncHandler(async (req, res) => {
  const storage = getStorage();
  if (!storage) {
    res.status(503).json({ error: STORAGE_NOT_SET_UP_MESSAGE });
    return;
  }
  const upload = await prisma.comUpload.findUnique({ where: { id: readParam(req, "uploadId") } });
  if (!upload) { res.status(404).json({ error: "That upload was not found." }); return; }
  if (refuseWithoutNecaPower(req, res, upload)) return;
  if (upload.state === "completed" || upload.state === "completing") { res.status(409).json({ error: ALREADY_FINISHED_TEXT }); return; }
  if (upload.state === "open") {
    // CLAIM the row (open -> aborted) before touching storage; complete claims it the other way. Only the winner calls the bucket.
    const claim = await prisma.comUpload.updateMany({ where: { id: upload.id, state: "open" }, data: { state: "aborted" } });
    if (claim.count === 0) {
      const now = await prisma.comUpload.findUnique({ where: { id: upload.id } });
      if (now?.state === "aborted") { res.status(204).end(); return; } // someone else is cancelling it too
      res.status(409).json({ error: ALREADY_FINISHED_TEXT });
      return;
    }
    try {
      await guardStorage("cancelling an upload", () => storage.abortMultipartUpload(upload.storageKey, upload.s3UploadId), { uploadId: upload.id });
    } catch (err) {
      // The bucket refused: reopen the row so the sweep (or another try) can finish the job. Only if it is still the cancelled row.
      await prisma.comUpload.updateMany({ where: { id: upload.id, state: "aborted" }, data: { state: "open" } });
      throw err;
    }
  }
  heldHashes.delete(upload.id);
  res.status(204).end();
}));
