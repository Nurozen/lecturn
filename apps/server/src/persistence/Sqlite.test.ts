// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import type * as NodeWorkerThreads from "node:worker_threads";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  SERVER_DATA_UPDATE_FINISHED,
  SERVER_DATA_UPDATE_STARTED,
  SERVER_EXIT_CODE_NEWER_DATABASE,
} from "@lecturn/contracts";
import * as HostProcess from "@lecturn/shared/HostProcess";
import * as NodeSqliteClient from "@lecturn/shared/nodeSqliteClient";
import * as Cause from "effect/Cause";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Runtime from "effect/Runtime";
import * as Tracer from "effect/Tracer";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";
import { vi } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerOwnership from "../serverOwnership.ts";
import { migrationManifest, runMigrations } from "./Migrations.ts";
import * as SqlitePersistence from "./Sqlite.ts";

const workerData = vi.hoisted((): Array<unknown> => []);
// Runs in each worker before its own source, to break the SQLite that only the worker sees.
const workerPrelude = vi.hoisted(() => ({ source: "" }));

vi.mock("node:worker_threads", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeWorkerThreads>();
  class RecordedWorker extends actual.Worker {
    constructor(...args: ConstructorParameters<typeof actual.Worker>) {
      super(`${workerPrelude.source}${String(args[0])}`, args[1]);
      workerData.push(args[1]?.workerData);
    }
  }
  return { ...actual, Worker: RecordedWorker };
});

// Linux names an open, already-deleted file "<path> (deleted)" in /proc/self/fd.
// SQLite names its temp files "etilqs_*" and, without TMPDIR, puts them in
// /var/tmp while os.tmpdir() is /tmp, so match the name, not the directory.
const openDeletedTempFiles = () =>
  NodeFS.readdirSync("/proc/self/fd").flatMap((fd) => {
    try {
      const target = NodeFS.readlinkSync(`/proc/self/fd/${fd}`);
      return target.includes("/etilqs_") && target.endsWith(" (deleted)") ? [target] : [];
    } catch {
      return [];
    }
  });

it.effect.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
  "keeps a write transaction's statement journal off the temp directory",
  () => {
    const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lecturn-sqlite-temp-"));
    const persistence = SqlitePersistence.layerFromPath(
      NodePath.join(tempDir, "state.sqlite"),
    ).pipe(Layer.provide(NodeServices.layer));

    return Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE journal_probe(id INTEGER PRIMARY KEY, payload TEXT NOT NULL)`;
      for (let id = 0; id < 64; id++) {
        yield* sql`INSERT INTO journal_probe VALUES (${id}, ${"x".repeat(4096)})`;
      }
      const before = new Set(openDeletedTempFiles());
      const opened = yield* sql.withTransaction(
        Effect.gen(function* () {
          // A multi-row update can fail halfway, so SQLite journals every page
          // it changes, here well past the 64 KiB it holds in memory by default.
          yield* sql`UPDATE journal_probe SET payload = payload || 'y'`;
          return openDeletedTempFiles().filter((target) => !before.has(target));
        }),
      );
      assert.deepEqual(opened, []);
    }).pipe(
      Effect.provide(persistence),
      Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true }))),
    );
  },
);

it.effect("drops planner statistics a database already has", () => {
  const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lecturn-sqlite-stats-"));
  const dbPath = NodePath.join(tempDir, "state.sqlite");
  const persistence = () =>
    SqlitePersistence.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer));

  return Effect.gen(function* () {
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE walk_probe(node_id TEXT PRIMARY KEY, parent_node_id TEXT)`;
      yield* sql`INSERT INTO walk_probe VALUES ('node-1', NULL), ('node-2', 'node-1')`;
      yield* sql`ANALYZE walk_probe`;
    }).pipe(Effect.provide(persistence()));

    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const stats = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM sqlite_stat1
      `;
      assert.equal(stats[0]?.count, 0);
      // A connection still using the old stats scans the table at each step.
      const plan = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        WITH RECURSIVE retained(node_id) AS (
          SELECT 'node-2'
          UNION
          SELECT parent.parent_node_id FROM walk_probe AS parent
          INNER JOIN retained ON parent.node_id = retained.node_id
        )
        SELECT node_id FROM retained
      `;
      assert.include(
        plan.map((row) => row.detail),
        "SEARCH parent USING INDEX sqlite_autoindex_walk_probe_1 (node_id=?)",
      );
    }).pipe(Effect.provide(persistence()));
  }).pipe(
    Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true }))),
  );
});

