import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createHealthServer } from "../src/commercial/worker/health";

/** The worker answers the repo's railway.json health check: 503 before pg-boss and the queues are ready, 200 after, 404 elsewhere. */
let server: ReturnType<typeof createHealthServer> | null = null;
afterEach(async () => {
  const s = server;
  server = null;
  if (s) await new Promise<void>((resolve) => s.close(() => resolve()));
});

async function start(isReady: () => boolean): Promise<string> {
  server = createHealthServer(isReady);
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

describe("commercial worker /healthz", () => {
  it("answers 503 before ready and 200 after, on the same server", async () => {
    let ready = false;
    const base = await start(() => ready);
    const before = await fetch(`${base}/healthz`);
    expect(before.status).toBe(503);
    expect(await before.json()).toEqual({ ok: false });
    ready = true;
    const after = await fetch(`${base}/healthz`);
    expect(after.status).toBe(200);
    expect(await after.json()).toEqual({ ok: true, worker: true });
  });

  it("answers 404 for every other path and method", async () => {
    const base = await start(() => true);
    expect((await fetch(`${base}/`)).status).toBe(404);
    expect((await fetch(`${base}/api/projects`)).status).toBe(404);
    expect((await fetch(`${base}/healthz`, { method: "POST" })).status).toBe(404);
  });
});
