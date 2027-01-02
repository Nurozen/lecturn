import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2DomainEvent,
} from "@lecturn/contracts";
import type * as ProviderAdapter from "@lecturn/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@lecturn/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { ClaudeProviderCapabilitiesV2 } from "./Adapters/ClaudeAdapterV2.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const providers = {
  claudeAgent: ClaudeProviderCapabilitiesV2,
  codex: CodexProviderCapabilitiesV2,
} as const;

/** A provider whose turn leaves one approval open, and what the server does to its session. */
const makeProvider = Effect.fnUntraced(function* (provider: keyof typeof providers, cwd: string) {
  const driver = ProviderDriverKind.make(provider);
  const instanceId = ProviderInstanceId.make(provider);
  const modelSelection = { instanceId, model: "test-model" };
  const capabilities = providers[provider];
  const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
  const turns: Array<ProviderAdapter.ProviderAdapterV2TurnInput> = [];
  const sessionCalls: Array<"opened" | "interrupted" | "closed"> = [];
  const now = yield* DateTime.now;

  const turnEvent = (
    status: "running" | "completed",
  ): Extract<
    ProviderAdapter.ProviderAdapterV2Event,
    { readonly type: "provider_turn.updated" }
  > => {
    const turn = turns[0]!;
    return {
      type: "provider_turn.updated",
      driver,
      providerTurn: {
        id: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
        providerThreadId: turn.providerThread.id,
        nodeId: turn.rootNodeId,
        runAttemptId: turn.attemptId,
        nativeTurnRef: null,
        ordinal: turn.providerTurnOrdinal,
        status,
        startedAt: now,
        completedAt: status === "running" ? null : now,
      },
    };
  };
  const opening = (key: string): ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event> => {
    const turn = turns[0]!;
    const { id: providerTurnId } = turnEvent("running").providerTurn;
    const nodeId = NodeId.make(`node:${key}`);
    const requestId = RuntimeRequestId.make(key);
    const shared = {
      threadId: turn.threadId,
      runId: turn.runId,
      providerThreadId: turn.providerThread.id,
      providerTurnId,
      nativeItemRef: null,
      startedAt: now,
      completedAt: null,
    };
    return [
      {
        type: "node.updated",
        driver,
        node: {
          ...shared,
          id: nodeId,
          parentNodeId: turn.rootNodeId,
          rootNodeId: turn.rootNodeId,
          kind: "approval_request",
          status: "waiting",
          countsForRun: false,
          runtimeRequestId: requestId,
          checkpointScopeId: null,
        },
      },
      {
        type: "runtime_request.updated",
        driver,
        threadId: turn.threadId,
        runtimeRequest: {
          id: requestId,
          nodeId,
          providerTurnId,
          nativeRequestRef: null,
          kind: "command",
          status: "pending",
          responseCapability: {
            type: "live",
            providerSessionId: turn.providerThread.providerSessionId!,
            supportsFeedback: true,
          },
          createdAt: now,
          resolvedAt: null,
        },
      },
      {
        type: "turn_item.updated",
        driver,
        turnItem: {
          ...shared,
          id: TurnItemId.make(`item:${key}`),
          nodeId,
          parentItemId: null,
          ordinal: 101,
          status: "waiting",
          title: "Run a command",
          updatedAt: now,
          type: "approval_request",
          requestId,
          requestKind: "command",
        },
      },
    ];
  };

  const adapter: ProviderAdapter.ProviderAdapterV2["Service"] = {
    instanceId,
    driver,
    getCapabilities: () => Effect.succeed(capabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: ({ providerSessionId }) =>
      Effect.gen(function* () {
        sessionCalls.push("opened");
        yield* Effect.addFinalizer(() => Effect.sync(() => sessionCalls.push("closed")));
        return {
          instanceId,
          driver,
          providerSessionId,
          providerSession: {
            id: providerSessionId,
            driver,
            providerInstanceId: instanceId,
            status: "ready",
            cwd,
            model: modelSelection.model,
            capabilities,
            createdAt: now,
            updatedAt: now,
            lastError: null,
          },
          events: Stream.fromQueue(events),
          ensureThread: ({ threadId }) =>
            Effect.succeed({
              id: ProviderThreadId.make(`provider-thread:${threadId}`),
              driver,
              providerInstanceId: instanceId,
              providerSessionId,
              appThreadId: threadId,
              ownerNodeId: null,
              nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: null,
              lastRunOrdinal: null,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            }),
          resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
          startTurn: (turn) =>
            Effect.suspend(() => {
              turns.push(turn);
              return Queue.offer(events, turnEvent("running"));
            }),
          steerTurn: () => Effect.die("unused"),
          interruptTurn: () => Effect.sync(() => sessionCalls.push("interrupted")),
          respondToRuntimeRequest: () => Effect.die("unused"),
          readThreadSnapshot: () => Effect.die("unused"),
          rollbackThread: () => Effect.die("unused"),
          forkThread: () => Effect.die("unused"),
        };
      }),
  };

  const finish = Effect.gen(function* () {
    const ended = turnEvent("completed");
    yield* Queue.offer(events, ended);
    yield* Queue.offer(events, {
      type: "turn.terminal",
      driver,
      providerThreadId: ended.providerTurn.providerThreadId,
      providerTurnId: ended.providerTurn.id,
      runOrdinal: 1,
      status: "completed",
      failure: null,
      threadDisposition: "reusable",
    });
  });
  const ask = (key: string) => Queue.offerAll(events, opening(key));
  return { adapter, modelSelection, sessionCalls, ask, finish };
});

/** Runs one turn that asks for approval, up to the point where its card is stored. */
const startTurn = Effect.fnUntraced(function* (
  provider: Effect.Success<ReturnType<typeof makeProvider>>,
  cwd: string,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
  const threadId = ThreadId.make("thread:turn-end-feedback");
  const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
    orchestrator.streamDomainEvents.pipe(
      Stream.filter(predicate),
      Stream.take(1),
      Stream.runDrain,
      Effect.forkScoped({ startImmediately: true }),
    );
  const shown = (key: string) =>
    watch((event) => event.type === "turn-item.updated" && event.payload.id === `item:${key}`);
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create"),
    threadId,
    projectId: ProjectId.make("project:turn-end-feedback"),
    title: "Turn end feedback",
    modelSelection: provider.modelSelection,
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: null,
    worktreePath: cwd,
    createdBy: "user",
    creationSource: "web",
  });
  const running = yield* watch(
    (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
  );
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make("start"),
    threadId,
    messageId: MessageId.make("message:start"),
    text: "Run it in the background",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
  yield* worker.drain();
  yield* Fiber.join(running);
  const asked = yield* shown("asked");
  yield* provider.ask("asked");
  yield* Fiber.join(asked);
  return { threadId, worker, watch, shown };
});

