// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import type * as NodeWorkerThreads from "node:worker_threads";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { SERVER_DATA_UPDATE_FINISHED, SERVER_DATA_UPDATE_STARTED } from "@lecturn/contracts";
import * as HostProcess from "@lecturn/shared/HostProcess";
import * as NodeSqliteClient from "@lecturn/shared/nodeSqliteClient";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Tracer from "effect/Tracer";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";
import { vi } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerOwnership from "../serverOwnership.ts";
import { migrationManifest, runMigrations } from "./Migrations.ts";
import * as SqlitePersistence from "./Sqlite.ts";

const workers = vi.hoisted((): Array<NodeWorkerThreads.Worker> => []);

vi.mock("node:worker_threads", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeWorkerThreads>();
  class RecordedWorker extends actual.Worker {
    constructor(...args: ConstructorParameters<typeof actual.Worker>) {
      super(...args);
      workers.push(this);
    }
  }
  return { ...actual, Worker: RecordedWorker };
});

it.effect("keeps writes moving past a 48 MiB WAL while a reader retains its snapshot", () => {
  const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lecturn-sqlite-burst-"));
  const dbPath = NodePath.join(tempDir, "state.sqlite");
  const persistence = SqlitePersistence.layerFromPath(dbPath).pipe(
    Layer.provide(NodeServices.layer),
  );

  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const checkpointWorker = workers.at(-1)!;
    yield* sql`CREATE TABLE burst_probe(id INTEGER PRIMARY KEY, payload BLOB)`;
    yield* sql`INSERT INTO burst_probe VALUES (1, NULL)`;
    yield* sql`PRAGMA wal_checkpoint(TRUNCATE)`;
    const reader = yield* Effect.acquireRelease(
      Effect.sync(() => new NodeSqlite.DatabaseSync(dbPath, { readOnly: true })),
      (database) => Effect.sync(() => database.close()),
    );
    reader.exec("BEGIN");
    assert.equal(reader.prepare("SELECT COUNT(*) AS count FROM burst_probe").get()?.count, 1);

    yield* sql.withTransaction(
      sql`INSERT INTO burst_probe VALUES (2, zeroblob(${48 * 1024 * 1024}))`,
    );
    const state = yield* Effect.callback<{
      readonly log: number;
      readonly checkpointed: number;
      readonly blocked: boolean;
    }>((resume) => {
      const onMessage = (message: {
        readonly type?: string;
        readonly log?: number;
        readonly checkpointed?: number;
        readonly blocked?: boolean;
      }) => {
        if (
          message.type === "checkpoint" &&
          typeof message.log === "number" &&
          message.log > 10_000 &&
          typeof message.checkpointed === "number" &&
          typeof message.blocked === "boolean"
        ) {
          checkpointWorker.off("message", onMessage);
          resume(
            Effect.succeed({
              log: message.log,
              checkpointed: message.checkpointed,
              blocked: message.blocked,
            }),
          );
        }
      };
      checkpointWorker.on("message", onMessage);
      checkpointWorker.ref();
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node workers do not accept a target origin.
      checkpointWorker.postMessage("barrier");
      return Effect.sync(() => checkpointWorker.off("message", onMessage));
    });
    assert.isBelow(state.checkpointed, state.log);
    assert.isFalse(state.blocked);

    yield* sql.withTransaction(sql`INSERT INTO burst_probe VALUES (3, NULL)`);
    assert.equal(reader.prepare("SELECT COUNT(*) AS count FROM burst_probe").get()?.count, 1);
    reader.exec("COMMIT");
    assert.equal(reader.prepare("SELECT COUNT(*) AS count FROM burst_probe").get()?.count, 3);
  }).pipe(
    Effect.scoped,
    Effect.provide(persistence),
    Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true }))),
  );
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
      const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
      const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          exit.mockRestore();
          stderr.mockRestore();
        }),
      );
      // Vitest may listen too, so call only the listeners the update adds.
      const before = process.listeners("SIGTERM");
      const added = () => process.listeners("SIGTERM").filter((entry) => !before.includes(entry));
      const messages: Array<unknown> = [];
      const seen: Array<number> = [];
      let stop = () => {};
      // The span of the pending migration opens inside its transaction.
      const tracer = Tracer.make({
        span(options) {
          if (options.name.startsWith("Migrator ")) {
            assert.equal(recordedId(), latestId - 1);
            stop();
            for (const listener of added()) listener("SIGTERM");
            seen.push(exit.mock.calls.length);
            for (const listener of added()) listener("SIGTERM");
            seen.push(exit.mock.calls.length);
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
      assert.deepEqual(seen, [0, 1]);
      assert.deepEqual(exit.mock.calls, [[130]]);
      // The desktop app and the service stop the server for good 5 s after the first signal.
      assert.include(
        String(stderr.mock.calls[0]?.[0]),
        "If it is stopped before the update is done, the next start runs it again.",
      );
      assert.deepEqual(added(), []);
      assert.include(String(messages[0]), SERVER_DATA_UPDATE_STARTED);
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
      return messages.map(String).filter((message) => !message.startsWith("Migrations ran"));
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
    const latestId = migrationManifest.at(-1)![0];
    yield* runMigrations({ toMigrationInclusive: latestId - 1 }).pipe(
      Effect.provide(NodeSqliteClient.layer({ filename: dbPath })),
    );
    const prepare = NodeSqlite.DatabaseSync.prototype.prepare;
    const spy = vi.spyOn(NodeSqlite.DatabaseSync.prototype, "prepare").mockImplementation(function (
      this: NodeSqlite.DatabaseSync,
      sql,
      ...rest
    ) {
      if (sql.includes("INSERT INTO orchestration_v2_projection_turn_item_counts")) {
        throw Object.assign(new Error("database or disk is full"), { errcode: 13 });
      }
      return prepare.call(this, sql, ...rest);
    });
    yield* Effect.addFinalizer(() => Effect.sync(() => spy.mockRestore()));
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
    spy.mockRestore();
    assert.equal(
      database.prepare("SELECT MAX(migration_id) AS id FROM effect_sql_migrations").get()?.id,
      latestId - 1,
    );
    database.close();
  }).pipe(Effect.scoped),
);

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
  yield* ServerOwnership.acquireServerOwnership(serverRuntimeStatePath).pipe(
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
