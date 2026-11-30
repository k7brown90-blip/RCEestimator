/**
 * Commercial estimating module, M1 - the CRM routes (build plan 2026-11-29 M1; blueprint 5.1 ComProject, 5.5 BidFile).
 * Mounted ONCE in src/app.ts at /commercial, behind the session gate like every CRM route, and behind
 * requireCommercialAccess here (owner PIN, and owner / admin / office logins - never a tech login or the AI admin).
 *
 * Every path that WRITES something this module owns, and what records it (so a guard on one cannot be missing from another).
 * Each change and its history row are ONE prisma transaction - both happen or neither does:
 *   ComProject  create  POST   /projects                      -> ComHistory "project"
 *               edit    PATCH  /projects/:id                  -> ComHistory per changed field
 *               archive POST   /projects/:id/archive          -> ComHistory "status"
 *               restore POST   /projects/:id/restore          -> ComHistory "status"
 *   BidFile     add     POST   /uploads/:id/complete          -> ComHistory "files" + a ComJob "file.check"   (uploads.ts)
 *               kind    PATCH  /files/:id                     -> ComHistory "fileKind"
 *               remove  DELETE /files/:id                     -> ComHistory "files" (+ its ComJob rows and the bucket object)
 *   ComUpload   start / part / complete / cancel              (uploads.ts; the worker's sweep aborts one untouched for 24 h)
 * There is no project delete: Archive is its way out, and a project that holds files is never deleted.
 *
 * The browser never talks to the bucket (C0 ruling 1d): uploads (in parts) and downloads stream through these routes, so the
 * login is checked on every byte. Any bucket error is logged (source "commercial") and answered with one plain sentence.
 */
import { pipeline } from "node:stream/promises";
import express from "express";
import type { ComProject } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { actorNameOf } from "../lib/actorName";
import { asyncHandler, readParam } from "../lib/routeHelpers";
import {
  FILE_KIND_ACCEPT_TEXT,
  FILE_KIND_LABELS,
  FILE_KINDS,
  mimeAllowedForKind,
  WORK_TYPES,
} from "../../shared/commercial/constants";
import { requireCommercialAccess } from "./access";
import { fileView, latestCheckJobs } from "./fileView";
import { historyFor, historyText, writeHistory, type HistoryEntry } from "./history";
import { jobView } from "./jobs";
import { getStorage, STORAGE_NOT_SET_UP_MESSAGE, StorageNotFoundError } from "./storage";
import { guardStorage } from "./storageGuard";
import { logStorageError } from "./storageLog";
import { uploadRouter } from "./uploads";

export { setMaxUploadBytesForTests, setPartBytesForTests } from "./uploads";

export const commercialRouter = express.Router();
commercialRouter.use(requireCommercialAccess);
commercialRouter.use(uploadRouter);

