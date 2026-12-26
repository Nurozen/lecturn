// @effect-diagnostics nodeBuiltinImport:off
/**
 * Lecturn: thread content as a reader outside the owner's own sessions gets it: a guest, a
 * connected app or its embed. One place, so the readers cannot drift apart. Each function returns
 * its input when there is nothing to drop.
 */
import * as NodeCrypto from "node:crypto";

import type {
  EnvironmentId,
  OrchestrationV2ConversationMessage,
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderSession,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@lecturn/contracts";
import * as Predicate from "effect/Predicate";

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
  readonly role?: unknown;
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

// Bounded, so a long text without an address is read once.
const ADDRESS_USER = /\b([a-z][a-z0-9+.-]{0,20}:\/\/)[^\s/?#]+@/gi;

/** Gives every address in the record without its user part. */
export function withoutAddressUsers<Value>(value: Value): Value;
export function withoutAddressUsers(value: unknown): unknown {
  if (typeof value === "string") return value.replace(ADDRESS_USER, "$1");
  if (Array.isArray(value)) {
    const shown = value.map((entry: unknown) => withoutAddressUsers(entry));
    return shown.some((entry, index) => entry !== value[index]) ? shown : value;
  }
  if (!Predicate.isObject(value) || Object.getPrototypeOf(value) !== Object.prototype) return value;
  const shown = Object.entries(value).map(([key, entry]) => [key, withoutAddressUsers(entry)]);
  return shown.some(([key, entry]) => entry !== value[key as string])
    ? Object.fromEntries(shown)
    : value;
}

/** Where a message's text places a chip; clients build the chip's id from what it mentions. */
const MENTION_LINK = /(t3-context:\/\/v1\/(?:thread|environment)\/)([a-z0-9_-]+)/gi;

/** The same for a mention wherever it is shown, so `withMentionIds` can find it again. */
const withheldChipId = (contextId: unknown): string => {
  const chipId = String(contextId);
  if (chipId.startsWith(WITHHELD)) return chipId;
  const digest = NodeCrypto.createHash("sha256").update(chipId).digest("hex");
  return `${WITHHELD}-${digest.slice(0, 32)}`;
};

const withChipIds = (text: string, chipIdFor: (chipId: string) => string): string =>
  text.replace(
    MENTION_LINK,
    (_link, start: string, chipId: string) => `${start}${chipIdFor(chipId)}`,
  );

/**
 * Withholds the ids of mentioned machines and of threads that are not on `ownEnvironmentId`, and
 * the user part of a page's or pull request's address.
 */
function withoutMentionIds<Value extends MessageRecord>(
  message: Value,
  ownEnvironmentId: EnvironmentId | null,
): Value {
  // Only a person's message has chips; a reply is shown as the agent wrote it.
  const hasChips = message.role === undefined || message.role === "user";
  const whole = message.context?.records ?? [];
  const records = withoutAddressUsers(whole);
  const isWithheld = (record: ContextRecord) =>
    record.kind === "environment" ||
    (record.kind === "thread" && record.environmentId !== ownEnvironmentId);
  const shownIds = new Set(
    records.flatMap((record) => (isWithheld(record) ? [] : [record.contextId])),
  );
  const text =
    hasChips && typeof message.text === "string"
      ? withChipIds(message.text, (chipId) =>
          shownIds.has(chipId) ? chipId : withheldChipId(chipId),
        )
      : message.text;
  if (text === message.text && records === whole && !records.some(isWithheld)) return message;
  const shown = records.map((record) =>
    isWithheld(record)
      ? {
          ...record,
          contextId: withheldChipId(record.contextId),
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

const isWithheldChip = (record: ContextRecord) => String(record.contextId).startsWith(WITHHELD);

/** Whether an outside reader sent back a mention whose ids `outsideMessage` had withheld. */
export const hasWithheldMention = (message: MessageRecord): boolean =>
  (message.context?.records ?? []).some(isWithheldChip) ||
  (typeof message.text === "string" && message.text.includes(`/${WITHHELD}`));

/**
 * Undoes `outsideMessage` on a message sent back, from the `stored` ones it was copied from. A
 * mention found in none loses its record: the agent then reads it as unavailable, not as an id.
 */
export function withMentionIds<Value extends MessageRecord>(
  message: Value,
  stored: ReadonlyArray<object>,
): Value {
  if (!hasWithheldMention(message)) return message;
  const chipIds = new Map<string, string>();
  const storedRecords = new Map<string, ContextRecord>();
  for (const { text, context } of stored as ReadonlyArray<MessageRecord>) {
    for (const [, , chipId = ""] of String(text ?? "").matchAll(MENTION_LINK)) {
      chipIds.set(withheldChipId(chipId), chipId);
    }
    for (const record of context?.records ?? []) {
      chipIds.set(withheldChipId(record.contextId), String(record.contextId));
      storedRecords.set(withheldChipId(record.contextId), record);
    }
  }
  const records = message.context?.records.flatMap((record) =>
    isWithheldChip(record) ? (storedRecords.get(String(record.contextId)) ?? []) : record,
  );
  return {
    ...message,
    ...(typeof message.text === "string" && {
      text: withChipIds(message.text, (chipId) => chipIds.get(chipId) ?? chipId),
    }),
    ...(records && {
      // A context with two records of one id does not decode.
      context: {
        ...message.context,
        records: [...new Map(records.map((record) => [record.contextId, record])).values()],
      },
    }),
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

type ThreadRecord = {
  readonly importedFrom?: object | null | undefined;
  readonly guestShare?: object | null | undefined;
  readonly branchPullRequest?: unknown;
  readonly linkedPullRequest?: unknown;
  readonly pullRequests?: unknown;
};
const PULL_REQUEST_FIELDS = ["branchPullRequest", "linkedPullRequest", "pullRequests"] as const;

/**
 * Drops where a delegated thread came from: both fields name another of the owner's machines. An
 * import keeps its provider and time, not the session it was made from, and a share its guest,
 * not the address it is served at.
 */
export function outsideThread<Thread extends object>(thread: Thread & ThreadRecord): Thread {
  const { importedFrom, guestShare } = thread;
  const shown = withoutFields<Thread>(thread, ["delegatedFrom", "linkOrigin"]);
  const links = PULL_REQUEST_FIELDS.filter((field) => Object.hasOwn(thread, field));
  if (!importedFrom && !guestShare && links.length === 0) return shown;
  return {
    ...shown,
    ...Object.fromEntries(links.map((field) => [field, withoutAddressUsers(thread[field])])),
    ...(importedFrom && {
      importedFrom: { ...importedFrom, cwd: WITHHELD, sessionId: WITHHELD, title: "" },
    }),
    ...(guestShare && { guestShare: { ...guestShare, host: WITHHELD } }),
  };
}

/** A checkpoint scope can fall back to the folder the server runs in. No client reads it. */
export const withoutFolder = <Value extends { readonly cwd: string }>(record: Value): Value => ({
  ...record,
  cwd: WITHHELD,
});

/**
 * Threads of several projects can share a provider session, so its folder and its failure can be
 * another thread's. Without the failure clients read that of the thread's own run.
 */
export const outsideProviderSession = (
  session: OrchestrationV2ProviderSession,
): OrchestrationV2ProviderSession => ({ ...session, cwd: WITHHELD, lastError: null });

/** Clients read how a run's workspace was prepared, not the checkout it was given. */
export function outsideRun(run: OrchestrationV2Run): OrchestrationV2Run {
  const { workspacePreparation } = run;
  if (workspacePreparation?.type !== "existing_worktree") return run;
  return { ...run, workspacePreparation: { ...workspacePreparation, worktreePath: WITHHELD } };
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
    runs: projection.runs.map(outsideRun),
    providerSessions: projection.providerSessions.map(outsideProviderSession),
    checkpointScopes: projection.checkpointScopes.map(withoutFolder),
    subagents: projection.subagents.map(outsideSubagent),
    turnItems: projection.turnItems.flatMap((item) => share(item) ?? []),
    visibleTurnItems: outsideRows(projection.visibleTurnItems, share),
  };
}
