// open.mjs <database> : opens a database as the server of the tree in TREE does (its own layer, writer
// thread and migrations), then closes it. Prints one JSON line with the time and the result.
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

const tree = process.env.TREE;
const Sqlite = await import(`${tree}/apps/server/src/persistence/Sqlite.ts`);
const { migrationManifest } = await import(`${tree}/apps/server/src/persistence/Migrations.ts`);

const started = performance.now();
const exit = await Effect.runPromiseExit(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql`SELECT max(migration_id) AS head, count(*) AS n FROM effect_sql_migrations`;
    return rows[0];
  }).pipe(Effect.provide(Sqlite.layerFromPath(process.argv[2]).pipe(Layer.provideMerge(NodeServices.layer)))),
);
console.log(
  `OPEN ${JSON.stringify({
    ok: exit._tag === "Success",
    ms: Math.round(performance.now() - started),
    build: Math.max(...migrationManifest.map(([id]) => id)),
    ...(exit._tag === "Success" ? exit.value : { error: String(exit.cause).slice(0, 2000) }),
  })}`,
);
process.exit(exit._tag === "Success" ? 0 : 1);
