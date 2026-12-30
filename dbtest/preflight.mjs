// preflight.mjs <home> <tree>: the check `lecturn update` runs before it starts another version.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { cli, dbOf, open, say } from "./lib.mjs";
const [name, tree] = process.argv.slice(2);
const path = dbOf(name);
const db = open(path, false); db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); db.close();
const sum = () => createHash("sha256").update(readFileSync(path)).digest("hex");
const before = sum();
const result = cli(tree, name, ["__service-preflight", "--database-path", path, "--launcher-protocol", process.env.PROTOCOL ?? "1"], { allowFailure: true });
say(name, tree, "exit", result.status, (result.out + result.err).trim().slice(0, 900), "; file unchanged", before === sum());
