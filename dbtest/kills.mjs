// kills.mjs <home> <reference home>: ends the upgrade inside every migration at four points, each time opens again,
// and compares the end with an upgrade of the same database that nobody interrupted.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { TREES, contentOf, countsOf, dbOf, envOf, guardDisk, hash, here, integrity, ledgerOf, load, open, say, schemaOf } from "./lib.mjs";
const [name, reference] = process.argv.slice(2);
const path = dbOf(name);
guardDisk(Number(process.env.NEED_GB ?? 0.6));
const start = ledgerOf(path).at(-1).id;
const run = (at) => spawnSync(process.execPath, ["--require", join(here, "kill.cjs"), "--import", join(here, "from-tree.mjs"), join(here, "open.mjs"), path], { env: { ...envOf(name), TREE: TREES.head, ...(at ? { KILL_AT: at } : {}) }, encoding: "utf8" });
const quick = () => { if (process.env.QUICK === "0") return "ok"; const db = open(path); try { return db.prepare("PRAGMA quick_check").get().quick_check; } finally { db.close(); } };
let kills = 0; const problems = []; const skipped = []; const marks = new Set();
const last = Number(process.env.LAST ?? 137);
for (let id = start + 1; id <= last; id++) {
  for (const point of (process.env.POINTS ?? "a,m,b,c").split(",")) {
    const result = run(`${id}:${point}`);
    const head = ledgerOf(path).at(-1).id;
    if (result.signal !== "SIGKILL") { skipped.push(`${id}:${point} not reached (${result.status})`); if (head >= id) { skipped.push(`${id} ran without ${point}`); break; } continue; }
    kills++;
    if (/nothing-to-do/.test(result.stderr)) skipped.push(`${id} changed nothing here`);
    const expected = point === "c" ? id : id - 1;
    if (head !== expected) problems.push(`${id}:${point} ledger at ${head}, expected ${expected}`);
    const check = quick();
    if (check !== "ok") problems.push(`${id}:${point} ${check}`);
    const row = ledgerOf(path).find((entry) => entry.id === 111);
    if (row) marks.add(row.at);
  }
}
const end = run();
say(name, "from", start, ":", kills, "kills;", "last opening", end.stdout.split("\n").findLast((line) => line.startsWith("OPEN")));
say(" not reached:", skipped.join("; ") || "none");
say(" problems:", problems.join("; ") || "none");
say(" row 111 written once:", marks.size === 1, [...marks].join(","), "; still", ledgerOf(path).find((entry) => entry.id === 111)?.at);
const other = dbOf(reference), columns = load(`${reference}-upgrade.json`);
const names = Object.keys(countsOf(other)).filter((table) => table !== "effect_sql_migrations");
const db = open(other); const every = Object.fromEntries(names.filter((table) => table !== "orchestration_v2_message_search").map((table) => [table, db.prepare("SELECT name FROM pragma_table_info(?)").all(table).map((row) => row.name)])); db.close();
const a = contentOf(path, every), b = contentOf(other, every);
say(" integrity", integrity(path), "; schema same as uninterrupted:", hash(schemaOf(path).join("\n")) === hash(schemaOf(other).join("\n")));
say(" counts same:", JSON.stringify(countsOf(path)) === JSON.stringify(countsOf(other)), "; tables with other content:", names.filter((table) => a[table] !== b[table]).join(", ") || "none");