// ─── Projects ───────────────────────────────────────────────────────────────────────────────────

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Keep this under ${max} characters.`)
    .nullable()
    .optional()
    .transform((v) => (v === undefined ? undefined : v === null || v === "" ? null : v));

const projectShape = {
  addressLine1: text(200),
  city: text(100),
  state: text(50),
  postalCode: text(20),
  workType: z.enum(WORK_TYPES),
  ownerName: text(200),
  architectName: text(200),
  occupancyNote: text(500),
  notes: text(5000),
};
const nameField = z.string().trim().min(1, "Give the project a name.").max(200, "Keep the name under 200 characters.");

const createSchema = z.object({ name: nameField, ...projectShape, workType: z.enum(WORK_TYPES).default("NEW_CONSTRUCTION") });
const patchSchema = z.object({ name: nameField.optional(), ...projectShape, workType: z.enum(WORK_TYPES).optional() });

const EDITABLE_FIELDS = ["name", "addressLine1", "city", "state", "postalCode", "workType", "ownerName", "architectName", "occupancyNote", "notes"] as const;

function projectView(p: ComProject & { _count?: { files: number } }) {
  return {
    id: p.id,
    name: p.name,
    addressLine1: p.addressLine1,
    city: p.city,
    state: p.state,
    postalCode: p.postalCode,
    workType: p.workType,
    ownerName: p.ownerName,
    architectName: p.architectName,
    occupancyNote: p.occupancyNote,
    notes: p.notes,
    status: p.status,
    createdAt: p.createdAt.toISOString(),
    createdBy: p.createdBy,
    updatedAt: p.updatedAt.toISOString(),
    fileCount: p._count?.files ?? null,
  };
}

async function loadProject(req: express.Request, res: express.Response): Promise<ComProject | null> {
  const project = await prisma.comProject.findUnique({ where: { id: readParam(req, "projectId") } });
  if (!project) {
    res.status(404).json({ error: "That project was not found." });
    return null;
  }
  return project;
}

commercialRouter.get("/projects", asyncHandler(async (req, res) => {
  const archived = req.query.archived === "1" || req.query.archived === "true";
  const rows = await prisma.comProject.findMany({
    where: { status: archived ? "ARCHIVED" : "ACTIVE" },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    include: { _count: { select: { files: true } } },
  });
  res.json(rows.map(projectView));
}));

commercialRouter.post("/projects", asyncHandler(async (req, res) => {
  const body = createSchema.parse(req.body);
  const by = await actorNameOf(req);
  const project = await prisma.$transaction(async (tx) => {
    const created = await tx.comProject.create({
      data: {
        name: body.name,
        addressLine1: body.addressLine1 ?? null,
        city: body.city ?? null,
        state: body.state ?? null,
        postalCode: body.postalCode ?? null,
        workType: body.workType,
        ownerName: body.ownerName ?? null,
        architectName: body.architectName ?? null,
        occupancyNote: body.occupancyNote ?? null,
        notes: body.notes ?? null,
        createdBy: by,
      },
    });
    await writeHistory([{ entityType: "ComProject", entityId: created.id, field: "project", oldValue: null, newValue: created.name }], by, tx);
    return created;
  });
  res.status(201).json(projectView(project));
}));

commercialRouter.get("/projects/:projectId", asyncHandler(async (req, res) => {
  const row = await prisma.comProject.findUnique({ where: { id: readParam(req, "projectId") }, include: { _count: { select: { files: true } } } });
  if (!row) { res.status(404).json({ error: "That project was not found." }); return; }
  res.json(projectView(row));
}));

commercialRouter.patch("/projects/:projectId", asyncHandler(async (req, res) => {
  const existing = await loadProject(req, res);
  if (!existing) return;
  const body = patchSchema.parse(req.body);
  const by = await actorNameOf(req);

  const data: Record<string, string | null> = {};
  const entries: HistoryEntry[] = [];
  for (const field of EDITABLE_FIELDS) {
    const next = body[field];
    if (next === undefined) continue;
    const before = existing[field] ?? null;
    if (before === next) continue;
    data[field] = next;
    entries.push({ entityType: "ComProject", entityId: existing.id, field, oldValue: historyText(before), newValue: historyText(next) });
  }
  if (entries.length === 0) {
    res.json(projectView(existing));
    return;
  }
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.comProject.update({ where: { id: existing.id }, data });
    await writeHistory(entries, by, tx);
    return row;
  });
  res.json(projectView(updated));
}));

async function setStatus(req: express.Request, res: express.Response, status: "ACTIVE" | "ARCHIVED"): Promise<void> {
  const existing = await loadProject(req, res);
  if (!existing) return;
  if (existing.status === status) {
    res.json(projectView(existing));
    return;
  }
  const by = await actorNameOf(req);
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.comProject.update({ where: { id: existing.id }, data: { status } });
    await writeHistory([{ entityType: "ComProject", entityId: existing.id, field: "status", oldValue: existing.status, newValue: status }], by, tx);
    return row;
  });
  res.json(projectView(updated));
}

commercialRouter.post("/projects/:projectId/archive", asyncHandler((req, res) => setStatus(req, res, "ARCHIVED")));
commercialRouter.post("/projects/:projectId/restore", asyncHandler((req, res) => setStatus(req, res, "ACTIVE")));

commercialRouter.get("/projects/:projectId/history", asyncHandler(async (req, res) => {
  const project = await loadProject(req, res);
  if (!project) return;
  const rows = await historyFor("ComProject", project.id);
  res.json(rows.map((r) => ({ id: r.id, field: r.field, oldValue: r.oldValue, newValue: r.newValue, by: r.by, at: r.at.toISOString() })));
}));

// ─── Files ──────────────────────────────────────────────────────────────────────────────────────

/** Is the bucket set up? The Files panel greys "Upload files" with a sentence when it is not (review fix 11). */
commercialRouter.get("/storage-status", (_req, res) => {
  res.json({ ready: getStorage() !== null });
});

commercialRouter.get("/projects/:projectId/files", asyncHandler(async (req, res) => {
  const project = await loadProject(req, res);
  if (!project) return;
  const files = await prisma.bidFile.findMany({ where: { projectId: project.id }, orderBy: [{ createdAt: "desc" }, { id: "asc" }] });
  const jobs = await latestCheckJobs(files.map((f) => f.id));
  res.json(files.map((f) => fileView(f, jobs.get(f.id) ?? null)));
}));

/** `Range: bytes=a-b` (one range) against an object `size` bytes long. null: no usable range header. "bad": unsatisfiable. */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | "bad" | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return null; // not a form we serve; a plain full response is always allowed
  const [, a, b] = m;
  if (a === "" && b === "") return null;
  let start: number;
  let end: number;
  if (a === "") {
    const suffix = Number(b);
    if (suffix === 0) return "bad";
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(a);
    end = b === "" ? size - 1 : Math.min(Number(b), size - 1);
  }
  if (start >= size || start > end) return "bad";
  return { start, end };
}

commercialRouter.get("/files/:fileId/download", asyncHandler(async (req, res) => {
  const storage = getStorage();
  if (!storage) {
    res.status(503).json({ error: STORAGE_NOT_SET_UP_MESSAGE });
    return;
  }
  const file = await prisma.bidFile.findUnique({ where: { id: readParam(req, "fileId") } });
  if (!file) { res.status(404).json({ error: "That file was not found." }); return; }
  const head = await guardStorage("looking up a file to download", () => storage.head(file.storageKey), { fileId: file.id });
  if (!head) { res.status(404).json({ error: "That file is not in storage." }); return; }
  const size = head.bytes;

  const range = parseRange(req.headers.range, size);
  if (range === "bad") {
    res.setHeader("Content-Range", `bytes */${size}`);
    res.status(416).json({ error: "That part of the file does not exist." });
    return;
  }
  let body;
  try {
    body = await guardStorage("reading a file to download", () => storage.get(file.storageKey, range ?? undefined), { fileId: file.id });
  } catch (err) {
    if (err instanceof StorageNotFoundError) { res.status(404).json({ error: "That file is not in storage." }); return; }
    throw err;
  }
  const asciiName = file.originalName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Content-Type", file.mime);
  res.setHeader("Content-Disposition", `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(file.originalName)}`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("ETag", `"${file.sha256 ?? file.id}"`);
  res.setHeader("Cache-Control", "private, no-store");
  if (range) {
    res.status(206);
    res.setHeader("Content-Range", `bytes ${range.start}-${range.end}/${size}`);
    res.setHeader("Content-Length", String(range.end - range.start + 1));
  } else {
    res.setHeader("Content-Length", String(size));
  }
  await pipeline(body, res).catch((err: unknown) => {
    // A closed tab ends the stream (premature close): nothing to report. Anything else is the bucket failing mid-file: log it.
    if ((err as { code?: string } | null)?.code !== "ERR_STREAM_PREMATURE_CLOSE") logStorageError("streaming a file to download", err, { fileId: file.id });
  });
}));

const kindSchema = z.object({ kind: z.enum(FILE_KINDS, "Pick a kind: Drawings, Specs, Addendum, Quote or Other.") });

/** "Change kind": the same kinds and the same type rules as upload (a Drawings file must be a PDF). The change and its history are one transaction. */
commercialRouter.patch("/files/:fileId", asyncHandler(async (req, res) => {
  const file = await prisma.bidFile.findUnique({ where: { id: readParam(req, "fileId") } });
  if (!file) { res.status(404).json({ error: "That file was not found." }); return; }
  const { kind } = kindSchema.parse(req.body);
  const jobs = await latestCheckJobs([file.id]);
  if (kind === file.category) {
    res.json(fileView(file, jobs.get(file.id) ?? null));
    return;
  }
  if (!mimeAllowedForKind(kind, file.mime)) {
    res.status(415).json({ error: `${FILE_KIND_LABELS[kind]} must be ${FILE_KIND_ACCEPT_TEXT[kind]}. This file is ${file.mime}.` });
    return;
  }
  const by = await actorNameOf(req);
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.bidFile.update({ where: { id: file.id }, data: { category: kind } });
    await writeHistory([{
      entityType: "ComProject",
      entityId: file.projectId,
      field: "fileKind",
      oldValue: `${file.originalName}: ${FILE_KIND_LABELS[file.category]}`,
      newValue: `${file.originalName}: ${FILE_KIND_LABELS[kind]}`,
    }], by, tx);
    return row;
  });
  res.json(fileView(updated, jobs.get(file.id) ?? null));
}));

commercialRouter.delete("/files/:fileId", asyncHandler(async (req, res) => {
  const storage = getStorage();
  if (!storage) {
    res.status(503).json({ error: STORAGE_NOT_SET_UP_MESSAGE });
    return;
  }
  const file = await prisma.bidFile.findUnique({ where: { id: readParam(req, "fileId") } });
  if (!file) { res.status(404).json({ error: "That file was not found." }); return; }
  const by = await actorNameOf(req);
  // The object goes first: if the bucket refuses, the row stays and the person can try again.
  await guardStorage("removing a file", () => storage.delete(file.storageKey), { fileId: file.id });
  await prisma.$transaction(async (tx) => {
    await tx.comJob.deleteMany({ where: { subjectType: "BidFile", subjectId: file.id } });
    await tx.bidFile.delete({ where: { id: file.id } });
    await writeHistory([{ entityType: "ComProject", entityId: file.projectId, field: "files", oldValue: `${file.originalName} (${FILE_KIND_LABELS[file.category]})`, newValue: null }], by, tx);
  });
  res.status(204).end();
}));

// ─── Jobs ───────────────────────────────────────────────────────────────────────────────────────

commercialRouter.get("/jobs/:jobId", asyncHandler(async (req, res) => {
  const job = await prisma.comJob.findUnique({ where: { id: readParam(req, "jobId") } });
  if (!job) { res.status(404).json({ error: "That job was not found." }); return; }
  res.json(jobView(job));
}));
