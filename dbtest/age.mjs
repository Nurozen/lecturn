// age.mjs <home>: the mark of the covered-event pruning becomes more than a day old.
import { dbOf, open, say } from "./lib.mjs";
const db = open(dbOf(process.argv[2]), false);
say("mark aged, rows:", db.prepare("UPDATE orchestration_v2_projection_metadata SET updated_at = '2026-12-01T00:00:00.000Z' WHERE projection_name = 'event-log-prune-mark'").run().changes);
db.close();
