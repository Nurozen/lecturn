import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";
import { SERVER_DATA_UPDATE_FINISHED, SERVER_DATA_UPDATE_STARTED } from "@lecturn/contracts";
import * as NodeSqliteClient from "@lecturn/shared/nodeSqliteClient";

import { refuseNewerDatabase } from "./databaseMigrationHead.ts";
import { hasPendingMigrations, runMigrations } from "./Migrations.ts";
import { initializeV2Database } from "./initializeV2Database.ts";
import * as ServerConfig from "../config.ts";
import * as ServerOwnership from "../serverOwnership.ts";
import { readLiveServerRuntimeState } from "../serverRuntimeState.ts";

const WAL_SIZE_LIMIT_BYTES = 128 * 1024 * 1024;

export class ServerOwnsDatabaseError extends Schema.TaggedError<ServerOwnsDatabaseError>()(
  "ServerOwnsDatabaseError",
  { stateDir: Schema.String },
) {
  override get message(): string {
    return `Another Lecturn process, usually a running server, owns ${this.stateDir}, and this CLI would change its database schema. Use the \`lecturn\` that matches the running server, or stop that server, then retry. The database was not changed.`;
  }
}

// SQLITE_CORRUPT and SQLITE_NOTADB; node:sqlite reports extended codes whose low byte is the primary code.
const DAMAGED_SQLITE_CODES = new Set([11, 26]);
const FULL_SQLITE_CODES = new Set([13]);

const hasSqliteCode = (error: { readonly cause?: unknown }, codes: ReadonlySet<number>) => {
  const seen = new Set<unknown>();
  let cause: unknown = error.cause;
  while (Predicate.isObject(cause) && !seen.has(cause)) {
    seen.add(cause);
    if (typeof cause.errcode === "number" && codes.has(cause.errcode & 0xff)) return true;
    cause = cause.cause;
  }
  return false;
};

// Keeps the SqlError type so callers' error channels do not change; the original stays as the cause.
const damagedDatabaseError = (dbPath: string, cause: SqlError.SqlError) =>
  new SqlError.SqlError({
    reason: new SqlError.UnknownError({
      cause,
      operation: "open",
      message: `The Lecturn database at ${dbPath} is damaged or is not a SQLite database, so Lecturn cannot start. To recover, quit Lecturn, then move that file and any -wal and -shm files next to it out of the folder, or replace them with a backup. Lecturn creates a new database on the next start.`,
    }),
  });

// npx forwards the Ctrl+C that the terminal also sends, so one press arrives as two signals.
const SAME_PRESS_MS = 1_000;

// SSH launchers up to 0.0.52 send SIGTERM after 60 s without readiness, at every launch. The first
// signal waits for the update, or a slow one would never finish. The next press kills this process:
// process.exit would wait for the statement of the writer thread, up to minutes. That rolls back
// only the running migration, and the next start goes on from there.
const holdFirstStopSignal = Effect.acquireRelease(
  Effect.sync(() => {
    let firstAt: number | null = null;
    const onSignal = () => {
      const now = performance.now();
      if (firstAt !== null) {
        if (now - firstAt >= SAME_PRESS_MS) process.kill(process.pid, "SIGKILL");
        return;
      }
      firstAt = now;
      process.stderr.write(
        "Lecturn finishes the update of your data before it stops. Press Ctrl+C again to stop now. If it is stopped before the update is done, the next start continues it.\n",
      );
    };
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
    return onSignal;
  }),
  (onSignal) =>
    Effect.sync(() => {
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
    }),
);

// A new or current database starts and stops as usual; only an update of existing data is held.
const runUpdate = Effect.fn("SqlitePersistence.runUpdate")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const ledger = yield* sql`SELECT 1 FROM sqlite_schema WHERE name = 'effect_sql_migrations'`;
  if (ledger.length === 0 || !(yield* hasPendingMigrations())) return yield* runMigrations();
  yield* Effect.log(
    `${SERVER_DATA_UPDATE_STARTED}. This can take several minutes. Lecturn starts when it is done.`,
  );
  yield* holdFirstStopSignal.pipe(
    Effect.andThen(runMigrations()),
    Effect.scoped,
    Effect.uninterruptible,
    // A failed rollback adds a second reason, so look at all of them.
    Effect.tapCause((cause) =>
      cause.reasons.some((reason) =>
        hasSqliteCode(
          {
            cause: Cause.isDieReason(reason)
              ? reason.defect
              : Cause.isFailReason(reason)
                ? reason.error
                : undefined,
          },
          FULL_SQLITE_CODES,
        ),
      )
        ? Effect.logError(
            "There is not enough free disk space to update your data. No data was lost. Free some space, then start Lecturn again to continue the update.",
          )
        : Effect.void,
    ),
  );
  yield* Effect.log(`${SERVER_DATA_UPDATE_FINISHED}.`);
});

// CLI commands open the server's database from another process; migrating behind its owner changes the schema it runs on.
const runMigrationsAsOwner = Effect.fn("SqlitePersistence.runMigrationsAsOwner")(function* () {
  // With nothing pending, runMigrations only validates the recorded history and writes nothing.
  if (!(yield* hasPendingMigrations())) return yield* runMigrations();
  const { serverRuntimeStatePath } = yield* ServerConfig.ServerConfig;
  yield* ServerOwnership.holdServerOwnershipLock(serverRuntimeStatePath).pipe(
    Effect.catchTags({
      ServerAlreadyRunningError: ({ stateDir }) =>
        Effect.fail(new ServerOwnsDatabaseError({ stateDir })),
    }),
  );
  yield* runUpdate();
}, Effect.scoped);

