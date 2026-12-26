/**
 * Lecturn: thread content as a reader outside the owner's own sessions gets it: a guest, a
 * connected app or its embed. One place, so the readers cannot drift apart. Each function returns
 * its input when there is nothing to drop.
 */
import type {
  EnvironmentId,
  OrchestrationV2ConversationMessage,
  OrchestrationV2DomainEvent,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@lecturn/contracts";

/** Stands in for an id or folder that clients require but an outside reader never uses. */
export const WITHHELD = "withheld";

/** Starts the id of the message that tells the agent how a link request ended. */
export const LINK_ANSWER_MESSAGE_ID = "message:link-request:";
const LINK_ANSWER_ITEM_ID = `turn-item:message:${encodeURIComponent(LINK_ANSWER_MESSAGE_ID)}`;

type ContextRecord = {
  readonly kind?: unknown;
  readonly contextId?: unknown;
  readonly environmentId?: unknown;
};
type NotificationRecord = {
  readonly source: object;
  readonly outcome: string;
  readonly summary: string;
};
/** A message, or the turn item that shows it. */
export interface MessageRecord {
  readonly id?: unknown;
  readonly messageId?: unknown;
  readonly text?: unknown;
  readonly context?: { readonly records: ReadonlyArray<ContextRecord> } | undefined;
  readonly notification?: NotificationRecord | undefined;
}

export function withoutFields<Value extends object>(
  record: Value,
  fields: ReadonlyArray<string>,
): Value {
  if (!fields.some((field) => Object.hasOwn(record, field))) return record;
  return Object.fromEntries(
    Object.entries(record).filter(([field]) => !fields.includes(field)),
  ) as Value;
}

/** Where a message's text places a chip; clients build the chip's id from what it mentions. */
const MENTION_LINK = /(t3-context:\/\/v1\/(?:thread|environment)\/)([a-z0-9_-]+)/gi;

/** Withholds the ids of mentioned machines and of threads that are not on `ownEnvironmentId`. */
function withoutMentionIds<Value extends MessageRecord>(
  message: Value,
  ownEnvironmentId: EnvironmentId | null,
): Value {
  const records = message.context?.records ?? [];
  const isWithheld = (record: ContextRecord) =>
    record.kind === "environment" ||
    (record.kind === "thread" && record.environmentId !== ownEnvironmentId);
  const chipIds = new Map(
    records.map((record, index) => [
      record.contextId,
      isWithheld(record) ? `${WITHHELD}-${index}` : record.contextId,
    ]),
  );
  const text =
    typeof message.text === "string"
      ? message.text.replace(
          MENTION_LINK,
          (_link, start: string, chipId: string) =>
            `${start}${String(chipIds.get(chipId) ?? WITHHELD)}`,
        )
      : message.text;
  if (text === message.text && !records.some(isWithheld)) return message;
  const shown = records.map((record) =>
    isWithheld(record)
      ? {
          ...record,
          contextId: chipIds.get(record.contextId),
          environmentId: WITHHELD,
          ...("threadId" in record ? { threadId: WITHHELD } : {}),
        }
      : record,
  );
  return {
    ...message,
    text,
    ...(message.context && { context: { ...message.context, records: shown } }),
  };
}

/** How a link request ended, without the machine, its id or its address. */
function linkAnswerText(outcome: unknown): string {
  switch (outcome) {
    case "completed":
      return "Linked another environment";
    case "failed":
      return "Could not link another environment";
    case "cancelled":
      return "Declined to link another environment";
    default:
      return "Answered a link request";
  }
}

/** A chip keeps the label the person typed. A null `ownEnvironmentId` withholds every thread id. */
export function outsideMessage<Value extends MessageRecord>(
  message: Value,
  ownEnvironmentId: EnvironmentId | null,
): Value {
  const shown = withoutMentionIds(message, ownEnvironmentId);
  if (!String(message.messageId ?? message.id).startsWith(LINK_ANSWER_MESSAGE_ID)) return shown;
  const { notification } = shown;
  const text = linkAnswerText(notification?.outcome);
  if (notification === undefined) return { ...shown, text };
  return {
    ...shown,
    text,
    notification: { ...withoutFields(notification, ["detail"]), summary: text },
  };
}

/** Drops where a delegated thread came from: both fields name another of the owner's machines. */
export function outsideThread<Thread extends object>(thread: Thread): Thread {
  return withoutFields(thread, ["delegatedFrom", "linkOrigin"]);
}

/** Drops the linked machine a task runs on and the workflow's folders on the host. */
export function outsideSubagent<
  Subagent extends { readonly workflow?: object | undefined; readonly remoteChild?: unknown },
>(subagent: Subagent): Subagent {
  const local = withoutFields(subagent, ["remoteChild"]);
  const workflow = local.workflow && withoutFields(local.workflow, ["runHandles"]);
  return workflow === local.workflow ? local : { ...local, workflow };
}

/** Null for a link request, which names the owner's other machines and their addresses. */
export function outsideTurnItem<
  Item extends {
    readonly type: string;
    readonly remoteChild?: unknown;
    readonly outcome?: unknown;
  } & MessageRecord,
>(item: Item, ownEnvironmentId: EnvironmentId | null): Item | null {
  switch (item.type) {
    case "link_request":
      return null;
    case "subagent":
      return withoutFields(item, ["remoteChild"]);
    case "user_message":
      return outsideMessage(item, ownEnvironmentId);
    case "notification":
      return String(item.id).startsWith(LINK_ANSWER_ITEM_ID)
        ? { ...withoutFields(item, ["detail"]), summary: linkAnswerText(item.outcome) }
        : item;
    default:
      return item;
  }
}

/** Keeps an unchanged event itself, so the wire caches keyed by it still hit. */
export const withPayload = <Event extends OrchestrationV2DomainEvent>(
  event: Event,
  payload: Event["payload"],
): Event => (payload === event.payload ? event : { ...event, payload });

/** Timeline rows with `view` applied to their items; null withholds the row. */
export function outsideRows<Row extends { readonly item: OrchestrationV2TurnItem }>(
  rows: ReadonlyArray<Row>,
  view: (item: OrchestrationV2TurnItem) => OrchestrationV2TurnItem | null,
): ReadonlyArray<Row> {
  return rows.flatMap((row) => {
    const item = view(row.item);
    return item === null ? [] : [item === row.item ? row : { ...row, item }];
  });
}

/** The projection with `view` applied (null withholds an item) and its other records cleaned. */
export function outsideThreadProjection<Projection extends OrchestrationV2ThreadProjection>(
  projection: Projection,
  view: {
    readonly message: (
      message: OrchestrationV2ConversationMessage,
    ) => OrchestrationV2ConversationMessage;
    readonly item: (item: OrchestrationV2TurnItem) => OrchestrationV2TurnItem | null;
  },
): Projection {
  // One result per item, so a visible row and its turn item stay the same object.
  const shared = new Map<OrchestrationV2TurnItem, OrchestrationV2TurnItem | null>();
  const share = (item: OrchestrationV2TurnItem) => {
    if (!shared.has(item)) shared.set(item, view.item(item));
    return shared.get(item) ?? null;
  };
  return {
    ...projection,
    thread: outsideThread(projection.thread),
    messages: projection.messages.map(view.message),
    subagents: projection.subagents.map(outsideSubagent),
    turnItems: projection.turnItems.flatMap((item) => share(item) ?? []),
    visibleTurnItems: outsideRows(projection.visibleTurnItems, share),
  };
}
