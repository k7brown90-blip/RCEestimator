/**
 * The commercial module's job queue (build plan M1): pg-boss on the existing Postgres (DATABASE_URL). pg-boss keeps its own
 * `pgboss` schema, created when it starts - it is not in Prisma.
 *
 * Two sides, one interface:
 *   - The web program only SENDS (`getQueue().send`). It starts pg-boss without its supervisor or scheduler, so it never
 *     does the worker's housekeeping.
 *   - The worker (worker/main.ts) starts pg-boss fully, registers the handlers and the nightly backup schedule.
 *
 * Tests install an InMemoryQueue and never touch pg-boss.
 */
import PgBoss from "pg-boss";
import { FILE_CHECK_EXPIRE_SECONDS } from "../../shared/commercial/constants";
import { NECA_IMPORT_EXPIRE_SECONDS } from "../../shared/commercial/neca";

/** The job names. A name is also the pg-boss queue name. */
export const QUEUE_FILE_CHECK = "commercial.file.check";
export const QUEUE_BACKUP = "commercial.storage.backup";
export const QUEUE_SWEEP = "commercial.sweep";
/** M2: reading a NECA edition's PDF into labor units (necaImport.ts). */
export const QUEUE_NECA_IMPORT = "commercial.neca.import";
export const COMMERCIAL_QUEUES = [QUEUE_FILE_CHECK, QUEUE_BACKUP, QUEUE_SWEEP, QUEUE_NECA_IMPORT] as const;

/** A full copy of every file to the backup location can take hours; this is how long pg-boss lets one run before it calls it stuck. */
export const BACKUP_EXPIRE_SECONDS = 6 * 60 * 60;

/**
 * How each queue behaves (review fixes 2b and 4):
 *   - a file check is given 3 minutes, then retried (twice);
 *   - the backup is "singleton" (never two running at once, however it was started), is given 6 hours, and is never retried
 *     automatically - a failed copy waits for the next night rather than overlapping a second one;
 *   - the sweep is singleton too and short;
 *   - a NECA import is singleton (one parse at a time), is given 30 minutes and is never retried.
 * Applied when each queue is created, in the web program and the worker alike, so they agree.
 */
export const QUEUE_OPTIONS: Record<(typeof COMMERCIAL_QUEUES)[number], PgBoss.Queue> = {
  [QUEUE_FILE_CHECK]: { name: QUEUE_FILE_CHECK, expireInSeconds: FILE_CHECK_EXPIRE_SECONDS, retryLimit: 2, retryDelay: 15 },
  [QUEUE_BACKUP]: { name: QUEUE_BACKUP, policy: "singleton", expireInSeconds: BACKUP_EXPIRE_SECONDS, retryLimit: 0 },
  [QUEUE_SWEEP]: { name: QUEUE_SWEEP, policy: "singleton", expireInSeconds: 5 * 60, retryLimit: 0 },
  // One import at a time (a 500-page parse is memory-heavy), given 30 minutes, never retried: a failed import is settled on screen
  // and the person discards it and imports again - a retry could not change a settled job anyway (jobs.ts).
  [QUEUE_NECA_IMPORT]: { name: QUEUE_NECA_IMPORT, policy: "singleton", expireInSeconds: NECA_IMPORT_EXPIRE_SECONDS, retryLimit: 0 },
};

export async function ensureQueues(boss: PgBoss): Promise<void> {
  for (const name of COMMERCIAL_QUEUES) await boss.createQueue(name, QUEUE_OPTIONS[name]);
}

export interface JobQueue {
  send(name: string, data: Record<string, unknown>): Promise<void>;
}

/** Collects what was sent; a test can read `sent`, or `drain` to run each message through a handler as the worker would. */
export class InMemoryQueue implements JobQueue {
  readonly sent: Array<{ name: string; data: Record<string, unknown> }> = [];
  /** Set to make `send` fail, for the "queue is down" path. */
  failWith: Error | null = null;

  async send(name: string, data: Record<string, unknown>): Promise<void> {
    if (this.failWith) throw this.failWith;
    this.sent.push({ name, data });
  }

  async drain(handlers: Record<string, (data: Record<string, unknown>) => Promise<void>>): Promise<number> {
    let ran = 0;
    while (this.sent.length > 0) {
      const next = this.sent.shift()!;
      const handler = handlers[next.name];
      if (handler) {
        await handler(next.data);
        ran += 1;
      }
    }
    return ran;
  }
}

class PgBossQueue implements JobQueue {
  private starting: Promise<PgBoss> | null = null;

  private boss(): Promise<PgBoss> {
    if (!this.starting) {
      this.starting = (async () => {
        const boss = createBoss({ sendOnly: true });
        boss.on("error", (err) => console.error("[commercial-queue]", err));
        await boss.start();
        await ensureQueues(boss);
        return boss;
      })().catch((err) => {
        this.starting = null; // try again on the next send
        throw err;
      });
    }
    return this.starting;
  }

  async send(name: string, data: Record<string, unknown>): Promise<void> {
    const boss = await this.boss();
    const options: PgBoss.SendOptions =
      name === QUEUE_FILE_CHECK ? { retryLimit: 2, retryDelay: 15, expireInSeconds: FILE_CHECK_EXPIRE_SECONDS }
      : name === QUEUE_NECA_IMPORT ? { retryLimit: 0, expireInSeconds: NECA_IMPORT_EXPIRE_SECONDS }
      : {};
    await boss.send(name, data, options);
  }
}

/** One place that builds a PgBoss, so the web and the worker agree on the connection and the schema. */
export function createBoss(options: { sendOnly?: boolean } = {}): PgBoss {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is not set.");
  return new PgBoss({
    connectionString,
    schema: "pgboss",
    max: options.sendOnly ? 2 : 4,
    ...(options.sendOnly ? { supervise: false, schedule: false } : {}),
  });
}

let override: JobQueue | null | undefined;
let real: JobQueue | null = null;

export function setQueueForTests(queue: JobQueue | null | undefined): void {
  override = queue;
}

export function getQueue(): JobQueue {
  if (override) return override;
  if (!real) real = new PgBossQueue();
  return real;
}
