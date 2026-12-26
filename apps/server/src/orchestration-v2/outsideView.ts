/**
 * Lecturn: thread content as a reader outside the owner's own sessions gets it: a guest, a
 * connected app or its embed. One place, so the readers cannot drift apart. Each function returns
 * its input when there is nothing to drop.
 */
import type { OrchestrationV2ThreadProjection, OrchestrationV2TurnItem } from "@lecturn/contracts";

interface MessageRecord {
  readonly linkedSender?: unknown;
  readonly context?: unknown;
}
type MessageContext = { readonly records: ReadonlyArray<object> };

/** Drops `linkedSender`: it names a thread on another of the owner's machines. */
function withoutLinkedSender<Value extends MessageRecord>(record: Value): Value {
  if (!Object.hasOwn(record, "linkedSender")) return record;
  const { linkedSender: _linkedSender, ...rest } = record;
  return rest as Value;
}

/** Drops a reply's `subagents`: they name other threads, some on a linked machine. */
function withoutResponseSubagents<Value extends MessageRecord>(record: Value): Value {
  const context = record.context as MessageContext | undefined;
  if (!context?.records.some((entry) => Object.hasOwn(entry, "subagents"))) return record;
  const records = context.records.map((entry) => {
    if (!Object.hasOwn(entry, "subagents")) return entry;
    const { subagents: _subagents, ...rest } = entry as { readonly subagents?: unknown };
    return rest;
  });
  return { ...record, context: { ...context, records } };
}

export function outsideMessage<Value extends MessageRecord>(message: Value): Value {
  return withoutResponseSubagents(withoutLinkedSender(message));
}

/** Only a `user_message` item carries message fields. */
export function outsideTurnItem<Item extends { readonly type: string } & MessageRecord>(
  item: Item,
): Item {
  return item.type === "user_message" ? outsideMessage(item) : item;
}

/** The projection with `view` applied to its items (null withholds one) and its messages cleaned. */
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
    messages: projection.messages.map(outsideMessage),
    turnItems: projection.turnItems.flatMap((item) => share(item) ?? []),
    visibleTurnItems: projection.visibleTurnItems.flatMap((row) => {
      const item = share(row.item);
      return item === null ? [] : [item === row.item ? row : { ...row, item }];
    }),
  };
}
