import type {
  GuestShareView,
  GuestThreadModel,
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
  ServerProvider,
  ThreadId,
} from "@lecturn/contracts";

import {
  isThreadRecordEvent,
  outsideMessage,
  outsideProviderSession,
  outsideProviderThread,
  outsideProviderTurn,
  outsideRun,
  outsideSubagent,
  outsideThread,
  outsideThreadProjection,
  outsideTurnItem,
  withPayload,
  withPlainAddresses,
  withheldEvent,
  withoutFields,
  withoutFolder,
  type MessageRecord,
} from "../orchestration-v2/outsideView.ts";

/**
 * Lecturn: the thread fields a guest receives, the ones upstream's thread record has. Everything
 * the fork adds stays with the owner: palette queries (`opens`), Lecturn Apps metadata, the
 * Squire marker, an import's cwd and session ids, and the fork point. A new thread field is
 * withheld until it is listed here.
 */
export const GUEST_THREAD_FIELDS = [
  "createdBy",
  "creationSource",
  "id",
  "projectId",
  "title",
  "providerInstanceId",
  "modelSelection",
  "runtimeMode",
  "interactionMode",
  "branch",
  "worktreePath",
  "linkedPullRequest",
  "pullRequests",
  "branchPullRequest",
  "activeProviderThreadId",
  "historyOrigin",
  "lineage",
  "forkedFrom",
  "createdAt",
  "updatedAt",
  "archivedAt",
  "settledOverride",
  "settledAt",
  "unsettledAt",
  "snoozedUntil",
  "snoozedAt",
  "lastSnoozeWakeAt",
  "limitRecovery",
  "guestShare",
  "pinnedAt",
  "autoSettleDisabledAt",
  "pinOrderKey",
  "activeOrderKey",
  "lastVisitedAt",
  "titleRegeneration",
  "rollbackRequestId",
  "rollbackFailure",
  "deletedAt",
] as const satisfies ReadonlyArray<keyof OrchestrationV2AppThread>;

/**
 * The thread record as a guest receives it: only `GUEST_THREAD_FIELDS`, without the worktree's
 * folder and the threads it came from. A guest can open this thread and no other.
 */
export function guestThread(thread: OrchestrationV2AppThread): OrchestrationV2AppThread {
  const allowed: Partial<Record<keyof OrchestrationV2AppThread, unknown>> = {};
  for (const field of GUEST_THREAD_FIELDS) {
    if (Object.hasOwn(thread, field)) allowed[field] = thread[field];
  }
  return {
    ...outsideThread(allowed as OrchestrationV2AppThread),
    worktreePath: null,
    forkedFrom: null,
    lineage: { ...thread.lineage, parentThreadId: null, rootThreadId: thread.id },
  };
}

/**
 * Lecturn: the turn item types a guest receives; typecheck fails until a new one is decided.
 * A link request names the owner's other machines and their addresses, so it stays with the
 * owner, as `linkOrigin` and `delegatedFrom` do. A type missing here is withheld.
 */
const GUEST_TURN_ITEM_TYPES: Record<OrchestrationV2TurnItem["type"], boolean> = {
  notification: true,
  user_message: true,
  assistant_message: true,
  reasoning: true,
  proposed_plan: true,
  todo_list: true,
  user_input_request: true,
  file_change: true,
  command_execution: true,
  file_search: true,
  web_search: true,
  approval_request: true,
  checkpoint: true,
  run_interrupt_request: true,
  run_interrupt_result: true,
  system_notice: true,
  error: true,
  compaction: true,
  handoff: true,
  fork: true,
  thread_created: true,
  secret_request: true,
  link_request: false,
  feedback_request: false,
  subagent: true,
  dynamic_tool: true,
};

/**
 * An approval lists the folder a command runs in, or the ones it asks to read or write, a line
 * each. Those are folders of the host; the command, the files and the reason stay.
 */
