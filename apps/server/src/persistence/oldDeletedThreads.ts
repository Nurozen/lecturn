import * as NodeSqliteClient from "@lecturn/shared/nodeSqliteClient";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** The first migration of the update that began to erase what deleted threads leave behind. */
export const DELETED_THREAD_ERASURE_MIGRATION_ID = 111;

/** On only for `1` or `true`: also erase what threads deleted before that update left behind. */
const EraseOldDeletedThreadsConfig = Config.String("LECTURN_ERASE_OLD_DELETED_THREADS").pipe(
  Config.withDefault(""),
  Config.map((value) => ["1", "true"].includes(value.trim().toLowerCase())),
);

/**
 * The earliest `deleted_at` whose thread may lose its checkpoints or text; compare it as text.
 * Null means the update left no record of its time, so nothing may be erased.
 */
export const erasableDeletedSince = Effect.fn("erasableDeletedSince")(function* () {
  if (yield* EraseOldDeletedThreadsConfig) return "";
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly recordedAt: string | null }>`
    SELECT strftime('%Y-%m-%dT%H:%M:%S', created_at) AS "recordedAt"
    FROM effect_sql_migrations
    WHERE migration_id = ${DELETED_THREAD_ERASURE_MIGRATION_ID}
  `.pipe(NodeSqliteClient.readOnly);
  return rows[0]?.recordedAt ?? null;
});