it.effect(
  "finishes an update of existing data on the first stop signal, and stops on the second",
  () =>
    Effect.gen(function* () {
      const tempDir = yield* Effect.acquireRelease(
        Effect.sync(() =>
          NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lecturn-sqlite-stop-")),
        ),
        (directory) =>
          Effect.sync(() => NodeFS.rmSync(directory, { recursive: true, force: true })),
      );
      const dbPath = NodePath.join(tempDir, "state.sqlite");
      const latestId = migrationManifest.at(-1)![0];
      yield* runMigrations({ toMigrationInclusive: latestId - 1 }).pipe(
        Effect.provide(NodeSqliteClient.layer({ filename: dbPath })),
      );
      const recordedId = () => {
        const database = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
        const row = database
          .prepare("SELECT MAX(migration_id) AS id FROM effect_sql_migrations")
          .get();
        database.close();
        return row?.id;
      };
      const kill = vi.spyOn(process, "kill").mockReturnValue(true);
      const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          kill.mockRestore();
          stderr.mockRestore();
        }),
      );
      // Vitest may listen too, so call only the listeners the update adds.
      const before = process.listeners("SIGTERM");
      const added = () => process.listeners("SIGTERM").filter((entry) => !before.includes(entry));
      const messages: Array<unknown> = [];
      const seen: Array<number> = [];
      const signalAt = (ms: number) => {
        const clock = vi.spyOn(performance, "now").mockReturnValue(ms);
        for (const listener of added()) listener("SIGTERM");
        clock.mockRestore();
        seen.push(kill.mock.calls.length);
      };
      let stop = () => {};
      // The span of the pending migration opens inside its transaction.
      const tracer = Tracer.make({
        span(options) {
          if (options.name.startsWith("Migrator ")) {
            assert.equal(recordedId(), latestId - 1);
            stop();
            signalAt(50);
            // npx passes on the Ctrl+C that the terminal sent as well.
            signalAt(51);
            signalAt(1_050);
          }
          return new Tracer.NativeSpan(options);
        },
      });
      const fiber = yield* Effect.scoped(
        Layer.build(
          SqlitePersistence.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer)),
        ),
      ).pipe(
        Effect.withTracer(tracer),
        Effect.provide(
          Logger.layer([
            Logger.make(({ message }) => {
              messages.push(...[message].flat());
            }),
          ]),
        ),
        Effect.forkChild,
      );
      stop = () => fiber.interruptUnsafe();
      const result = yield* Fiber.await(fiber);

      assert.isTrue(Exit.isFailure(result) && Cause.hasInterruptsOnly(result.cause));
      assert.equal(recordedId(), latestId);
      assert.deepEqual(seen, [0, 0, 1]);
      assert.equal(stderr.mock.calls.length, 1);
      assert.deepEqual(kill.mock.calls, [[process.pid, "SIGKILL"]]);
      // The desktop app and the service stop the server for good 5 s after the first signal.
      assert.include(
        String(stderr.mock.calls[0]?.[0]),
        "If it is stopped before the update is done, the next start continues it.",
      );
      assert.deepEqual(added(), []);
      assert.include(String(messages[0]), SERVER_DATA_UPDATE_STARTED);
    }).pipe(Effect.scoped),
);

