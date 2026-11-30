/**
 * The commercial module's file storage (build plan M1; C0 ruling 1d: the browser reaches the bucket ONLY through CRM
 * routes that check the login). One small interface, two implementations:
 *   - S3Storage: any S3-compatible bucket (the Railway Bucket in production, the backup location for the nightly copy),
 *     path-style addressing. Credentials come from environment variables, by name only - never logged.
 *   - MemoryStorage: what the tests use. No bucket, no network.
 *
 * Nothing here ever holds a whole file in memory: `put` takes a stream, `get` returns a stream for a byte range.
 */
import { Readable } from "node:stream";
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  S3Client,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { logStorageCleanupWarning } from "./storageLog";

export interface StoredObjectInfo {
  key: string;
  bytes: number;
  contentType: string | null;
  lastModified: Date | null;
  /** Free-form string metadata stored with the object (the backup records the source's modified time here). */
  metadata: Record<string, string>;
}

export interface PutOptions {
  contentType?: string;
  metadata?: Record<string, string>;
}

export interface ByteRange {
  /** First byte, inclusive. */
  start: number;
  /** Last byte, inclusive. Omitted: to the end of the object. */
  end?: number;
}

export interface ObjectStorage {
  /** Stream `body` into the object at `key`. Rejects (and leaves no object) if the stream errors. */
  put(key: string, body: Readable, options?: PutOptions): Promise<void>;
  /** The object's bytes (all of them, or a range) as a stream. Rejects with StorageNotFoundError when there is no such object. */
  get(key: string, range?: ByteRange): Promise<Readable>;
  /** The object's size and type, or null when there is no such object. */
  head(key: string): Promise<StoredObjectInfo | null>;
  /** Delete the object. Deleting a missing object is not an error. */
  delete(key: string): Promise<void>;
  /** Every object whose key starts with `prefix`, in key order. */
  list(prefix: string): Promise<StoredObjectInfo[]>;

  // Multipart upload: how a big file reaches the bucket one short request at a time (src/commercial/uploads.ts).
  /** Begin a multipart upload for `key`; returns its upload id. Nothing is visible at `key` until it is completed. */
  createMultipartUpload(key: string, options?: PutOptions): Promise<string>;
  /** Send one part (1-based `partNumber`, exactly `length` bytes, streamed). Returns the part's ETag. */
  uploadPart(key: string, uploadId: string, partNumber: number, body: Readable, length: number): Promise<string>;
  /** Join the parts, in order, into the object at `key`. */
  completeMultipartUpload(key: string, uploadId: string, parts: MultipartPart[]): Promise<void>;
  /** Throw the upload away, freeing every part already sent. Aborting an upload that is already gone is not an error. */
  abortMultipartUpload(key: string, uploadId: string): Promise<void>;
}

export interface MultipartPart {
  partNumber: number;
  etag: string;
}

export class StorageNotFoundError extends Error {
  constructor(key: string) {
    super(`No stored file at ${key}`);
    this.name = "StorageNotFoundError";
  }
}

export const STORAGE_NOT_SET_UP_MESSAGE = "File storage is not set up yet.";

// ─── S3 ────────────────────────────────────────────────────────────────────────────────────────────

export interface S3Config {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

function configFrom(env: NodeJS.ProcessEnv, names: readonly [string, string, string, string, string]): S3Config | null {
  const [endpointName, regionName, bucketName, keyIdName, secretName] = names;
  const endpoint = env[endpointName]?.trim();
  const region = env[regionName]?.trim();
  const bucket = env[bucketName]?.trim();
  const accessKeyId = env[keyIdName]?.trim();
  const secretAccessKey = env[secretName]?.trim();
  if (!endpoint || !region || !bucket || !accessKeyId || !secretAccessKey) return null;
  return { endpoint, region, bucket, accessKeyId, secretAccessKey };
}

/** The main bucket's settings from the environment, or null when any of the five is missing. Names only; values are never printed. */
export function bucketConfigFromEnv(env: NodeJS.ProcessEnv = process.env): S3Config | null {
  return configFrom(env, ["BUCKET_ENDPOINT", "BUCKET_REGION", "BUCKET_NAME", "BUCKET_ACCESS_KEY_ID", "BUCKET_SECRET_ACCESS_KEY"]);
}

/** The backup location's settings (build plan D1), or null when any of the five is missing. */
export function backupConfigFromEnv(env: NodeJS.ProcessEnv = process.env): S3Config | null {
  return configFrom(env, ["BACKUP_S3_ENDPOINT", "BACKUP_S3_REGION", "BACKUP_S3_BUCKET", "BACKUP_S3_ACCESS_KEY_ID", "BACKUP_S3_SECRET_ACCESS_KEY"]);
}

/** A part is 8 MB and at most 3 are in flight, so an upload holds about 24 MB however large the file is. */
const PART_SIZE = 8 * 1024 * 1024;
const QUEUE_SIZE = 3;

export class S3Storage implements ObjectStorage {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: S3Config) {
    this.bucket = config.bucket;
    this.client = new S3Client({
      endpoint: config.endpoint,
      region: config.region,
      forcePathStyle: true,
      credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    });
  }

