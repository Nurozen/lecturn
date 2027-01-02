import { describe, expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  MessageId,
  RunId,
  ThreadId,
  type ServerSettings as ServerSettingsData,
} from "@lecturn/contracts";
import * as HostProcess from "@lecturn/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ContextualNotifications from "../contextual/ContextualNotifications.ts";
import * as ContextualTurnQueue from "../contextual/ContextualTurnQueue.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as KeepAwake from "./KeepAwake.ts";

describe("KeepAwake.holdWhileWanted", () => {
  it.effect("keeps one hold across a gap shorter than the grace and releases after it", () =>
    Effect.gen(function* () {
      const wanted = yield* Queue.unbounded<boolean>();
      const transitions = yield* Queue.unbounded<"held" | "released">();
      const hold = Effect.acquireRelease(Queue.offer(transitions, "held"), () =>
        Queue.offer(transitions, "released"),
      ).pipe(Effect.andThen(Effect.never), Effect.scoped);
      yield* KeepAwake.holdWhileWanted(Stream.fromQueue(wanted), hold, "60 seconds").pipe(
        Effect.forkScoped,
      );

      yield* Queue.offer(wanted, true);
      expect(yield* Queue.take(transitions)).toBe("held");

      yield* Queue.offer(wanted, false);
      yield* TestClock.adjust("30 seconds");
      yield* Queue.offer(wanted, true);
      yield* TestClock.adjust("120 seconds");
      expect(yield* Queue.size(transitions)).toBe(0);

      yield* Queue.offer(wanted, false);
      yield* TestClock.adjust("120 seconds");
      expect(yield* Queue.take(transitions)).toBe("released");
      expect(yield* Queue.size(transitions)).toBe(0);
    }),
  );
});

const host = HostProcess.Platform.defaultValue();

