// @effect-diagnostics nodeBuiltinImport:off
/**
 * Lecturn: thread content as a reader outside the owner's own sessions gets it: a guest, a
 * connected app or its embed. One place, so the readers cannot drift apart. Each function returns
 * its input when there is nothing to drop.
 */
import * as NodeCrypto from "node:crypto";

import type {
  EnvironmentId,
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderSession,
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@lecturn/contracts";
import * as Predicate from "effect/Predicate";

import {
  MESSAGE_AND_ITEM_FIELDS,
  PROVIDER_SESSION_FIELDS,
  PROVIDER_THREAD_FIELDS,
  RUN_FIELDS,
  SUBAGENT_FIELDS,
  THREAD_FIELDS,
  TURN_ITEM_TYPES,
} from "../apps/outsideFields.ts";

/** Stands in for an id or folder that clients require but an outside reader never uses. */
export const WITHHELD = "withheld";

/** Starts the id of the message that tells the agent how a link request ended. */
export const LINK_ANSWER_MESSAGE_ID = "message:link-request:";
const LINK_ANSWER_ITEM_ID = `turn-item:message:${encodeURIComponent(LINK_ANSWER_MESSAGE_ID)}`;

type ContextRecord = {
  readonly kind?: unknown;
  readonly contextId?: unknown;
  readonly environmentId?: unknown;
  readonly citation?: { readonly environmentId?: unknown };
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

/** The record with the fields that `decided` sends; one it does not name is withheld. */
export const decidedFields = <Value extends object>(
  record: Value,
  decided: Readonly<Record<string, boolean>>,
): Value =>
  withoutFields(
    record,
    Object.keys(record).filter((field) => decided[field] !== true),
  );

const ADDRESS_START = /^((?:[a-z0-9-]+::)?[a-z][a-z0-9+.-]*:\/\/|\/+)?/i;
/** A path part such as `/@scope`, which a page's address may have. */
const SCOPE = /\/(?:@|%40)[\w-]+(?=\/|$)/gi;

/**
 * An address in its plain form: scheme, host and path. `loaded` is for a page or picture, which
 * can need its query and fragment too. An address without such a form is withheld.
 */
export const plainAddress = (address: string, loaded = false): string => {
  const [start = ""] = ADDRESS_START.exec(address) ?? [];
  const named = start + address.slice(start.length).replace(/^[^\s/?#]+@/, "");
  const [plain = ""] = named.split(loaded ? /[?#]/ : /[?#;]/, 1);
  const [host = ""] = named.slice(start.length).split("/", 1);
  const checked = loaded ? host + plain.replace(SCOPE, "") : named;
  const isUnclear =
    plain === "" || /@|%40/i.test(checked) || (plain.includes("://") && !URL.canParse(plain));
  return isUnclear ? WITHHELD : loaded ? named : plain;
};

const plainHost = (host: string): string => {
  const address = plainAddress(`https://${host}`);
  return address === WITHHELD ? address : address.slice("https://".length);
};
const loadedAddress = (address: string) => address && plainAddress(address, true);

/** The address fields of the records an outside reader gets, by name. */
const ADDRESS_FIELDS: Readonly<Record<string, (address: string) => string>> = {
  avatarUrl: loadedAddress,
  baseUrl: plainAddress,
  host: plainHost,
  pageUrl: loadedAddress,
  previewUrl: plainAddress,
  registryIconUrl: loadedAddress,
  repositoryWebUrl: plainAddress,
  url: plainAddress,
};

/** The record with its address fields as an outside reader gets them; other text stays as it is. */
export function withPlainAddresses<Value>(value: Value): Value;
export function withPlainAddresses(value: unknown): unknown {
  if (Array.isArray(value)) {
    const shown = value.map((entry: unknown) => withPlainAddresses(entry));
    return shown.some((entry, index) => entry !== value[index]) ? shown : value;
  }
  if (!Predicate.isObject(value) || Object.getPrototypeOf(value) !== Object.prototype) return value;
  let shown: Record<string, unknown> | undefined;
  for (const [field, entry] of Object.entries(value)) {
    const plain = Object.hasOwn(ADDRESS_FIELDS, field) ? ADDRESS_FIELDS[field] : undefined;
    const next = plain && typeof entry === "string" ? plain(entry) : withPlainAddresses(entry);
    if (next !== entry) (shown ??= { ...value })[field] = next;
  }
  return shown ?? value;
}

/**
 * An absolute path in a sentence: one in quotes or brackets, which may hold spaces, or a bare one.
 * A command such as `/compact` and an address's own path are not places on the host.
 */
const HOST_PLACE = new RegExp(
  [
    /(?<=['"`(])(?:~?\/(?=[^'"`()\n]*\/)|~\/|[a-z]:[\\/]|\\\\)[^'"`()\n]+(?=['"`)])/,
    /file:\/\/[^\s'"`(),;]+/,
    /(?<![\w./:~\\-])(?:~\/|\/(?=[^\s/'"`(),;]+\/)|[a-z]:[\\/]|\\\\)[^\s'"`(),;]+/,
  ]
    .map((pattern) => pattern.source)
    .join("|"),
  "gi",
);

/** A text this server wrote into a thread, such as why a run failed, without the host's folders. */
export const withoutHostPlaces = (text: string): string => text.replace(HOST_PLACE, WITHHELD);

/** The record with the text at `field`, if it has one, without the host's folders. */
const withPlainText = <Value extends object>(
  record: Value,
  field: string,
  plainOf = withoutHostPlaces,
): Value => {
  const text = (record as Readonly<Record<string, unknown>>)[field];
  if (typeof text !== "string") return record;
  const plain = plainOf(text);
  return plain === text ? record : { ...record, [field]: plain };
};

/** Where a message's text places a chip; clients build the chip's id from what it mentions. */
const MENTION_LINK = /(t3-context:\/\/v1\/(?:thread|environment|response)\/)([a-z0-9_-]+)/gi;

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

/** A notice can quote a message: its chips show as they do in the message. */
const plainNotice = (text: string): string => withChipIds(withoutHostPlaces(text), withheldChipId);

/**
 * Withholds the ids of mentioned machines and of threads and replies not on `ownEnvironmentId`,
 * and shows the address of a page or pull request as `ADDRESS_FIELDS` says.
 */
function withoutMentionIds<Value extends MessageRecord>(
  message: Value,
  ownEnvironmentId: EnvironmentId | null,
): Value {
  // Only a person's message has chips; a reply is shown as the agent wrote it.
  const hasChips = message.role === undefined || message.role === "user";
  const whole = message.context?.records ?? [];
  if (!hasChips && whole.length === 0) return message;
  const records = withPlainAddresses(whole);
  const isWithheld = (record: ContextRecord) =>
    record.kind === "environment" ||
    (record.kind === "thread" && record.environmentId !== ownEnvironmentId) ||
    (record.kind === "response" && record.citation?.environmentId !== ownEnvironmentId);
  // A reply's `subagents` name other threads, some on a linked machine.
  const isCut = (record: ContextRecord) => isWithheld(record) || "subagents" in record;
  const shownIds = new Set(records.flatMap((record) => (isCut(record) ? [] : [record.contextId])));
  const text =
    hasChips && typeof message.text === "string"
      ? withChipIds(message.text, (chipId) =>
          shownIds.has(chipId) ? chipId : withheldChipId(chipId),
        )
      : message.text;
  if (text === message.text && records === whole && !records.some(isCut)) return message;
  const shown = records.map((record) => {
    if (!isCut(record)) return record;
    // The id marks the record as cut, so `withMentionIds` knows to put the rest back.
    const contextId = withheldChipId(record.contextId);
    const kept = { ...withoutFields(record, ["subagents"]), contextId };
    if (!isWithheld(record)) return kept;
    const source = { environmentId: WITHHELD, threadId: WITHHELD };
    if (record.kind === "response") {
      const citation = { ...record.citation, ...source, messageId: WITHHELD };
      return { ...kept, itemId: WITHHELD, citation };
    }
    return {
      ...kept,
      environmentId: WITHHELD,
      ...("threadId" in record ? { threadId: WITHHELD } : {}),
    };
  });
  return {
    ...message,
    text,
    ...(message.context && { context: { ...message.context, records: shown } }),
  };
}

const isWithheldChip = (record: ContextRecord) => String(record.contextId).startsWith(WITHHELD);

/** A reply on this machine that lost only its `subagents`: it still names what it cites. */
const isReadableReply = (record: ContextRecord) =>
  record.kind === "response" && record.citation?.environmentId !== WITHHELD;

/** Whether an outside reader sent back a mention that `outsideMessage` had cut. */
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
  const records = message.context?.records.flatMap((record) => {
    if (!isWithheldChip(record)) return record;
    const storedRecord = storedRecords.get(String(record.contextId));
    return storedRecord ?? (isReadableReply(record) ? record : []);
  });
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

/** A wake names the pull requests it is about. */
const withPlainSource = <Value extends { readonly source?: unknown }>(record: Value): Value => {
  const source = withPlainAddresses(record.source);
  return source === record.source ? record : { ...record, source };
};

/** A chip keeps the label the person typed. A null `ownEnvironmentId` withholds every thread id. */
export function outsideMessage<Value extends MessageRecord>(
  message: Value,
  ownEnvironmentId: EnvironmentId | null,
): Value {
  // `linkedSender` names a thread on another of the owner's machines.
  let shown = withoutMentionIds(decidedFields(message, MESSAGE_AND_ITEM_FIELDS), ownEnvironmentId);
  const wake = shown.notification && withPlainSource(shown.notification);
  if (wake !== shown.notification) shown = { ...shown, notification: wake };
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
  readonly lastTitleRegeneration?: object | null | undefined;
  readonly rollbackFailure?: object | null | undefined;
};
const PULL_REQUEST_FIELDS = ["branchPullRequest", "linkedPullRequest", "pullRequests"] as const;

/**
 * Drops where a delegated thread came from: both fields name another of the owner's machines. An
 * import keeps its provider and time, not the session it was made from, and a share its guest,
 * not the address it is served at. Why a new title failed is the provider's text, which can quote
 * the host; why a run or a rollback failed is kept, without the host's folders.
 */
export function outsideThread<Thread extends object>(thread: Thread & ThreadRecord): Thread {
  const { importedFrom, guestShare, lastTitleRegeneration, rollbackFailure } = thread;
  const failure = rollbackFailure && withPlainText(rollbackFailure, "message");
  const decided = withPlainText(decidedFields<Thread>(thread, THREAD_FIELDS), "lastError");
  const shown = failure === rollbackFailure ? decided : { ...decided, rollbackFailure: failure };
  const links = PULL_REQUEST_FIELDS.filter((field) => Object.hasOwn(thread, field));
  if (!importedFrom && !guestShare && !lastTitleRegeneration && links.length === 0) return shown;
  return {
    ...shown,
    ...Object.fromEntries(links.map((field) => [field, withPlainAddresses(thread[field])])),
    ...(importedFrom && {
      importedFrom: { ...importedFrom, cwd: WITHHELD, sessionId: WITHHELD, title: "" },
    }),
    ...(guestShare && { guestShare: { ...guestShare, host: WITHHELD } }),
    ...(lastTitleRegeneration && {
      lastTitleRegeneration: withoutFields(lastTitleRegeneration, ["message"]),
    }),
  };
}

/**
 * A checkpoint scope can fall back to the folder the server runs in, and can name another
 * repository on the host. An outside reader uses neither.
 */
export const withoutFolder = <Value extends { readonly cwd: string }>(record: Value): Value => ({
  ...withoutFields(record, ["label", "repositoryPath"]),
  cwd: WITHHELD,
});

/**
 * Threads of several projects can share a provider session, so its folder and its failure can be
 * another thread's. Without the failure clients read that of the thread's own run.
 */
export const outsideProviderSession = (
  session: OrchestrationV2ProviderSession,
): OrchestrationV2ProviderSession => ({
  ...decidedFields(session, PROVIDER_SESSION_FIELDS),
  cwd: WITHHELD,
  lastError: null,
});

/** The session that held a turn is for the provider; the thread's own is on its provider thread. */
export const outsideProviderTurn = (
  turn: OrchestrationV2ProviderTurn,
): OrchestrationV2ProviderTurn => withoutFields(turn, ["nativeThreadRef", "promptDropped"]);

/** Clients read how a run's workspace was prepared, not the checkout it was given. */
export function outsideRun(whole: OrchestrationV2Run): OrchestrationV2Run {
  const run = decidedFields(whole, RUN_FIELDS);
  const { workspacePreparation } = run;
  switch (workspacePreparation?.type) {
    case "existing_worktree":
      return { ...run, workspacePreparation: { ...workspacePreparation, worktreePath: WITHHELD } };
    case "worktree":
      return workspacePreparation.repositories === undefined
        ? run
        : { ...run, workspacePreparation: withoutFields(workspacePreparation, ["repositories"]) };
    default:
      return run;
  }
}

/** Drops the linked machine a task runs on and the workflow's folders on the host. */
export function outsideSubagent<
  Subagent extends { readonly workflow?: object | undefined; readonly remoteChild?: unknown },
>(subagent: Subagent): Subagent {
  const local = decidedFields(subagent, SUBAGENT_FIELDS);
  const workflow = local.workflow && withoutFields(local.workflow, ["runHandles"]);
  return workflow === local.workflow ? local : { ...local, workflow };
}

/** Drops the folder a provider keeps the session under, which only the provider reads. */
export function outsideProviderThread<
  Thread extends { readonly nativeMetadata?: object | null | undefined },
>(whole: Thread): Thread {
  const thread = decidedFields(whole, PROVIDER_THREAD_FIELDS);
  const nativeMetadata =
    thread.nativeMetadata && withoutFields(thread.nativeMetadata, ["cursorStoreCwd"]);
  return nativeMetadata === thread.nativeMetadata ? thread : { ...thread, nativeMetadata };
}

/** Without the page where a provider has the owner verify the account, and the host's folders. */
const withPlainFailure = <Value extends object>(record: Value): Value => {
  const whole = "failure" in record ? record.failure : undefined;
  if (!Predicate.isObject(whole)) return record;
  const failure = withPlainText(withoutFields(whole, ["verificationUrl"]), "message");
  return failure === whole ? record : { ...record, failure };
};

/** Places Codex names in words, or that every host has. */
const COMMON_PLACES = new Set([
  "/",
  "/*",
  "/**",
  "/ (entire filesystem)",
  "/tmp",
  "/tmp/*",
  "/tmp/**",
]);
const ABSOLUTE = /^(?:~|\/|[a-z]:[\\/]|\\\\)/i;
/** An entry that is one whole folder, such as OpenCode's `/home/me/docs/*`. */
const FOLDER_ENTRY = /^(?:~?\/|[a-z]:[\\/]|\\\\)(?:.*[\\/])?\*{0,2}$/i;

const withoutFolderEntry = (entry: string): string =>
  FOLDER_ENTRY.test(entry) && !COMMON_PLACES.has(entry) ? WITHHELD : entry;

const withoutAskedFolder = (line: string): string => {
  const [, access, place = ""] = /^(read|write|deny) (.+)$/.exec(line) ?? [];
  if (access === undefined) return withoutFolderEntry(line);
  return ABSOLUTE.test(place) && !COMMON_PLACES.has(place) ? `${access} ${WITHHELD}` : line;
};

/** OpenCode names what a grant for the session covers. */
const withoutGrantedFolders = (label: string): string =>
  label.replace(
    /^(Allow )(.+)( this session)$/,
    (_label, start: string, entries: string, end: string) =>
      `${start}${entries.split(", ").map(withoutFolderEntry).join(", ")}${end}`,
  );

type ApprovalRecord = {
  readonly requestKind?: unknown;
  readonly prompt?: unknown;
  readonly options?: unknown;
};

/**
 * An approval lists the folder a command runs in, or the ones it asks to read or write, a line
 * each. Those are folders of the host. What is asked stays, for the reader who may answer it: the
 * command, the files, the kind of access and the reason.
 */
function withoutApprovalFolders<Item extends object>(item: Item & ApprovalRecord): Item {
  let shown: Item = item;
  if (typeof item.prompt === "string") {
    const lines = item.prompt.split("\n");
    // The folder follows the command, before the network line; an earlier "cwd " is the command's own.
    const folderAt = lines.length - (lines.at(-1)?.startsWith("network ") ? 2 : 1);
    const prompt = (
      item.requestKind === "command"
        ? lines.filter((line, index) => index !== folderAt || !line.startsWith("cwd "))
        : lines.map(withoutAskedFolder)
    ).join("\n");
    if (prompt === "") shown = withoutFields(shown, ["prompt"]);
    else if (prompt !== item.prompt) shown = { ...shown, prompt };
  }
  if (!Array.isArray(item.options)) return shown;
  const whole: ReadonlyArray<{ readonly label: string }> = item.options;
  const options = whole.map((option) => {
    const label = withoutGrantedFolders(option.label);
    return label === option.label ? option : { ...option, label };
  });
  return options.some((option, index) => option !== whole[index]) ? { ...shown, options } : shown;
}

/** Null for an item type that `TURN_ITEM_TYPES` withholds or does not name. */
export function outsideTurnItem<
  Item extends {
    readonly type: string;
    readonly outcome?: unknown;
    readonly source?: unknown;
  } & MessageRecord,
>(whole: Item, ownEnvironmentId: EnvironmentId | null): Item | null {
  if (!(TURN_ITEM_TYPES as Readonly<Record<string, boolean>>)[whole.type]) return null;
  const item = decidedFields(whole, MESSAGE_AND_ITEM_FIELDS);
  switch (item.type) {
    case "user_message":
      return outsideMessage(item, ownEnvironmentId);
    case "notification":
      return String(item.id).startsWith(LINK_ANSWER_ITEM_ID)
        ? { ...withoutFields(item, ["detail"]), summary: linkAnswerText(item.outcome) }
        : withPlainSource(item);
    case "approval_request":
      return withoutApprovalFolders(item);
    case "error":
      return withPlainFailure(item);
    case "system_notice":
      return withPlainText(withPlainText(item, "message", plainNotice), "title");
    default:
      return item;
  }
}

type ThreadRecordEvent = Extract<
  OrchestrationV2DomainEvent,
  { readonly payload: OrchestrationV2AppThread }
>;

// Every event whose payload is the whole thread record; typecheck fails until a new one is listed.
const THREAD_RECORD_EVENTS: Record<ThreadRecordEvent["type"], true> = {
  "thread.created": true,
  "thread.archived": true,
  "thread.unarchived": true,
  "thread.deleted": true,
  "thread.settled": true,
  "thread.unsettled": true,
  "thread.snoozed": true,
  "thread.unsnoozed": true,
  "thread.pinned": true,
  "thread.tags-updated": true,
  "thread.auto-settle-set": true,
  "thread.unpinned": true,
  "thread.pin-reordered": true,
  "thread.active-reordered": true,
  "thread.visited": true,
  "thread.marked-unread": true,
  "thread.metadata-updated": true,
  "thread.pull-request-synced": true,
  "thread.issue-synced": true,
  "thread.runtime-mode-updated": true,
  "thread.interaction-mode-updated": true,
  "thread.model-selection-updated": true,
  "thread.provider-switched": true,
  "thread.imported": true,
  "thread.guest-share-updated": true,
};

export const isThreadRecordEvent = (
  event: OrchestrationV2DomainEvent,
): event is ThreadRecordEvent => Object.hasOwn(THREAD_RECORD_EVENTS, event.type);

/** For an event no case names: typecheck fails, and a server that meets one does not send it. */
export const withheldEvent = (_event: never): null => null;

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
    providerThreads: projection.providerThreads.map(outsideProviderThread),
    providerTurns: projection.providerTurns.map(outsideProviderTurn),
    turnItems: projection.turnItems.flatMap((item) => share(item) ?? []),
    visibleTurnItems: outsideRows(projection.visibleTurnItems, share),
  };
}
