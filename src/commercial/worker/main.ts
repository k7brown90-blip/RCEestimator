// The worker service's start command is `npm run worker`; it answers /healthz for the repo's railway.json health check.
/**
 * The commercial worker (build plan M1, E11): a second Railway service built from this repo, started with `npm run worker`.
 * It runs pg-boss jobs against the same Postgres:
 *   - commercial.file.check - open an uploaded PDF and count its pages (jobs.ts runFileCheck)
 *   - commercial.neca.import - read a NECA edition's PDF into staged labor units (necaImport.ts)
 *   - commercial.storage.backup - the nightly copy to the backup location (backup.ts), on a schedule; one at a time, never retried
 *   - commercial.sweep - every few minutes, fails checks stuck running/queued and aborts uploads untouched for 24 hours (sweep.ts)
 *
 * It must NOT import src/app.ts or src/server.ts (that would start the web server and the CRM's cron jobs), and it never
 * runs `prisma migrate deploy` or the seed - the web service's `npm start` owns those. It only needs DATABASE_URL.
 */
import type http from "node:http";
import { runBackup } from "../backup";
import { markFailed, runFileCheck } from "../jobs";
import { runNecaImport } from "../necaImport";
import { BACKUP_EXPIRE_SECONDS, createBoss, ensureQueues, QUEUE_BACKUP, QUEUE_FILE_CHECK, QUEUE_NECA_IMPORT, QUEUE_SWEEP } from "../queue";
import { sweepStaleWork } from "../sweep";
import { getBackupStorage, getStorage, STORAGE_NOT_SET_UP_MESSAGE } from "../storage";
import { logSystemEvent } from "../../services/systemEvents";
import { createHealthServer } from "./health";

/** The nightly copy runs at 3:00 in the morning, shop time. */
const BACKUP_CRON = "0 3 * * *";
const BACKUP_TIMEZONE = "America/Chicago";
/** Every 5 minutes. */
const SWEEP_CRON = "*/5 * * * *";

type Delivered = { data?: Record<string, unknown> } | Array<{ data?: Record<string, unknown> }>;

function jobsOf(delivered: Delivered): Array<{ data?: Record<string, unknown> }> {
  return Array.isArray(delivered) ? delivered : [delivered];
}

export async function startWorker(): Promise<{ stop: () => Promise<void> }> {
  const boss = createBoss();
  boss.on("error", (err) => console.error("[commercial-worker]", err));
  await boss.start();
  await ensureQueues(boss);

  await boss.work(QUEUE_FILE_CHECK, async (delivered: Delivered) => {
    for (const job of jobsOf(delivered)) {
      const jobId = typeof job.data?.jobId === "string" ? job.data.jobId : null;
      if (!jobId) continue;
      const storage = getStorage();
      if (!storage) {
        // runFileCheck needs a storage; without one the check cannot run, so say so on the job's row.
        await markFailed(jobId, STORAGE_NOT_SET_UP_MESSAGE);
        continue;
      }
      await runFileCheck(jobId, storage);
    }
  });

  await boss.work(QUEUE_NECA_IMPORT, async (delivered: Delivered) => {
    for (const job of jobsOf(delivered)) {
      const jobId = typeof job.data?.jobId === "string" ? job.data.jobId : null;
      if (!jobId) continue;
      const storage = getStorage();
      if (!storage) {
        await markFailed(jobId, STORAGE_NOT_SET_UP_MESSAGE);
        continue;
      }
      await runNecaImport(jobId, storage);
    }
  });

  await boss.work(QUEUE_BACKUP, async () => {
    await runBackup(getStorage(), getBackupStorage());
  });
  // Singleton queue + 6-hour expiry + no retry: a long copy is never overlapped by a second one (review fix 4).
  await boss.schedule(QUEUE_BACKUP, BACKUP_CRON, {}, { tz: BACKUP_TIMEZONE, retryLimit: 0, expireInSeconds: BACKUP_EXPIRE_SECONDS });

  await boss.work(QUEUE_SWEEP, async () => {
    try {
      const summary = await sweepStaleWork(getStorage());
      if (summary.runningFailed + summary.queuedFailed + summary.uploadsAborted + (summary.orphansRemoved ?? 0) > 0) {
        logSystemEvent("warn", "commercial", `Sweep: ${summary.runningFailed} stuck checks and ${summary.queuedFailed} unstarted checks failed, ${summary.uploadsAborted} abandoned uploads aborted, ${summary.orphansRemoved ?? 0} orphaned NECA PDFs removed.`);
      }
    } catch (err) {
      logSystemEvent("error", "commercial", "The sweep for stuck jobs failed.", { error: err });
      throw err;
    }
  });
  await boss.schedule(QUEUE_SWEEP, SWEEP_CRON, {}, { retryLimit: 0, expireInSeconds: 5 * 60 });

  console.log("[commercial-worker] ready");
  return { stop: () => boss.stop({ graceful: true, timeout: 30_000 }) };
}

// Run when started as a program (`node dist/src/commercial/worker/main.js`), not when imported by a test.
if (require.main === module) {
  // Answers GET /healthz: 503 until pg-boss has started and the queues exist, then 200.
  let ready = false;
  const health: http.Server = createHealthServer(() => ready);
  health.listen(Number(process.env.PORT) || 8080);
  startWorker()
    .then((worker) => {
      ready = true;
      const shutdown = () => {
        health.close();
        worker.stop().finally(() => process.exit(0));
      };
      process.once("SIGTERM", shutdown);
      process.once("SIGINT", shutdown);
    })
    .catch((err) => {
      console.error("[commercial-worker] could not start:", err);
      logSystemEvent("error", "commercial-worker", "The commercial worker could not start.", { error: err });
      // logSystemEvent writes in the background; give it a moment before the process ends.
      setTimeout(() => process.exit(1), 1500);
    });
}
