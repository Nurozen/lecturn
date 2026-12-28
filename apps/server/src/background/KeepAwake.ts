import type { OrchestrationV2DomainEvent } from "@lecturn/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as HostProcess from "@lecturn/shared/HostProcess";

import { ContextualNotifications } from "../contextual/ContextualNotifications.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as Settings from "../serverSettings.ts";

// Bridges gaps between back-to-back runs, so a long-idle machine does not sleep mid-queue.
const RELEASE_GRACE = Duration.seconds(60);

/** Each command holds its inhibitor until it exits, and exits on its own if the server dies. */
export function inhibitorCommand(
  platform: NodeJS.Platform,
  serverPid: number,
): { readonly command: string; readonly args: ReadonlyArray<string> } | undefined {
  switch (platform) {
    case "darwin":
      return { command: "caffeinate", args: ["-i", "-w", String(serverPid)] };
    case "linux":
      return {
        command: "systemd-inhibit",
        args: [
          // Only automatic sleep, as on the other platforms. `sleep` would also refuse a suspend
          // the person asks for.
          "--what=idle",
          "--who=Lecturn",
          "--why=Agents are working",
          "--mode=block",
          "tail",
          `--pid=${serverPid}`,
          "-f",
          "/dev/null",
        ],
      };
    case "win32":
      return {
        command: "powershell.exe",
        args: [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          // ES_CONTINUOUS | ES_SYSTEM_REQUIRED, held by this thread until Wait-Process returns.
          `$t = Add-Type -Name Power -Namespace Lecturn -PassThru -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);'; [void]$t::SetThreadExecutionState([uint32]2147483649); Wait-Process -Id ${serverPid}`,
        ],
      };
    default:
      return undefined;
  }
}

/**
 * Runs `hold` while `wanted` is true and for `grace` after it turns false; a true inside the
 * grace keeps the same hold. `hold` runs until interrupted.
 */
export const holdWhileWanted = <E, R>(
  wanted: Stream.Stream<boolean, E, R>,
  hold: Effect.Effect<void>,
  grace: Duration.Input = RELEASE_GRACE,
) =>
  wanted.pipe(
    Stream.changes,
    Stream.switchMap((on) =>
      on ? Stream.succeed(true) : Stream.fromEffect(Effect.as(Effect.sleep(grace), false)),
    ),
    Stream.changes,
    Stream.switchMap((on) => (on ? Stream.fromEffect(hold) : Stream.empty)),
    Stream.runDrain,
  );

// Reads, the event subscription and the inhibitor retry until they succeed; the cap keeps a
// host without an inhibitor (e.g. no logind) from retrying and warning constantly.
const backoff = Schedule.exponential("5 seconds").pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.minutes(10))),
  ),
);
const retryWithBackoff =
  (message: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.tapCause((cause) => Effect.logWarning(message, { cause })),
      Effect.retry(backoff),
    );

const changesActiveRuns = (event: OrchestrationV2DomainEvent) =>
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  (event.type === "turn-item.updated" && event.payload.type === "secret_request");