// Windows has no SIGTERM to hold: child.kill ends the process there.
it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "a second stop signal ends the process inside a long statement, and the next start continues",
  () =>
    Effect.gen(function* () {
      const tempDir = yield* Effect.acquireRelease(
        Effect.sync(() =>
          NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lecturn-sqlite-kill-")),
        ),
        (directory) =>
          Effect.sync(() => NodeFS.rmSync(directory, { recursive: true, force: true })),
      );
      const dbPath = NodePath.join(tempDir, "state.sqlite");
      const latestId = migrationManifest.at(-1)![0];
      yield* runMigrations({ toMigrationInclusive: latestId - 1 }).pipe(
        Effect.provide(NodeSqliteClient.layer({ filename: dbPath })),
      );
      const inDatabase = <A>(use: (database: NodeSqlite.DatabaseSync) => A) => {
        const database = new NodeSqlite.DatabaseSync(dbPath);
        try {
          return use(database);
        } finally {
          database.close();
        }
      };
      const recordedId = () =>
        inDatabase(
          (database) =>
            database.prepare("SELECT MAX(migration_id) AS id FROM effect_sql_migrations").get()?.id,
        );
      // Recording the migration now runs a statement that does not end.
      const tables = Array.from({ length: 8 }, (_, index) => `effect_sql_migrations AS m${index}`);
      inDatabase((database) =>
        database.exec(
          `CREATE TRIGGER endless AFTER INSERT ON effect_sql_migrations BEGIN SELECT SUM(m0.migration_id + m7.migration_id) FROM ${tables.join(", ")}; END`,
        ),
      );
      const child = NodeChildProcess.spawn(
        process.execPath,
        [
          "--eval",
          `import * as NodeServices from "@effect/platform-node/NodeServices";
           import * as Effect from "effect/Effect";
           import * as Layer from "effect/Layer";
           import * as Tracer from "effect/Tracer";
           import * as SqlitePersistence from ${JSON.stringify(new URL("./Sqlite.ts", import.meta.url).href)};
           // A second between two signals passes at once.
           const now = performance.now.bind(performance);
           performance.now = () => now() * 1e6;
           class Span extends Tracer.NativeSpan {
             attribute(key, value) {
               super.attribute(key, value);
               if (/^INSERT INTO .?effect_sql_migrations/.test(value)) process.stderr.write("RECORDING");
             }
           }
           const layer = SqlitePersistence.layerFromPath(${JSON.stringify(dbPath)});
           await Effect.runPromise(
             Effect.scoped(Layer.build(layer.pipe(Layer.provide(NodeServices.layer)))).pipe(
               Effect.withTracer(Tracer.make({ span: (options) => new Span(options) })),
             ),
           );`,
        ],
        { cwd: import.meta.dirname, stdio: ["ignore", "ignore", "pipe"] },
      );
      yield* Effect.addFinalizer(() => Effect.sync(() => child.kill("SIGKILL")));
      const result = yield* Effect.promise(
        () =>
          new Promise<{ readonly signal: string | null; readonly output: string }>((resolve) => {
            let output = "";
            let sent = 0;
            child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
              output += chunk;
              if (sent === 0 && output.includes("RECORDING")) {
                sent = 1;
                child.kill("SIGTERM");
              }
              if (sent === 1 && output.includes("Press Ctrl+C again to stop now.")) {
                sent = 2;
                child.kill("SIGTERM");
              }
            });
            child.once("close", (_code, signal) => resolve({ signal, output }));
          }),
      );
      assert.equal(result.signal, "SIGKILL", result.output);
      assert.equal(recordedId(), latestId - 1);

      inDatabase((database) => database.exec("DROP TRIGGER endless"));
      yield* Effect.scoped(
        Layer.build(
          SqlitePersistence.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer)),
        ),
      );
      assert.equal(recordedId(), latestId);
    }).pipe(Effect.scoped),
);

