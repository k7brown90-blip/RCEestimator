import { randomUUID } from "node:crypto";
import request from "supertest";
import type { Express } from "express";
import type { NecaPageText } from "../../src/commercial/neca/parse";
import { runNecaImport } from "../../src/commercial/necaImport";
import { InMemoryQueue, QUEUE_NECA_IMPORT } from "../../src/commercial/queue";
import type { MemoryStorage } from "../../src/commercial/storage";
import { SyntheticPage } from "../fixtures/neca-synthetic/pageBuilder";
import { bearer } from "./commercialFixture";

/**
 * Synthetic NECA pages and the one way tests import them: the real upload routes (start, parts, complete) with a made-up
 * "PDF", then the import job run the way the worker runs it, with the pages handed in instead of read by pdf.js.
 * Every item name and number here is invented.
 */

/** Division 26 and 27 sections and a Division 91 one; a repeated key; a per-hundred row; every row has all three hours. */
export function cleanPages(): NecaPageText[] {
  const p26 = new SyntheticPage(100, { division: 26, divisionTitle: "Imaginary Power" })
    .section("26 05 33: Sprocket Raceways")
    .heading("Sprocket Tube")
    .row("1/2-inch", ["1.00", "1.20", "1.40"], "E")
    .row("3/4-inch", ["1.25", "1.50", "1.75"], "C")
    .row("1-inch", ["12.00", "15.00", "18.00"], "M")
    .row("3/4-inch", ["2.00", "2.40", "2.80"], "C")
    .build();
  const p27 = new SyntheticPage(101, { division: 27, divisionTitle: "Imaginary Signals" })
    .section("27 05 00: Whistle Cabling")
    .heading("Whistle Cable")
    .row("3/4-inch", ["0.10", "0.12", "0.14"], "E")
    .row("1-inch", ["0.20", "0.24", "0.28"], "E")
    .build();
  const p91 = new SyntheticPage(102, { division: 91, divisionTitle: "Imaginary Works" })
    .section("91 10 00: Gadget Work")
    .heading("Gadget Tube")
    .row("3/4-inch", ["5.00", "6.00", "7.00"], "E")
    .build();
  return [p26, p27, p91];
}

/** The same, plus a row with a blank cell and a row whose hours do not rise (so the staging report has something on those lists). */
export function messyPages(): NecaPageText[] {
  const [p26, p27, p91] = cleanPages();
  const extra = new SyntheticPage(103, { division: 26, divisionTitle: "Imaginary Power" })
    .section("26 05 34: Cog Boxes")
    .heading("Cog Box")
    .row("small", ["2.00", null, "2.50"], "E")
    .row("medium", ["3.00", "2.50", "3.50"], "E")
    .build();
  return [p26, p27, p91, extra];
}

/** A made-up file that is unique every time (its sha256 never matches another test's). */
export function fakePdf(): Buffer {
  return Buffer.from(`%PDF-1.4 synthetic ${randomUUID()} ${"x".repeat(2500)}`);
}

export interface ImportOptions {
  code?: string;
  title?: string;
  pages?: NecaPageText[];
  pdf?: Buffer;
  /** Skip running the job: the edition is left "waiting to start". */
  leaveQueued?: boolean;
}

/** Upload through the real routes, then run the queued import. Returns the final edition as GET /neca/editions/:id shows it. */
export async function importEdition(app: Express, token: string, storage: MemoryStorage, queue: InMemoryQueue, options: ImportOptions = {}) {
  const pdf = options.pdf ?? fakePdf();
  const start = await request(app)
    .post("/commercial/neca/uploads")
    .set(bearer(token))
    .send({ code: options.code ?? "SYN_TEST_1", title: options.title ?? "Synthetic Labor Units", name: "synthetic.pdf", type: "application/pdf", totalBytes: pdf.length });
  if (start.status !== 201) return { step: "start" as const, res: start };
  const { uploadId, partBytes } = start.body as { uploadId: string; partBytes: number };
  for (let n = 1, at = 0; at < pdf.length; n += 1, at += partBytes) {
    const sent = await request(app)
      .put(`/commercial/uploads/${uploadId}/parts/${n}`)
      .set(bearer(token))
      .set("Content-Type", "application/octet-stream")
      .send(pdf.subarray(at, at + partBytes));
    if (sent.status !== 200) return { step: "part" as const, res: sent };
  }
  const done = await request(app).post(`/commercial/uploads/${uploadId}/complete`).set(bearer(token));
  if (done.status !== 201) return { step: "complete" as const, res: done };
  if (!options.leaveQueued) {
    await queue.drain({
      [QUEUE_NECA_IMPORT]: async (data) => {
        await runNecaImport(String(data.jobId), storage, { extract: async () => options.pages ?? cleanPages() });
      },
    });
  }
  const edition = await request(app).get(`/commercial/neca/editions/${done.body.id}`).set(bearer(token));
  return { step: "done" as const, res: edition, uploadId, pdf };
}
