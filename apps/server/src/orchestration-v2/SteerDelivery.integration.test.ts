import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderTurn,
  ProjectId,
  type RunId,
  ThreadId,
} from "@lecturn/contracts";
import * as IdAllocator from "@lecturn/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@lecturn/provider-core/server/McpProviderSessions";
import type { ProviderAdapterV2Event } from "@lecturn/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@lecturn/provider-testing/replayWorkspace";
import * as TestProviderHost from "@lecturn/provider-testing/TestProviderHost";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { BUILT_IN_DRIVERS } from "../provider/builtInDrivers.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import {
  type AgentDesk,
  FAKE_STEERED_AGENTS,
  type FakeAgent,
  type FakeAgentServices,
} from "./testkit/fakeSteeredAgents.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

type SteerReport = Extract<ProviderAdapterV2Event, { type: "steer.updated" }>["status"];

/** Every way a provider turn can stand when its run ends, and how a test brings that about. */
const ENDS = {
  completed: ["the turn completes"],
  failed: ["the turn fails", "the process exits"],
  interrupted: ["the agent aborts", "Stop"],
  cancelled: ["the thread is archived"],
  running: ["the server restarts", "the session is lost"],
  pending: [],
} as const satisfies Record<OrchestrationV2ProviderTurn["status"], ReadonlyArray<string>>;

/** Every report an adapter can make of a steer, and what the agent does for it. */
const ANSWERS = {
  pending: "holds it unread",
  completed: "reads it",
  refused: "refuses it",
  unconfirmed: "loses the answer",
  // Only Pi reports it, for what it gives back at Stop: its "Stop" rows.
  cancelled: null,
} as const satisfies Record<SteerReport, string | null>;

type Answer = NonNullable<(typeof ANSWERS)[SteerReport]>;
type AgentName = {
  [Kind in keyof typeof FAKE_STEERED_AGENTS]: keyof (typeof FAKE_STEERED_AGENTS)[Kind];
}[keyof typeof FAKE_STEERED_AGENTS];

/**
 * What the agent's answer to a steer proves. "taken": it is in the running turn. "started": it
 * replaced the running turn. "kept": the agent reads it before the turn completes. "unread": it is
 * given up when the turn completes. "unknown": it may be there. "refused": the agent never had it,
 * and it is a queued message at once. "given back": the same, but it is queued when the turn ends.
 */
type Proof = "taken" | "started" | "kept" | "unread" | "unknown" | "refused" | "given back";
const PROOFS = {
  claude: { "holds it unread": "kept", "refuses it": "given back", "loses the answer": "kept" },
  codex: { "holds it unread": "taken", "refuses it": "refused", "loses the answer": "unknown" },
  cursor: { "holds it unread": "unread", "refuses it": "refused", "loses the answer": "unknown" },
  pi: { "holds it unread": "kept", "refuses it": "given back", "loses the answer": "kept" },
  // Its first prompt has no answer yet, so the steer cannot have one either.
  slowPi: { "holds it unread": null, "refuses it": "given back", "loses the answer": "kept" },
  muse: { "holds it unread": "taken", "refuses it": "refused", "loses the answer": "unknown" },
  openCode: { "holds it unread": "taken", "refuses it": "unknown", "loses the answer": "unknown" },
  openCode2: {
    "holds it unread": "kept",
    "refuses it": "given back",
    "loses the answer": "unknown",
  },
  kiro: { "holds it unread": "unread", "refuses it": "unknown", "loses the answer": "unknown" },
  grok: { "holds it unread": "taken", "refuses it": "unknown", "loses the answer": "unknown" },
  // These get a steer as a prompt, and its only answer is the end of the turn.
  antigravity: { "holds it unread": "taken", "refuses it": null, "loses the answer": null },
  copilot: { "holds it unread": "started", "refuses it": null, "loses the answer": null },
  fx: { "holds it unread": "started", "refuses it": null, "loses the answer": null },
  acpRegistry: { "holds it unread": "started", "refuses it": null, "loses the answer": null },
} satisfies Record<AgentName, Record<Exclude<Answer, "reads it">, Proof | null>>;

const agents = Object.values(FAKE_STEERED_AGENTS).flatMap((agents) =>
  Object.entries(agents),
) as ReadonlyArray<[AgentName, (desk: AgentDesk) => FakeAgent]>;
const rows = agents.flatMap(([name, make]) =>
  Object.values(ANSWERS)
    .filter((answer) => answer !== null)
    .flatMap((answer) => {
      const accepted = PROOFS[name]["holds it unread"];
      const reportsReading = accepted === "kept" || accepted === "unread";
      const read = reportsReading ? "taken" : accepted;
      const proof: Proof | null = answer === "reads it" ? read : PROOFS[name][answer];
      return proof === null
        ? []
        : Object.values(ENDS)
            .flat()
            .flatMap((end) => {
              const row = { name, make, answer, reportsReading, proof, end };
              const quick = reportsReading && answer === "holds it unread";
              // An adapter can wait for the reading at first, and only then report it unread.
              return [{ ...row, when: "then" }, ...(quick ? [{ ...row, when: "at once" }] : [])];
            });
    }),
);

