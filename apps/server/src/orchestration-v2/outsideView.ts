/**
 * Lecturn: thread content as a reader outside the owner's own sessions gets it: a guest, a
 * connected app or its embed. One place, so the readers cannot drift apart. Each function returns
 * its input when there is nothing to drop.
 */
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@lecturn/contracts";

/** Stands in for an id or folder that clients require but an outside reader never uses. */
export const WITHHELD = "withheld";

type ContextRecord = { readonly kind?: unknown };
export interface MessageRecord {
  readonly context?: { readonly records: ReadonlyArray<ContextRecord> } | undefined;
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

/** Withholds the ids of the mentioned `kind`; the chip still shows the label the person typed. */
export function withoutMentionIds<Value extends MessageRecord>(
  message: Value,
  kind: string,
): Value {
  const { context } = message;
  if (!context?.records.some((record) => record.kind === kind)) return message;
  const records = context.records.map((record) =>
    record.kind === kind
      ? {
          ...record,
          environmentId: WITHHELD,
          ...("threadId" in record ? { threadId: WITHHELD } : {}),
        }
      : record,
  );
  return { ...message, context: { ...context, records } };
}

export function outsideMessage<Value extends MessageRecord>(message: Value): Value {
  return withoutMentionIds(message, "environment");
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
  Item extends { readonly type: string; readonly remoteChild?: unknown } & MessageRecord,
>(item: Item): Item | null {
  switch (item.type) {
    case "link_request":
      return null;
    case "subagent":
      return withoutFields(item, ["remoteChild"]);
    case "user_message":
      return outsideMessage(item);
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

/** The projection with `view` applied to its items (null withholds one) and its records cleaned. */
export function outsideThreadProjection<Projection extends OrchestrationV2ThreadProjection>(
  projection: Projection,
  view: (item: OrchestrationV2TurnItem) => OrchestrationV2TurnItem | null,
): Projection {
  // One result per item, so a visible row and its turn item stay the same object.
  const shared = new Map<OrchestrationV2TurnItem, OrchestrationV2TurnItem | null>();
  const share = (item: OrchestrationV2TurnItem) => {
    if (!shared.has(item)) shared.set(item, view(item));
    return shared.get(item) ?? null;
  };
  return {
    ...projection,
    thread: outsideThread(projection.thread),
    messages: projection.messages.map(outsideMessage),
    subagents: projection.subagents.map(outsideSubagent),
    turnItems: projection.turnItems.flatMap((item) => share(item) ?? []),
    visibleTurnItems: outsideRows(projection.visibleTurnItems, share),
  };
}
