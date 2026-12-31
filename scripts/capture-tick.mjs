// Capture-only (not for merge), F9: loaded into every Node process of a part, works in the showcase servers only.
// Each server writes the time once a second. A gap here and in host-seconds.txt at the same moment is the Mac, not the app.
// It also writes every WebSocket: opened, bytes in and out once a second while they change, closed with its age,
// and the steps of each pairing: asked, answered with which status after how long. No codes, tokens or addresses.
import { appendFileSync } from "node:fs";
import { Server } from "node:http";
import { join } from "node:path";

if (process.env.F9_DIR && process.argv[1]?.endsWith("apps/server/src/bin.ts") && process.argv[2] === "serve") {
  const port = process.argv[process.argv.indexOf("--port") + 1];
  const now = () => new Date().toISOString().slice(11, 23);
  const write = (name, line) => {
    try { appendFileSync(join(process.env.F9_DIR, `${name}-${port}.txt`), `${now()}${line}\n`); } catch { /* the folder is gone: the part has ended */ }
  };
  // The steps of a pairing, in their order: who are you, hand in the one-time code, session, a ticket for the WebSocket.
  const STEPS = {
    "/.well-known/lecturn/environment": "descriptor",
    "/oauth/token": "code-for-token",
    "/api/auth/session": "session",
    "/api/auth/websocket-ticket": "socket-ticket",
    "/api/auth/websocket-ticket/rpc": "socket-ticket-rpc",
  };
  const live = new Map();
  const emit = Server.prototype.emit;
  Server.prototype.emit = function (event, ...args) {
    if (event === "upgrade") {
      const socket = args[1];
      const from = socket.remotePort;
      const start = Date.now();
      live.set(socket, { from, last: "" });
      write("server-sockets", ` OPEN from ${from}`);
      socket.once("end", () => write("server-sockets", ` the client's end arrived, from ${from} (who closed first is not told)`));
      socket.once("close", () => {
        live.delete(socket);
        write("server-sockets", ` CLOSED from ${from} after ${((Date.now() - start) / 1000).toFixed(1)} s, in ${socket.bytesRead} out ${socket.bytesWritten} bytes`);
      });
    }
    if (event === "request") {
      const [request, response] = args;
      const step = STEPS[String(request.url).split("?")[0]]; // only these fixed names are written, never an address or a header
      if (step) {
        const from = request.socket.remotePort;
        const start = Date.now();
        let answered = false;
        write("server-pairing", ` ${step} ASKED from ${from}`);
        response.once("finish", () => { answered = true; write("server-pairing", ` ${step} ANSWERED ${response.statusCode} after ${Date.now() - start} ms, to ${from}`); });
        response.once("close", () => { if (!answered) write("server-pairing", ` ${step} CLIENT GONE before the answer, after ${Date.now() - start} ms, ${from}`); });
      }
    }
    return emit.call(this, event, ...args);
  };
  setInterval(() => {
    write("server-seconds", "");
    for (const [socket, entry] of live) {
      const bytes = `in ${socket.bytesRead} out ${socket.bytesWritten}`;
      if (bytes !== entry.last) write("server-sockets", ` from ${entry.from} ${bytes}`);
      entry.last = bytes;
    }
  }, 1_000).unref();
}