it.effect("announces an update only for a database that has data to update", () =>
  Effect.gen(function* () {
    const tempDir = yield* Effect.acquireRelease(
      Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lecturn-sqlite-note-"))),
      (directory) => Effect.sync(() => NodeFS.rmSync(directory, { recursive: true, force: true })),
    );
    const latestId = migrationManifest.at(-1)![0];
    const oldPath = NodePath.join(tempDir, "old.sqlite");
    yield* runMigrations({ toMigrationInclusive: latestId - 1 }).pipe(
      Effect.provide(NodeSqliteClient.layer({ filename: oldPath })),
    );
    const open = Effect.fnUntraced(function* (dbPath: string) {
      const messages: Array<unknown> = [];
      yield* Effect.scoped(
        Layer.build(
          SqlitePersistence.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer)),
        ),
      ).pipe(
        Effect.provide(
          Logger.layer([
            Logger.make(({ message }) => {
              messages.push(...[message].flat());
            }),
          ]),
        ),
      );
      return messages
        .map(String)
        .filter((message) =>
          [SERVER_DATA_UPDATE_STARTED, SERVER_DATA_UPDATE_FINISHED].some((text) =>
            message.includes(text),
          ),
        );
    });
    const newPath = NodePath.join(tempDir, "new.sqlite");
    assert.deepEqual(yield* open(newPath), []);
    assert.deepEqual(yield* open(newPath), []);
    const updated = yield* open(oldPath);
    assert.lengthOf(updated, 2);
    assert.include(updated[0], SERVER_DATA_UPDATE_STARTED);
    assert.include(updated[1], SERVER_DATA_UPDATE_FINISHED);
    assert.deepEqual(yield* open(oldPath), []);
  }).pipe(Effect.scoped),
);

it.effect("says that the disk is full when an update cannot be written, and keeps the data", () =>
  Effect.gen(function* () {
    const tempDir = yield* Effect.acquireRelease(
      Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lecturn-sqlite-full-"))),
      (directory) => Effect.sync(() => NodeFS.rmSync(directory, { recursive: true, force: true })),
    );
    const dbPath = NodePath.join(tempDir, "state.sqlite");
    const beforeId = 103;
    yield* runMigrations({ toMigrationInclusive: beforeId }).pipe(
      Effect.provide(NodeSqliteClient.layer({ filename: dbPath })),
    );
    workerPrelude.source = `{
      const { DatabaseSync } = require("node:sqlite");
      const prepare = DatabaseSync.prototype.prepare;
      DatabaseSync.prototype.prepare = function (sql, ...rest) {
        if (sql.includes("INSERT INTO orchestration_v2_projection_turn_item_counts"))
          throw Object.assign(new Error("database or disk is full"), { errcode: 13 });
        return prepare.call(this, sql, ...rest);
      };
    }`;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        workerPrelude.source = "";
      }),
    );
    const messages: Array<string> = [];
    const error = yield* Effect.flip(
      Effect.scoped(
        Layer.build(
          SqlitePersistence.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer)),
        ),
      ),
    ).pipe(
      Effect.provide(
        Logger.layer([
          Logger.make(({ message }) => {
            messages.push(...[message].flat().map(String));
          }),
        ]),
      ),
    );
    assert.equal(error._tag, "MigrationError");
    assert.include(messages.at(-1), "not enough free disk space");
    const database = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
    assert.equal(
      database.prepare("SELECT MAX(migration_id) AS id FROM effect_sql_migrations").get()?.id,
      beforeId,
    );
    database.close();
  }).pipe(Effect.scoped),
);

it.effect("upgrades an existing database on a read-write worker connection", () => {
  const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lecturn-sqlite-upgrade-"));
  const dbPath = NodePath.join(tempDir, "state.sqlite");

  return Effect.gen(function* () {
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA journal_mode = WAL;`;
      yield* runMigrations({ toMigrationInclusive: 100 });
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
    const startedBefore = workerData.length;

    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
        SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
      `;
      assert.deepStrictEqual(
        rows.map((row) => [row.migration_id, row.name] as const),
        migrationManifest,
      );
    }).pipe(
      Effect.provide(
        SqlitePersistence.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer)),
      ),
    );
    assert.deepInclude(workerData.slice(startedBefore), {
      filename: dbPath,
      readOnly: false,
      requireWal: false,
      allowExtension: false,
      prepareCacheSize: 200,
    });
  }).pipe(
    Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true }))),
  );
});