function withoutApprovalFolders<Item extends object>(item: Item): Item {
  const prompt = "prompt" in item ? item.prompt : undefined;
  if (typeof prompt !== "string") return item;
  const lines = prompt.split("\n");
  const isCommand = "requestKind" in item && item.requestKind === "command";
  // The folder follows the command, before the network line; an earlier "cwd " is the command's own.
  const folderAt = lines.length - (lines.at(-1)?.startsWith("network ") ? 2 : 1);
  const kept = lines.filter((line, index) =>
    isCommand ? index !== folderAt || !line.startsWith("cwd ") : !/^(?:read|write) /.test(line),
  );
  if (kept.length === lines.length) return item;
  return kept.length === 0 ? withoutFields(item, ["prompt"]) : { ...item, prompt: kept.join("\n") };
}

/** The other threads a record names, which a guest cannot open. */
const OTHER_THREAD_FIELDS = ["childThreadId", "sourceThreadId"];

type NotificationSource = {
  readonly pullRequest?: object | undefined;
  readonly otherPullRequests?: ReadonlyArray<object> | undefined;
};

/** A wake's `section` holds the text written for the agent, as the notification's own text does. */
function guestNotificationSource<Source extends object>(record: Source): Source {
  const source = withoutFields(record, OTHER_THREAD_FIELDS) as Source & NotificationSource;
  const { pullRequest, otherPullRequests } = source;
  if (!pullRequest && !otherPullRequests) return source;
  return {
    ...source,
    ...(pullRequest && { pullRequest: withoutFields(pullRequest, ["section"]) }),
    ...(otherPullRequests && {
      otherPullRequests: otherPullRequests.map((entry) => withoutFields(entry, ["section"])),
    }),
  };
}

function guestMessage<Value extends MessageRecord>(message: Value): Value {
  const shared = outsideMessage(withoutFields(message, ["senderThreadId"]), null);
  const { notification } = shared;
  if (notification === undefined) return shared;
  // The text of a notification is for the agent and can name a thread; its summary is the row.
  const source = guestNotificationSource(notification.source);
  return { ...shared, text: notification.summary, notification: { ...notification, source } };
}

/** Clients read a missing child thread as null, and require the field on a subagent. */
const withoutChildThread = <Value extends { readonly childThreadId?: unknown }>(
  record: Value,
): Value => (record.childThreadId == null ? record : { ...record, childThreadId: null });

/** Points at the shared thread what names the thread a fork or a new thread led to. */
function withoutTargetThread<Item extends object>(item: Item, sharedThreadId: ThreadId): Item {
  const source = (item as { readonly source?: object }).source;
  return {
    ...item,
    targetThreadId: sharedThreadId,
    ...(source && "threadId" in source ? { source: { ...source, threadId: sharedThreadId } } : {}),
  };
}

/** A turn item of the shared thread as a guest receives it, or null when it is withheld. */
export function guestTurnItem<
  Item extends {
    readonly type: string;
    readonly childThreadId?: unknown;
    readonly remoteChild?: unknown;
    readonly outcome?: unknown;
    readonly source?: unknown;
  } & MessageRecord,
>(item: Item, sharedThreadId: ThreadId): Item | null {
  if (!Object.hasOwn(GUEST_TURN_ITEM_TYPES, item.type)) return null;
  if (!GUEST_TURN_ITEM_TYPES[item.type as OrchestrationV2TurnItem["type"]]) return null;
  const shared = outsideTurnItem(item, null);
  switch (shared?.type) {
    case "user_message":
      return guestMessage(shared);
    case "subagent":
      return withoutChildThread(shared);
    case "approval_request":
      return withoutApprovalFolders(shared);
    // A guest sees that a file changed, never the text of the change, whatever its status.
    case "file_change":
      return withoutFields(shared, ["diffStr", "oldStr", "newStr"]);
    case "fork":
    case "thread_created":
      return withoutTargetThread(shared, sharedThreadId);
    case "notification": {
      const source = guestNotificationSource(shared.source as object);
      return source === shared.source ? shared : { ...shared, source };
    }
    default:
      return shared;
  }
}

/** A subagent record as a guest receives it. */
export function guestSubagent(subagent: OrchestrationV2Subagent): OrchestrationV2Subagent {
  const shared = withoutChildThread(outsideSubagent(subagent));
  return shared.workflow === undefined
    ? shared
    : {
        ...shared,
        workflow: {
          ...shared.workflow,
          agents: shared.workflow.agents.map((agent) => withoutFields(agent, OTHER_THREAD_FIELDS)),
        },
      };
}

