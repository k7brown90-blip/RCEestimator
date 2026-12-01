/**
 * Stream a stored object to the browser through the CRM, with Range support. The ONE streaming path of the commercial module:
 * a project file's "Download" (routes.ts) and a NECA edition's source PDF on the Review screen (necaRoutes.ts) both use it, so the
 * login is checked on every byte for both (C0 ruling 1d: the browser never talks to the bucket).
 */
import { pipeline } from "node:stream/promises";
import type express from "express";
import type { ObjectStorage } from "./storage";
import { StorageNotFoundError } from "./storage";
import { guardStorage } from "./storageGuard";
import { logStorageError } from "./storageLog";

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

export interface StreamTarget {
  storageKey: string;
  mime: string;
  /** The name the browser saves it as. */
  fileName: string;
  /** The ETag value (without quotes). */
  etag: string;
  /** Ids for the log line when the bucket fails mid-file. */
  logExtra: Record<string, unknown>;
}

export async function streamStoredObject(req: express.Request, res: express.Response, storage: ObjectStorage, target: StreamTarget): Promise<void> {
  const head = await guardStorage("looking up a file to download", () => storage.head(target.storageKey), target.logExtra);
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
    body = await guardStorage("reading a file to download", () => storage.get(target.storageKey, range ?? undefined), target.logExtra);
  } catch (err) {
    if (err instanceof StorageNotFoundError) { res.status(404).json({ error: "That file is not in storage." }); return; }
    throw err;
  }
  const asciiName = target.fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Content-Type", target.mime);
  res.setHeader("Content-Disposition", `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(target.fileName)}`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("ETag", `"${target.etag}"`);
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
    if ((err as { code?: string } | null)?.code !== "ERR_STREAM_PREMATURE_CLOSE") logStorageError("streaming a file to download", err, target.logExtra);
  });
}
