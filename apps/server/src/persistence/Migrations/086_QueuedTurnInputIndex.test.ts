import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@lecturn/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";
import QueuedTurnInputIndexJsonValid from "./092_QueuedTurnInputIndexJsonValid.ts";

const queuedInputIndex = "orchestration_v2_projection_turn_items_queued_input_idx";

/** The index as Lecturn builds before upstream's json_valid guard created it at 105. */
const unguardedIndex = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DROP INDEX ${sql(queuedInputIndex)}`;
  yield* sql`
    CREATE INDEX ${sql(queuedInputIndex)}
    ON orchestration_v2_projection_turn_items(run_id)
    WHERE type = 'user_message' AND json_extract(payload_json, '$.inputIntent') = 'queued_turn'
  `;
});

const layer = it.layer(NodeSqliteClient.layer({ filename: ":memory:" }));

layer("086_QueuedTurnInputIndex", (it) => {
  it.effect("keeps a user message with a malformed payload migratable and writable", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 104 });
      const insertUserMessage = (id: string) => sql`
        INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json
        )
        VALUES (
          ${id}, 'thread-1', 'run-1', 1, 'user_message', 'completed',
          '2026-11-14T00:00:00.000Z', '{not json'
        )
      `;
      yield* insertUserMessage("before-86");

      yield* runMigrations();
      yield* insertUserMessage("after-86");

      const rows = yield* sql<{ readonly turn_item_id: string }>`
        SELECT turn_item_id FROM orchestration_v2_projection_turn_items ORDER BY turn_item_id
      `;
      assert.deepEqual(
        rows.map((row) => row.turn_item_id),
        ["after-86", "before-86"],
      );
    }),
  );

  it.effect("upstream's migration re-guards an index that was made without the guard", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 110 });
      yield* unguardedIndex;

      yield* QueuedTurnInputIndexJsonValid;
      yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json
        )
        VALUES (
          'malformed', 'thread-1', 'run-1', 1, 'user_message', 'completed',
          '2026-11-14T00:00:00.000Z', '{not json'
        )
      `;
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps an unguarded index, so the build that made it can still count held input", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 110 });
      yield* unguardedIndex;
      const insertUserMessage = (id: string, inputIntent: string) => sql`
        INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json
        )
        VALUES (
          ${id}, 'thread-1', 'run-1', 1, 'user_message', 'completed',
          '2026-11-14T00:00:00.000Z', ${JSON.stringify({ inputIntent })}
        )
      `;
      yield* insertUserMessage("held", "queued_turn");
      yield* insertUserMessage("sent", "turn_start");

      yield* runMigrations();

      assert.deepEqual(
        yield* sql`SELECT migration_id FROM effect_sql_migrations WHERE migration_id = 111`,
        [{ migration_id: 111 }],
      );
      // As ProjectionStore reads it. SQLite refuses INDEXED BY when the index does not cover the query.
      const guarded = yield* sql`
        SELECT COUNT(*) AS held FROM orchestration_v2_projection_turn_items
          INDEXED BY ${sql(queuedInputIndex)}
        WHERE run_id = 'run-1' AND type = 'user_message'
          AND json_valid(payload_json)
          AND json_extract(payload_json, '$.inputIntent') = 'queued_turn'
      `;
      // As the builds before the guard read it.
      const unguarded = yield* sql`
        SELECT COUNT(*) AS held FROM orchestration_v2_projection_turn_items
          INDEXED BY ${sql(queuedInputIndex)}
        WHERE run_id = 'run-1' AND type = 'user_message'
          AND json_extract(payload_json, '$.inputIntent') = 'queued_turn'
      `;
      assert.deepEqual([guarded, unguarded], [[{ held: 1 }], [{ held: 1 }]]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});
