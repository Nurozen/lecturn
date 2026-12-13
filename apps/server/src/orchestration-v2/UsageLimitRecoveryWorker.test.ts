import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  RunId,
  ThreadId,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
} from "@lecturn/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Scheduler from "../scheduling/Scheduler.ts";
import { LecturnHookRejectedError } from "./fork/LecturnOrchestrationHooks.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import { limitRecoveryCommand } from "./UsageLimitRecoveryWorker.ts";

it.effect("idle sweeps skip SQL until the next wake time or a relevant event", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-07-01T09:00:00.000Z"));
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    const queries = yield* Queue.unbounded<number>();
    const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const layer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Scheduler.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () =>
              Clock.currentTimeMillis.pipe(
                Effect.flatMap((nowMs) => Queue.offer(queries, nowMs - startMs)),
                Effect.as([]),
              ),
            // One armed thread resets at 60s.
            getLimitRecoveryWakeAt: (now) =>
              Effect.succeed(
                DateTime.toEpochMillis(now) < startMs + 60_000 ? startMs + 60_000 : null,
              ),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({}),
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.fromQueue(events),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              autoResumeLimitedThreads: true,
              snoozeLimitedThreads: false,
            } as never),
            streamChanges: Stream.never,
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      assert.equal(yield* Queue.take(queries), 0);
      // Eleven idle ticks before the recorded wake time, then the wake tick itself.
      yield* TestClock.adjust("60 seconds");
      assert.equal(yield* Queue.take(queries), 60_000);
      yield* Queue.offer(events, {
        type: "turn-item.updated",
        payload: { type: "assistant_message" },
      } as never);
      yield* TestClock.adjust("30 seconds");
      yield* Queue.offer(events, { type: "run.updated", payload: { status: "failed" } } as never);
      yield* TestClock.adjust("5 seconds");
      // A streaming item at 90s does not wake it; the failed run does on the 95s tick.
      assert.equal(yield* Queue.take(queries), 95_000);
    }).pipe(Effect.provide(layer));
  }),
);

const backoffCandidate = (startMs: number) => {
  const failedAt = DateTime.makeUnsafe(startMs - 2 * 60 * 60 * 1000);
  const resetAt = DateTime.formatIso(DateTime.makeUnsafe(startMs - 60_000));
  const runId = RunId.make("run:limited");
  const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
    id: ThreadId.make("thread:limited"),
    status: "failed",
    lastErrorClass: "usage_limit",
    usageLimitResetAt: resetAt,
    latestRunId: runId,
    latestRunCompletedAt: failedAt,
    updatedAt: failedAt,
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    limitRecovery: { runId, resetAt, autoResume: true },
    snoozedUntil: null,
  };
  return candidate;
};

const backoffWorker = (input: {
  readonly candidates: () => ReadonlyArray<ProjectionStore.ProjectionLimitRecoveryCandidate>;
  readonly dispatch: (
    command: OrchestrationV2Command,
  ) => Effect.Effect<void, LecturnHookRejectedError>;
  readonly events: Queue.Queue<OrchestrationV2DomainEvent>;
}) =>
  UsageLimitRecoveryWorker.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Scheduler.layer,
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getLimitRecoveryCandidates: () => Effect.sync(input.candidates),
          getLimitRecoveryWakeAt: () => Effect.succeed(null),
        }),
        Layer.mock(ThreadManagement.ThreadManagementService)({ dispatch: input.dispatch as never }),
        Layer.mock(Orchestrator.OrchestratorV2)({
          streamDomainEvents: Stream.fromQueue(input.events),
        }),
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.succeed({
            autoResumeLimitedThreads: true,
            snoozeLimitedThreads: false,
          } as never),
          streamChanges: Stream.never,
        }),
      ),
    ),
  );

const squireRefusal = new LecturnHookRejectedError({
  hook: "aroundCommand",
  contribution: "squire",
  reason: "Managed by Squire Release",
});