it.effect("names a database file that is not SQLite", () => {
  const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lecturn-sqlite-notadb-"));
  const dbPath = NodePath.join(tempDir, "state.sqlite");
  NodeFS.writeFileSync(dbPath, "not a db\n");

  return Effect.gen(function* () {
    const opened = yield* Effect.void.pipe(
      Effect.provide(
        SqlitePersistence.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer)),
      ),
      Effect.result,
    );

    assert.equal(opened._tag, "Failure");
    if (opened._tag === "Failure") {
      assert.isTrue(SqlError.isSqlError(opened.failure));
      assert.include(opened.failure.message, dbPath);
    }
  }).pipe(
    Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true }))),
  );
});

const ownLecturnHome = Effect.fn(function* () {
  const { serverRuntimeStatePath } = yield* ServerConfig.ServerConfig;
  // An empty home, so no boot service installed on this machine is read.
  const home = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
  return yield* ServerOwnership.acquireServerOwnership(serverRuntimeStatePath).pipe(
    Effect.provide(ProcessRunner.layer),
    Effect.provideService(HostProcess.HomeDirectory, home),
    Effect.provideService(HostProcess.Environment, {}),
  );
});

const migrateTo = (toMigrationInclusive?: number) =>
  Effect.gen(function* () {
    const { dbPath } = yield* ServerConfig.ServerConfig;
    yield* runMigrations({ toMigrationInclusive }).pipe(
      Effect.provide(NodeSqliteClient.layer({ filename: dbPath })),
    );
  });

const latestRecordedMigrationId = Effect.gen(function* () {
  const { dbPath } = yield* ServerConfig.ServerConfig;
  const rows = yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<{ readonly id: number }>`
      SELECT MAX(migration_id) AS id FROM effect_sql_migrations
    `;
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
  return rows[0]?.id;
});