/** The real layer over a real database, with only the inhibitor process and the clock faked. */
const makeHarness = Effect.fn("KeepAwake.test.makeHarness")(function* (options?: {
  readonly platform?: NodeJS.Platform;
  readonly inhibitorMissing?: boolean;
}) {
  const sql = yield* SqlClient.SqlClient;
  const settings = yield* ServerSettings.ServerSettingsService;
  const settingsChanges = yield* Queue.unbounded<ServerSettingsData>();
  const events = yield* Queue.unbounded<string>();
  const state = { held: 0, spawned: [] as Array<string> };
  yield* Layer.build(
    KeepAwake.layer.pipe(
      Layer.provide(
        Layer.mock(OrchestrationEventStore.OrchestrationEventStore)({
          latestApplicationSequence: Effect.succeed(0),
          streamApplicationEvents: () =>
            Stream.fromQueue(events).pipe(
              Stream.map(
                (type) =>
                  ({
                    sequence: 1,
                    event: { type, payload: { type: "secret_request" } },
                  }) as never,
              ),
            ),
        }),
      ),
      Layer.provide(
        Layer.succeed(ServerSettings.ServerSettingsService, {
          ...settings,
          subscribeChanges: Effect.succeed(Stream.fromQueue(settingsChanges)),
        }),
      ),
      Layer.provide(
        Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make((command) =>
            Effect.gen(function* () {
              if (command._tag === "StandardCommand") state.spawned.push(command.command);
              if (options?.inhibitorMissing) {
                return yield* PlatformError.systemError({
                  _tag: "NotFound",
                  module: "ChildProcess",
                  method: "spawn",
                });
              }
              yield* Effect.acquireRelease(
                Effect.sync(() => {
                  state.held++;
                }),
                () =>
                  Effect.sync(() => {
                    state.held--;
                  }),
              );
              return ChildProcessSpawner.makeHandle({
                pid: ChildProcessSpawner.ProcessId(1),
                exitCode: Effect.never,
                isRunning: Effect.succeed(true),
                kill: () => Effect.void,
                stdin: undefined as never,
                stdout: Stream.empty,
                stderr: Stream.empty,
                all: Stream.empty,
                getInputFd: () => undefined as never,
                getOutputFd: () => Stream.empty,
                unref: Effect.succeed(Effect.void),
              });
            }),
          ),
        ),
      ),
      Layer.provide(Layer.succeed(HostProcess.Platform, options?.platform ?? "darwin")),
    ),
  );
  // Each step lets the streams hand one change on to the next.
  const settle = TestClock.adjust("10 millis").pipe(Effect.repeat({ times: 20 }));
  const past = TestClock.adjust("61 seconds").pipe(Effect.andThen(settle));
  yield* settle;
  return {
    state,
    setEnabled: (keepAwakeWhileAgentsWork: boolean) =>
      settings.updateSettings({ keepAwakeWhileAgentsWork }).pipe(
        Effect.flatMap((next) => Queue.offer(settingsChanges, next)),
        Effect.andThen(settle),
      ),
    past,
    setRun: (status: string) =>
      sql`
        INSERT INTO orchestration_v2_projection_runs
          (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
        VALUES ('run', 'thread', 1, 'codex', ${status}, '2026-10-01T00:00:00.000Z', '{}')
        ON CONFLICT (run_id) DO UPDATE SET status = excluded.status
      `.pipe(Effect.andThen(Queue.offer(events, "run.updated")), Effect.andThen(settle)),
    setRequest: (input: {
      readonly status: "pending" | "resolved";
      readonly threadId?: string;
      readonly runId?: string | null;
      readonly capability?: "live" | "message";
      readonly background?: true;
    }) =>
      Effect.gen(function* () {
        const threadId = input.threadId ?? "thread";
        yield* sql`
          INSERT INTO orchestration_v2_projection_nodes
            (node_id, thread_id, run_id, root_node_id, kind, status, payload_json)
          VALUES ('request-node', ${threadId}, ${input.runId === undefined ? "run" : input.runId},
            'root', 'approval_request', 'waiting', '{}')
          ON CONFLICT (node_id) DO NOTHING
        `;
        yield* sql`
          INSERT INTO orchestration_v2_projection_runtime_requests
            (runtime_request_id, thread_id, node_id, kind, status, created_at, payload_json)
          VALUES ('request', ${threadId}, 'request-node', 'command', ${input.status},
            '2026-10-01T00:00:00.000Z',
            ${`{"responseCapability":{"type":"${input.capability ?? "live"}"}${
              input.background === undefined ? "" : ',"background":{}'
            }}`})
          ON CONFLICT (runtime_request_id) DO UPDATE SET status = excluded.status
        `;
        yield* Queue.offer(events, "runtime-request.updated");
        yield* settle;
      }),
    setSecretRequest: (status: "waiting" | "completed") =>
      sql`
        INSERT INTO orchestration_v2_projection_turn_items
          (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json)
        VALUES ('secret', 'thread', 'run', 1, 'secret_request', ${status},
          '2026-10-01T00:00:00.000Z', '{}')
        ON CONFLICT (turn_item_id) DO UPDATE SET status = excluded.status
      `.pipe(Effect.andThen(Queue.offer(events, "turn-item.updated")), Effect.andThen(settle)),
    setContextualHold: (state: "held" | "dispatching") =>
      Effect.gen(function* () {
        const queue = yield* ContextualTurnQueue.ContextualTurnQueue;
        const threadId = ThreadId.make("thread");
        const runId = RunId.make("run");
        yield* queue.admit({ threadId, runId, messageId: MessageId.make("message") });
        yield* queue.setState(threadId, runId, state, null);
        yield* settle;
      }),
    addNativeSubagent: sql`
      INSERT INTO orchestration_v2_projection_subagents
        (subagent_id, thread_id, run_id, parent_node_id, provider, child_thread_id, origin, status,
          updated_at, payload_json)
      VALUES ('subagent', 'thread', 'run', 'root', 'codex', 'child-thread', 'provider_native',
        'running', '2026-10-01T00:00:00.000Z', '{}')
    `,
  };
});

const layerDependencies = Layer.mergeAll(
  ContextualTurnQueue.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(ContextualNotifications.layer, SqlitePersistence.layerMemory),
    ),
  ),
  ServerSettings.layerTest(),
  NodeServices.layer,
);

