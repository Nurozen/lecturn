import { assert, it } from "@effect/vitest";
import { ThreadId } from "@lecturn/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { readHistoryRevisions } from "../apps/threadHistoryRevision.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectionMaintenance from "./ProjectionMaintenance.ts";

const appThreadId = ThreadId.make("thread:lecturn-prune-app");
const plainThreadId = ThreadId.make("thread:lecturn-prune-plain");
const createdAt = "2026-11-01T00:00:00.000Z";

/**
 * Two threads, one in a Lecturn App project. Each has a completed provider turn (its newest
 * history event), then a running provider turn and two metadata events. A pass a day ago
 * marked the head.
 */
const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  for (const [projectId, appId] of [
    ["project-app", "dev.example.app"],
    ["project-plain", null],
  ] as const) {
    yield* sql`
      INSERT INTO projection_projects (
        project_id, title, workspace_root, scripts_json, created_at, updated_at, app_id
      ) VALUES (${projectId}, ${projectId}, ${`/tmp/${projectId}`}, '[]', ${createdAt},
        ${createdAt}, ${appId})`;
  }
  for (const [threadId, projectId] of [
    [appThreadId, "project-app"],
    [plainThreadId, "project-plain"],
  ] as const) {
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, payload_json
      ) VALUES (
        ${threadId}, ${projectId}, ${threadId}, 'codex', 'full-access', 'default',
        ${createdAt}, ${createdAt}, '{}'
      )`;
  }
  const rows = [
    ["message", "message.updated", { id: "message-1", role: "user", streaming: false }],
    ["completed", "provider-turn.updated", { id: "turn-1", status: "completed" }],
    ["running", "provider-turn.updated", { id: "turn-2", status: "running" }],
    ["visited", "thread.visited", {}],
    ["issue", "thread.issue-synced", {}],
    ["renamed", "thread.metadata-updated", {}],
  ] as const;
  for (const threadId of [appThreadId, plainThreadId]) {
    for (const [index, [id, type, payload]] of rows.entries()) {
      yield* sql`
        INSERT INTO orchestration_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type,
          occurred_at, actor_kind, payload_json, metadata_json, application_event_version
        ) VALUES (
          ${`${threadId}:${id}`}, 'thread', ${threadId}, ${index + 1}, ${type},
          ${createdAt}, 'server', ${JSON.stringify(payload)}, '{}', 2
        )`;
    }
  }
  for (const name of ["thread-projections", "event-log-prune-mark"]) {
    yield* sql`
      INSERT INTO orchestration_v2_projection_metadata (
        projection_name, schema_version, last_sequence, updated_at
      ) VALUES (${name}, 1, ${rows.length * 2}, '1969-12-30T00:00:00.000Z')
      ON CONFLICT(projection_name) DO UPDATE SET
        last_sequence = excluded.last_sequence, updated_at = excluded.updated_at`;
  }
});

const pruneAndList = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
  yield* maintenance.pruneEventStore();
  const rows = yield* sql<{ readonly event_id: string }>`
    SELECT event_id FROM orchestration_events ORDER BY sequence ASC`;
  return rows.map((row) => row.event_id);
});

// Covered-event pruning is switched on; `layerDefault` leaves the switch at its default.
const layer = (floor: Option.Option<number>) =>
  ProjectionMaintenance.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(ProjectionMaintenance.CompactionFloor, {
          pullRequestLinkFloor: Effect.succeedNone,
          eventFloor: Effect.succeed(floor),
        }),
        Layer.succeed(ProjectionMaintenance.PruneCoveredEvents, true),
      ),
    ),
    Layer.provideMerge(SqlitePersistence.layerMemory),
  );

const layerDefault = ProjectionMaintenance.layer.pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

it.effect("deletes only superseded events and publishes no pruned mark by default", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seed;
    // A later rename supersedes an earlier visit and issue sync; everything else stays.
    const kept = ["message", "completed", "running", "renamed"];
    assert.deepEqual(yield* pruneAndList, [
      ...kept.map((id) => `${appThreadId}:${id}`),
      ...kept.map((id) => `${plainThreadId}:${id}`),
    ]);
    const marks = yield* sql<{ readonly projection_name: string; readonly updated_at: string }>`
      SELECT projection_name, updated_at FROM orchestration_v2_projection_metadata
      WHERE projection_name LIKE 'event-log-%' ORDER BY projection_name`;
    assert.deepEqual(marks, [
      { projection_name: "event-log-prune-mark", updated_at: "1969-12-30T00:00:00.000Z" },
    ]);
  }).pipe(Effect.provide(layerDefault)),
);

it.effect("keeps an app thread's newest history event, so its Lecturn Apps revision holds", () =>
  Effect.gen(function* () {
    yield* seed;
    const before = yield* readHistoryRevisions([appThreadId]);
    assert.deepEqual(yield* pruneAndList, [
      `${appThreadId}:completed`,
      `${appThreadId}:renamed`,
      `${plainThreadId}:renamed`,
    ]);
    assert.deepEqual(yield* readHistoryRevisions([appThreadId]), before);
    assert.equal(before.get(appThreadId), 2);
  }).pipe(Effect.provide(layer(Option.none()))),
);

it.effect("keeps every event above the compaction floor", () =>
  Effect.gen(function* () {
    yield* seed;
    // The floor sits at the plain thread's completed turn (sequence 8).
    assert.deepEqual(yield* pruneAndList, [
      `${appThreadId}:completed`,
      `${appThreadId}:renamed`,
      `${plainThreadId}:running`,
      `${plainThreadId}:visited`,
      `${plainThreadId}:issue`,
      `${plainThreadId}:renamed`,
    ]);
  }).pipe(Effect.provide(layer(Option.some(8)))),
);
