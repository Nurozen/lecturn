import {
  EventId,
  type OrchestrationV2TurnItem,
  type ProjectId,
  type ProjectScript,
  type ThreadId,
  TurnItemId,
} from "@lecturn/contracts";
import {
  resolveProjectScripts,
  settleProjectScript,
  setupProjectScript,
} from "@lecturn/shared/projectScripts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as ServerSettings from "../serverSettings.ts";
import type { ProjectCommands } from "../workspace/ProjectCommands.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

type Trigger = "setup" | "settle";

const noticeId = (trigger: Trigger, threadId: ThreadId, worktreePath: string) =>
  `project-script-not-run:${trigger}:${threadId}:${encodeURIComponent(worktreePath)}`;

const noticeItemId = (trigger: Trigger, threadId: ThreadId, worktreePath: string) =>
  TurnItemId.make(`turn-item:${noticeId(trigger, threadId, worktreePath)}`);

const notRunMessage = (trigger: Trigger, name: string, reason: ProjectCommands) => {
  const setup = trigger === "setup";
  const agentAsked = `an agent ${setup ? "asked for this worktree" : "settled this thread"}, and for an agent the script runs only in Full access and outside Plan mode`;
  const linkAsked = "this thread came from a linked environment that is paired without Full access";
  const outcome = setup ? " The worktree may miss what the script prepares." : "";
  const fromLink = reason === "request-not-permitted";
  const nextTime = fromLink
    ? "pair that environment again with Full access"
    : "switch the agent's thread to Full access";
  return `The ${trigger} script "${name}" did not run: ${
    fromLink ? linkAsked : agentAsked
  }.${outcome} Run it by hand from the project actions, or ${nextTime} so that it runs the next time.`;
};

/**
 * Tells the thread that a project script was left out, one notice for each worktree and script.
 * Returns the text, or null when the project has no such script.
 */
export const reportProjectScriptNotRun = Effect.fn("ProjectScriptNotice.report")(function* (input: {
  readonly threadId: ThreadId;
  readonly trigger: Trigger;
  readonly reason: ProjectCommands;
  readonly worktreePath: string;
  readonly project: { readonly id: ProjectId; readonly scripts: ReadonlyArray<ProjectScript> };
}) {
  const { project, reason, threadId, trigger, worktreePath } = input;
  const settings = yield* ServerSettings.ServerSettingsService;
  const scripts = yield* settings.getSettings.pipe(
    Effect.map((current) => resolveProjectScripts(current, project)),
    Effect.orElseSucceed(() => project.scripts),
  );
  const script = trigger === "settle" ? settleProjectScript(scripts) : setupProjectScript(scripts);
  if (script === null) return null;
  const message = notRunMessage(trigger, script.name, reason);
  const eventSink = yield* EventSink.EventSinkV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  yield* Effect.gen(function* () {
    const now = yield* DateTime.now;
    yield* eventSink.write({
      events: [
        {
          id: EventId.make(
            `${noticeId(trigger, threadId, worktreePath)}:${DateTime.toEpochMillis(now)}`,
          ),
          type: "turn-item.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: noticeItemId(trigger, threadId, worktreePath),
            threadId,
            runId: null,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: yield* projections.getNextTurnItemOrdinal(threadId),
            type: "system_notice",
            status: "completed",
            title: trigger === "setup" ? "Setup script not run" : "Settle script not run",
            message,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
          },
        },
      ],
    });
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not say in the thread that a project script did not run", {
        threadId,
        cause,
      }),
    ),
  );
  return message;
});

/** The setup notice of the thread's worktree, for the agent that is about to work in it. */
export const readSetupNotRunNotice = Effect.fn("ProjectScriptNotice.readSetup")(function* (thread: {
  readonly id: ThreadId;
  readonly worktreePath: string | null;
}): Effect.fn.Return<
  Extract<OrchestrationV2TurnItem, { type: "system_notice" }> | null,
  ProjectionStore.ProjectionStoreV2Error,
  ProjectionStore.ProjectionStoreV2
> {
  if (thread.worktreePath === null) return null;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const item = yield* projections.getTurnItem({
    threadId: thread.id,
    itemId: noticeItemId("setup", thread.id, thread.worktreePath),
  });
  return item?.type === "system_notice" ? item : null;
});
