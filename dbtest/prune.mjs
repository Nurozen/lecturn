// prune.mjs <upgraded home whose readers are behind>: LECTURN_PRUNE_COVERED_EVENTS off and on, through the doctor's
// offline pass and then through a server start.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { cli, connect, countsOf, dbOf, here, integrity, load, open, say, serve, sleep } from "./lib.mjs";
const [name] = process.argv.slice(2);
const look = (path) => {
  const db = open(path);
  try {
    const one = (sql) => Object.values(db.prepare(sql).get() ?? { none: null })[0];
    return {
      events: one("SELECT count(*) FROM orchestration_events"), top: one("SELECT max(sequence) FROM orchestration_events"),
      squire: one("SELECT sequence FROM squire_reactor_cursor"), decision: one("SELECT sequence FROM decision_ingestion_cursor"), stave: one("SELECT last_applied_sequence FROM stave_lifecycle_cursor"),
      marks: Object.fromEntries(db.prepare("SELECT projection_name AS name, last_sequence AS n FROM orchestration_v2_projection_metadata").all().map((row) => [row.name, row.n])),
      sequences: db.prepare("SELECT sequence AS n FROM orchestration_events ORDER BY 1").all().map((row) => row.n),
    };
  } finally { db.close(); }
};
const brief = ({ sequences, ...rest }) => JSON.stringify(rest);
const change = (path, sql) => { const db = open(path, false); db.exec(sql); db.close(); };
for (const [label, extra] of [["off", {}], ["on", { LECTURN_PRUNE_COVERED_EVENTS: "1" }]]) {
  const copy = `${name}-p`, path = dbOf(copy);
  spawnSync("sh", [join(here, "fresh.sh"), name, copy], { stdio: "inherit" });
  const start = look(path), counts = countsOf(path);
  say(`== setting ${label}; start`, brief(start));
  const pass = (text) => {
    change(path, "PRAGMA auto_vacuum = 0; VACUUM");
    const before = look(path);
    const result = cli("head", copy, ["doctor", "--fix"], { extra, allowFailure: true });
    const after = look(path);
    const left = new Set(after.sequences), removed = before.sequences.filter((n) => !left.has(n));
    const floor = Math.min(after.squire, after.decision, after.stave);
    say(`  ${text}: exit ${result.status}`, brief(after), "removed", removed.length, "highest removed", Math.max(0, ...removed), "slowest reader", floor, "; removed above it:", removed.filter((n) => n > floor).length);
    return result;
  };
  pass("first pass");
  change(path, "UPDATE orchestration_v2_projection_metadata SET updated_at = '2026-12-01T00:00:00.000Z' WHERE projection_name = 'event-log-prune-mark'");
  pass("second pass, a day later");
  const after = countsOf(path);
  say("  rows that changed:", Object.keys(counts).filter((table) => counts[table] !== after[table]).map((table) => `${table} ${counts[table]}->${after[table]}`).join("; "), "; integrity", integrity(path));
  const server = await serve("head", copy, { extra, label: `head-prune-${label}` });
  const api = await connect("head", copy, server);
  const ids = load(`${copy}-ids.json`), bad = [];
  for (const [key, threadId] of Object.entries(ids.threads)) if (!/broken|deleted|forkParent/.test(key)) { const r = await api.call("orchestration.getThreadProjection", { threadId }); if (!r.ok) bad.push(`${key}: ${JSON.stringify(r.error).slice(0, 300)}`); }
  for (const squireId of [ids.lead, ...ids.squires]) { const r = await api.call("squire.get", { squireId }); if (!r.ok) bad.push(squireId); }
  await sleep(4000);
  api.close();
  await server.stop();
  say("  server: threads and Squires that do not open:", bad.join("; ") || "none", "; readers after it ran", brief(look(path)));
}
