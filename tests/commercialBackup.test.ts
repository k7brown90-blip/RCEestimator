import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../src/lib/prisma";
import { BACKUP_NOT_SET_UP_MESSAGE, runBackup } from "../src/commercial/backup";
import { BACKUP_EXPIRE_SECONDS, COMMERCIAL_QUEUES, QUEUE_BACKUP, QUEUE_FILE_CHECK, QUEUE_OPTIONS, QUEUE_SWEEP } from "../src/commercial/queue";
import { FILE_CHECK_EXPIRE_SECONDS } from "../shared/commercial/constants";
import { backupConfigFromEnv, bucketConfigFromEnv, MemoryStorage } from "../src/commercial/storage";

/** Build plan M1, D1: the nightly copy to a second location, and what it says when that location is not set up. */
const put = (s: MemoryStorage, key: string, text: string) => s.put(key, Readable.from([Buffer.from(text)]), { contentType: "text/plain" });
const text = async (s: MemoryStorage, key: string) => {
  const parts: Buffer[] = [];
  for await (const c of await s.get(key)) parts.push(Buffer.from(c));
  return Buffer.concat(parts).toString();
};

beforeEach(async () => { await prisma.systemEvent.deleteMany({ where: { source: "commercial" } }); });
afterEach(async () => { await prisma.systemEvent.deleteMany({ where: { source: "commercial" } }); });

/** logSystemEvent writes in the background; wait for the rows it was asked to write. */
async function events(count: number) {
  for (let i = 0; i < 40; i++) {
    const rows = await prisma.systemEvent.findMany({ where: { source: "commercial" }, orderBy: { createdAt: "asc" } });
    if (rows.length >= count) return rows;
    await new Promise((r) => setTimeout(r, 25));
  }
  return prisma.systemEvent.findMany({ where: { source: "commercial" } });
}