const guestRun = (run: OrchestrationV2Run): OrchestrationV2Run =>
  withoutFields(outsideRun(run), ["sourcePlanRef", "workspacePreparation"]);

const guestProviderThread = (
  thread: OrchestrationV2ProviderThread,
  ownThreadId: ThreadId,
): OrchestrationV2ProviderThread => ({
  ...outsideProviderThread(thread),
  appThreadId: thread.appThreadId === ownThreadId ? ownThreadId : null,
  pendingBackgroundTasks: (thread.pendingBackgroundTasks ?? []).map((task) =>
    withoutFields(task, OTHER_THREAD_FIELDS),
  ),
});

export function guestThreadProjection<Projection extends OrchestrationV2ThreadProjection>(
  projection: Projection,
): Projection {
  return {
    ...outsideThreadProjection(projection, {
      message: guestMessage,
      item: (item) => guestTurnItem(item, projection.thread.id),
    }),
    thread: guestThread(projection.thread),
    runs: projection.runs.map(guestRun),
    subagents: projection.subagents.map(guestSubagent),
    providerThreads: projection.providerThreads.map((thread) =>
      guestProviderThread(thread, projection.thread.id),
    ),
    contextHandoffs: [],
    contextTransfers: [],
  };
}

/** A wire event as a guest receives it, or null when it is withheld. */
export function guestDomainEvent(
  event: OrchestrationV2DomainEvent,
): OrchestrationV2DomainEvent | null {
  if (isThreadRecordEvent(event)) return withPayload(event, guestThread(event.payload));
  switch (event.type) {
    case "turn-item.updated": {
      const item = guestTurnItem(event.payload, event.threadId);
      return item === null ? null : withPayload(event, item);
    }
    case "message.updated":
      return withPayload(event, guestMessage(event.payload));
    case "subagent.updated":
      return withPayload(event, guestSubagent(event.payload));
    case "run.created":
    case "run.updated":
      return withPayload(event, guestRun(event.payload));
    case "provider-thread.updated":
      return withPayload(event, guestProviderThread(event.payload, event.threadId));
    case "provider-session.attached":
    case "provider-session.updated":
      return withPayload(event, outsideProviderSession(event.payload));
    case "provider-turn.updated":
      return withPayload(event, outsideProviderTurn(event.payload));
    case "thread.pull-request-link-updated":
      return withPayload(event, withPlainAddresses(event.payload));
    case "checkpoint-scope.created":
      return withPayload(event, withoutFolder(event.payload));
    // `opens` holds what the owner typed in the palette to find the thread.
    case "thread.visit-recorded":
      return withPayload(event, { lastVisitedAt: event.payload.lastVisitedAt });
    // They tie threads together for the owner's context view, which a guest does not have.
    case "context-handoff.updated":
    case "context-transfer.created":
    case "context-transfer.updated":
      return null;
    case "run.background-work-cancelled":
    case "run-attempt.created":
    case "run-attempt.updated":
    case "node.updated":
    case "provider-session.detached":
    case "runtime-request.updated":
    case "plan.updated":
    case "checkpoint.captured":
    case "checkpoint.rollback-requested":
      return event;
    // What a workflow's run returned as data is for the workflow.
    case "run.output-submitted":
      return null;
    default:
      return withheldEvent(event);
  }
}

/** The thread's model as the owner's composer labels it, from the configured providers. */
export function guestThreadModel(
  selection: OrchestrationV2AppThread["modelSelection"],
  providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "driver" | "models">>,
): GuestThreadModel {
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  const model = provider?.models.find((candidate) => candidate.slug === selection.model);
  return {
    driver: provider?.driver ?? null,
    name: model?.name ?? selection.model,
    ...(model?.shortName === undefined ? {} : { shortName: model.shortName }),
    ...(model?.subProvider === undefined ? {} : { subProvider: model.subProvider }),
  };
}

/** The share as its guest sees it, or null before the guest has joined. */
export function guestShareView(
  thread: OrchestrationV2AppThread,
  model: GuestThreadModel,
): GuestShareView | null {
  const share = thread.guestShare;
  if (!share || share.guestName === null) return null;
  return {
    shareId: share.id,
    title: thread.title,
    guestName: share.guestName,
    expiresAt: share.expiresAt,
    messages: share.messages,
    model,
  };
}
