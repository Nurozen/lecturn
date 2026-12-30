// upgrade.mjs <home> [tree]: opens a home's database with a version's own database layer, twice, and compares what was there before.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { readdirSync, statSync, existsSync } from "node:fs";
import { TREES, columnsOf, contentOf, countsOf, dbBytes, dbOf, envOf, freeGb, guardDisk, hash, here, integrity, ledgerOf, save, say, schemaOf } from "./lib.mjs";

const [name, tree = "head"] = process.argv.slice(2);
const path = dbOf(name);
guardDisk(Number(process.env.NEED_GB ?? 0.6));
const temp = envOf(name).TMPDIR;
const folderBytes = (dir) => existsSync(dir) ? readdirSync(dir).reduce((sum, file) => { try { return sum + statSync(join(dir, file)).size; } catch { return sum; } }, 0) : 0;
export const openWith = async (extra = {}) => {
  let peak = 0, lowest = freeGb(), out = "";
  const child = spawn(process.execPath, ["--import", join(here, "from-tree.mjs"), join(here, "open.mjs"), path], { env: { ...envOf(name), TREE: TREES[tree], ...extra } });
  child.stdout.on("data", (part) => { out += part; });
  child.stderr.on("data", (part) => { out += part; });
  const timer = setInterval(() => { peak = Math.max(peak, dbBytes(path) + folderBytes(temp)); lowest = Math.min(lowest, freeGb()); if (lowest < Number(process.env.MIN_FREE_GB ?? 15)) child.kill("SIGKILL"); }, 20);
  const exit = await new Promise((resolve) => child.on("close", (code, signal) => resolve(code ?? signal)));
  clearInterval(timer);
  const line = out.split("\n").findLast((text) => text.startsWith("OPEN "));
  return { exit, ...(line ? JSON.parse(line.slice(5)) : { out: out.slice(-2000) }), peakMB: Math.round(peak / 1e6), freeGb: Number(lowest.toFixed(1)), log: out };
};
const columns = columnsOf(path);
const before = { MB: Math.round(dbBytes(path) / 1e6), counts: countsOf(path), content: contentOf(path, columns), ledger: ledgerOf(path) };
const first = await openWith();
save(`${name}-open1.log`, first.log);
const firstLedger = ledgerOf(path);
await new Promise((resolve) => setTimeout(resolve, 1100));
const second = await openWith();
save(`${name}-open2.log`, second.log);
const after = { MB: Math.round(dbBytes(path) / 1e6), counts: countsOf(path), content: contentOf(path, columns), ledger: ledgerOf(path) };
const brief = ({ log, ...rest }) => JSON.stringify(rest);
say(name, "with", tree, "size before", before.MB, "MB, after", after.MB, "MB");
say(" first opening ", brief(first));
say(" second opening", brief(second));
say(" ledger", before.ledger.at(-1).id, "->", after.ledger.at(-1).id, "of", after.ledger.length, "; second opening changed the ledger:", JSON.stringify(firstLedger) !== JSON.stringify(after.ledger));
say(" row 111", JSON.stringify(after.ledger.filter((row) => row.id === 111)));
say(" integrity", integrity(path), "; schema", hash(schemaOf(path).join("\n")));
const lost = [], grew = [], changed = [], added = [];
for (const [table, n] of Object.entries(before.counts)) {
  if (!(table in after.counts)) lost.push(`${table}: table gone (${n} rows)`);
  else if (after.counts[table] < n) lost.push(`${table}: ${n} -> ${after.counts[table]}`);
  else if (after.counts[table] > n) grew.push(`${table}: ${n} -> ${after.counts[table]}`);
  else if (before.content[table] !== after.content[table]) changed.push(table);
}
for (const [table, n] of Object.entries(after.counts)) if (!(table in before.counts)) added.push(`${table}(${n})`);
say(" tables that lost rows:", lost.join("; ") || "none");
say(" tables with more rows:", grew.join("; ") || "none");
say(" same count, other values in old columns:", changed.join(", ") || "none");
say(" new tables:", added.join(" "));
const dropped = Object.entries(columns).flatMap(([table, names]) => { const now = columnsOf(path)[table] ?? []; return names.filter((column) => !now.includes(column)).map((column) => `${table}.${column}`); });
say(" columns gone:", dropped.join(", ") || "none");
save(`${name}-upgrade.json`, { before, after, first: { ...first, log: undefined }, second: { ...second, log: undefined }, lost, grew, changed, added });
save(`${name}-schema.txt`, schemaOf(path).join("\n---\n"));
