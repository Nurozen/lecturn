// erase.mjs <upgraded home>: the offline cleanup of the head (lecturn doctor --fix) with each pair of erase settings,
// on a copy each time; what is gone and what stays, against s3/purge/erase-list.md.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cli, countsOf, dbOf, here, integrity, ledgerOf, load, open, save, say } from "./lib.mjs";
import { byThread, wordsIn } from "./words.mjs";
const [name] = process.argv.slice(2);
const start = byThread(name, wordsIn(dbOf(name)));
const events = (path) => { const db = open(path); try { return Object.fromEntries(db.prepare("SELECT event_type, count(*) AS n FROM orchestration_events GROUP BY 1").all().map((row) => [row.event_type, row.n])); } finally { db.close(); } };
say(name, "words before:", JSON.stringify(Object.fromEntries(Object.entries(start).map(([key, value]) => [key, Object.values(value).reduce((a, b) => a + b, 0)]))));
const all = {};
for (const [label, extra] of Object.entries({
  "both off": {},
  "old only": { LECTURN_ERASE_OLD_DELETED_THREADS: "1" },
  "new only": { LECTURN_ERASE_NEW_DELETED_THREADS: "1" },
  both: { LECTURN_ERASE_OLD_DELETED_THREADS: "true", LECTURN_ERASE_NEW_DELETED_THREADS: "true" },
})) {
  const copy = `${name}-e`;
  spawnSync("sh", [join(here, "fresh.sh"), name, copy], { stdio: "inherit" });
  // The doctor cleans up only when it also has space to win back; without automatic shrinking it always has.
  const change = open(dbOf(copy), false);
  change.exec("PRAGMA auto_vacuum = 0; VACUUM; PRAGMA wal_checkpoint(TRUNCATE)");
  change.close();
  const path = dbOf(copy), counts = countsOf(path), before = events(path);
  const doctor = cli("head", copy, ["doctor", "--fix"], { extra, allowFailure: true });
  save(`${name}-doctor-${label.replace(" ", "-")}.txt`, doctor.out + doctor.err);
  const found = byThread(name, wordsIn(path)), after = countsOf(path), later = events(path);
  say(`== ${label}: doctor exit ${doctor.status}; integrity ${integrity(path)}; row 111 ${ledgerOf(path).find((row) => row.id === 111).at}`);
  for (const thread of Object.keys(start)) {
    const gone = Object.keys(start[thread]).filter((place) => !found[thread]?.[place]);
    const kept = Object.keys(found[thread] ?? {});
    say(`  ${thread}: gone from ${gone.length} places, still in ${kept.length}`);
    if (gone.length) say(`    gone : ${gone.map((place) => place.replace("orchestration_v2_", "o2_")).join(", ")}`);
    if (gone.length && kept.length) say(`    stays: ${kept.map((place) => `${place.replace("orchestration_v2_", "o2_")}(${found[thread][place]})`).join(", ")}`);
  }
  say("  rows:", Object.keys(counts).filter((table) => counts[table] !== after[table]).map((table) => `${table} ${counts[table]}->${after[table] ?? "gone"}`).join("; ") || "no table changed");
  say("  events:", Object.keys(before).filter((type) => before[type] !== later[type]).map((type) => `${type} ${before[type]}->${later[type] ?? 0}`).join("; "));
  const raw = readFileSync(path).toString("latin1");
  const words = load(`${name}-words.json`);
  const inFile = new Set(raw.match(/zq[A-Za-z0-9]+?z/g) ?? []), inRows = wordsIn(path);
  say("  words in the file's bytes but in no row (free pages, search index):", [...inFile].filter((word) => !inRows.has(word) && words.some((entry) => entry.word === word)).length);
  all[label] = { found, rows: after };
}
save(`${name}-erase.json`, { start, all });
