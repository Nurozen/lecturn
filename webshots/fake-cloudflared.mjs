// Local stand-in for cloudflared: no network. Serves /ready and /config the way the real metrics server does.
import * as http from "node:http";
if (process.argv.includes("version")) { console.log("cloudflared version 2026.10.4 (built 2026-10-01)"); process.exit(0); }
const s = http.createServer((q, r) => { r.setHeader("content-type", "application/json"); if (q.url === "/ready") return r.end(JSON.stringify({ status: 200, readyConnections: 4 }));
  if (q.url === "/config") return r.end(JSON.stringify({ version: 1, config: { ingress: [{ hostname: process.env.TB_GUEST_HOST, service: process.env.TB_ORIGIN }, { service: "http_status:404" }] } })); r.statusCode = 404; r.end("{}"); });
s.listen(0, "127.0.0.1", () => { console.error(`2026-12-28T00:00:00Z INF Starting metrics server on 127.0.0.1:${s.address().port}/metrics`); console.error("2026-12-28T00:00:00Z INF Registered tunnel connection connIndex=0 protocol=quic"); });
for (const x of ["SIGTERM", "SIGINT"]) process.on(x, () => process.exit(0));
