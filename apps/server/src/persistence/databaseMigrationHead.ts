// @effect-diagnostics nodeBuiltinImport:off - read synchronously by the preflight subprocess and at startup.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { SERVER_EXIT_CODE_NEWER_DATABASE } from "@lecturn/contracts";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";
import * as SqlError from "effect/sql/SqlError";

import packageJson from "../../package.json" with { type: "json" };
import { telemetryChannel } from "../config.ts";
import { migrationManifest } from "./Migrations.ts";

export const BUILD_MIGRATION_HEAD = Math.max(...migrationManifest.map(([id]) => id));

export class NewerDatabaseError extends Schema.TaggedError<NewerDatabaseError>()(
  "NewerDatabaseError",
  { databasePath: Schema.String, migrations: Schema.Array(Schema.String) },
) {
  override readonly [Runtime.errorExitCode] = SERVER_EXIT_CODE_NEWER_DATABASE;

  override get message(): string {
    return `Lecturn ${packageJson.version} cannot use this data, because a newer version of Lecturn updated it. This version left the data as it was. Start the newer version again, restart it if it is already running, or stop Lecturn and put back a copy of ${NodePath.dirname(this.databasePath)} that you made before the update. Changes this version does not know: ${this.migrations.join(", ")}.`;
  }
}

/** Migrations the database records; none for a missing or new one. Throws when it cannot be read. */
function readRecordedMigrations(
  databasePath: string,
  options: NodeSqlite.DatabaseSyncOptions,
): ReadonlyArray<{ readonly id: number; readonly name: string }> {
  let db: NodeSqlite.DatabaseSync;
  try {
    db = new NodeSqlite.DatabaseSync(databasePath, options);
  } catch (cause) {
    // Unlike existsSync, this throws for a folder that may not be searched.
    if (NodeFS.statSync(databasePath, { throwIfNoEntry: false }) === undefined) return [];
    throw cause;
  }
  try {
    const hasTable = db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'",
      )
      .get();
    if (hasTable === undefined) return [];
    return db
      .prepare("SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id")
      .all()
      .map((row) => ({ id: Number(row.migration_id), name: String(row.name) }));
  } finally {
    try {
      db.close();
    } catch {
      // This handle has nothing to flush; the result above already stands.
    }
  }
}

/** Migrations the database records, read-only. One that exists but cannot be read is null, since
 * its history is unknown. */
export function recordedMigrations(databasePath: string) {
  try {
    return readRecordedMigrations(databasePath, { readOnly: true });
  } catch {
    return null;
  }
}

/** Migrations a newer build recorded. An older database can hold other names at ids this build
 * knows (renumbered or upstream history), which startup handles, so only later ids count. */
export const newerMigrations = (
  recorded: ReadonlyArray<{ readonly id: number; readonly name: string }>,
) => recorded.filter(({ id }) => id > BUILD_MIGRATION_HEAD).map(({ id, name }) => `${id}_${name}`);

/** Contributors switch branches on one development database. Published builds have no such switch. */
const AllowNewerDatabase =
  telemetryChannel === "dev"
    ? Config.Boolean("LECTURN_DEV_ALLOW_NEWER_DATABASE").pipe(Config.withDefault(false))
    : Config.succeed(false);

// As long as the writable connection waits. A space cleanup locks the database without a server.
const LOCK_WAIT_MS = 5_000;
const SQLITE_READONLY_ROLLBACK = 776;

/** Fails before Lecturn's own connection opens. A database that cannot be read fails too: a newer
 * one could open for writing a moment later. */
export const refuseNewerDatabase = Effect.fn("refuseNewerDatabase")(function* (
  databasePath: string,
) {
  const recorded = yield* Effect.try({
    try: () => {
      try {
        return readRecordedMigrations(databasePath, { readOnly: true, timeout: LOCK_WAIT_MS });
      } catch (cause) {
        // A killed process left a write half done, and only a writable handle can roll it back.
        // SQLite does so on the first read, whatever the version; this handle writes nothing else.
        if (
          cause instanceof Error &&
          "errcode" in cause &&
          cause.errcode === SQLITE_READONLY_ROLLBACK
        ) {
          return readRecordedMigrations(databasePath, { timeout: LOCK_WAIT_MS });
        }
        throw cause;
      }
    },
    catch: (cause) =>
      new SqlError.SqlError({
        reason: new SqlError.UnknownError({
          cause,
          operation: "open",
          message: `Lecturn could not read its database at ${databasePath} to check which version last updated it, so it did not open it (${cause instanceof Error ? cause.message : String(cause)}). Another Lecturn process may be working on it, or this account may not have access to it.`,
        }),
      }),
  });
  const migrations = newerMigrations(recorded);
  if (migrations.length === 0 || (yield* AllowNewerDatabase)) return;
  return yield* new NewerDatabaseError({ databasePath, migrations });
});

/** Highest migration the database holds once this build's startup migrations have run. A newer
 * build may have recorded more than this build knows. Undefined when the database is unreadable. */
export function databaseMigrationHead(databasePath: string): number | undefined {
  const recorded = recordedMigrations(databasePath);
  return recorded === null
    ? undefined
    : Math.max(BUILD_MIGRATION_HEAD, ...recorded.map(({ id }) => id));
}