/** How often the agent gets the steer, what its message says at the end, and the notices with it. */
const FATES = {
  read: [1, ["completed"], 0],
  "sent again": [2, ["completed"], 0],
  "a notice": [1, ["cancelled"], 1],
  // Archiving a thread cancels its queue.
  "no longer queued": [1, ["pending"], 0],
};
const outcome = ({ proof, end }: (typeof rows)[number]): keyof typeof FATES => {
  if (proof === "taken" || proof === "started") return "read";
  if (proof === "refused" && end === "the thread is archived") return "no longer queued";
  if (proof === "given back" && end === "the thread is archived") return "a notice";
  if (proof === "refused" || proof === "given back") return "sent again";
  if (proof === "unknown" || end !== "the turn completes") return "a notice";
  return proof === "kept" ? "read" : "sent again";
};

const threadId = ThreadId.make("thread:steer-delivery");
const steerText = "Message steer: delete the old branch";

const watch = Effect.fnUntraced(function* (
  matches: (event: OrchestrationV2DomainEvent) => boolean,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  return yield* orchestrator.streamDomainEvents.pipe(
    Stream.filter(matches),
    Stream.take(1),
    Stream.runDrain,
    Effect.forkScoped({ startImmediately: true }),
  );
});

const send = Effect.fnUntraced(function* (
  id: string,
  dispatchMode:
    | { readonly type: "start_immediately" | "queue_after_active" }
    | { readonly type: "steer_active"; readonly targetRunId: RunId },
) {
  yield* (yield* Orchestrator.OrchestratorV2).dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(id),
    threadId,
    messageId: MessageId.make(id),
    text: id === "steer" ? steerText : `Message ${id}`,
    attachments: [],
    dispatchMode,
    createdBy: "user",
    creationSource: "web",
  });
});

it("has a fake agent for every provider", () => {
  assert.sameMembers(
    Object.keys(FAKE_STEERED_AGENTS),
    BUILT_IN_DRIVERS.map((driver) => String(driver.driverKind)),
  );
});

