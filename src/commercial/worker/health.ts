import http from "node:http";

/**
 * The commercial worker's health check. The repo's railway.json asks every service built from it to answer GET /healthz,
 * so the worker answers it too: 200 once pg-boss has started and the queues exist, 503 before that, 404 for any other path.
 * Plain node:http on purpose - the worker must never load Express, app.ts or server.ts.
 */
export function createHealthServer(isReady: () => boolean): http.Server {
  return http.createServer((req, res) => {
    const path = (req.url ?? "").split("?")[0];
    if (req.method === "GET" && path === "/healthz") {
      const ready = isReady();
      res.writeHead(ready ? 200 : 503, { "Content-Type": "application/json" });
      res.end(JSON.stringify(ready ? { ok: true, worker: true } : { ok: false }));
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false }));
  });
}