  async put(key: string, body: Readable, options: PutOptions = {}): Promise<void> {
    const upload = new Upload({
      client: this.client,
      params: { Bucket: this.bucket, Key: key, Body: body, ContentType: options.contentType, Metadata: options.metadata },
      partSize: PART_SIZE,
      queueSize: QUEUE_SIZE,
      leavePartsOnError: false,
    });
    // An errored source stream makes the Upload reject; abort() frees any multipart parts already sent.
    body.once("error", () => {
      void upload.abort().catch((err) => logStorageCleanupWarning("aborting a half-sent upload", err, { key }));
    });
    await upload.done();
  }

  async get(key: string, range?: ByteRange): Promise<Readable> {
    try {
      const out = await this.client.send(new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Range: range ? `bytes=${range.start}-${range.end ?? ""}` : undefined,
      }));
      if (!out.Body) throw new StorageNotFoundError(key);
      return out.Body as Readable;
    } catch (err) {
      if (isNotFound(err)) throw new StorageNotFoundError(key);
      throw err;
    }
  }

  async head(key: string): Promise<StoredObjectInfo | null> {
    try {
      const out = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return {
        key,
        bytes: out.ContentLength ?? 0,
        contentType: out.ContentType ?? null,
        lastModified: out.LastModified ?? null,
        metadata: out.Metadata ?? {},
      };
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async list(prefix: string): Promise<StoredObjectInfo[]> {
    const found: StoredObjectInfo[] = [];
    let token: string | undefined;
    do {
      const out = await this.client.send(new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix, ContinuationToken: token }));
      for (const o of out.Contents ?? []) {
        if (!o.Key) continue;
        found.push({ key: o.Key, bytes: o.Size ?? 0, contentType: null, lastModified: o.LastModified ?? null, metadata: {} });
      }
      token = out.IsTruncated ? out.NextContinuationToken : undefined;
    } while (token);
    return found;
  }

  async createMultipartUpload(key: string, options: PutOptions = {}): Promise<string> {
    const out = await this.client.send(new CreateMultipartUploadCommand({
      Bucket: this.bucket, Key: key, ContentType: options.contentType, Metadata: options.metadata,
    }));
    if (!out.UploadId) throw new Error("The bucket did not return an upload id.");
    return out.UploadId;
  }

  async uploadPart(key: string, uploadId: string, partNumber: number, body: Readable, length: number): Promise<string> {
    // Streamed straight through: the body is the request's own stream and ContentLength is the size the route already enforced.
    const out = await this.client.send(new UploadPartCommand({
      Bucket: this.bucket, Key: key, UploadId: uploadId, PartNumber: partNumber, Body: body, ContentLength: length,
    }));
    if (!out.ETag) throw new Error("The bucket did not return an ETag for the part.");
    return out.ETag;
  }

  async completeMultipartUpload(key: string, uploadId: string, parts: MultipartPart[]): Promise<void> {
    await this.client.send(new CompleteMultipartUploadCommand({
      Bucket: this.bucket,
      Key: key,
      UploadId: uploadId,
      MultipartUpload: { Parts: parts.map((p) => ({ PartNumber: p.partNumber, ETag: p.etag })) },
    }));
  }

  async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    try {
      await this.client.send(new AbortMultipartUploadCommand({ Bucket: this.bucket, Key: key, UploadId: uploadId }));
    } catch (err) {
      if ((err as { name?: string } | null)?.name === "NoSuchUpload") return; // already completed, aborted or swept
      throw err;
    }
  }
}

function isNotFound(err: unknown): boolean {
  const e = err as { name?: string; $metadata?: { httpStatusCode?: number } } | null;
  return e?.name === "NoSuchKey" || e?.name === "NotFound" || e?.$metadata?.httpStatusCode === 404;
}

// ─── In memory (tests) ─────────────────────────────────────────────────────────────────────────────

interface MemoryObject {
  chunks: Buffer[];
  contentType: string | null;
  metadata: Record<string, string>;
  lastModified: Date;
}

interface MemoryMultipart {
  key: string;
  options: PutOptions;
  parts: Map<number, { etag: string; data: Buffer }>;
}

