/**
 * Event pruning keeps the events above `stave_lifecycle_cursor` only while this process's lifecycle
 * tail consumes them: live from `start` and after each recorded event, not live once a read fails.
 * A tail that keeps failing on the same event never blocks pruning; `doctor` keeps them always.
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";

import { toPersistenceSqlError } from "../../persistence/Errors.ts";

export class StaveLifecycleTail extends Context.Service<
  StaveLifecycleTail,
  { readonly live: Ref.Ref<boolean> }
>()("lecturn/stave/lifecycle/StaveLifecycleTail") {}

// One object: the lifecycle service and the pruning floor share the instance a build memoizes.
export const layer = Layer.effect(
  StaveLifecycleTail,
  Ref.make(false).pipe(Effect.map((live) => StaveLifecycleTail.of({ live }))),
);

const readCursor = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'stave_lifecycle_cursor'`;
  if (tables.length === 0) return Option.none<number>();
  const rows = yield* sql<{ readonly last_applied_sequence: number }>`
    SELECT last_applied_sequence FROM stave_lifecycle_cursor WHERE singleton = 1`;
  return Option.fromNullishOr(rows[0]?.last_applied_sequence);
}).pipe(Effect.mapError(toPersistenceSqlError("StaveLifecycleTail.readCursor")));

/** The running server's floor: the lifecycle cursor while the tail is live, else none. */
export const compactionFloor = Effect.fnUntraced(function* (
  tail: Option.Option<StaveLifecycleTail["Service"]>,
) {
  if (Option.isNone(tail) || !(yield* Ref.get(tail.value.live))) return Option.none<number>();
  return yield* readCursor;
});

/** A pass that pruned past the cursor of a tail that is not live leaves it a gap; say so once. */
export const warnIfPrunedPastCursor = Effect.fnUntraced(function* (
  tail: Option.Option<StaveLifecycleTail["Service"]>,
  prunedThroughSequence: number,
) {
  if (Option.isSome(tail) && (yield* Ref.get(tail.value.live))) return;
  const cursor = yield* readCursor;
  if (Option.isNone(cursor) || prunedThroughSequence <= cursor.value) return;
  yield* Effect.logWarning(
    "Event pruning passed the Stave lifecycle cursor while its tail was not live",
    {
      staveLifecycleCursor: cursor.value,
      prunedThroughSequence,
    },
  );
});

/** For `doctor` (no tail runs): the next server start resumes from the cursor, so keep it. */
export const offlineCompactionFloor = readCursor;
