// randomkills.mjs <home> <reference home> <longest wait in ms>: SIGKILL from outside at a changing moment, until the
// upgrade gets through; then the same comparison as kills.mjs does.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { TREES, columnsOf, contentOf, countsOf, dbOf, envOf, hash, here, integrity, ledgerOf, say, schemaOf, sleep } from "./lib.mjs";
const [name, reference, longest] = process.argv.slice(2);
const path = dbOf(name), at = [];
let tries = 0, done;
for (; tries < 60 && !done; tries++) {
  const child = spawn(process.execPath, ["--import", join(here, "from-tree.mjs"), join(here, "open.mjs"), path], { env: { ...envOf(name), TREE: TREES.head }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", over = false; child.stdout.on("data", (part) => { out += part; });
  const end = new Promise((resolve) => child.on("close", () => { over = true; resolve(); }));
  // The wait grows from a third of a second; a step of its own every time, so that each kill lands elsewhere.
  await Promise.race([end, sleep(Math.min(Number(longest), 320 + tries * 137))]);
  if (!over) child.kill("SIGKILL");
  await end;
  const line = out.split("\n").find((text) => text.startsWith("OPEN "));
  if (line) done = line; else at.push(ledgerOf(path).at(-1).id);
}
const every = Object.fromEntries(Object.entries(columnsOf(dbOf(reference))).filter(([table]) => table !== "effect_sql_migrations"));
const a = contentOf(path, every), b = contentOf(dbOf(reference), every);
say(name, "random kills:", at.length, "; ledger after each:", at.join(","), ";", done);
say("  integrity", integrity(path), "; schema same", hash(schemaOf(path).join()) === hash(schemaOf(dbOf(reference)).join()), "; counts same", JSON.stringify(countsOf(path)) === JSON.stringify(countsOf(dbOf(reference))), "; tables with other content:", Object.keys(every).filter((table) => a[table] !== b[table]).join(", ") || "none");