const readStored = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [stored] = yield* sql<{
    readonly run: string;
    readonly turnEnds: number;
    readonly checkpoints: number;
    readonly takesFeedback: number | null;
  }>`
    SELECT
      (SELECT status FROM orchestration_v2_projection_runs) AS "run",
      (SELECT COUNT(*) FROM orchestration_events
        WHERE event_type = 'provider-turn.updated'
          AND json_extract(payload_json, '$.completedAt') IS NOT NULL) AS "turnEnds",
      (SELECT COUNT(*) FROM orchestration_v2_projection_checkpoints
        WHERE app_run_ordinal = 1) AS "checkpoints",
      (SELECT json_extract(payload_json, '$.responseCapability.supportsFeedback')
        FROM orchestration_v2_projection_runtime_requests
        WHERE runtime_request_id = 'asked' AND status = 'pending') AS "takesFeedback"
  `;
  return stored!;
});

it.effect.each(
  (["claudeAgent", "codex"] as const).flatMap((provider) =>
    (
      [
        "nothing fails",
        "the write fails",
        "a card cannot be decoded",
        "a card is not JSON",
      ] as const
    ).map((problem) => [provider, problem] as const),
  ),
)("a %s turn that leaves an approval open ends normally when %s", ([name, problem]) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const cwd = yield* checkpointWorkspace("turn-end-feedback");
    const provider = yield* makeProvider(name, cwd);
    yield* Effect.gen(function* () {
      const { worker, watch, shown } = yield* startTurn(provider, cwd);
      if (problem === "the write fails") {
        yield* sql`
          CREATE TRIGGER refuse_feedback_change
          BEFORE UPDATE ON orchestration_v2_projection_runtime_requests
          WHEN NEW.status = 'pending'
          BEGIN SELECT RAISE(ABORT, 'no space left'); END
        `;
      } else if (problem !== "nothing fails") {
        const broken = yield* shown("broken");
        yield* provider.ask("broken");
        yield* Fiber.join(broken);
        yield* sql`
          UPDATE orchestration_v2_projection_runtime_requests
          SET payload_json = ${problem === "a card is not JSON" ? "{" : "{}"}
          WHERE runtime_request_id = 'broken'
        `;
      }

      const ended = yield* watch(
        (event) => event.type === "run.updated" && event.payload.completedAt !== null,
      );
      yield* provider.finish;
      yield* Fiber.join(ended);
      yield* worker.drain();

      assert.deepEqual(yield* readStored, {
        run: "completed",
        turnEnds: 1,
        checkpoints: 1,
        takesFeedback: problem === "nothing fails" ? null : 1,
      });
      assert.deepEqual(provider.sessionCalls, ["opened"]);
    }).pipe(
      Effect.provide(
        ProviderReplayHarness.layerWithRegistry(
          { name: "turn-end-feedback" },
          ProviderAdapterRegistry.layerSingle(provider.adapter),
          { databaseLayer: SqlitePersistence.layerMemory, runEffectWorker: false },
        ),
      ),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory), Effect.scoped),
);

it.effect(
  "a server that stops while feedback is being switched off stores the turn's end once",
  () =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("turn-end-feedback");
      const provider = yield* makeProvider("claudeAgent", cwd);
      const reached = yield* Deferred.make<void>();
      let hold = false;
      yield* Effect.gen(function* () {
        yield* startTurn(provider, cwd);
        hold = true;
        yield* provider.finish;
        yield* Deferred.await(reached);
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            { name: "turn-end-feedback" },
            ProviderAdapterRegistry.layerSingle(provider.adapter),
            {
              databaseLayer: SqlitePersistence.layerMemory,
              runEffectWorker: false,
              wrapProjectionStore: (store) => ({
                ...store,
                // Held once: the server reads the open requests again while it stops.
                getThreadRecords: (threadId, fields, filter) =>
                  Effect.suspend(() => {
                    if (!hold || !filter?.runtimeRequestStatuses?.includes("pending"))
                      return store.getThreadRecords(threadId, fields, filter);
                    hold = false;
                    return Deferred.succeed(reached, undefined).pipe(Effect.andThen(Effect.never));
                  }),
              }),
            },
          ),
        ),
      );
      // The next start settles the run, as after every other stop. Stopping closed the card.
      assert.deepEqual(yield* readStored, {
        run: "running",
        turnEnds: 1,
        checkpoints: 0,
        takesFeedback: null,
      });
      assert.deepEqual(provider.sessionCalls, ["opened", "closed"]);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory), Effect.scoped),
);
