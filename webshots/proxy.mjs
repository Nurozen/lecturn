// Logging reverse proxy (http or https) to the fixture server. Host and Origin kept; every HTTP response body is written to `file`.
import * as http from "node:http"; import * as https from "node:https"; import * as net from "node:net"; import * as fs from "node:fs";
export function proxy({ port, target, file, tls }) { fs.writeFileSync(file, "");
  const redact = (u) => u.replace(/(wsTicket|token|ticket)=[^&]+/gi, "$1=REDACTED");
  const h = (req, res) => { const headers = { ...req.headers }; delete headers["accept-encoding"]; const reqB = []; const r = http.request({ host: "127.0.0.1", port: target, method: req.method, path: req.url, headers }, (b) => { res.writeHead(b.statusCode, b.headers); const chunks = []; b.on("data", (c) => { chunks.push(c); res.write(c); });
      let done = false; const end = () => { if (done) return; done = true; res.end(); const text = Buffer.concat(chunks).toString("utf8"); const ct = b.headers["content-type"] ?? ""; const asset = /javascript|css|font|wasm|image/.test(ct) || req.url.startsWith("/assets/"); fs.appendFileSync(file, JSON.stringify({ m: req.method, url: redact(req.url), status: b.statusCode, ct, csp: b.headers["content-security-policy"], xfo: b.headers["x-frame-options"], req: Buffer.concat(reqB).toString("utf8").slice(0, 3000).replace(/"credential":"[^"]+"/, '"credential":"REDACTED"'), body: asset ? undefined : text }) + "\n"); };
      b.on("end", end); b.on("close", end); b.on("error", end); res.on("close", () => { b.destroy(); end(); }); });
    r.on("error", () => { try { res.writeHead(502); res.end(); } catch {} }); req.on("data", (c) => reqB.push(c)); req.pipe(r); };
  const s = tls ? https.createServer(tls, h) : http.createServer(h);
  s.on("upgrade", (req, sock, head) => { const up = net.connect(target, "127.0.0.1", () => { up.write(`${req.method} ${req.url} HTTP/1.1\r\n` + req.rawHeaders.reduce((a, v, i) => a + (i % 2 ? `${v}\r\n` : `${v}: `), "") + "\r\n"); up.write(head); up.pipe(sock); sock.pipe(up); }); up.on("error", () => sock.destroy()); sock.on("error", () => up.destroy()); });
  return new Promise((ok) => s.listen(port, "127.0.0.1", () => ok(s))); }
