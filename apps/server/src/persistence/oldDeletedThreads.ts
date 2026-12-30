import * as NodeSqliteClient from "@lecturn/shared/nodeSqliteClient";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** The first migration of the update that began to erase what deleted threads leave behind. */
export const DELETED_THREAD_ERASURE_MIGRATION_ID = 111;

/** Whether threads deleted since that update are erased while their setting is unset. */
const ERASE_NEW_BY_DEFAULT = false;

/** Unset is `byDefault`; otherwise on only for `1` or `true`. */
const eraseSetting = (name: string, byDefault: boolean) =>
  Config.String(name).pipe(
    Config.withDefault(""),
    Config.map((value) => {
      const setting = value.trim().toLowerCase();
      return setting === "" ? byDefault : setting === "1" || setting === "true";
    }),
  );

const EraseSettings = Config.all({
  old: eraseSetting("LECTURN_ERASE_OLD_DELETED_THREADS", false),
  new: eraseSetting("LECTURN_ERASE_NEW_DELETED_THREADS", ERASE_NEW_BY_DEFAULT),
});

/** Thread deletion times, compared as text: from `since`, and below `before` unless that is null. */
export interface ErasableDeletions {
  readonly since: string;
  readonly before: string | null;
}

/** Whether a thread deleted at `deletedAt` is among them. */
export const isErasableDeletion = (erasable: ErasableDeletions | null, deletedAt: string) =>
  erasable !== null &&
  deletedAt >= erasable.since &&
  (erasable.before === null || deletedAt < erasable.before);

/**
 * The deletions whose threads may lose their text and checkpoints. Null: none, also when only one
 * setting is on and the update left no record of its time to tell old from new.
 */
export const erasableDeletions = Effect.fn("erasableDeletions")(function* () {
  const erase = yield* EraseSettings;
  if (!erase.old && !erase.new) return null;
  if (erase.old && erase.new) return { since: "", before: null } satisfies ErasableDeletions;
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly recordedAt: string | null }>`
    SELECT strftime('%Y-%m-%dT%H:%M:%S', created_at) AS "recordedAt"
    FROM effect_sql_migrations
    WHERE migration_id = ${DELETED_THREAD_ERASURE_MIGRATION_ID}
  `.pipe(NodeSqliteClient.readOnly);
  const updatedAt = rows[0]?.recordedAt ?? null;
  if (updatedAt === null) return null;
  return (
    erase.new ? { since: updatedAt, before: null } : { since: "", before: updatedAt }
  ) satisfies ErasableDeletions;
});
