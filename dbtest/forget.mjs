// forget.mjs <home> <last id>: the tables and indexes stay, the ledger forgets every migration after <last id>.
// That is a database another build has already given upstream's tables. One row goes into some of the new tables.
import { dbOf, open, say } from "./lib.mjs";
const [name, last] = process.argv.slice(2);
const db = open(dbOf(name), false);
db.exec("PRAGMA foreign_keys = OFF");
const filled = [];
for (const table of ["workflow_runs", "workflow_store", "task_folders", "issue_tracker_bindings", "agent_feedback", "layout_command_approvals"]) {
  const row = Object.fromEntries(db.prepare('SELECT name, type, "notnull" AS required, dflt_value AS fallback FROM pragma_table_info(?)').all(table).filter((column) => column.required && column.fallback === null).map((column) => [column.name, /INT|REAL/.test(column.type) ? 1 : /json|inputs/.test(column.name) ? "{}" : `kept-${column.name}`]));
  try { db.prepare(`INSERT INTO ${table} (${Object.keys(row).map((key) => `"${key}"`).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`).run(...Object.values(row)); filled.push(table); } catch (error) { filled.push(`${table} not filled: ${error.message}`); }
}
const gone = db.prepare("DELETE FROM effect_sql_migrations WHERE migration_id > ?").run(Number(last)).changes;
db.close();
say(name, "ledger rows forgotten:", gone, "; filled:", filled.join(", "));
