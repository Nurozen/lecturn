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

type QuotedMessage = Pick<OrchestrationV2ConversationMessage, "id" | "text" | "notification">;

/** The text the thread shows for the message. */
const shownText = (message: QuotedMessage) => message.notification?.summary ?? message.text;

/** Drops a steer the agent may not have read, and says so with its text, so it can be sent again. */
export function unconfirmedSteerEvents(input: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly run: OrchestrationV2Run;
  readonly item: OrchestrationV2TurnItem;
  readonly message: QuotedMessage;
  /** What came before the agent confirmed it: "Stop", "the thread was archived". */
  readonly end?: string | undefined;
  readonly now: DateTime.Utc;
}): ReadonlyArray<SteerItemEvent> {
  const { item, message, now } = input;
  const notice = noticeEvent({
    ...input,
    place: item,
    title: "Steer delivery not confirmed",
    text: `The agent did not confirm reading your steer${input.end === undefined ? "" : ` before ${input.end}`}. It may not have been delivered. Resend it if needed: "${shownText(message)}"`,
  });
  return [
    {
      ...notice,
      payload: { ...item, status: "cancelled" as const, completedAt: now, updatedAt: now },
    },
    notice,
  ];
}

/** Shows a notice or task result that reached the agent neither in its turn nor through the queue. */
export function undeliveredNoticeEvent(input: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly run: OrchestrationV2Run;
  readonly message: QuotedMessage;
  readonly ordinal: number;
  readonly now: DateTime.Utc;
}): SteerItemEvent {
  return noticeEvent({
    ...input,
    place: {
      nodeId: input.run.rootNodeId,
      providerThreadId: input.run.providerThreadId,
      providerTurnId: null,
      ordinal: input.ordinal,
    },
    title: "Notice not delivered",
    text: `The agent may not have received this notice: "${shownText(input.message)}"`,
  });
}

function noticeEvent(input: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly run: OrchestrationV2Run;
  readonly message: Pick<OrchestrationV2ConversationMessage, "id">;
  readonly place: Pick<
    OrchestrationV2TurnItem,
    "nodeId" | "providerThreadId" | "providerTurnId" | "ordinal"
  >;
  readonly title: string;
  readonly text: string;
  readonly now: DateTime.Utc;
}): SteerItemEvent {
  const { run, place, now } = input;
  return {
    type: "turn-item.updated",
    threadId: run.threadId,
    runId: run.id,
    ...(place.nodeId === null ? {} : { nodeId: place.nodeId }),
    providerInstanceId: run.providerInstanceId,
    occurredAt: now,
    payload: {
      id: input.idAllocator.derive.runSignalTurnItem({
        runId: run.id,
        signal: `unread-steer:${input.message.id}`,
      }),
      threadId: run.threadId,
      runId: run.id,
      nodeId: place.nodeId,
      providerThreadId: place.providerThreadId ?? null,
      providerTurnId: place.providerTurnId ?? null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: place.ordinal,
      type: "system_notice",
      status: "completed",
      title: input.title,
      message: input.text,
      startedAt: now,
      completedAt: now,
      updatedAt: now,
    },
  };
}