const layerLecturnHome = ServerConfig.layerTest(process.cwd(), { prefix: "lecturn-sqlite-cli-" });

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("layerCliConfig", (it) => {
  it.effect("does not migrate a Lecturn home a running server owns", () =>
    Effect.gen(function* () {
      const recorded = Math.max(...migrationManifest.map(([id]) => id)) - 1;
      yield* migrateTo(recorded);
      yield* ownLecturnHome();

      const opened = yield* Effect.void.pipe(
        Effect.provide(SqlitePersistence.layerCliConfig),
        Effect.result,
      );

      assert.equal(yield* latestRecordedMigrationId, recorded);
      assert.equal(opened._tag, "Failure");
      if (opened._tag === "Failure") {
        assert.instanceOf(opened.failure, SqlitePersistence.ServerOwnsDatabaseError);
      }
    }).pipe(Effect.scoped, Effect.provide(layerLecturnHome)),
  );

  it.effect("opens a current Lecturn home while a running server owns it", () =>
    Effect.gen(function* () {
      yield* migrateTo();
      yield* ownLecturnHome();

      yield* Effect.void.pipe(Effect.provide(SqlitePersistence.layerCliConfig));
    }).pipe(Effect.scoped, Effect.provide(layerLecturnHome)),
  );
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("newer data", (it) => {
  const newerId = Math.max(...migrationManifest.map(([id]) => id)) + 1;
  // A database that a newer build updated, and its bytes.
  const newerDatabase = Effect.gen(function* () {
    const { dbPath } = yield* ServerConfig.ServerConfig;
    yield* migrateTo();
    const database = new NodeSqlite.DatabaseSync(dbPath);
    database
      .prepare("INSERT INTO effect_sql_migrations (migration_id, name) VALUES (?, 'FromNewer')")
      .run(newerId);
    database.close();
    return { dbPath, bytes: NodeFS.readFileSync(dbPath) };
  });

  it.effect.each(["server", "command without a server"] as const)(
    "refuses a %s and leaves the database as it is",
    (opener) =>
      Effect.gen(function* () {
        const { dbPath, bytes } = yield* newerDatabase;

        const error = yield* Effect.void.pipe(
          Effect.provide(
            opener === "server" ? SqlitePersistence.layerConfig : SqlitePersistence.layerCliConfig,
          ),
          Effect.flip,
        );

        assert.equal(error._tag, "NewerDatabaseError");
        assert.include(error.message, `${newerId}_FromNewer`);
        assert.propertyVal(error, Runtime.errorExitCode, SERVER_EXIT_CODE_NEWER_DATABASE);
        assert.isTrue(NodeFS.readFileSync(dbPath).equals(bytes));
      }).pipe(Effect.scoped, Effect.provide(layerLecturnHome)),
  );

  // 99 is the last id 0.0.52 recorded, 110 the last one of the nightly from 2026-12-30.
  it.effect.each([
    { last: 99, names: "its own", otherNames: [] },
    { last: 110, names: "its own", otherNames: [] },
    {
      last: 99,
      names: "older",
      otherNames: [
        [41, "ThreadSummaryTimeline"],
        [48, "ProjectionThreadBranchPullRequest"],
        [49, "ProjectionThreadsActiveOrderKey"],
        [50, "ProjectionThreadPullRequests"],
        [51, "ProjectionThreadMessageContext"],
        [52, "ProjectionThreadTitleState"],
        [53, "PullRequestFilesViewed"],
        [54, "ProjectionThreadsAutoSettleDisabledAt"],
      ] as const,
    },
  ])(
    "starts on a published version's database up to $last with $names names",
    ({ last, otherNames }) =>
      Effect.gen(function* () {
        const { dbPath } = yield* ServerConfig.ServerConfig;
        yield* migrateTo(last);
        const database = new NodeSqlite.DatabaseSync(dbPath);
        for (const [id, name] of otherNames) {
          database
            .prepare("UPDATE effect_sql_migrations SET name = ? WHERE migration_id = ?")
            .run(name, id);
        }
        database.close();

        yield* Effect.void.pipe(Effect.provide(SqlitePersistence.layerConfig));

        assert.equal(yield* latestRecordedMigrationId, newerId - 1);
      }).pipe(Effect.scoped, Effect.provide(layerLecturnHome)),
  );

  // An SSH launcher's older `auth pairing create` runs beside the newer server it connects to.
  it.effect("lets a command run beside the running server that owns the home", () =>
    Effect.gen(function* () {
      yield* newerDatabase;
      const { publish } = yield* ownLecturnHome();
      yield* publish({
        version: 1,
        pid: process.pid,
        port: 3773,
        origin: "http://127.0.0.1:3773",
        startedAt: "2026-12-31T00:00:00.000Z",
      });

      yield* Effect.void.pipe(Effect.provide(SqlitePersistence.layerCliConfig));
    }).pipe(Effect.scoped, Effect.provide(layerLecturnHome)),
  );

  it.effect("refuses a command while a server that is not running yet owns the home", () =>
    Effect.gen(function* () {
      yield* newerDatabase;
      // An older server holds the lock too, until it has refused this data itself.
      yield* ownLecturnHome();

      const error = yield* Effect.void.pipe(
        Effect.provide(SqlitePersistence.layerCliConfig),
        Effect.flip,
      );

      assert.equal(error._tag, "NewerDatabaseError");
    }).pipe(Effect.scoped, Effect.provide(layerLecturnHome)),
  );

  // Runs `script` with `database` open in another process, up to its first output.
  const inOtherProcess = Effect.fn(function* (dbPath: string, script: string) {
    const child = yield* Effect.acquireRelease(
      Effect.sync(() =>
        NodeChildProcess.spawn(
          process.execPath,
          [
            "-e",
            `const database = new (require("node:sqlite").DatabaseSync)(process.argv[1]); ${script}`,
            dbPath,
          ],
          { stdio: ["ignore", "pipe", "inherit"] },
        ),
      ),
      (child) => Effect.sync(() => child.kill("SIGKILL")),
    );
    yield* Effect.callback<void>((resume) => {
      child.stdout.once("data", () => resume(Effect.void));
    });
  });
  const lockDatabase = `database.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE"); console.log("locked");`;

  // A newer version's space cleanup locks the database after its server has closed.
  it.effect("waits for a locked database and then refuses it", () =>
    Effect.gen(function* () {
      const { dbPath } = yield* newerDatabase;
      yield* inOtherProcess(dbPath, `${lockDatabase} setTimeout(() => database.close(), 1_000);`);

      const error = yield* Effect.void.pipe(
        Effect.provide(SqlitePersistence.layerConfig),
        Effect.flip,
      );

      assert.equal(error._tag, "NewerDatabaseError");
    }).pipe(Effect.scoped, Effect.provide(layerLecturnHome)),
  );

  it.effect("does not open a database that stays locked", () =>
    Effect.gen(function* () {
      const { dbPath } = yield* newerDatabase;
      yield* inOtherProcess(dbPath, `${lockDatabase} setInterval(() => {}, 1_000);`);
      const startedBefore = workerData.length;

      const error = yield* Effect.void.pipe(
        Effect.provide(SqlitePersistence.layerConfig),
        Effect.flip,
      );

      // The writable connection lives in a worker, so none has started.
      assert.lengthOf(workerData.slice(startedBefore), 0);
      assert.equal(error._tag, "SqlError");
      assert.include(error.message, dbPath);
    }).pipe(Effect.scoped, Effect.provide(layerLecturnHome)),
  );

  // A read-only connection cannot roll back what a killed process left behind.
  it.effect.each(["newer", "current"] as const)(
    "handles an interrupted write to a %s database",
    (data) =>
      Effect.gen(function* () {
        const { dbPath } = yield* ServerConfig.ServerConfig;
        yield* data === "newer" ? newerDatabase : migrateTo();
        yield* inOtherProcess(
          dbPath,
          `database.exec("PRAGMA journal_mode = DELETE; CREATE TABLE filler(x); INSERT INTO filler SELECT zeroblob(1000) FROM effect_sql_migrations; PRAGMA cache_size = 1; BEGIN; UPDATE filler SET x = randomblob(3000)"); require("node:fs").writeSync(1, "written"); process.kill(process.pid, "SIGKILL");`,
        );
        assert.isAbove(NodeFS.statSync(`${dbPath}-journal`).size, 0);

        const opened = yield* Effect.void.pipe(
          Effect.provide(SqlitePersistence.layerConfig),
          Effect.result,
        );

        if (data === "current") assert.equal(opened._tag, "Success");
        else if (opened._tag === "Failure") assert.equal(opened.failure._tag, "NewerDatabaseError");
        else assert.fail("A newer database was opened.");
      }).pipe(Effect.scoped, Effect.provide(layerLecturnHome)),
  );

  it.effect.each(["no", "an empty"] as const)("starts with %s database file", (file) =>
    Effect.gen(function* () {
      const { dbPath } = yield* ServerConfig.ServerConfig;
      if (file === "an empty") NodeFS.writeFileSync(dbPath, "");

      yield* Effect.void.pipe(Effect.provide(SqlitePersistence.layerConfig));

      assert.equal(yield* latestRecordedMigrationId, newerId - 1);
    }).pipe(Effect.scoped, Effect.provide(layerLecturnHome)),
  );

  const allowNewer = ConfigProvider.layer(
    ConfigProvider.fromEnv({ env: { LECTURN_DEV_ALLOW_NEWER_DATABASE: "1" } }),
  );

  it.effect("opens when a contributor allows it", () =>
    Effect.gen(function* () {
      yield* newerDatabase;

      yield* Effect.void.pipe(
        Effect.provide(SqlitePersistence.layerConfig.pipe(Layer.provide(allowNewer))),
      );
    }).pipe(Effect.scoped, Effect.provide(layerLecturnHome)),
  );

  it.effect("ignores the contributors' switch in a published build", () =>
    Effect.gen(function* () {
      const { dbPath } = yield* newerDatabase;
      vi.stubGlobal("__LECTURN_TELEMETRY_CHANNEL__", "stable");
      vi.resetModules();
      const published = yield* Effect.promise(() => import("./databaseMigrationHead.ts")).pipe(
        Effect.ensuring(Effect.sync(() => vi.unstubAllGlobals())),
      );

      const error = yield* published
        .refuseNewerDatabase(dbPath)
        .pipe(Effect.provide(allowNewer), Effect.flip);

      assert.equal(error._tag, "NewerDatabaseError");
    }).pipe(Effect.scoped, Effect.provide(layerLecturnHome)),
  );
});
