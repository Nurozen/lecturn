// @effect-diagnostics nodeBuiltinImport:off - read synchronously by the preflight subprocess and at startup.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { SERVER_EXIT_CODE_NEWER_DATABASE } from "@lecturn/contracts";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";

import packageJson from "../../package.json" with { type: "json" };
import { migrationManifest } from "./Migrations.ts";

export const BUILD_MIGRATION_HEAD = Math.max(...migrationManifest.map(([id]) => id));

export class NewerDatabaseError extends Schema.TaggedError<NewerDatabaseError>()(
  "NewerDatabaseError",
  { databasePath: Schema.String, migrations: Schema.Array(Schema.String) },
) {
  override readonly [Runtime.errorExitCode] = SERVER_EXIT_CODE_NEWER_DATABASE;

  override get message(): string {
    return `Lecturn ${packageJson.version} cannot use this data, because a newer version of Lecturn updated it. This version left the data as it was. Start the newer version again, or stop Lecturn and put back a copy of ${NodePath.dirname(this.databasePath)} that you made before the update. Changes this version does not know: ${this.migrations.join(", ")}.`;
  }
}

/** Migrations the database records, read-only. A missing or new database records none; one that
 * exists but cannot be read is null, since its history is unknown. */
export function recordedMigrations(
  databasePath: string,
): ReadonlyArray<{ readonly id: number; readonly name: string }> | null {
  let db: NodeSqlite.DatabaseSync;
  try {
    db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
  } catch {
    return NodeFS.existsSync(databasePath) ? null : [];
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
  } catch {
    return null;
  } finally {
    try {
      db.close();
    } catch {
      // A read-only handle has nothing to flush; the result above already stands.
    }
  }
}

/** Migrations a newer build recorded. An older database can hold other names at ids this build
 * knows (renumbered or upstream history), which startup handles, so only later ids count. */
export const newerMigrations = (
  recorded: ReadonlyArray<{ readonly id: number; readonly name: string }>,
) => recorded.filter(({ id }) => id > BUILD_MIGRATION_HEAD).map(({ id, name }) => `${id}_${name}`);

/** Contributors switch branches on one development database. */
const AllowNewerDatabase = Config.Boolean("LECTURN_DEV_ALLOW_NEWER_DATABASE").pipe(
  Config.withDefault(false),
);

/** Fails before a writable connection opens; an unreadable database is left to that connection. */
export const refuseNewerDatabase = Effect.fn("refuseNewerDatabase")(function* (
  databasePath: string,
) {
  const migrations = newerMigrations(recordedMigrations(databasePath) ?? []);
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