describe("nightly backup", () => {
  it("with no backup location logs 'Backup location not set up yet' once, as a warn, and copies nothing", async () => {
    const source = new MemoryStorage();
    await put(source, "projects/p1/f1", "drawing bytes");
    const summary = await runBackup(source, null);
    expect(summary).toEqual({ ran: false, copied: 0, skipped: 0, failed: 0 });
    const rows = await events(1);
    await new Promise((r) => setTimeout(r, 150));
    const all = await prisma.systemEvent.findMany({ where: { source: "commercial" } });
    expect(rows).toHaveLength(1);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ level: "warn", message: BACKUP_NOT_SET_UP_MESSAGE });
    expect(BACKUP_NOT_SET_UP_MESSAGE).toBe("Backup location not set up yet");
  });

  it("treats a backup configuration with any variable missing as not set up", () => {
    const full = {
      BACKUP_S3_ENDPOINT: "https://example.invalid", BACKUP_S3_REGION: "r", BACKUP_S3_BUCKET: "b",
      BACKUP_S3_ACCESS_KEY_ID: "k", BACKUP_S3_SECRET_ACCESS_KEY: "s",
    };
    expect(backupConfigFromEnv(full)).not.toBeNull();
    for (const missing of Object.keys(full)) {
      const partial: Record<string, string> = { ...full };
      delete partial[missing];
      expect(backupConfigFromEnv(partial)).toBeNull();
    }
    expect(backupConfigFromEnv({})).toBeNull();
    expect(bucketConfigFromEnv({})).toBeNull();
    expect(bucketConfigFromEnv({ BUCKET_ENDPOINT: "https://example.invalid", BUCKET_REGION: "r", BUCKET_NAME: "b", BUCKET_ACCESS_KEY_ID: "k", BUCKET_SECRET_ACCESS_KEY: "s" })).not.toBeNull();
  });

  it("copies new objects, skips ones already there, and re-copies one that changed", async () => {
    const source = new MemoryStorage();
    const dest = new MemoryStorage();
    await put(source, "projects/p1/f1", "first");
    await put(source, "projects/p1/f2", "second");

    expect(await runBackup(source, dest)).toEqual({ ran: true, copied: 2, skipped: 0, failed: 0 });
    expect(await text(dest, "projects/p1/f1")).toBe("first");
    expect((await dest.head("projects/p1/f1"))?.contentType).toBe("text/plain");

    expect(await runBackup(source, dest)).toEqual({ ran: true, copied: 0, skipped: 2, failed: 0 });

    await new Promise((r) => setTimeout(r, 5));
    await put(source, "projects/p1/f2", "second, changed");
    await put(source, "projects/p2/f3", "third");
    expect(await runBackup(source, dest)).toEqual({ ran: true, copied: 2, skipped: 1, failed: 0 });
    expect(await text(dest, "projects/p1/f2")).toBe("second, changed");
    expect(await text(dest, "projects/p2/f3")).toBe("third");

    const rows = await events(3);
    expect(rows.map((r) => r.level)).toEqual(["info", "info", "info"]);
  });

  it("never deletes from the backup when a file is removed from the CRM", async () => {
    const source = new MemoryStorage();
    const dest = new MemoryStorage();
    await put(source, "projects/p1/f1", "keep me");
    await runBackup(source, dest);
    await source.delete("projects/p1/f1");
    await runBackup(source, dest);
    expect(await text(dest, "projects/p1/f1")).toBe("keep me");
  });

  it("counts a failed copy, logs it, and carries on with the rest", async () => {
    const source = new MemoryStorage();
    const dest = new MemoryStorage();
    await put(source, "projects/p1/f1", "one");
    await put(source, "projects/p1/f2", "two");
    const realPut = dest.put.bind(dest);
    dest.put = async (key, body, options) => {
      if (key.endsWith("f1")) { for await (const _ of body) void _; throw new Error("destination refused"); }
      return realPut(key, body, options);
    };
    expect(await runBackup(source, dest)).toEqual({ ran: true, copied: 1, skipped: 0, failed: 1 });
    const rows = await events(2);
    expect(rows.map((r) => r.level).sort()).toEqual(["error", "warn"]);
    expect(rows.some((r) => r.level === "error" && /f1/.test(r.message))).toBe(true);
  });

  it("writes an error event, and rethrows, when the source cannot even be listed", async () => {
    const source = new MemoryStorage();
    source.list = async () => { throw new Error("list refused"); };
    await expect(runBackup(source, new MemoryStorage())).rejects.toThrow("list refused");
    const rows = await events(1);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ level: "error", source: "commercial", message: "The nightly backup failed before it finished." });
    expect(rows[0].detailsJson).toContain("list refused");
    // The run is over, so the next night's backup is not blocked by the failed one.
    const next = await runBackup(new MemoryStorage(), new MemoryStorage());
    expect(next.ran).toBe(true);
  });

  it("runs once at a time: a second backup started while one is running does not start", async () => {
    const source = new MemoryStorage();
    await put(source, "projects/p1/f1", "one");
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const realList = source.list.bind(source);
    source.list = async (prefix) => { await gate; return realList(prefix); };
    const dest = new MemoryStorage();
    const first = runBackup(source, dest);
    const second = await runBackup(source, dest);
    expect(second).toEqual({ ran: false, copied: 0, skipped: 0, failed: 0 });
    release();
    expect(await first).toEqual({ ran: true, copied: 1, skipped: 0, failed: 0 });
    const rows = await events(2);
    expect(rows.some((r) => r.level === "warn" && /already running/.test(r.message))).toBe(true);
  });
});

describe("the queues", () => {
  it("make the backup a singleton with a 6-hour expiry and no automatic retry, and give a file check 3 minutes", () => {
    expect(QUEUE_OPTIONS[QUEUE_BACKUP]).toMatchObject({ policy: "singleton", expireInSeconds: 6 * 60 * 60, retryLimit: 0 });
    expect(BACKUP_EXPIRE_SECONDS).toBe(21600);
    expect(QUEUE_OPTIONS[QUEUE_FILE_CHECK]).toMatchObject({ expireInSeconds: 180 });
    expect(FILE_CHECK_EXPIRE_SECONDS).toBe(180);
    expect(QUEUE_OPTIONS[QUEUE_SWEEP]).toMatchObject({ policy: "singleton", retryLimit: 0 });
    for (const name of COMMERCIAL_QUEUES) expect(QUEUE_OPTIONS[name].name).toBe(name);
  });
});
