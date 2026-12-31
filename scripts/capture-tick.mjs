// Capture-only (not for merge), F9: loaded into every Node process of a part, works in the showcase servers only.
// Each server writes the time once a second. A gap here and in host-seconds.txt at the same moment is the Mac, not the app.
// It also writes every WebSocket: opened, bytes in and out once a second while they change, closed with its age.
import { appendFileSync } from "node:fs";
import { Server } from "node:http";
import { join } from "node:path";

if (process.env.F9_DIR && process.argv[1]?.endsWith("apps/server/src/bin.ts") && process.argv[2] === "serve") {
  const port = process.argv[process.argv.indexOf("--port") + 1];
  const now = () => new Date().toISOString().slice(11, 23);
  const write = (name, line) => {
    try { appendFileSync(join(process.env.F9_DIR, `${name}-${port}.txt`), `${now()}${line}\n`); } catch { /* the folder is gone: the part has ended */ }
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