describe("KeepAwake.layer", () => {
  it.effect.each(["preparing", "starting", "running"])("holds while a run is %s", (status) =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      yield* h.setRun("queued");
      expect(h.state.held).toBe(0);
      yield* h.setRun(status);
      expect(h.state.held).toBe(1);
      yield* TestClock.adjust("8 hours");
      expect(h.state).toMatchObject({ held: 1, spawned: ["sh"] });
    }).pipe(Effect.scoped, Effect.provide(layerDependencies)),
  );

  it.effect.each(["waiting", "completed", "interrupted", "failed", "cancelled", "rolled_back"])(
    "lets go a minute after a run becomes %s",
    (status) =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        yield* h.setRun("running");
        yield* h.setRun(status);
        expect(h.state.held).toBe(1);
        yield* h.past;
        expect(h.state.held).toBe(0);
      }).pipe(Effect.scoped, Effect.provide(layerDependencies)),
  );

  it.effect(
    "lets go while a run waits for an approval or an answer, and holds again after it",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        yield* h.setRun("running");
        yield* h.setRequest({ status: "pending" });
        yield* h.past;
        expect(h.state.held).toBe(0);
        yield* h.setRequest({ status: "resolved" });
        expect(h.state.held).toBe(1);
      }).pipe(Effect.scoped, Effect.provide(layerDependencies)),
  );

  it.effect("lets go while a run waits for a secret", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      yield* h.setRun("running");
      yield* h.setSecretRequest("waiting");
      yield* h.past;
      expect(h.state.held).toBe(0);
      yield* h.setSecretRequest("completed");
      expect(h.state.held).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(layerDependencies)),
  );

  it.effect("lets go while a turn is held for a Contextual conflict review", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      yield* h.setRun("starting");
      yield* h.setContextualHold("held");
      yield* h.past;
      expect(h.state.held).toBe(0);
      yield* h.setContextualHold("dispatching");
      expect(h.state.held).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(layerDependencies)),
  );

  it.effect("holds for a run that went on past a hold Contextual never settled", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      yield* h.setRun("starting");
      yield* h.setContextualHold("held");
      yield* h.setRun("running");
      yield* h.past;
      expect(h.state.held).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(layerDependencies)),
  );

  it.effect("lets go while the provider's own subagent waits for an approval", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      yield* h.addNativeSubagent;
      yield* h.setRun("running");
      yield* h.setRequest({ status: "pending", threadId: "child-thread", runId: null });
      yield* h.past;
      expect(h.state.held).toBe(0);
    }).pipe(Effect.scoped, Effect.provide(layerDependencies)),
  );

  it.effect("keeps holding through a question the agent does not wait for", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      yield* h.setRun("running");
      yield* h.setRequest({ status: "pending", capability: "message" });
      yield* h.past;
      expect(h.state.held).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(layerDependencies)),
  );

  it.effect("keeps holding while a background agent waits for an approval", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      yield* h.setRun("running");
      yield* h.setRequest({ status: "pending", background: true });
      yield* h.past;
      expect(h.state.held).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(layerDependencies)),
  );

  it.effect("follows the setting while agents work", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      yield* h.setRun("running");
      yield* h.setEnabled(false);
      yield* h.past;
      expect(h.state.held).toBe(0);
      yield* h.setEnabled(true);
      expect(h.state.held).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(layerDependencies)),
  );

  it.effect("lets go when the server stops", () =>
    Effect.gen(function* () {
      const h = yield* Effect.scoped(
        Effect.gen(function* () {
          const running = yield* makeHarness();
          yield* running.setRun("running");
          expect(running.state.held).toBe(1);
          return running;
        }),
      );
      expect(h.state.held).toBe(0);
    }).pipe(Effect.provide(layerDependencies)),
  );

  it.effect("retries at most every ten minutes on a host without an inhibitor", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ platform: "linux", inhibitorMissing: true });
      yield* h.setRun("running");
      yield* TestClock.adjust("1 hour");
      const afterAnHour = h.state.spawned.length;
      expect(afterAnHour).toBeLessThan(16);
      yield* TestClock.adjust("1 hour");
      expect(h.state.spawned.length - afterAnHour).toBeLessThanOrEqual(6);
      expect(h.state.held).toBe(0);
    }).pipe(Effect.scoped, Effect.provide(layerDependencies)),
  );

  it.effect("does nothing on a platform without an inhibitor", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ platform: "freebsd" });
      yield* h.setRun("running");
      expect(h.state.spawned).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(layerDependencies)),
  );
});

describe("KeepAwake.inhibitorCommand", () => {
  it("runs PowerShell by its System32 path on Windows", () => {
    expect(
      KeepAwake.inhibitorCommand("win32", 1, false, { SYSTEMROOT: String.raw`D:\Windows` })
        ?.command,
    ).toBe(String.raw`D:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`);
  });

  it("blocks only automatic sleep and names Lecturn on Linux", () => {
    expect(KeepAwake.inhibitorCommand("linux", 42, false, {})).toEqual({
      command: "systemd-inhibit",
      args: [
        "--what=idle",
        "--who=Lecturn",
        "--why=Agents are working",
        "--mode=block",
        "sh",
        "-c",
        'echo && exec tail --pid="$0" -f /dev/null',
        "42",
      ],
      stdin: "ignore",
    });
  });

  // A killed server runs no finalizer, so the held command must notice by itself.
  it.live.skipIf(host === "win32")("exits by itself after the server is killed", () =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const server = yield* spawner.spawn(ChildProcess.make("sleep", ["60"]));
      const { command, args } = KeepAwake.inhibitorCommand(host, Number(server.pid), false, {})!;
      // CI has no logind, so Linux runs what `systemd-inhibit` would hold its lock for.
      const inhibitor = yield* spawner.spawn(
        host === "linux"
          ? ChildProcess.make("sh", args.slice(args.indexOf("sh") + 1))
          : ChildProcess.make(command, args),
      );
      expect(yield* inhibitor.isRunning).toBe(true);
      yield* server.kill({ killSignal: "SIGKILL" });
      yield* inhibitor.exitCode;
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