class KeepAwakeInhibitorExited extends Schema.TaggedError<KeepAwakeInhibitorExited>()(
  "KeepAwakeInhibitorExited",
  { exitCode: Schema.Number },
) {}

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const command = inhibitorCommand(yield* HostProcess.Platform, process.pid);
    if (command === undefined) return;
    const settings = yield* Settings.ServerSettingsService;
    const events = yield* OrchestrationEventStore.OrchestrationEventStore;
    const sql = yield* SqlClient.SqlClient;
    const contextual = yield* ContextualNotifications;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

    // A run stays `running` while it waits for a person's approval, answer or secret, and
    // `starting` while a Contextual conflict awaits review. Both can take all night. A question
    // the agent does not wait for (`message`) stops nothing.
    const hasActiveRun = sql<{ readonly active: number }>`
      SELECT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_runs run
        WHERE run.status IN ('preparing', 'starting', 'running')
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_runtime_requests request
            JOIN orchestration_v2_projection_nodes node ON node.node_id = request.node_id
            WHERE request.thread_id = run.thread_id AND request.status = 'pending'
              AND node.run_id = run.run_id
              AND json_extract(request.payload_json, '$.responseCapability.type') <> 'message'
          )
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_subagents subagent
            CROSS JOIN orchestration_v2_projection_runtime_requests request
              ON request.thread_id = subagent.child_thread_id AND request.status = 'pending'
            WHERE subagent.thread_id = run.thread_id AND subagent.run_id = run.run_id
              AND subagent.origin = 'provider_native'
              AND json_extract(request.payload_json, '$.responseCapability.type') <> 'message'
          )
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_turn_items item
            WHERE item.thread_id = run.thread_id AND item.run_id = run.run_id
              AND item.type = 'secret_request' AND item.status = 'waiting'
          )
          AND (run.status = 'running' OR NOT EXISTS (
            SELECT 1 FROM contextual_turn_queue queued
            WHERE queued.event_id = run.run_id AND queued.state = 'held'
          ))
      ) AS active
    `.pipe(
      Effect.map((rows) => rows[0]?.active === 1),
      retryWithBackoff("keep-awake could not read active runs"),
    );
    // Subscribe and read the cursor before the snapshot so a run changing in between is replayed,
    // not missed. A Contextual hold changes no run, so its own signal reports it.
    const active = Stream.unwrap(
      Effect.gen(function* () {
        const holds = yield* contextual.subscribe;
        const afterSequence = yield* events.latestApplicationSequence.pipe(
          retryWithBackoff("keep-awake could not read the event cursor"),
        );
        return Stream.concat(
          Stream.succeed(undefined),
          Stream.merge(
            Stream.fromSubscription(holds),
            events.streamApplicationEvents({ afterSequence }).pipe(
              Stream.filter((stored) => "event" in stored && changesActiveRuns(stored.event)),
              Stream.as(undefined),
            ),
          ),
        );
      }),
    ).pipe(
      Stream.mapEffect(() => hasActiveRun),
      // A failed subscription resubscribes, which re-reads the cursor and the snapshot.
      Stream.tapCause((cause) =>
        Effect.logWarning("keep-awake run event stream failed", { cause }),
      ),
      Stream.retry(backoff),
    );
    const enabled = Stream.unwrap(
      Effect.gen(function* () {
        const changes = yield* settings.subscribeChanges;
        const current = yield* settings.getSettings.pipe(
          Effect.map((value) => value.keepAwakeWhileAgentsWork),
          Effect.orElseSucceed(() => true),
        );
        return Stream.concat(
          Stream.succeed(current),
          Stream.map(changes, (value) => value.keepAwakeWhileAgentsWork),
        );
      }),
    );

    const holdOnce = spawner
      .spawn(
        ChildProcess.make(command.command, command.args, {
          detached: false,
          shell: false,
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
        }),
      )
      .pipe(
        Effect.tap((child) =>
          Effect.logInfo("keep-awake holding sleep inhibitor", { pid: Number(child.pid) }),
        ),
        Effect.tap(() =>
          Effect.addFinalizer(() => Effect.logInfo("keep-awake released sleep inhibitor")),
        ),
        Effect.flatMap((child) => child.exitCode),
        Effect.flatMap((exitCode) =>
          Effect.fail(new KeepAwakeInhibitorExited({ exitCode: Number(exitCode) })),
        ),
        Effect.scoped,
      );
    const hold = holdOnce.pipe(
      retryWithBackoff("keep-awake sleep inhibitor stopped"),
      Effect.ignore,
    );

    yield* forkParked(
      holdWhileWanted(
        Stream.zipLatestWith(enabled, active, (on, busy) => on && busy),
        hold,
      ).pipe(Effect.catchCause((cause) => Effect.logWarning("keep-awake stopped", { cause }))),
    );
  }),
);
