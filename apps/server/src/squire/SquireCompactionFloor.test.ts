import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { SquireId } from "@lecturn/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as ProjectionMaintenance from "../orchestration-v2/ProjectionMaintenance.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as StaveLifecycleTail from "../stave/lifecycle/StaveLifecycleTail.ts";
import * as LayerSquire from "./layerSquire.ts";
import * as SquireRepository from "./SquireRepository.ts";
import * as SquireSwitch from "./SquireSwitch.ts";
import { squireRow } from "./testkit/scopeHarness.ts";

/** The server's storage branch; `pruneCovered` sets `LECTURN_PRUNE_COVERED_EVENTS`, unset by default. */
const storageLayer = (
  squireEnabled: boolean,
  options: {
    readonly pruneCovered?: boolean;
    /** A floorless default instance the runtime builds first, as the server's runtime does. */
    readonly runtimeMaintenanceFirst?: boolean;
  } = {},
) =>
  Layer.mergeAll(
    LayerSquire.layerDatabaseStorage,
    SquireRepository.layer,
    StaveLifecycleTail.layer,
  ).pipe(
    options.runtimeMaintenanceFirst
      ? Layer.provideMerge(ProjectionMaintenance.layer)
      : (layer) => layer,
    Layer.provide(OrchestrationEventStore.layer),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provide(SquireSwitch.layerTest(squireEnabled)),
    Layer.provide(
      Layer.effect(
        ServerConfig.ServerConfig,
        Effect.map(ServerConfig.ServerConfig, (config) =>
          options.pruneCovered === undefined
            ? config
            : { ...config, pruneCoveredEventsEnabled: options.pruneCovered },
        ),
      ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "squire-floor-" }))),
    ),
    Layer.provide(NodeServices.layer),
  );

/**
 * Thread A: five snapshots of one PR link. Thread B: three snapshots, then a
 * whole-thread metadata event. A pruning pass a day ago marked the head.
 */
const seedHistory = (decisionCursor = 9, staveCursor = 9) =>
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
    for (const name of ["thread-projections", "event-log-prune-mark"]) {
      yield* sql`
      INSERT INTO orchestration_v2_projection_metadata (
        projection_name, schema_version, last_sequence, updated_at
      ) VALUES (${name}, 1, 9, '1969-12-30T00:00:00.000Z')
      ON CONFLICT(projection_name) DO UPDATE SET
        last_sequence = excluded.last_sequence, updated_at = excluded.updated_at`;
    }
    yield* sql`UPDATE decision_ingestion_cursor SET sequence = ${decisionCursor} WHERE id = 1`;
    yield* sql`UPDATE stave_lifecycle_cursor SET last_applied_sequence = ${staveCursor}`;
  });

const compactAndList = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
  yield* maintenance.pruneEventStore();
  const rows = yield* sql<{ readonly event_id: string }>`
    SELECT event_id FROM orchestration_events ORDER BY sequence ASC`;
  return rows.map((row) => row.event_id);
});

const squireId = SquireId.make("squire:release");

const withSquire = (overrides: Partial<SquireRepository.SquireRow>) =>
  Effect.gen(function* () {
    const repository = yield* SquireRepository.SquireRepository;
    yield* repository.createSquire(squireRow(squireId, overrides));
    // a1 and a2 consumed.
    yield* repository.writeCursor({ sequence: 2, enabled: true });
  });

const compactedAsToday = ["a1", "a5", "b-meta"];

// Covered pruning keeps only each stream's newest event.
const prunedAsUpstream = ["a5", "b-meta"];

const setTailLive = (live: boolean) =>
  Effect.flatMap(StaveLifecycleTail.StaveLifecycleTail, (tail) => Ref.set(tail.live, live));

// The switch-off rule, with the server's default config.
describe("SquireCompactionFloor", () => {
  it.effect("keeps PR link events above the cursor while an active Squire may read them", () =>
    Effect.gen(function* () {
      yield* seedHistory();
      yield* withSquire({});
      assert.deepEqual(yield* compactAndList, ["a1", "a3", "a4", "a5", "b1", "b2", "b3", "b-meta"]);
    }).pipe(Effect.provide(storageLayer(true))),
  );

  it.effect("compacts as today with the switch off", () =>
    Effect.gen(function* () {
      yield* seedHistory();
      yield* withSquire({});
      assert.deepEqual(yield* compactAndList, compactedAsToday);
    }).pipe(Effect.provide(storageLayer(false))),
  );

  it.effect.each([
    { label: "no Squire", overrides: null },
    { label: "only a paused Squire", overrides: { status: "paused" } },
    { label: "only a Squire being deleted", overrides: { lifecycle: "deleting" } },
  ] as const)("compacts as today with $label", ({ overrides }) =>
    Effect.gen(function* () {
      yield* seedHistory();
      if (overrides !== null) yield* withSquire(overrides);
      assert.deepEqual(yield* compactAndList, compactedAsToday);
    }).pipe(Effect.provide(storageLayer(true))),
  );

  it.effect("ignores every cursor floor but an active Squire's when compacting as today", () =>
    Effect.gen(function* () {
      yield* seedHistory(4, 4);
      yield* setTailLive(true);
      assert.deepEqual(yield* compactAndList, compactedAsToday);
    }).pipe(Effect.provide(storageLayer(true, { pruneCovered: false }))),
  );
});

