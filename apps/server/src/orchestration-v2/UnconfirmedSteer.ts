import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
} from "@lecturn/contracts";
import type * as DateTime from "effect/DateTime";
import type * as IdAllocator from "@lecturn/provider-core/server/IdAllocator";

export type SteerItemEvent = Omit<
  Extract<OrchestrationV2DomainEvent, { readonly type: "turn-item.updated" }>,
  "id"
>;

/** Drops a steer the agent may not have read, and says so with its text, so it can be sent again. */
export function unconfirmedSteerEvents(input: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly run: OrchestrationV2Run;
  readonly item: OrchestrationV2TurnItem;
  readonly message: Pick<OrchestrationV2ConversationMessage, "id" | "text">;
  /** What came before the agent confirmed it: "Stop", "the thread was archived". */
  readonly end?: string | undefined;
  readonly now: DateTime.Utc;
}): ReadonlyArray<SteerItemEvent> {
  const { run, item, message, now } = input;
  const event = {
    type: "turn-item.updated" as const,
    threadId: run.threadId,
    runId: run.id,
    ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
    providerInstanceId: run.providerInstanceId,
    occurredAt: now,
  };
  return [
    {
      ...event,
      payload: { ...item, status: "cancelled" as const, completedAt: now, updatedAt: now },
    },
    {
      ...event,
      payload: {
        id: input.idAllocator.derive.runSignalTurnItem({
          runId: run.id,
          signal: `unread-steer:${message.id}`,
        }),
        threadId: run.threadId,
        runId: run.id,
        nodeId: item.nodeId,
        providerThreadId: item.providerThreadId ?? null,
        providerTurnId: item.providerTurnId ?? null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: item.ordinal,
        type: "system_notice" as const,
        status: "completed" as const,
        title: "Steer delivery not confirmed",
        message: `The agent did not confirm reading your steer${input.end === undefined ? "" : ` before ${input.end}`}. It may not have been delivered. Resend it if needed: "${message.text}"`,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      },
    },
  ];
}
