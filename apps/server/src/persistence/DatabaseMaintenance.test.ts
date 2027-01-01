import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { SquireId } from "@lecturn/contracts";
import * as HostProcess from "@lecturn/shared/HostProcess";
import * as NodeSqliteClient from "@lecturn/shared/nodeSqliteClient";
import * as Clock from "effect/Clock";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as DatabaseMaintenance from "./DatabaseMaintenance.ts";
import * as Sqlite from "./Sqlite.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as SquireRepository from "../squire/SquireRepository.ts";
import { squireRow } from "../squire/testkit/scopeHarness.ts";

type SquireState = {
  readonly squire: Partial<SquireRepository.SquireRow> | null;
  readonly cursorEnabled: boolean;
  readonly squireTables: boolean;
  /** Where decision ingestion stopped; the log head when absent. */
  readonly decisionCursor?: number;
  /** Where the Stave lifecycle tail stopped; the log head when absent. */
  readonly staveCursor?: number;
};

/**
 * A migrated database stopped with the Squire reactor cursor at sequence 2, after a
 * pruning pass a day ago marked the head. Thread A: five snapshots of one PR link.
 * Thread B: three snapshots, then a whole-thread metadata event.
 */
const seedSquireDatabase = (dbPath: string, state: SquireState) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const link = (thread: string, id: string, version: number) => sql`
      INSERT INTO orchestration_events (
        event_id, aggregate_kind, stream_id, stream_version, event_type,
        occurred_at, actor_kind, payload_json, metadata_json, application_event_version
      ) VALUES (
        ${id}, 'thread', ${thread}, ${version}, 'thread.pull-request-link-updated',
        '2026-11-01T00:00:00.000Z', 'server',
        '{"host":"github.com","repository":"owner/repo","number":7}', '{}', 2
      )`;
    for (const n of [1, 2, 3, 4, 5]) yield* link("thread:a", `a${n}`, n);
    for (const n of [1, 2, 3]) yield* link("thread:b", `b${n}`, n);
    yield* sql`
      INSERT INTO orchestration_events (
        event_id, aggregate_kind, stream_id, stream_version, event_type,
        occurred_at, actor_kind, payload_json, metadata_json, application_event_version
      ) VALUES (
        'b-meta', 'thread', 'thread:b', 4, 'thread.metadata-updated',
        '2026-11-01T00:00:00.000Z', 'server', '{}', '{}', 2
      )`;
    // These threads have no `thread.created`, so up-to-date projections are
    // just the metadata row.
    const throughSequence = yield* (yield* EventStore.EventStoreV2).latestSequence();
    for (const name of ["thread-projections", "event-log-prune-mark"]) {
      yield* sql`
        INSERT INTO orchestration_v2_projection_metadata (
          projection_name, schema_version, last_sequence, updated_at
        ) VALUES (
          ${name}, ${ProjectionStore.ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION},
          ${throughSequence}, '1969-12-30T00:00:00.000Z'
        )
        ON CONFLICT(projection_name) DO UPDATE SET
          schema_version = excluded.schema_version, last_sequence = excluded.last_sequence,
          updated_at = excluded.updated_at`;
    }
    yield* sql`UPDATE decision_ingestion_cursor
      SET sequence = ${state.decisionCursor ?? throughSequence} WHERE id = 1`;
    yield* sql`UPDATE stave_lifecycle_cursor
      SET last_applied_sequence = ${state.staveCursor ?? throughSequence}`;
    const repository = yield* SquireRepository.SquireRepository;
    if (state.squire !== null) {
      yield* repository.createSquire(squireRow(SquireId.make("squire:release"), state.squire));
    }
    yield* repository.writeCursor({ sequence: 2, enabled: state.cursorEnabled });
    if (!state.squireTables) {
      yield* sql`DROP TABLE squire`;
      yield* sql`DROP TABLE squire_reactor_cursor`;
    }
  }).pipe(
    Effect.provide(
      Layer.merge(EventStore.layer, SquireRepository.layer).pipe(
        Layer.provideMerge(Sqlite.layerFromPath(dbPath)),
      ),
    ),
  );

const listEventIds = (dbPath: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ readonly event_id: string }>`
      SELECT event_id FROM orchestration_events ORDER BY sequence ASC`;
    return rows.map((row) => row.event_id);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath, readonly: true })));

const compactedAsBefore = ["a1", "a5", "b-meta"];

