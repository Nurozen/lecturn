/**
 * Superseded PR link events stay above the Squire reactor cursor while a Squire could consume them
 * (switch off or no active Squire: nothing reads them, the next on period fast-forwards). Covered
 * pruning also stops at decision ingestion's cursor and a live Stave lifecycle tail's cursor.
 */
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProjectionMaintenance from "../orchestration-v2/ProjectionMaintenance.ts";
import { toPersistenceSqlError } from "../persistence/Errors.ts";
import * as StaveLifecycleTail from "../stave/lifecycle/StaveLifecycleTail.ts";
import * as DecisionIngestion from "../threadDecisions/DecisionIngestion.ts";
import * as SquireRepository from "./SquireRepository.ts";
import * as SquireSwitch from "./SquireSwitch.ts";

const lowest = (floors: ReadonlyArray<Option.Option<number>>) =>
  floors.reduce<Option.Option<number>>(
    (lowestFloor, floor) =>
      Option.isNone(floor)
        ? lowestFloor
        : Option.some(
            Option.match(lowestFloor, {
              onNone: () => floor.value,
              onSome: (value) => Math.min(value, floor.value),
            }),
          ),
    Option.none(),
  );

const makeFloor = Effect.fn("SquireCompactionFloor.makeFloor")(function* (
  switchOn: (cursor: SquireRepository.SquireReactorCursor) => Effect.Effect<boolean>,
) {
  const repository = yield* SquireRepository.SquireRepository;
  return Effect.gen(function* () {
    const cursor = yield* repository.readCursor;
    if (!(yield* switchOn(cursor))) return Option.none<number>();
    const squires = yield* repository.listSquires;
    const anyActive = squires.some(
      (row) => row.status === "active" && row.lifecycle !== "deleting",
    );
    return anyActive ? Option.some(cursor.sequence) : Option.none<number>();
  });
});

// The running server reads its live switch. The cursor's `enabled` is only
// written by an on or off period's cursor sync, which runs in the background
// and logs its failures, so it can lag the switch.
export const layer = Layer.effect(
  ProjectionMaintenance.CompactionFloor,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const squireSwitch = yield* SquireSwitch.SquireSwitch;
    const squireFloor = yield* makeFloor(() => squireSwitch.isOn);
    const tail = yield* Effect.serviceOption(StaveLifecycleTail.StaveLifecycleTail);
    const eventFloor = Effect.all([
      DecisionIngestion.compactionFloor,
      StaveLifecycleTail.compactionFloor(tail),
      squireFloor,
    ]).pipe(Effect.map(lowest), Effect.provideService(SqlClient.SqlClient, sql));
    return ProjectionMaintenance.CompactionFloor.of({
      pullRequestLinkFloor: squireFloor,
      eventFloor,
      prunedThrough: Effect.fn("SquireCompactionFloor.prunedThrough")(
        function* (sequence: number) {
          yield* StaveLifecycleTail.warnIfPrunedPastCursor(tail, sequence);
        },
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.ignore({ log: true }),
      ),
    });
  }),
);

/**
 * For `lecturn doctor`, which runs with no server config: the cursor's
 * `enabled` is the switch as the server last applied it, the one the next on
 * period compares against before it would fast-forward. A database older than the
 * Squire migration has no cursor and no Squire to keep events for.
 */
export const layerOffline = Layer.effect(
  ProjectionMaintenance.CompactionFloor,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const floor = yield* makeFloor((cursor) => Effect.succeed(cursor.enabled));
    const squireTablesExist = sql<{ readonly name: string }>`
      SELECT name FROM sqlite_master
      WHERE type = 'table' AND name IN ('squire', 'squire_reactor_cursor')`.pipe(
      Effect.map((rows) => rows.length === 2),
      Effect.mapError(toPersistenceSqlError("SquireCompactionFloor.squireTablesExist")),
    );
    const squireFloor = Effect.gen(function* () {
      if (!(yield* squireTablesExist)) return Option.none<number>();
      return yield* floor;
    });
    const eventFloor = Effect.all([
      DecisionIngestion.compactionFloor,
      StaveLifecycleTail.offlineCompactionFloor,
      squireFloor,
    ]).pipe(Effect.map(lowest), Effect.provideService(SqlClient.SqlClient, sql));
    return ProjectionMaintenance.CompactionFloor.of({
      pullRequestLinkFloor: squireFloor,
      eventFloor,
    });
  }),
).pipe(Layer.provide(SquireRepository.layer));