describe("SquireCompactionFloor with LECTURN_PRUNE_COVERED_EVENTS", () => {
  const on = { pruneCovered: true } as const;

  it.effect("keeps events above the cursor while an active Squire may read them", () =>
    Effect.gen(function* () {
      yield* seedHistory();
      yield* withSquire({});
      assert.deepEqual(yield* compactAndList, ["a3", "a4", "a5", "b1", "b2", "b3", "b-meta"]);
    }).pipe(Effect.provide(storageLayer(true, on))),
  );

  it.effect("prunes as upstream with the Squire switch off", () =>
    Effect.gen(function* () {
      yield* seedHistory();
      yield* withSquire({});
      assert.deepEqual(yield* compactAndList, prunedAsUpstream);
    }).pipe(Effect.provide(storageLayer(false, on))),
  );

  it.effect("keeps events above the decision ingestion cursor with Squires off", () =>
    Effect.gen(function* () {
      yield* seedHistory(4);
      yield* withSquire({});
      assert.deepEqual(yield* compactAndList, ["a5", "b1", "b2", "b3", "b-meta"]);
    }).pipe(Effect.provide(storageLayer(false, on))),
  );

  it.effect.each([
    { label: "no Squire", overrides: null },
    { label: "only a paused Squire", overrides: { status: "paused" } },
    { label: "only a Squire being deleted", overrides: { lifecycle: "deleting" } },
  ] as const)("prunes as upstream with $label", ({ overrides }) =>
    Effect.gen(function* () {
      yield* seedHistory();
      if (overrides !== null) yield* withSquire(overrides);
      assert.deepEqual(yield* compactAndList, prunedAsUpstream);
    }).pipe(Effect.provide(storageLayer(true, on))),
  );

  it.effect("keeps events above the Stave lifecycle cursor while its tail is live", () =>
    Effect.gen(function* () {
      yield* seedHistory(9, 4);
      yield* setTailLive(true);
      assert.deepEqual(yield* compactAndList, ["a5", "b1", "b2", "b3", "b-meta"]);
    }).pipe(Effect.provide(storageLayer(false, on))),
  );

  it.effect(
    "prunes past the Stave lifecycle cursor once its tail is not live, with a warning",
    () =>
      Effect.gen(function* () {
        yield* seedHistory(9, 4);
        yield* setTailLive(false);
        const warnings: Array<unknown> = [];
        const logger = Logger.make(({ logLevel, message }) => {
          if (logLevel === "Warn") warnings.push(message);
        });
        const pruned = yield* compactAndList.pipe(
          Effect.provideService(Logger.CurrentLoggers, new Set([logger])),
        );
        assert.deepEqual(pruned, prunedAsUpstream);
        assert.deepEqual(warnings, [
          [
            "Event pruning passed the Stave lifecycle cursor while its tail was not live",
            { staveLifecycleCursor: 4, prunedThroughSequence: 9 },
          ],
        ]);
      }).pipe(Effect.provide(storageLayer(false, on))),
  );

  it.effect("keeps the floors and the switch when the runtime built maintenance first", () =>
    Effect.gen(function* () {
      yield* seedHistory();
      yield* withSquire({});
      assert.deepEqual(yield* compactAndList, ["a3", "a4", "a5", "b1", "b2", "b3", "b-meta"]);
    }).pipe(Effect.provide(storageLayer(true, { ...on, runtimeMaintenanceFirst: true }))),
  );

  it.effect("keeps the floor when the runtime built maintenance first", () =>
    Effect.gen(function* () {
      yield* seedHistory();
      yield* withSquire({});
      assert.deepEqual(yield* compactAndList, ["a1", "a3", "a4", "a5", "b1", "b2", "b3", "b-meta"]);
    }).pipe(Effect.provide(storageLayer(true, { runtimeMaintenanceFirst: true }))),
  );
});
