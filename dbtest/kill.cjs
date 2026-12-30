// Preload. KILL_AT=<id>:<point> ends the process with SIGKILL while that migration runs:
// a = its ledger row is written, m = its first own change is done, b = just before COMMIT, c = just after COMMIT.
const { DatabaseSync, StatementSync } = require("node:sqlite");
const [wanted, point] = (process.env.KILL_AT ?? ":").split(":");
let inside = false;
const die = (where) => { require("node:fs").writeSync(2, `KILLED ${wanted}:${where}\n`); process.kill(process.pid, "SIGKILL"); for (;;); };
// A migration with nothing to change never reaches m; it ends just before its COMMIT instead.
const before = (sql) => { if (inside && "bm".includes(point) && /^COMMIT/i.test(sql)) die(point === "b" ? "b" : "m-nothing-to-do"); };
const after = (sql, args) => {
  if (/^INSERT INTO "?effect_sql_migrations/i.test(sql) && args.flat().map(String).includes(wanted)) { inside = true; if (point === "a") die("a"); return; }
  if (!inside) return;
  if (point === "m" && /^\s*(CREATE|INSERT|UPDATE|DELETE|DROP|ALTER|WITH)/i.test(sql)) die("m");
  if (/^COMMIT/i.test(sql)) { if (point === "c") die("c"); inside = false; }
};
if (wanted) {
  const exec = DatabaseSync.prototype.exec;
  DatabaseSync.prototype.exec = function (sql) { before(sql); const result = exec.call(this, sql); after(sql, []); return result; };
  for (const name of ["run", "all", "get", "iterate"]) {
    const original = StatementSync.prototype[name];
    StatementSync.prototype[name] = function (...args) { const sql = this.sourceSQL.trim(); before(sql); const result = original.apply(this, args); after(sql, args); return result; };
  }
}