const makeLayerSetup = <E, R>(migrate: Effect.Effect<unknown, E, R>) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // CLI and server write from separate processes; wait rather than fail with SQLITE_BUSY.
      yield* sql`PRAGMA busy_timeout = 5000;`;
      yield* sql`PRAGMA foreign_keys = ON;`;
      // Existing databases need doctor's offline VACUUM to add pointer maps for this mode.
      const tables = yield* sql<{
        readonly count: number;
      }>`SELECT COUNT(*) AS count FROM sqlite_schema WHERE type = 'table'`;
      if (tables[0]?.count === 0) yield* sql`PRAGMA auto_vacuum = INCREMENTAL;`;
      yield* sql`PRAGMA journal_mode = WAL;`;
      // FULL fsyncs every event commit; NORMAL syncs only at WAL checkpoints.
      // App crashes lose nothing; OS crashes or power loss can roll back post-checkpoint commits without corruption.
      yield* sql`PRAGMA synchronous = NORMAL;`;
      // macOS fsync misses drive caches; F_FULLFSYNC flushes them at checkpoints and is ignored elsewhere.
      yield* sql`PRAGMA checkpoint_fullfsync = ON;`;
      // Keep statement journals and sort spills off the disk.
      // Large statements and open savepoints can increase peak memory use.
      yield* sql`PRAGMA temp_store = MEMORY;`;
      // PASSIVE checkpoints retain peak WAL size until the last connection closes.
      yield* sql.unsafe(`PRAGMA journal_size_limit = ${WAL_SIZE_LIMIT_BYTES};`);
      yield* migrate;
      // Collecting stats scans every page, and stale small-table stats cause scans after growth; use indexes by default.
      // Connections cache stats; reload after deleting them.
      const statTables = yield* sql`SELECT 1 FROM sqlite_schema WHERE name = 'sqlite_stat1'`;
      if (statTables.length > 0) {
        yield* sql`DELETE FROM sqlite_stat1;`;
        yield* sql`ANALYZE sqlite_schema;`;
      }
    }).pipe(Effect.withSpan("Sqlite.setup")),
  );

const layerSetup = makeLayerSetup(runUpdate());

const makeLayerFromPath = <E, R>(makeSetup: (dbPath: string) => Layer.Layer<never, E, R>) =>
  Effect.fn("makeSqlitePersistenceLive")(function* (dbPath: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(path.dirname(dbPath), { recursive: true });

    return Layer.provideMerge(
      makeSetup(dbPath),
      NodeSqliteClient.layer({
        filename: dbPath,
        readerWorker: true,
        // A slow disk then delays writes instead of freezing every client.
        writerWorker: true,
        spanAttributes: {
          "db.name": path.basename(dbPath),
          "service.name": "lecturn-server",
        },
      }),
    ).pipe(
      Layer.catchTag("SqlError", (error) =>
        Layer.effect(
          SqlClient.SqlClient,
          Effect.fail(
            SqlError.isSqlError(error) && hasSqliteCode(error, DAMAGED_SQLITE_CODES)
              ? damagedDatabaseError(dbPath, error)
              : error,
          ),
        ),
      ),
    );
  }, Layer.unwrap);

export const layerFromPath = makeLayerFromPath(() => layerSetup);

export const layerMemory = Layer.provideMerge(
  layerSetup,
  NodeSqliteClient.layer({ filename: ":memory:" }),
);

const makeLayerConfig = <E, R, E2, R2>(
  fromPath: (dbPath: string) => Layer.Layer<SqlClient.SqlClient, E, R>,
  checkVersion: (dbPath: string) => Effect.Effect<void, E2, R2>,
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const { dbPath } = yield* ServerConfig.ServerConfig;
      yield* checkVersion(dbPath).pipe(
        Effect.mapError((error) =>
          SqlError.isSqlError(error) && hasSqliteCode(error, DAMAGED_SQLITE_CODES)
            ? damagedDatabaseError(dbPath, error)
            : error,
        ),
      );
      yield* initializeV2Database(dbPath);
      return fromPath(dbPath);
    }),
  );

// The newer server that runs on this home keeps its data in order, and an SSH launcher's older CLI
// must still be able to pair with it. With no server, the command would write on its own. An older
// server owns the home too until it has refused, but only a running one publishes its state.
const refuseNewerDatabaseWithoutServer = Effect.fn("refuseNewerDatabaseWithoutServer")(function* (
  dbPath: string,
) {
  const { serverRuntimeStatePath } = yield* ServerConfig.ServerConfig;
  yield* refuseNewerDatabase(dbPath).pipe(
    Effect.catchTags({
      NewerDatabaseError: (error) =>
        ServerOwnership.holdServerOwnershipLock(serverRuntimeStatePath).pipe(
          Effect.andThen(Effect.fail(error)),
          Effect.catchTags({
            ServerAlreadyRunningError: () =>
              readLiveServerRuntimeState(serverRuntimeStatePath).pipe(
                Effect.flatMap((state) =>
                  Option.isSome(state) ? Effect.void : Effect.fail(error),
                ),
              ),
          }),
          Effect.scoped,
        ),
    }),
  );
});

export const layerConfig = makeLayerConfig(layerFromPath, refuseNewerDatabase);

/** For CLI commands: pending migrations run only while no server owns the Lecturn home. */
export const layerCliConfig = makeLayerConfig(
  makeLayerFromPath(() => makeLayerSetup(runMigrationsAsOwner())),
  refuseNewerDatabaseWithoutServer,
);
