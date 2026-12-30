// older.mjs <upgraded home> <older tree>: the older program on a database the head has upgraded.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { cli, connect, countsOf, dbOf, here, integrity, ledgerOf, load, open, say, schemaOf, serve, hash } from "./lib.mjs";
const [name, tree] = process.argv.slice(2);
const copy = `${name}-o`, path = dbOf(copy);
spawnSync("sh", [join(here, "fresh.sh"), name, copy], { stdio: "inherit" });
const db = open(path, false); db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); db.close();
// In parts: a file above 2 GB does not fit one read.
const part = Buffer.alloc(8 * 1024 * 1024);
const fileHash = (file) => {
  if (!existsSync(file)) return "-";
  const sum = createHash("sha256"), fd = openSync(file, "r");
  let total = 0;
  for (let n; (n = readSync(fd, part)) > 0; total += n) sum.update(part.subarray(0, n));
  closeSync(fd);
  return total === 0 ? "-" : sum.digest("hex").slice(0, 12);
};
const bytes = () => ["", "-wal"].map((end) => fileHash(path + end)).join("/");
const state = () => ({ file: bytes(), schema: hash(schemaOf(path).join("\n")), last: ledgerOf(path).at(-1).id, counts: countsOf(path) });
const compare = (text, before) => { const after = state(); say(`  ${text}: file same ${before.file === after.file}; schema same ${before.schema === after.schema}; ledger ends at ${after.last}; rows changed: ${Object.keys(after.counts).filter((table) => before.counts[table] !== after.counts[table]).map((table) => `${table} ${before.counts[table]}->${after.counts[table]}`).join("; ") || "none"}`); };
let before = state();
for (const args of [["__service-preflight", "--database-path", path, "--launcher-protocol", tree === "main" ? "4" : "3"], ["doctor"], ["thread", "list"]]) {
  const result = cli(tree, copy, args, { allowFailure: true });
  say(tree, args.join(" "), "exit", result.status, (result.out + result.err).trim().slice(0, 900));
  compare("after it", before);
}
before = state();
const server = await serve(tree, copy, { label: `${tree}-older`, waitMs: 180_000 });
say(tree, "serve: ready", server.ready, server.readyMs, "ms; exited", JSON.stringify(server.exited()));
for (const line of server.log().split("\n").filter((text) => /diverge|unknown to this build|newer|WARN|ERROR/.test(text)).slice(0, 12)) say("   ", line.slice(0, 260));
if (server.ready) {
  const api = await connect(tree, copy, server);
  const ids = load(`${copy}-ids.json`);
  for (const [key, threadId] of Object.entries(ids.threads)) { const r = await api.call("orchestration.getThreadProjection", { threadId }); if (!r.ok) say("    does not open:", key, JSON.stringify(r.error).match(/no query solution|malformed JSON|valid JSON[^"]*|No orchestration projection/)?.[0] ?? JSON.stringify(r.error).slice(-300)); }
  api.close();
  await server.stop();
}
compare("after the server ran", before);
say("  integrity", integrity(path));