it.effect("a refused resume backs off to a capped interval instead of every tick", () =>
  Effect.gen(function* () {
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    yield* TestClock.setTime(startMs);
    const candidate = backoffCandidate(startMs);
    let current: ReadonlyArray<ProjectionStore.ProjectionLimitRecoveryCandidate> = [candidate];
    const dispatched: Array<{ readonly commandId: string; readonly atMs: number }> = [];
    const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const layer = backoffWorker({
      candidates: () => current,
      dispatch: (command) =>
        Clock.currentTimeMillis.pipe(
          Effect.flatMap((atMs) => {
            dispatched.push({ commandId: command.commandId, atMs: atMs - startMs });
            return Effect.fail(squireRefusal);
          }),
        ),
      events,
    });
    yield* Effect.gen(function* () {
      // Events wake every tick, but retries wait 30s, doubling to a 5 minute cap.
      for (let tick = 0; tick < 220; tick++) {
        yield* Queue.offer(events, { type: "thread.metadata-updated" } as never);
        yield* TestClock.adjust("5 seconds");
      }
      assert.deepEqual(
        dispatched.map((entry) => entry.atMs / 1000),
        [0, 30, 90, 210, 450, 750, 1050],
      );
      // A new recovery request for the run is a different resume and is tried at once.
      current = [
        {
          ...candidate,
          limitRecovery: {
            ...candidate.limitRecovery!,
            requestId: CommandId.make("limit-request:2"),
          },
        },
      ];
      yield* Queue.offer(events, { type: "thread.metadata-updated" } as never);
      yield* TestClock.adjust("5 seconds");
      assert.equal(dispatched.length, 8);
      // Only current candidates keep a backoff: the first id, gone for a sweep, starts over.
      current = [candidate];
      yield* Queue.offer(events, { type: "thread.metadata-updated" } as never);
      yield* TestClock.adjust("5 seconds");
      assert.equal(dispatched.length, 9);
      assert.equal(dispatched.at(-1)?.commandId, dispatched[0]?.commandId);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("a resume that failed once is retried after the backoff and then succeeds", () =>
  Effect.gen(function* () {
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    yield* TestClock.setTime(startMs);
    let current: ReadonlyArray<ProjectionStore.ProjectionLimitRecoveryCandidate> = [
      backoffCandidate(startMs),
    ];
    const dispatched: Array<number> = [];
    const layer = backoffWorker({
      candidates: () => current,
      dispatch: () =>
        Clock.currentTimeMillis.pipe(
          Effect.flatMap((atMs) => {
            dispatched.push((atMs - startMs) / 1000);
            if (dispatched.length === 1) return Effect.fail(squireRefusal);
            current = [];
            return Effect.void;
          }),
        ),
      events: yield* Queue.unbounded<OrchestrationV2DomainEvent>(),
    });
    yield* Effect.gen(function* () {
      // No event arrives: the recorded retry time wakes the sweep on its own.
      yield* TestClock.adjust("25 seconds");
      assert.deepEqual(dispatched, [0]);
      yield* TestClock.adjust("5 minutes");
      assert.deepEqual(dispatched, [0, 30]);
    }).pipe(Effect.provide(layer));
  }),
);

const HOUR_MS = 60 * 60 * 1000;
const nowMs = Date.parse("2026-10-19T12:00:00.000Z");

const failedThread = (failedAgoMs: number, resetAgoMs: number) => {
  const failedAt = DateTime.makeUnsafe(nowMs - failedAgoMs);
  const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
    id: ThreadId.make("thread:limited"),
    status: "failed",
    lastErrorClass: "usage_limit",
    usageLimitResetAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - resetAgoMs)),
    latestRunId: RunId.make("run:limited"),
    latestRunCompletedAt: failedAt,
    updatedAt: failedAt,
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    limitRecovery: null,
    snoozedUntil: null,
  };
  return candidate;
};

describe("limitRecoveryCommand arming", () => {
  it("does not freshly arm a failure whose reset passed days ago", () => {
    const thread = failedThread(5 * 24 * HOUR_MS, 4 * 24 * HOUR_MS);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
    assert.isNull(limitRecoveryCommand(thread, true, nowMs, true));
  });

  it("still arms a failure whose reset only just passed", () => {
    const thread = failedThread(6 * HOUR_MS, HOUR_MS);
    const arm = limitRecoveryCommand(thread, true, nowMs);
    assert.equal(arm?.type, "thread.metadata.update");
  });

  it("arms a reset that is exactly 24 hours overdue", () => {
    const thread = failedThread(30 * HOUR_MS, 24 * HOUR_MS);
    const arm = limitRecoveryCommand(thread, true, nowMs);
    assert.equal(arm?.type, "thread.metadata.update");
  });

  it("does not arm a reset that is 24 hours and 1ms overdue", () => {
    const thread = failedThread(30 * HOUR_MS, 24 * HOUR_MS + 1);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
  });
});
