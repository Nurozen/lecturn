import {
  CommandId,
  isRuntimeModeAbove,
  linkOriginIsFenced,
  type OrchestrationV2Actor,
  type OrchestrationV2LinkOrigin,
  type ProviderInteractionMode,
  type RunId,
  type RuntimeMode,
  ThreadId,
} from "@lecturn/contracts";
import * as Effect from "effect/Effect";

/** Whether the project's own code, its saved scripts and Git hooks, may run for who asked. */
export type ProjectCommands = "permitted" | "request-not-permitted" | "agent-below-full-access";

interface ThreadModes {
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
}

/**
 * A link paired below full access grants Lecturn's tools only (see `mcp/linkOrigin.ts`), so work it
 * started never runs the project's code.
 */
export const projectCommandsForLink = (
  origin: OrchestrationV2LinkOrigin | undefined,
): ProjectCommands =>
  origin === undefined || !linkOriginIsFenced(origin) ? "permitted" : "request-not-permitted";

/**
 * Below Full access an agent's own commands wait for a person, so the project's do not run for it
 * either. `maxRuntimeMode` is the administrator's limit: a thread recorded above it starts no work
 * in that mode, so it is not in Full access here whatever it records.
 */
export const projectCommandsForAgent = (
  origin: OrchestrationV2LinkOrigin | undefined,
  modes: ThreadModes,
  maxRuntimeMode: RuntimeMode | undefined,
): ProjectCommands => {
  const link = projectCommandsForLink(origin);
  if (link !== "permitted") return link;
  return modes.runtimeMode === "full-access" &&
    !isRuntimeModeAbove(modes.runtimeMode, maxRuntimeMode) &&
    modes.interactionMode === "default"
    ? "permitted"
    : "agent-below-full-access";
};

/**
 * For work a message asked for: an agent's message carries the modes of the thread that sent it, or
 * without a sender of the thread itself. Anyone else's request is a person's or the server's own.
 */
export const projectCommandsForMessage = Effect.fn("ProjectCommands.projectCommandsForMessage")(
  function* <E, R>(input: {
    readonly linkOrigin: OrchestrationV2LinkOrigin | undefined;
    readonly threadId: ThreadId;
    readonly message:
      | {
          readonly createdBy: OrchestrationV2Actor;
          readonly senderThreadId?: ThreadId | undefined;
        }
      | undefined;
    readonly readThread: (
      id: ThreadId,
    ) => Effect.Effect<(ThreadModes & { readonly deletedAt: unknown }) | null, E, R>;
    readonly maxRuntimeMode: RuntimeMode | undefined;
  }) {
    const { linkOrigin, message, threadId } = input;
    if (message?.createdBy !== "agent") return projectCommandsForLink(linkOrigin);
    const asker = yield* input
      .readThread(message.senderThreadId ?? threadId)
      .pipe(Effect.orElseSucceed(() => null));
    // A thread that cannot be read might be below Full access.
    return projectCommandsForAgent(
      linkOrigin,
      asker === null || asker.deletedAt !== null
        ? { runtimeMode: "approval-required", interactionMode: "default" }
        : asker,
      input.maxRuntimeMode,
    );
  },
);

const AGENT_SETTLE_PREFIX = "mcp:settle:";
const SETTLE_AFTER_RUN_PREFIX = "server:settle-after-run:";
/** No thread has this id, so whoever carries it never counts as in Full access. */
export const UNKNOWN_AGENT = {
  createdBy: "agent",
  senderThreadId: ThreadId.make("no-calling-thread"),
} as const;

/**
 * `thread.settled` does not say who asked, so an agent's settle carries it in its command id. An
 * agent client outside Lecturn has no thread whose modes could allow the script.
 */
export const agentSettleCommandId = (caller: ThreadId | undefined, uuid: string) =>
  CommandId.make(
    `${AGENT_SETTLE_PREFIX}${encodeURIComponent(caller ?? UNKNOWN_AGENT.senderThreadId)}:${uuid}`,
  );

/** An agent that settles its own running thread has the server do it once the run ends. */
export const settleAfterRunCommandId = (runId: RunId, sequence: number) =>
  CommandId.make(`${SETTLE_AFTER_RUN_PREFIX}${runId}:${sequence}`);

/** Who settled, as the message `projectCommandsForMessage` takes; undefined when no agent did. */
export const settleRequest = ({ commandId }: { readonly commandId: CommandId | null }) => {
  if (commandId?.startsWith(SETTLE_AFTER_RUN_PREFIX)) return { createdBy: "agent" as const };
  if (!commandId?.startsWith(AGENT_SETTLE_PREFIX)) return undefined;
  const caller = commandId.slice(AGENT_SETTLE_PREFIX.length).split(":")[0]!;
  return {
    createdBy: "agent" as const,
    senderThreadId: ThreadId.make(decodeURIComponent(caller)),
  };
};