it.effect.each(rows.map((row) => ({ ...row, fate: outcome(row) })))(
  "$name $answer, $when $end: $fate",
  ({ name, make, answer, reportsReading, proof, when, end, fate }) =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("steer-delivery");
      const handed: string[] = [];
      const inbox = yield* Queue.unbounded<string>();
      let held = true;
      const agent = make({
        cwd,
        // A handoff quotes older messages first; the message itself comes last.
        hand: (text) => {
          const id = [...text.matchAll(/Message (\w+)/g)].at(-1)?.[1] ?? text;
          handed.push(id);
          Queue.offerUnsafe(inbox, id);
        },
        holdsPrompts: () => held,
        steer:
          answer === "refuses it"
            ? "refused"
            : answer === "loses the answer"
              ? "answer lost"
              : "queued",
      });
      const untilHanded = Effect.fnUntraced(function* (id: string) {
        for (;;) if ((yield* Queue.take(inbox)) === id) return;
      });
      const services = yield* Effect.context<FakeAgentServices>();
      const registry = ProviderAdapterRegistry.layerFromAdaptersEffect(
        agent.adapter.pipe(
          Effect.map((adapter) => [adapter]),
          Effect.provideContext(services),
        ),
      );
      const database = Layer.succeedContext(yield* Layer.build(SqlitePersistence.layerMemory));
      const server = () =>
        ProviderReplayHarness.layerWithRegistry({ name: "steer-delivery" }, registry, {
          databaseLayer: database,
          runContinuationWorker: true,
          recoverOnStartup: true,
        });

      const untilTheEnd = Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create"),
          threadId,
          projectId: ProjectId.make("project:steer-delivery"),
          title: "Steer delivery",
          modelSelection: { instanceId: agent.instanceId, model: agent.model },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
          createdBy: "user",
          creationSource: "web",
        });
        const running = yield* watch(
          (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
        );
        yield* send("first", { type: "start_immediately" });
        yield* Fiber.join(running);
        yield* untilHanded("first");
        const { runs, providerTurns } = yield* orchestrator.getThreadProjection(threadId);
        const restarted = yield* watch(
          (event) =>
            event.type === "provider-turn.updated" &&
            event.payload.status === "running" &&
            event.payload.id !== providerTurns[0]!.id,
        );
        const reported = (status: "pending" | "completed") =>
          watch(
            (event) =>
              event.type === "turn-item.updated" &&
              event.driver !== undefined &&
              event.payload.type === "user_message" &&
              event.payload.messageId === MessageId.make("steer") &&
              event.payload.status === status,
          );
        const unread = yield* reported("pending");
        const read = yield* reported("completed");
        yield* send("steer", { type: "steer_active", targetRunId: runs[0]!.id });
        if (proof === "started") yield* Fiber.join(restarted);
        yield* untilHanded("steer");
        // Longer than any adapter waits for an answer to a steer.
        if (when === "then") yield* TestClock.adjust("50 seconds");
        // Cursor answers a steer only when it is read or given up, and nothing is reported before.
        else if (name !== "cursor") yield* Fiber.join(unread);
        if (answer === "reads it") agent.readsSteer();
        if (answer === "reads it" && reportsReading) yield* Fiber.join(read);

        const now = (yield* orchestrator.getThreadProjection(threadId)).runs.findLast(
          (run) => run.status === "running",
        );
        const over = yield* watch(
          (event) =>
            event.type === "run.updated" &&
            event.payload.id === now?.id &&
            !["queued", "starting", "running", "waiting"].includes(event.payload.status),
        );
        held = end === "Stop" || end === "the thread is archived";
        if (end === "the server restarts") return;
        if (end === "the turn completes") agent.completes();
        else if (end === "the turn fails") agent.fails();
        else if (end === "the agent aborts") agent.aborts();
        else if (end === "the process exits") agent.exits();
        else if (end === "the session is lost") {
          const { providerSessions } = yield* orchestrator.getThreadProjection(threadId);
          yield* (yield* ProviderSessionManager.ProviderSessionManagerV2).close(
            providerSessions[0]!.id,
          );
        } else if (end === "the thread is archived") {
          yield* orchestrator.dispatch({
            type: "thread.archive",
            commandId: CommandId.make("archive"),
            threadId,
          });
        } else {
          yield* orchestrator.dispatch({
            type: "run.interrupt",
            commandId: CommandId.make("stop"),
            threadId,
            runId: now!.id,
            holdQueue: true,
          });
        }
        yield* TestClock.adjust("50 seconds");
        yield* Fiber.join(over);
        held = false;
      });

      const untilTheLastMessage = Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        if (end === "the thread is archived") {
          yield* orchestrator.dispatch({
            type: "thread.unarchive",
            commandId: CommandId.make("unarchive"),
            threadId,
          });
        }
        yield* orchestrator.resumeQueuedRuns;
        yield* send("next", { type: "queue_after_active" });
        // The user lets go what a stopped or failed turn holds.
        for (const run of (yield* orchestrator.getThreadProjection(threadId)).runs) {
          if (run.status !== "queued" || run.queueHeld !== true) continue;
          yield* orchestrator.dispatch({
            type: "queued-run.start",
            commandId: CommandId.make(`start:${run.id}`),
            threadId,
            runId: run.id,
          });
        }
        const over = yield* watch(
          (event) =>
            event.type === "run.updated" &&
            event.payload.userMessageId === MessageId.make("last") &&
            event.payload.status === "completed",
        );
        yield* send("last", { type: "queue_after_active" });
        yield* TestClock.adjust("50 seconds");
        yield* untilHanded("last");
        yield* TestClock.adjust("50 seconds");
        yield* Fiber.join(over);
        return yield* orchestrator.getThreadProjection(threadId);
      });

      const after =
        end === "the server restarts"
          ? yield* untilTheEnd.pipe(
              Effect.scoped,
              Effect.provide(server()),
              Effect.andThen(untilTheLastMessage.pipe(Effect.scoped, Effect.provide(server()))),
            )
          : yield* untilTheEnd.pipe(
              Effect.andThen(untilTheLastMessage),
              Effect.scoped,
              Effect.provide(server()),
            );

      const steers = after.turnItems.flatMap((item) =>
        item.type === "user_message" && item.messageId === MessageId.make("steer")
          ? [item.status]
          : [],
      );
      const notices = after.turnItems.filter(
        (item) => item.type === "system_notice" && item.message?.includes(steerText),
      ).length;
      assert.deepEqual(
        [handed.filter((id) => id === "steer").length, steers, notices],
        FATES[fate],
      );
      assert.deepEqual(
        handed.filter((id) => id !== "steer"),
        ["first", "next", "last"],
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          IdAllocator.layer,
          McpProviderSessions.layer,
          TestProviderHost.layer().pipe(Layer.provide(NodeServices.layer)),
          NodeServices.layer,
          NodeCrypto.layer,
        ),
      ),
    ),
);
