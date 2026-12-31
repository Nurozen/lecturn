// Capture-only (not for merge), F9: loaded into every Node process of a part, works in the showcase servers only.
// Each server writes the time once a second. A gap here and in host-seconds.txt at the same moment is the Mac, not the app.
import { appendFileSync } from "node:fs";
import { join } from "node:path";

if (process.env.F9_DIR && process.argv[1]?.endsWith("apps/server/src/bin.ts") && process.argv[2] === "serve") {
  const file = join(process.env.F9_DIR, `server-seconds-${process.argv[process.argv.indexOf("--port") + 1]}.txt`);
  setInterval(() => {
    try { appendFileSync(file, `${new Date().toISOString().slice(11, 23)}\n`); } catch { /* the folder is gone: the part has ended */ }
  }, 1_000).unref();
}