// Covered pruning keeps only each stream's newest event.
const prunedAsUpstream = ["a5", "b-meta"];

/** `doctor` reads `LECTURN_PRUNE_COVERED_EVENTS` from its environment; unset is off. */
const compactWith = (dbPath: string, env: Record<string, unknown>) =>
  Effect.flatMap(DatabaseMaintenance.DatabaseMaintenance, (maintenance) =>
    maintenance.compact(dbPath),
  ).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(env))));
const covered = { LECTURN_PRUNE_COVERED_EVENTS: true };

it.layer(DatabaseMaintenance.layer.pipe(Layer.provideMerge(NodeServices.layer)))(
  "DatabaseMaintenance",
  (it) => {
    it.effect("reports an unreadable database as an inspection failure", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const maintenance = yield* DatabaseMaintenance.DatabaseMaintenance;
        const dbPath = path.join(
          yield* fs.makeTempDirectoryScoped({ prefix: "lecturn-inspect-" }),
          "statev2.sqlite",
        );
        yield* fs.writeFileString(dbPath, "not a database");
        const failure = yield* Effect.flip(maintenance.inspect(dbPath));
        assert.equal(failure._tag, "DatabaseInspectError");
      }),
    );

    it.effect("reports and deletes only the V1 database", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const maintenance = yield* DatabaseMaintenance.DatabaseMaintenance;
        const userdata = yield* fs.makeTempDirectoryScoped({ prefix: "lecturn-legacy-" });
        const dbPath = path.join(userdata, "statev2.sqlite");
        const legacy = path.join(userdata, "state.sqlite");
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY)`;
          yield* sql`CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY)`;
          yield* sql`CREATE TABLE retained_data (value TEXT)`;
          yield* sql`INSERT INTO retained_data VALUES ('keep')`;
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
        assert.isNull((yield* maintenance.inspect(dbPath)).legacyDatabaseBytes);

        const openLegacy = NodeSqliteClient.layer({ filename: legacy });
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`PRAGMA journal_mode = WAL`;
          yield* sql`CREATE TABLE v1_data (value TEXT)`;
          yield* sql`INSERT INTO v1_data VALUES ('rollback')`;
          yield* sql`CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, deleted_at TEXT)`;
          yield* sql`CREATE TABLE projection_threads (thread_id TEXT PRIMARY KEY, deleted_at TEXT)`;
          yield* sql`INSERT INTO projection_projects VALUES ('legacy-project', NULL)`;
          yield* sql`INSERT INTO projection_threads VALUES ('legacy-thread', NULL), ('deleted-thread', '2026-10-01')`;
        }).pipe(Effect.provide(openLegacy));
        assert.isAbove((yield* maintenance.inspect(dbPath)).legacyDatabaseBytes ?? 0, 0);

        assert.deepEqual((yield* maintenance.inspect(dbPath)).legacyOnlyRecords, {
          projects: 1,
          threads: 1,
        });
        const missing = yield* Effect.flip(maintenance.removeLegacyDatabase(dbPath));
        assert.equal(missing._tag, "LegacyDatabaseHasUnmigratedRecordsError");
        assert.isTrue(yield* fs.exists(legacy));

        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`INSERT INTO projection_projects VALUES ('legacy-project')`;
          yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES ('legacy-thread')`;
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
        assert.deepEqual((yield* maintenance.inspect(dbPath)).legacyOnlyRecords, {
          projects: 0,
          threads: 0,
        });

        // Lecturn V1 still running against it keeps it.
        const refused = yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`SELECT value FROM v1_data`;
          const failure = yield* Effect.flip(maintenance.removeLegacyDatabase(dbPath));
          assert.deepEqual(yield* sql`SELECT value FROM v1_data`, [{ value: "rollback" }]);
          return failure;
        }).pipe(Effect.provide(openLegacy));
        assert.equal(refused._tag, "DatabaseInUseError");
        assert.isTrue(yield* fs.exists(legacy));

        yield* Effect.flatMap(DatabaseMaintenance.DatabaseMaintenance, (service) =>
          service.removeLegacyDatabase(dbPath),
        ).pipe(
          Effect.provide(Layer.fresh(DatabaseMaintenance.layer)),
          Effect.provideService(HostProcess.Platform, "win32"),
          Effect.provideService(FileSystem.FileSystem, {
            ...fs,
            remove: (target, options) =>
              Effect.gen(function* () {
                if (target === legacy) {
                  yield* Effect.gen(function* () {
                    const sql = yield* SqlClient.SqlClient;
                    yield* sql`PRAGMA busy_timeout = 0`;
                    yield* sql`BEGIN EXCLUSIVE`;
                    yield* sql`COMMIT`;
                  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: legacy })));
                  // Create sidecars after the probe closes so only Doctor can remove them.
                  yield* fs.writeFileString(`${legacy}-wal`, "leftover WAL");
                  yield* fs.writeFileString(`${legacy}-shm`, "leftover SHM");
                }
                yield* fs.remove(target, options);
              }),
          }),
        );
        assert.isFalse(yield* fs.exists(legacy));
        assert.isFalse(yield* fs.exists(`${legacy}-wal`));
        assert.isFalse(yield* fs.exists(`${legacy}-shm`));
        assert.isTrue(yield* fs.exists(dbPath));
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          assert.deepEqual(yield* sql`SELECT value FROM retained_data`, [{ value: "keep" }]);
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath, readonly: true })));
        assert.isNull((yield* maintenance.inspect(dbPath)).legacyDatabaseBytes);
      }),
    );

    it.effect("runs a repair requested from Settings once and keeps its failure for Settings", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "lecturn-requested-reclaim-" });
        const dbPath = path.join(baseDir, "userdata", "statev2.sqlite");
        const files = DatabaseMaintenance.reclaimFiles(path, dbPath);
        yield* Effect.void.pipe(Effect.provide(Sqlite.layerFromPath(dbPath)));
        const autoVacuum = Effect.flatMap(
          SqlClient.SqlClient,
          (sql) => sql<{ readonly auto_vacuum: number }>`PRAGMA auto_vacuum`,
        ).pipe(
          Effect.map((rows) => rows[0]?.auto_vacuum),
          Effect.provide(NodeSqliteClient.layer({ filename: dbPath, readonly: true })),
        );
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`PRAGMA auto_vacuum = NONE`;
          yield* sql`VACUUM`;
          yield* sql`CREATE TABLE retained_data (value TEXT)`;
          yield* sql`INSERT INTO retained_data VALUES ('keep')`;
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));

        // Every server exit runs this; without a request it must leave the database alone.
        yield* DatabaseMaintenance.runRequestedReclaim(dbPath);
        assert.equal(yield* autoVacuum, 0);

        yield* fs.writeFileString(files.request, "");
        yield* fs.writeFileString(files.failure, "an earlier failure");
        yield* DatabaseMaintenance.runRequestedReclaim(dbPath);
        assert.isFalse(yield* fs.exists(files.request));
        assert.isFalse(yield* fs.exists(files.failure));
        assert.equal(yield* autoVacuum, 2);
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          assert.deepEqual(yield* sql`SELECT value FROM retained_data`, [{ value: "keep" }]);
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath, readonly: true })));

        // An older version left with the request must not repair data that a newer one updated.
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`INSERT INTO effect_sql_migrations (migration_id, name)
            SELECT MAX(migration_id) + 1, 'FromNewer' FROM effect_sql_migrations`;
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
        yield* fs.writeFileString(files.request, "");
        yield* DatabaseMaintenance.runRequestedReclaim(dbPath);
        assert.include(yield* fs.readFileString(files.failure), "FromNewer");

        const brokenPath = path.join(baseDir, "broken", "statev2.sqlite");
        const broken = DatabaseMaintenance.reclaimFiles(path, brokenPath);
        yield* fs.makeDirectory(path.dirname(brokenPath));
        yield* fs.writeFileString(brokenPath, "not a database");
        yield* fs.writeFileString(broken.request, "");
        yield* DatabaseMaintenance.runRequestedReclaim(brokenPath);
        assert.isFalse(
          yield* fs.exists(broken.request),
          "a failed repair must not rerun on every exit",
        );
        assert.equal(
          yield* fs.readFileString(broken.failure),
          new DatabaseMaintenance.DatabaseCompactError({ path: brokenPath, cause: null }).message,
        );
      }),
    );

    it.effect("refuses a repair whose copies would not fit on disk", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dbPath = path.join(
          yield* fs.makeTempDirectoryScoped({ prefix: "lecturn-reclaim-space-" }),
          "statev2.sqlite",
        );
        assert.isNull(yield* DatabaseMaintenance.reclaimSpaceShortfall(dbPath, 1024));
        const huge = 2 ** 60;
        const shortfall = yield* DatabaseMaintenance.reclaimSpaceShortfall(dbPath, huge);
        assert.isAtLeast(shortfall?.neededBytes ?? 0, huge);
        assert.isBelow(shortfall?.freeBytes ?? Infinity, huge);
      }),
    );

    it.effect("compacts an existing database offline only once its server has stopped", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const maintenance = yield* DatabaseMaintenance.DatabaseMaintenance;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "lecturn-compact-" });
        const dbPath = path.join(baseDir, "userdata", "statev2.sqlite");
        // Opening the database migrates it.
        yield* Effect.void.pipe(Effect.provide(Sqlite.layerFromPath(dbPath)));
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`PRAGMA auto_vacuum = NONE`;
          yield* sql`VACUUM`;
          yield* sql`CREATE TABLE retained_data (value TEXT)`;
          yield* sql`INSERT INTO retained_data VALUES ('keep')`;
          yield* sql`CREATE TABLE discarded_data (value BLOB)`;
          yield* sql`INSERT INTO discarded_data VALUES (zeroblob(4194304))`;
          yield* sql`DROP TABLE discarded_data`;
          yield* sql`
            INSERT INTO orchestration_v2_projection_messages (
              message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
            )
            VALUES (
              'message-1', 'thread-1', NULL, NULL, 'user', 0,
              '2026-09-01T00:00:00.000Z', '2026-09-01T00:00:00.000Z', '{"text":"needle"}'
            )
          `;
          // An index that drifted from its rows, as a renumbering VACUUM would leave it.
          yield* sql`
            INSERT INTO orchestration_v2_message_search (orchestration_v2_message_search)
            VALUES ('delete-all')
          `;
          yield* sql`PRAGMA wal_checkpoint(TRUNCATE)`;
          yield* sql`INSERT INTO orchestration_v2_legacy_imports (
            thread_id, source_updated_at, shell_imported_at, transcript_imported_at, imported_message_count
          ) VALUES ('imported', '2026-10-17', '2026-10-17', '2026-10-17', 0)`;
          yield* sql`WITH RECURSIVE history(n) AS (
            SELECT 1 UNION ALL SELECT n + 1 FROM history WHERE n < 51
          ) INSERT INTO orchestration_command_receipts (
            command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence, status, command_type
          ) SELECT 'legacy-' || n, 'thread', 'imported', '2026-10-17', 0, 'accepted', 'legacy' FROM history`;
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));

        const sizeBefore = (yield* fs.stat(dbPath)).size;
        const refused = yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`SELECT value FROM retained_data`;
          return yield* maintenance.compact(dbPath).pipe(Effect.flip);
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
        assert.equal(refused._tag, "DatabaseInUseError");
        assert.equal((yield* fs.stat(dbPath)).size, sizeBefore);

        const clock = yield* Clock.Clock;
        const pauses: number[] = [];
        let activeNanos = 0n;
        const steps: string[] = [];
        const result = yield* maintenance
          .compact(dbPath, (step) => Effect.sync(() => steps.push(step)))
          .pipe(
            Effect.provideService(Clock.Clock, {
              ...clock,
              // Exceed the background budget whenever the compactor checks elapsed time.
              monotonicTimeNanos: Effect.sync(() => (activeNanos += 30_000_000n)),
              sleep: (duration) =>
                Effect.sync(() => {
                  pauses.push(Duration.toMillis(duration));
                }),
            }),
          );
        assert.deepEqual(pauses, [], "offline doctor must not throttle compaction");
        assert.deepEqual(steps, ["prune-events", "vacuum", "rebuild-search", "checkpoint"]);
        assert.equal(result.deletedReceiptCount, 51);
        assert.isBelow(result.afterBytes, result.beforeBytes - 3 * 1024 * 1024);
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          assert.deepEqual(yield* sql`PRAGMA auto_vacuum`, [{ auto_vacuum: 2 }]);
          assert.deepEqual(yield* sql`SELECT value FROM retained_data`, [{ value: "keep" }]);
          assert.deepEqual(
            yield* sql`
              SELECT messages.message_id AS "messageId"
              FROM orchestration_v2_message_search AS search
              INNER JOIN orchestration_v2_projection_messages AS messages
                ON messages.rowid = search.rowid
              WHERE orchestration_v2_message_search MATCH '"needle"'
            `,
            [{ messageId: "message-1" }],
          );
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath, readonly: true })));
      }),
    );

    it.effect(
      "keeps PR link events above the cursor of an active Squire's last enabled start",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dbPath = path.join(
            yield* fs.makeTempDirectoryScoped({ prefix: "lecturn-squire-floor-" }),
            "statev2.sqlite",
          );
          yield* seedSquireDatabase(dbPath, {
            squire: {},
            cursorEnabled: true,
            squireTables: true,
          });
          yield* compactWith(dbPath, {});
          // a2 is at the cursor, so already consumed.
          assert.deepEqual(yield* listEventIds(dbPath), [
            "a1",
            "a3",
            "a4",
            "a5",
            "b1",
            "b2",
            "b3",
            "b-meta",
          ]);
        }).pipe(Effect.scoped),
    );

    const squireStates = [
      {
        label: "the switch off at the last start",
        squire: {},
        cursorEnabled: false,
        squireTables: true,
      },
      { label: "no Squire", squire: null, cursorEnabled: true, squireTables: true },
      {
        label: "only a paused Squire",
        squire: { status: "paused" },
        cursorEnabled: true,
        squireTables: true,
      },
      { label: "no Squire tables", squire: {}, cursorEnabled: true, squireTables: false },
    ] as const;

    it.effect.each(squireStates)("compacts PR link events as before with $label", (state) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dbPath = path.join(
          yield* fs.makeTempDirectoryScoped({ prefix: "lecturn-squire-floor-" }),
          "statev2.sqlite",
        );
        yield* seedSquireDatabase(dbPath, state);
        yield* compactWith(dbPath, {});
        assert.deepEqual(yield* listEventIds(dbPath), compactedAsBefore);
      }).pipe(Effect.scoped),
    );

    it.effect("compacts as before past every cursor but an active Squire's by default", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const maintenance = yield* DatabaseMaintenance.DatabaseMaintenance;
        const dbPath = path.join(
          yield* fs.makeTempDirectoryScoped({ prefix: "lecturn-default-floor-" }),
          "statev2.sqlite",
        );
        yield* seedSquireDatabase(dbPath, {
          squire: null,
          cursorEnabled: true,
          squireTables: true,
          decisionCursor: 4,
          staveCursor: 4,
        });
        // No config provider: the process environment, which leaves the switch unset.
        yield* maintenance.compact(dbPath);
        assert.deepEqual(yield* listEventIds(dbPath), compactedAsBefore);
      }).pipe(Effect.scoped),
    );

    it.effect(
      "keeps events above the cursor of an active Squire's last enabled start when pruning covered events",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dbPath = path.join(
            yield* fs.makeTempDirectoryScoped({ prefix: "lecturn-squire-floor-" }),
            "statev2.sqlite",
          );
          yield* seedSquireDatabase(dbPath, {
            squire: {},
            cursorEnabled: true,
            squireTables: true,
          });
          yield* compactWith(dbPath, covered);
          // a1 and a2 are at or below the cursor, so already consumed.
          assert.deepEqual(yield* listEventIds(dbPath), [
            "a3",
            "a4",
            "a5",
            "b1",
            "b2",
            "b3",
            "b-meta",
          ]);
        }).pipe(Effect.scoped),
    );

    it.effect.each(squireStates)("prunes PR link events as upstream with $label", (state) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dbPath = path.join(
          yield* fs.makeTempDirectoryScoped({ prefix: "lecturn-squire-floor-" }),
          "statev2.sqlite",
        );
        yield* seedSquireDatabase(dbPath, state);
        yield* compactWith(dbPath, covered);
        assert.deepEqual(yield* listEventIds(dbPath), prunedAsUpstream);
      }).pipe(Effect.scoped),
    );

    it.effect.each([
      { label: "decision ingestion", cursors: { decisionCursor: 4 } },
      // No lifecycle tail runs offline; the next server start resumes from this cursor.
      { label: "the Stave lifecycle tail", cursors: { staveCursor: 4 } },
    ] as const)("keeps events above the cursor $label stopped at", ({ cursors }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dbPath = path.join(
          yield* fs.makeTempDirectoryScoped({ prefix: "lecturn-cursor-floor-" }),
          "statev2.sqlite",
        );
        yield* seedSquireDatabase(dbPath, {
          squire: null,
          cursorEnabled: true,
          squireTables: true,
          ...cursors,
        });
        yield* compactWith(dbPath, covered);
        assert.deepEqual(yield* listEventIds(dbPath), ["a5", "b1", "b2", "b3", "b-meta"]);
      }).pipe(Effect.scoped),
    );
  },
);