export class MemoryStorage implements ObjectStorage {
  readonly objects = new Map<string, MemoryObject>();
  /** Multipart uploads begun and not yet completed or aborted. A test checks this is empty to prove nothing was left behind. */
  readonly multipart = new Map<string, MemoryMultipart>();
  private multipartCounter = 0;

  async createMultipartUpload(key: string, options: PutOptions = {}): Promise<string> {
    this.multipartCounter += 1;
    const id = `mem-upload-${this.multipartCounter}`;
    this.multipart.set(id, { key, options, parts: new Map() });
    return id;
  }

  async uploadPart(key: string, uploadId: string, partNumber: number, body: Readable, length: number): Promise<string> {
    const upload = this.multipart.get(uploadId);
    if (!upload || upload.key !== key) throw Object.assign(new Error("No such multipart upload."), { name: "NoSuchUpload" });
    const chunks: Buffer[] = [];
    for await (const chunk of body) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const data = Buffer.concat(chunks);
    if (data.length !== length) throw new Error(`Part ${partNumber} was ${data.length} bytes, not the ${length} promised.`);
    const etag = `"${uploadId}-${partNumber}-${data.length}"`;
    upload.parts.set(partNumber, { etag, data });
    return etag;
  }

  async completeMultipartUpload(key: string, uploadId: string, parts: MultipartPart[]): Promise<void> {
    const upload = this.multipart.get(uploadId);
    if (!upload || upload.key !== key) throw Object.assign(new Error("No such multipart upload."), { name: "NoSuchUpload" });
    const chunks: Buffer[] = [];
    for (const p of parts) {
      const held = upload.parts.get(p.partNumber);
      if (!held || held.etag !== p.etag) throw new Error(`Part ${p.partNumber} is not the one that was sent.`);
      chunks.push(held.data);
    }
    this.objects.set(key, {
      chunks,
      contentType: upload.options.contentType ?? null,
      metadata: { ...(upload.options.metadata ?? {}) },
      lastModified: new Date(),
    });
    this.multipart.delete(uploadId);
  }

  async abortMultipartUpload(_key: string, uploadId: string): Promise<void> {
    this.multipart.delete(uploadId);
  }

  async put(key: string, body: Readable, options: PutOptions = {}): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of body) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    this.objects.set(key, {
      chunks,
      contentType: options.contentType ?? null,
      metadata: { ...(options.metadata ?? {}) },
      lastModified: new Date(),
    });
  }

  async get(key: string, range?: ByteRange): Promise<Readable> {
    const o = this.objects.get(key);
    if (!o) throw new StorageNotFoundError(key);
    const all = Buffer.concat(o.chunks);
    const slice = range ? all.subarray(range.start, range.end === undefined ? undefined : range.end + 1) : all;
    return Readable.from([slice]);
  }

  async head(key: string): Promise<StoredObjectInfo | null> {
    const o = this.objects.get(key);
    if (!o) return null;
    return {
      key,
      bytes: o.chunks.reduce((n, c) => n + c.length, 0),
      contentType: o.contentType,
      lastModified: o.lastModified,
      metadata: { ...o.metadata },
    };
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }

  async list(prefix: string): Promise<StoredObjectInfo[]> {
    const out: StoredObjectInfo[] = [];
    for (const key of [...this.objects.keys()].sort()) {
      if (!key.startsWith(prefix)) continue;
      const info = await this.head(key);
      if (info) out.push(info);
    }
    return out;
  }
}

// ─── Which storage the program uses ────────────────────────────────────────────────────────────────

let override: ObjectStorage | null | undefined;
let cached: { signature: string; storage: ObjectStorage } | null = null;

/** Tests install an in-memory (or spying) storage here; `null` means "no bucket set up". `undefined` returns to the environment. */
export function setStorageForTests(storage: ObjectStorage | null | undefined): void {
  override = storage;
}

/** The main bucket's storage, or null when the five BUCKET_* variables are not all set. */
export function getStorage(): ObjectStorage | null {
  if (override !== undefined) return override;
  const config = bucketConfigFromEnv();
  if (!config) return null;
  const signature = JSON.stringify([config.endpoint, config.region, config.bucket]);
  if (!cached || cached.signature !== signature) cached = { signature, storage: new S3Storage(config) };
  return cached.storage;
}

let backupOverride: ObjectStorage | null | undefined;

export function setBackupStorageForTests(storage: ObjectStorage | null | undefined): void {
  backupOverride = storage;
}

/** The backup location's storage, or null when the five BACKUP_S3_* variables are not all set. */
export function getBackupStorage(): ObjectStorage | null {
  if (backupOverride !== undefined) return backupOverride;
  const config = backupConfigFromEnv();
  return config ? new S3Storage(config) : null;
}
