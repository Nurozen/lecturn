// Refuses every proxied request and writes down which outside host was asked for. usage: node refuse.mjs <port> <file>
import * as http from "node:http"; import * as fs from "node:fs"; const [port, file] = process.argv.slice(2); fs.writeFileSync(file, "");
const s = http.createServer((q, r) => { fs.appendFileSync(file, `HTTP ${q.method} ${String(q.url).split("?")[0]}\n`); r.writeHead(502); r.end(); }); s.on("connect", (q, sock) => { fs.appendFileSync(file, `CONNECT ${q.url}\n`); sock.end("HTTP/1.1 502 Refused\r\n\r\n"); sock.on("error", () => {}); });
s.listen(Number(port), "127.0.0.1", () => console.log("refusing on", port));
