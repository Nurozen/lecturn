// @effect-diagnostics-next-line nodeBuiltinImport:off -- A deterministic digest names the link, not random bytes.
import * as NodeCrypto from "node:crypto";

import type { AgentAwarenessThread } from "../orchestration-v2/ProjectionStore.ts";
import { deviceRelayPublicationBlocked } from "../cloud/DeviceRelayReservation.ts";
import { ThreadId as ThreadIdSchema, type PullRequestWatch } from "@lecturn/contracts";
import { LecturnPullRequestWatchService } from "../pullRequest/LecturnPullRequestWatchService.ts";
import { isSquireThread } from "../squire/squireThread.ts";
import {
  SquireMobileAttention,
  type SquireMobileTransportGap,
} from "../squire/SquireMobileAttention.ts";
import { TeamPolicy, TeamPolicyLive } from "../cloud/TeamPolicy.ts";
import {
  isListedThreadLineage,
  type EnvironmentId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2TurnItem,
  type Project,
  type RuntimeRequestId,
  type ThreadId,
} from "@lecturn/contracts";
import {
  RelayApi,
  type RelayAgentActivityPublishProofPayload,
  type RelayAgentActivityState,
} from "@lecturn/contracts/relay";
import {
  type SubagentRequestAwareness,
  projectThreadAwarenessV2,
  subagentAwaitsUser,
  turnItemCanChangeUserWait,
} from "@lecturn/shared/agentAwareness";
import { turnItemUpdateCanEndBackgroundWork } from "@lecturn/shared/orchestrationV2PendingBackgroundWork";
import { makeDrainableWorker } from "@lecturn/shared/DrainableWorker";
import { withRelayClientTracing } from "@lecturn/shared/relayTracing";
import { normalizeRelayIssuer, RELAY_ACTIVITY_PUBLISH_TYP } from "@lecturn/shared/relayJwt";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpApiClient from "effect/http-api/HttpApiClient";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { BackgroundPolicy } from "../background/BackgroundPolicy.ts";
import {
  CLOUD_LINKED_USER_ID,
  isAgentActivityPublishingEnabledValue,
  PUBLISH_AGENT_ACTIVITY_SECRET,
  RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
  RELAY_ISSUER_SECRET,
  RELAY_URL_SECRET,
} from "../cloud/config.ts";
import { EnvironmentSigningKey } from "../cloud/environmentKeys.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { isSnoozed } from "../orchestration-v2/ThreadSettlementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import {
  AppRegistrationRepository,
  layer as AppRegistrationRepositoryLayer,
} from "../persistence/AppRegistrations.ts";
import { forkParked } from "../serverActivation.ts";

export class AgentAwarenessRelay extends Context.Service<
  AgentAwarenessRelay,
  {
    readonly publishThread: (threadId: ThreadId) => Effect.Effect<void>;
    /** Resolves when every queued publish has finished. */
    readonly drain: Effect.Effect<void>;
    readonly requestCatchUp: () => Effect.Effect<void>;
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("lecturn/relay/AgentAwarenessRelay") {}

function eventThreadId(event: OrchestrationV2DomainEvent): ThreadId {
  return event.threadId;
}

function isTurnItemPayload(
  payload: unknown,
): payload is Pick<OrchestrationV2TurnItem, "type" | "status"> {
  return (
    typeof payload === "object" && payload !== null && "type" in payload && "status" in payload
  );
}

function isForkChildPayload(payload: unknown): boolean {
  if (typeof payload !== "object" || payload === null || !("lineage" in payload)) return false;
  const lineage = payload.lineage;
  return (
    typeof lineage === "object" &&
    lineage !== null &&
    "relationshipToParent" in lineage &&
    lineage.relationshipToParent === "fork"
  );
}

export function shouldPublishAgentAwarenessEvent(
  event: Pick<OrchestrationV2DomainEvent, "type"> & { readonly payload?: unknown },
): boolean {
  if (
    event.type === "thread.created" &&
    typeof event.payload === "object" &&
    event.payload !== null &&
    "historyOrigin" in event.payload &&
    event.payload.historyOrigin === "v1_import"
  ) {
    return false;
  }
  // Lecturn: a fork child starts from its parent's thread record; creating it
  // must not push an alert for work the child never ran.
  if (event.type === "thread.created" && isForkChildPayload(event.payload)) {
    return false;
  }
  switch (event.type) {
    case "thread.created":
    case "thread.archived":
    case "thread.unarchived":
    case "thread.deleted":
    case "thread.metadata-updated":
    case "thread.pull-request-link-updated":
    case "thread.pull-request-synced":
    case "thread.issue-synced":
    case "thread.settled":
    case "thread.model-selection-updated":
    case "thread.provider-switched":
    case "thread.imported":
    case "run.created":
    case "run.updated":
    case "runtime-request.updated":
    case "subagent.updated":
    case "provider-thread.updated":
      return true;
    // Unsettling must not re-alert a dismissed result.
    case "thread.unsettled":
    case "thread.guest-share-updated":
    case "thread.snoozed":
    case "thread.unsnoozed":
    case "thread.auto-settle-set":
    case "thread.pinned":
    case "thread.unpinned":
    case "thread.pin-reordered":
    case "thread.active-reordered":
    case "thread.tags-updated":
    case "thread.visited":
    case "thread.visit-recorded":
    case "thread.marked-unread":
    case "thread.runtime-mode-updated":
    case "thread.interaction-mode-updated":
    case "run.background-work-cancelled":
    case "run.output-submitted":
    case "run-attempt.created":
    case "run-attempt.updated":
    case "node.updated":
    case "provider-session.attached":
    case "provider-session.updated":
    case "provider-session.detached":
    case "provider-turn.updated":
    case "turn-item.updated":
      return (
        isTurnItemPayload(event.payload) &&
        (turnItemUpdateCanEndBackgroundWork(event.payload) ||
          turnItemCanChangeUserWait(event.payload))
      );
    case "message.updated":
    case "plan.updated":
    case "checkpoint-scope.created":
    case "checkpoint.captured":
    case "checkpoint.rollback-requested":
    case "context-handoff.updated":
    case "context-transfer.created":
    case "context-transfer.updated":
      return false;
  }
}

export const makeAgentAwarenessPublishWorker = Effect.fnUntraced(function* <R>(
  publish: (threadId: ThreadId) => Effect.Effect<void, never, R>,
) {
  const queued = new Set<ThreadId>();
  const worker = yield* makeDrainableWorker((threadId: ThreadId) =>
    Effect.sync(() => queued.delete(threadId)).pipe(Effect.andThen(publish(threadId))),
  );
  const enqueue = (threadId: ThreadId) =>
    Effect.suspend(() => {
      if (queued.has(threadId)) return Effect.void;
      // Remove queued IDs when processing starts so publication can queue one later update.
      queued.add(threadId);
      return worker.enqueue(threadId);
    }).pipe(Effect.uninterruptible);
  return { enqueue, drain: worker.drain };
});

export function agentAwarenessPublishIdentity(
  state: RelayAgentActivityState | null,
  subagentRequest: SubagentRequestAwareness | null = null,
): string {
  if (state === null) {
    return "null";
  }
  const { updatedAt: _updatedAt, ...meaningfulState } = state;
  // A child's next request reads the same as its last one, but it is a new
  // wait and must reach the phone.
  return JSON.stringify(
    subagentRequest === null ? meaningfulState : [meaningfulState, subagentRequest.requestId],
  );
}

const CLEARED_PUBLISH_IDENTITY = agentAwarenessPublishIdentity(null);

// A published tombstone stays recorded so repeats are skipped, but it is not live state.
function hasLivePublishedState(
  publishedStateByThread: ReadonlyMap<ThreadId, string>,
  threadId: ThreadId,
): boolean {
  const identity = publishedStateByThread.get(threadId);
  return identity !== undefined && identity !== CLEARED_PUBLISH_IDENTITY;
}

function resolveAgentActivityPublishingStartupState(input: {
  readonly relayConfigured: boolean;
  readonly publishEnabled: boolean;
}): "waiting-for-link" | "disabled" | "enabled" {
  if (!input.relayConfigured) {
    return "waiting-for-link";
  }
  return input.publishEnabled ? "enabled" : "disabled";
}

const RELAY_AGENT_ACTIVITY_DETAIL_MAX_LENGTH = 160;
const REDACTED_RELAY_AGENT_FAILURE_DETAIL = "The agent run failed.";
const RELAY_AGENT_ACTIVITY_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000] as const;
// Nothing else re-queues a thread when the network returns, so a lost terminal state is retried until it lands.
const RELAY_AGENT_ACTIVITY_STEADY_RETRY_DELAY_MS = 60_000;

function sanitizeRelayAgentActivityState(
  state: RelayAgentActivityState | null,
): RelayAgentActivityState | null {
  if (state === null) {
    return null;
  }
  const { detail: _detail, ...rest } = state;
  const detail = (state.phase === "failed" ? REDACTED_RELAY_AGENT_FAILURE_DETAIL : state.detail)
    ?.trim()
    .slice(0, RELAY_AGENT_ACTIVITY_DETAIL_MAX_LENGTH)
    .trim();
  return detail ? { ...rest, detail } : rest;
}

function relayEnvironmentClient(token: string) {
  return HttpClient.mapRequest(HttpClientRequest.setHeader("authorization", `Bearer ${token}`));
}

function deliveryStats(
  deliveries: ReadonlyArray<{
    readonly ok: boolean;
    readonly queued?: boolean | undefined;
    readonly kind: string;
    readonly apnsStatus?: number | null;
    readonly apnsReason?: string | null;
  }>,
) {
  let queued = 0;
  let successful = 0;
  let failed = 0;
  const failedReasons: string[] = [];
  const kinds = new Set<string>();

  for (const delivery of deliveries) {
    kinds.add(delivery.kind);
    if (delivery.queued) {
      queued += 1;
      continue;
    }
    if (delivery.ok) {
      successful += 1;
      continue;
    }
    failed += 1;
    failedReasons.push(`${delivery.apnsStatus ?? "transport"}:${delivery.apnsReason ?? "unknown"}`);
  }

  return {
    total: deliveries.length,
    queued,
    successful,
    failed,
    kinds: [...kinds],
    failedReasons,
  };
}

const makePublishProof = Effect.fn("makePublishProof")(function* (input: {
  readonly relayIssuer: string;
  readonly environmentId: string;
  readonly threadId: ThreadId;
  readonly state: RelayAgentActivityState | null;
  readonly jti: string;
}) {
  const now = yield* DateTime.now;
  const expiresAt = DateTime.add(now, { minutes: 5 });
  const payload = {
    iss: `lecturn-env:${input.environmentId}`,
    aud: normalizeRelayIssuer(input.relayIssuer),
    sub: input.environmentId,
    jti: input.jti,
    iat: Math.floor(now.epochMilliseconds / 1_000),
    exp: Math.floor(expiresAt.epochMilliseconds / 1_000),
    environmentId: input.environmentId as RelayAgentActivityPublishProofPayload["environmentId"],
    threadId: input.threadId,
    state: input.state,
  } satisfies RelayAgentActivityPublishProofPayload;
  const signingKey = yield* EnvironmentSigningKey;
  return yield* signingKey.sign({ typ: RELAY_ACTIVITY_PUBLISH_TYP, payload });
});

function describeThreadShellForAwareness(
  thread: Option.Option<AgentAwarenessThread>,
): Record<string, unknown> {
  if (Option.isNone(thread)) {
    return { found: false };
  }
  const shell = thread.value;
  return {
    found: true,
    status: shell.status,
    activityRunStatus: shell.activityRunStatus ?? null,
    activeRunId: shell.activeRunId ?? null,
    latestRunId: shell.latestRunId ?? null,
    pendingRuntimeRequestKind: shell.pendingRuntimeRequest?.kind ?? null,
    hasActionableProposedPlan: shell.hasActionableProposedPlan,
  };
}

interface SubagentRequest {
  readonly topLevelThreadId: ThreadId;
  readonly requestId: RuntimeRequestId;
}

interface SubagentAlert {
  readonly requestId: RuntimeRequestId;
  readonly updatedAt: string;
}

const waitingApprovalId = (thread: AgentAwarenessThread | null) =>
  thread !== null && thread.archivedAt === null && subagentAwaitsUser(thread)
    ? thread.pendingRuntimeRequest?.id
    : undefined;

function resolveAgentAwarenessRelayPublishSnapshot(input: {
  readonly environmentId: EnvironmentId;
  readonly thread: Option.Option<AgentAwarenessThread>;
  readonly project: Option.Option<Project>;
  readonly pendingSubagentRequest: SubagentRequestAwareness | null;
}): {
  readonly projectId: string | null;
  readonly state: RelayAgentActivityState | null;
  /** The child request behind the state's wait, when the parent isn't waiting itself. */
  readonly subagentWait: SubagentRequestAwareness | null;
  readonly reason: "snapshot" | "thread-not-found" | "project-not-found";
} {
  if (Option.isNone(input.thread)) {
    return {
      projectId: null,
      state: null,
      subagentWait: null,
      reason: "thread-not-found",
    };
  }
  if (Option.isNone(input.project)) {
    return {
      projectId: input.thread.value.projectId,
      state: null,
      subagentWait: null,
      reason: "project-not-found",
    };
  }
  const awarenessInput = {
    environmentId: input.environmentId,
    project: input.project.value,
    thread: input.thread.value,
  };
  const state = projectThreadAwarenessV2({
    ...awarenessInput,
    pendingSubagentRequest: input.pendingSubagentRequest,
  });
  const childDrivesWait =
    input.pendingSubagentRequest !== null &&
    state?.phase !== projectThreadAwarenessV2(awarenessInput)?.phase;
  return {
    projectId: input.thread.value.projectId,
    state: snoozedCompletion(input.thread.value, state)
      ? null
      : sanitizeRelayAgentActivityState(state),
    subagentWait: childDrivesWait ? input.pendingSubagentRequest : null,
    reason: "snapshot",
  };
}

/** A push names the app as well, since app projects are hidden in Projects mode. */
function appProjectTitle(appName: string, projectTitle: string): string {
  return appName === projectTitle ? appName : `${appName}: ${projectTitle}`;
}

// Checked at completion time, so a completion processed after the wake stays silent too.
function snoozedCompletion(
  thread: AgentAwarenessThread,
  state: { readonly phase: string } | null,
): boolean {
  if (state?.phase !== "completed" || thread.latestRunCompletedAt == null) return false;
  const completedAt = DateTime.toEpochMillis(thread.latestRunCompletedAt);
  if (thread.snoozedAt != null && completedAt < DateTime.toEpochMillis(thread.snoozedAt)) {
    return false;
  }
  return isSnoozed(thread, completedAt);
}

function terminalWorkSinceStart(thread: AgentAwarenessThread, startedAt: number): boolean {
  return (
    thread.latestRunCompletedAt != null &&
    DateTime.toEpochMillis(thread.latestRunCompletedAt) > startedAt
  );
}

export function resolveAgentAwarenessRelayActiveThreadIds(input: {
  readonly environmentId: EnvironmentId;
  readonly startedAt: number;
  readonly projects: ReadonlyArray<Pick<Project, "id" | "title">>;
  readonly threads: ReadonlyArray<AgentAwarenessThread>;
}): ReadonlyArray<ThreadId> {
  const projectById = new Map(input.projects.map((project) => [project.id, project]));
  return input.threads
    .filter((thread) => {
      // Publishing a waiting subagent republishes its top-level thread.
      if (subagentAwaitsUser(thread)) return true;
      const project = projectById.get(thread.projectId);
      if (!project) {
        return false;
      }
      const state = projectThreadAwarenessV2({
        environmentId: input.environmentId,
        project,
        thread,
      });
      return (
        state !== null &&
        (state.phase !== "completed" && state.phase !== "failed"
          ? true
          : terminalWorkSinceStart(thread, input.startedAt))
      );
    })
    .map((thread) => thread.id);
}

/** PR watches have their own activity identity and outlive managing conversations. */
export function projectPullRequestActivity(
  environmentId: EnvironmentId,
  watch: PullRequestWatch,
  projectTitle: string,
  nowMs: number,
): RelayAgentActivityState | null {
  const observation = watch.observation;
  if (!observation || (!watch.watching && observation.state === "open")) return null;
  const terminal = observation.state === "merged" || observation.state === "closed";
  if (terminal && !watch.completedAt) return null;
  const age = nowMs - Date.parse(terminal ? watch.completedAt! : observation.observedAt);
  if (terminal && age > 15 * 60_000) return null;
  const stale = !terminal && (watch.error !== null || age > 120_000);
  const attention =
    stale ||
    observation.checksState === "failing" ||
    watch.authorization?.status === "needs-authorization" ||
    watch.authorization?.status === "blocked";
  return {
    environmentId,
    threadId: ThreadIdSchema.make(`pr-watch:${watch.id}`),
    projectTitle,
    threadTitle: `#${watch.reference.number} ${observation.title}`,
    modelTitle: `Manager: ${watch.managerStatus}`,
    phase: terminal ? "completed" : attention ? "waiting_for_input" : "running",
    headline: terminal
      ? `Pull request ${observation.state}`
      : stale
        ? "PR status unavailable"
        : `CI ${observation.checksState}`,
    updatedAt: terminal ? watch.completedAt! : DateTime.formatIso(DateTime.makeUnsafe(nowMs)),
    deepLink: `/pr-watches/${encodeURIComponent(environmentId)}/${encodeURIComponent(watch.id)}`,
    pullRequest: {
      watchId: watch.id,
      projectId: watch.reference.projectId,
      number: watch.reference.number,
      repository: watch.reference.repository,
      state: observation.state,
      checks: observation.checksState,
      requiredChecks: observation.requiredChecks,
      watching: watch.watching,
      manager: watch.managerStatus,
      authorization: watch.authorization?.status ?? "none",
      stale,
    },
  };
}

export function pullRequestActivityPublishKey(state: RelayAgentActivityState | null): string {
  const heartbeat =
    state && state.phase !== "completed" ? Math.floor(Date.parse(state.updatedAt) / 300_000) : 0;
  return `${agentAwarenessPublishIdentity(state)}:${heartbeat}`;
}

/** Phases the relay rings devices for, unless the publish says the user is present. */
const RING_ELIGIBLE_PHASES: ReadonlySet<RelayAgentActivityState["phase"]> = new Set([
  "waiting_for_approval",
  "waiting_for_input",
  "completed",
  "failed",
]);

// Stands in for a published identity so the next publish of a thread cannot
// dedupe. Unlike deleting the entry, the thread still counts as published, so
// a completed state skips the first-state confirmation delay.
const REDELIVER_PUBLISH_IDENTITY = "redeliver";
// A Squire row the relay may still hold from before this process: its next
// publish goes out even when it is the tombstone.
const UNKNOWN_SQUIRE_PUBLISH_IDENTITY = "unknown";
// A waiting row from before this process. Its question may have ended with that process.
const EARLIER_WAIT_PUBLISH_IDENTITY = "earlier-wait";

/**
 * Threads whose waiting row the relay may hold. Kept over an unlink: the relay keeps the rows
 * too, and shows those under 24 hours old again when the same account links again.
 */
const WAITING_ROWS_NOTE = "agent-activity-waiting-rows";
const WaitingRowsNote = Schema.fromJsonString(
  Schema.Struct({ link: Schema.String, rows: Schema.Array(ThreadIdSchema) }),
);
const decodeWaitingRowsNote = Schema.decodeUnknownOption(WaitingRowsNote);
const encodeWaitingRowsNote = Schema.encodeSync(WaitingRowsNote);

/** @public */
export const make = Effect.gen(function* () {
  const teamPolicy = yield* TeamPolicy;
  const backgroundPolicy = yield* BackgroundPolicy;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const appRegistrations = yield* AppRegistrationRepository;
  const watches = yield* Effect.serviceOption(LecturnPullRequestWatchService);
  // Absent in runtimes built without Squires; reads no home thread while the switch is off.
  const squireAttention = yield* Effect.serviceOption(SquireMobileAttention);
  const random = yield* SecureRandom.SecureRandom;
  const signingKey = yield* EnvironmentSigningKey;
  const scope = yield* Effect.scope;
  const startedAt = (yield* DateTime.now).epochMilliseconds;
  // The contracts Project carries no app binding, so it is read from the store.
  const withAppTitle = Effect.fn("AgentAwarenessRelay.withAppTitle")(
    function* (project: Option.Option<Project>) {
      if (Option.isNone(project)) return project;
      const row = yield* projectStore.get(project.value.id);
      const binding = Option.getOrUndefined(row)?.appBinding;
      if (binding === undefined) return project;
      const record = yield* appRegistrations.get(binding.appId);
      if (Option.isNone(record)) return project;
      return Option.some({
        ...project.value,
        title: appProjectTitle(record.value.registration.name, project.value.title),
      });
    },
    // A missing app name must never cost the user the push.
    (effect, project) =>
      effect.pipe(
        Effect.catch((cause) =>
          Effect.logWarning("agent activity could not read the project's connected app", {
            projectId: Option.getOrUndefined(project)?.id,
            cause,
          }).pipe(Effect.as(project)),
        ),
      ),
  );
  const catchUpRequests = yield* Queue.dropping<void>(1);
  const publishedStateByThreadRef = yield* Ref.make(new Map<ThreadId, string>());
  // Threads whose latest publish carried a ring-eligible phase while the user
  // was present, so the relay stayed silent. Threads never republish an
  // unchanged state on their own, so `redeliverSuppressedRings` does it once
  // the user leaves. A thread that can no longer publish at all drops out.
  const suppressedRingThreadIds = new Set<ThreadId>();
  // Android keys alerts by phase and time, so a child's unchanged request keeps
  // its first alert time through parent renames, relinks and the parent's own requests.
  const childAlertByThread = new Map<ThreadId, SubagentAlert>();
  const subagentRequests = new Map<ThreadId, SubagentRequest>();

  const readSecretString = (name: string) =>
    secrets
      .get(name)
      .pipe(
        Effect.map((bytes) =>
          Option.isSome(bytes) ? new TextDecoder().decode(bytes.value) : null,
        ),
      );

  const readRelayConfig = Effect.gen(function* () {
    if (deviceRelayPublicationBlocked(secrets)) return null;
    const [url, issuer, environmentCredential] = yield* Effect.all([
      readSecretString(RELAY_URL_SECRET),
      readSecretString(RELAY_ISSUER_SECRET),
      readSecretString(RELAY_ENVIRONMENT_CREDENTIAL_SECRET),
    ]);
    return url && environmentCredential
      ? { url, issuer: issuer ?? url, environmentCredential }
      : null;
  });

  const readPublishAgentActivityEnabled = readSecretString(PUBLISH_AGENT_ACTIVITY_SECRET).pipe(
    Effect.map(isAgentActivityPublishingEnabledValue),
  );

  const makeRelayClient = (relayConfig: {
    readonly url: string;
    readonly environmentCredential: string;
  }) =>
    HttpApiClient.make(RelayApi, {
      baseUrl: relayConfig.url,
      transformClient: relayEnvironmentClient(relayConfig.environmentCredential),
    }).pipe(Effect.provide(FetchHttpClient.layer));

  let cachedRelayClient: Effect.Success<ReturnType<typeof makeRelayClient>> | undefined;
  let publishedRelayConfig: NonNullable<Effect.Success<typeof readRelayConfig>> | undefined;

  // Confirm through the same worker so tombstones cannot race live updates; recovery clears the deadline.
  const publishConfirmDeadlines = new Map<ThreadId, number>();
  // Threads whose confirmation holds a completion, so a thread that settles during the hold still alerts.
  const heldCompletions = new Set<ThreadId>();
  let schedulePublishConfirm: (threadId: ThreadId) => Effect.Effect<void> = () => Effect.void;
  const publishRetries = new Map<
    ThreadId,
    { readonly attempts: number; timer: Fiber.Fiber<void> | undefined }
  >();
  const cancelPublishRetry = Effect.fnUntraced(function* (threadId: ThreadId) {
    const retry = publishRetries.get(threadId);
    publishRetries.delete(threadId);
    if (retry?.timer !== undefined) yield* Fiber.interrupt(retry.timer);
  });
  const cancelPublishRetries = Effect.suspend(() =>
    Effect.forEach([...publishRetries.keys()], cancelPublishRetry, { discard: true }),
  );
  let schedulePublishRetry: (threadId: ThreadId) => Effect.Effect<void> = () => Effect.void;
  // Until the retries give up, a Squire's intents stay owed: a later success records them.
  const settleSquireIntentsUndelivered = Effect.fn(
    "AgentAwarenessRelay.settleSquireIntentsUndelivered",
  )(
    function* (threadId: ThreadId) {
      if (Option.isNone(squireAttention)) return;
      const attention = squireAttention.value;
      if (!(yield* attention.isHomeThread(threadId))) return;
      const environmentId = yield* serverEnvironment.getEnvironmentId;
      const row = yield* attention.row({ environmentId, threadId });
      if (Option.isSome(row)) {
        yield* attention.record(row.value, { kind: "no_transport", reason: "failed" });
      }
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Squire intents could not be marked undelivered", {
            threadId,
            cause: Cause.pretty(cause),
          }),
        ),
      ),
  );
  /** Startup and link catch-up: every Squire row, tombstones included, and owed intents. */
  const enqueueSquireRows = Effect.gen(function* () {
    if (Option.isNone(squireAttention)) return;
    const threadIds = yield* squireAttention.value.homeThreadIds;
    yield* Ref.update(publishedStateByThreadRef, (entries) => {
      const next = new Map(entries);
      for (const threadId of threadIds) {
        if (!next.has(threadId)) next.set(threadId, UNKNOWN_SQUIRE_PUBLISH_IDENTITY);
      }
      return next;
    });
    yield* Effect.forEach(threadIds, (threadId) => enqueueThreadPublish(threadId), {
      discard: true,
    });
  });
  let enqueueTopLevelPublish: (threadId: ThreadId) => Effect.Effect<void> = () => Effect.void;

  // Changed by the publish worker alone, which handles one thread at a time.
  let waitingRows: typeof WaitingRowsNote.Type | undefined;
  /** The note of this account's link. One that cannot be read counts as empty. */
  const readWaitingRows = Effect.fnUntraced(function* (relayConfig: { readonly url: string }) {
    const userId = yield* readSecretString(CLOUD_LINKED_USER_ID);
    const digest = NodeCrypto.createHash("sha256").update(`${relayConfig.url}\n${userId}`);
    const link = digest.digest("hex").slice(0, 16);
    const note = yield* readSecretString(WAITING_ROWS_NOTE).pipe(
      Effect.map((bytes) => Option.getOrUndefined(decodeWaitingRowsNote(bytes))),
      Effect.orElseSucceed(() => undefined),
    );
    // An unlink may remove the account before the credential, so no account is not another one.
    const replaced = note !== undefined && note.link !== link && userId !== null;
    return { replaced, note: { link, rows: note?.link === link ? note.rows : [] } };
  });
  /** A failed write leaves memory as it was, so the thread's next publish tries again. */
  const noteWaitingRow = Effect.fnUntraced(
    function* (threadId: ThreadId, waiting: boolean) {
      if (waitingRows === undefined || waitingRows.rows.includes(threadId) === waiting) return;
      const others = waitingRows.rows.filter((id) => id !== threadId);
      const note = { ...waitingRows, rows: waiting ? [...others, threadId] : others };
      yield* note.rows.length === 0
        ? secrets.remove(WAITING_ROWS_NOTE)
        : secrets.set(WAITING_ROWS_NOTE, new TextEncoder().encode(encodeWaitingRowsNote(note)));
      waitingRows = note;
    },
    Effect.catch((cause) =>
      Effect.logWarning("agent activity could not note a waiting row", { cause }),
    ),
  );
  const resetPublishedConnection = Effect.gen(function* () {
    waitingRows = undefined;
    publishedRelayConfig = undefined;
    cachedRelayClient = undefined;
    publishConfirmDeadlines.clear();
    heldCompletions.clear();
    yield* Ref.set(publishedStateByThreadRef, new Map());
  });

  const transportGate = Effect.fnUntraced(function* (threadId: ThreadId) {
    const publishAgentActivity = yield* readPublishAgentActivityEnabled;
    if (!publishAgentActivity) {
      yield* cancelPublishRetries;
      yield* resetPublishedConnection;
      yield* Effect.logDebug("agent activity publish skipped; publication disabled", {
        threadId,
      });
      suppressedRingThreadIds.delete(threadId);
      return "disabled" satisfies SquireMobileTransportGap;
    }
    const relayConfig = yield* readRelayConfig;
    if (!relayConfig) {
      yield* cancelPublishRetries;
      yield* resetPublishedConnection;
      yield* Effect.logDebug("agent activity publish skipped; relay link credentials unavailable", {
        threadId,
      });
      suppressedRingThreadIds.delete(threadId);
      return "unlinked" satisfies SquireMobileTransportGap;
    }
    if (!(yield* teamPolicy.canPublishActivity.pipe(Effect.orElseSucceed(() => false)))) {
      yield* Effect.logDebug(
        "agent activity publish skipped; organization policy unavailable or disabled",
      );
      suppressedRingThreadIds.delete(threadId);
      return "policy" satisfies SquireMobileTransportGap;
    }
    if (
      publishedRelayConfig?.url !== relayConfig.url ||
      publishedRelayConfig.issuer !== relayConfig.issuer ||
      publishedRelayConfig.environmentCredential !== relayConfig.environmentCredential
    ) {
      yield* resetPublishedConnection;
      publishedRelayConfig = relayConfig;
    }
    return relayConfig;
  });

  const makePublishState = (
    relayConfig: NonNullable<Effect.Success<typeof readRelayConfig>>,
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => {
    const publishState = Effect.fn("relay.agent_activity.publish")(function* (input: {
      readonly projectId: string | null;
      readonly state: RelayAgentActivityState | null;
      readonly reason: string;
      /** Squire rows: presence hold-back is SquirePresence's, so the relay always rings. */
      readonly ringWhilePresent?: boolean;
    }) {
      if (cachedRelayClient === undefined) {
        cachedRelayClient = yield* makeRelayClient(relayConfig);
      }
      const relayClient = cachedRelayClient;
      const userPresent =
        input.ringWhilePresent === true ? false : yield* backgroundPolicy.isUserPresent;
      const proof = yield* makePublishProof({
        relayIssuer: relayConfig.issuer,
        environmentId,
        threadId,
        state: input.state,
        jti: yield* random.uuidV4(),
      }).pipe(Effect.provideService(EnvironmentSigningKey, signingKey));

      yield* Effect.logInfo("publishing agent activity for thread", {
        environmentId,
        threadId,
        projectId: input.projectId,
        statePhase: input.state?.phase ?? null,
        hasState: input.state !== null,
        reason: input.reason,
        userPresent,
      });

      const response = yield* relayClient.server
        .publishAgentActivity({
          params: {
            environmentId,
            threadId,
          },
          payload: {
            state: input.state,
            proof,
            userPresent,
          },
        })
        .pipe(Effect.timeout("10 seconds"));

      yield* Effect.logInfo("agent activity publish completed", {
        environmentId,
        threadId,
        ok: response.ok,
        deliveries: deliveryStats(response.deliveries),
      });

      if (userPresent && input.state !== null && RING_ELIGIBLE_PHASES.has(input.state.phase)) {
        suppressedRingThreadIds.add(threadId);
      } else {
        suppressedRingThreadIds.delete(threadId);
      }
    });
    // Wrapping the call, not the body, exports the publish span itself through the relay tracer.
    return (input: Parameters<typeof publishState>[0]) =>
      publishState(input).pipe(withRelayClientTracing);
  };

  // One row per Squire, keyed by its home thread. SquireMobileAttention
  // owns the attention set and the delivery rows; this publishes and reports.
  const publishSquireRow = Effect.fnUntraced(function* (
    attention: SquireMobileAttention["Service"],
    threadId: ThreadId,
    gate: Effect.Success<ReturnType<typeof transportGate>>,
  ) {
    const environmentId = yield* serverEnvironment.getEnvironmentId;
    const row = yield* attention.row({ environmentId, threadId });
    if (Option.isNone(row)) return false;
    if (typeof gate === "string") {
      yield* attention.record(row.value, { kind: "no_transport", reason: gate });
      return true;
    }
    const { state } = row.value;
    const previous = (yield* Ref.get(publishedStateByThreadRef)).get(threadId);
    const identity = agentAwarenessPublishIdentity(state);
    // A never-published row's tombstone would only re-deliver the aggregate.
    if (previous !== identity && !(state === null && previous === undefined)) {
      yield* makePublishState(
        gate,
        environmentId,
        threadId,
      )({ projectId: null, state, reason: "squire", ringWhilePresent: true });
      // The tombstone's identity stays recorded: a later entry is known to ring.
      yield* Ref.update(publishedStateByThreadRef, (entries) =>
        new Map(entries).set(threadId, identity),
      );
    }
    yield* attention.record(row.value, {
      kind: "published",
      wasInAttention:
        previous === undefined || previous === UNKNOWN_SQUIRE_PUBLISH_IDENTITY
          ? undefined
          : previous !== agentAwarenessPublishIdentity(null),
    });
    return true;
  });

  const publishThreadUnsafe = Effect.fn("publishThreadUnsafe")(function* (threadId: ThreadId) {
    const gate = yield* transportGate(threadId);
    if (
      Option.isSome(squireAttention) &&
      (yield* squireAttention.value.isHomeThread(threadId)) &&
      (yield* publishSquireRow(squireAttention.value, threadId, gate))
    ) {
      return;
    }
    if (typeof gate === "string") return;
    const relayConfig = gate;
    const environmentId = yield* serverEnvironment.getEnvironmentId;
    const publishState = makePublishState(relayConfig, environmentId, threadId);

    const watchId = threadId.startsWith("pr-watch:") ? threadId.slice("pr-watch:".length) : null;
    if (watchId !== null && Option.isSome(watches)) {
      const watch = (yield* watches.value.list({})).watches.find((entry) => entry.id === watchId);
      const project = watch ? yield* projects.getById(watch.reference.projectId) : Option.none();
      const state =
        watch && Option.isSome(project)
          ? projectPullRequestActivity(
              environmentId,
              watch,
              project.value.title,
              (yield* DateTime.now).epochMilliseconds,
            )
          : null;
      const published = yield* Ref.get(publishedStateByThreadRef);
      // Refresh before APNs' ten-minute stale deadline, even with unchanged facts.
      const previous = published.get(threadId);
      const key = pullRequestActivityPublishKey(state);
      if (previous === key) return;
      yield* publishState({
        projectId: watch?.reference.projectId ?? null,
        state,
        reason: "pull-request-watch",
      });
      yield* Ref.update(publishedStateByThreadRef, (entries) =>
        new Map(entries).set(threadId, key),
      );
      return;
    }
    if (waitingRows === undefined) {
      const { note, replaced } = yield* readWaitingRows(relayConfig);
      if (replaced) yield* secrets.remove(WAITING_ROWS_NOTE).pipe(Effect.ignore);
      waitingRows = note;
      const earlier = note.rows.map((id) => [id, EARLIER_WAIT_PUBLISH_IDENTITY] as const);
      yield* Ref.update(publishedStateByThreadRef, (entries) => new Map([...earlier, ...entries]));
    }
    // Read only this thread; full shell reads would make each activity event scale with all threads.
    const threadShell = yield* readAwarenessThread(threadId);
    yield* trackSubagentRequest(threadId, threadShell);
    if (
      threadShell !== null &&
      (!isListedThreadLineage(threadShell.lineage) || isSquireThread(threadShell)) &&
      !hasLivePublishedState(yield* Ref.get(publishedStateByThreadRef), threadId)
    ) {
      // Subagents, side chats and Squire threads never project activity, so the
      // relay holds no row to clear. Their events would otherwise publish a
      // tombstone each, and every publish re-delivers the user's aggregate.
      return;
    }
    const thread =
      threadShell === null || threadShell.archivedAt !== null
        ? Option.none<AgentAwarenessThread>()
        : Option.some(threadShell);
    const project = Option.isSome(thread)
      ? yield* projects.getById(thread.value.projectId).pipe(Effect.flatMap(withAppTitle))
      : Option.none<Project>();
    let snapshot = resolveAgentAwarenessRelayPublishSnapshot({
      environmentId,
      thread,
      project,
      pendingSubagentRequest: yield* currentSubagentRequestFor(threadId),
    });
    const publishedStateByThread = yield* Ref.get(publishedStateByThreadRef);
    if (
      (snapshot.state?.phase === "completed" || snapshot.state?.phase === "failed") &&
      (Option.isNone(thread) || !terminalWorkSinceStart(thread.value, startedAt))
    ) {
      if (!hasLivePublishedState(publishedStateByThread, threadId)) return;
      // The relay rings on every move into completed or failed, and this outcome is old.
      if (publishedStateByThread.get(threadId) === EARLIER_WAIT_PUBLISH_IDENTITY)
        snapshot = { ...snapshot, state: null, subagentWait: null };
    }
    const publishIdentity = agentAwarenessPublishIdentity(snapshot.state, snapshot.subagentWait);
    if (
      publishedStateByThread.get(threadId) === publishIdentity &&
      // A held completion settled after an earlier clear still has to alert.
      !(snapshot.state === null && heldCompletions.has(threadId))
    ) {
      // Clear moot deadlines so later transient nulls cannot skip their deferral window.
      publishConfirmDeadlines.delete(threadId);
      heldCompletions.delete(threadId);
      yield* Effect.logDebug("agent activity publish skipped; projected state unchanged", {
        environmentId,
        threadId,
        reason: snapshot.reason,
      });
      return;
    }

    // Confirm tombstones over live state to avoid removing active cards.
    // Confirm completion: a run can end moments before its continuation starts, and the relay
    // alerts on every move into completed.
    const requiresConfirmation = snapshot.state === null || snapshot.state?.phase === "completed";
    if (requiresConfirmation) {
      if (snapshot.state?.phase === "completed") heldCompletions.add(threadId);
      const nowMs = (yield* DateTime.now).epochMilliseconds;
      const deadline = publishConfirmDeadlines.get(threadId);
      if (deadline === undefined) {
        publishConfirmDeadlines.set(threadId, nowMs + 5_000);
        yield* Effect.logInfo("agent activity publish deferred pending confirmation", {
          environmentId,
          threadId,
          reason: snapshot.reason,
          statePhase: snapshot.state?.phase ?? null,
          shell: describeThreadShellForAwareness(thread),
        });
        yield* schedulePublishConfirm(threadId);
        return;
      }
      if (nowMs < deadline) {
        return;
      }
      yield* Effect.logInfo("agent activity deferred publish confirmed", {
        environmentId,
        threadId,
        reason: snapshot.reason,
        statePhase: snapshot.state?.phase ?? null,
        shell: describeThreadShellForAwareness(thread),
      });
      // Settled during the hold, not resumed: alert the current completion, then clear the card
      // on a new window. Only settlement may hide it; queued or silent runs also project to null.
      const unsettled =
        snapshot.state === null &&
        heldCompletions.has(threadId) &&
        Option.isSome(thread) &&
        thread.value.settledOverride === "settled"
          ? resolveAgentAwarenessRelayPublishSnapshot({
              environmentId,
              thread: Option.some({ ...thread.value, settledOverride: null }),
              project,
              pendingSubagentRequest: null,
            })
          : null;
      if (unsettled?.state?.phase === "completed") {
        const completion = unsettled.state;
        yield* publishState({
          projectId: unsettled.projectId,
          state: completion,
          reason: unsettled.reason,
        }).pipe(withRelayClientTracing);
        heldCompletions.delete(threadId);
        publishConfirmDeadlines.set(threadId, nowMs + 5_000);
        yield* Ref.update(publishedStateByThreadRef, (publishedStates) =>
          new Map(publishedStates).set(threadId, agentAwarenessPublishIdentity(completion)),
        );
        yield* schedulePublishConfirm(threadId);
        return;
      }
    } else {
      publishConfirmDeadlines.delete(threadId);
      heldCompletions.delete(threadId);
    }

    if (snapshot.reason === "thread-not-found") {
      yield* Effect.logDebug("publishing agent activity tombstone; thread not found", {
        environmentId,
        threadId,
      });
    } else if (snapshot.reason === "project-not-found") {
      yield* Effect.logDebug("publishing agent activity tombstone; project not found", {
        environmentId,
        threadId,
        projectId: snapshot.projectId,
      });
    }

    const childRequestId = snapshot.subagentWait?.requestId;
    const childAlert = childAlertByThread.get(threadId);
    const state =
      snapshot.state !== null &&
      childRequestId !== undefined &&
      childAlert?.requestId === childRequestId
        ? { ...snapshot.state, updatedAt: childAlert.updatedAt }
        : snapshot.state;
    const waits = state?.phase === "waiting_for_approval" || state?.phase === "waiting_for_input";
    // Noted before the relay has the row and forgotten after it took another state: a process
    // that dies in between leaves a note too many, not a row that shows until the relay's
    // 24 hours are over.
    if (waits) yield* noteWaitingRow(threadId, true);
    yield* publishState({
      projectId: snapshot.projectId,
      state,
      reason: snapshot.reason,
    });
    if (!waits) yield* noteWaitingRow(threadId, false);
    if (state !== null && childRequestId !== undefined) {
      childAlertByThread.set(threadId, { requestId: childRequestId, updatedAt: state.updatedAt });
    }
    publishConfirmDeadlines.delete(threadId);
    heldCompletions.delete(threadId);
    yield* Ref.update(publishedStateByThreadRef, (publishedStates) =>
      new Map(publishedStates).set(threadId, publishIdentity),
    );
  });

  const readAwarenessThread = (threadId: ThreadId) =>
    threads
      .getAgentAwarenessSnapshot(threadId)
      .pipe(Effect.map((snapshot) => snapshot.threads[0] ?? null));

  // The subagent helpers below are untraced: they run per event inside
  // publishThreadUnsafe, whose span already covers them.
  const findTopLevelThreadId = Effect.fnUntraced(function* (child: AgentAwarenessThread) {
    const seen = new Set<ThreadId>([child.id]);
    let current: AgentAwarenessThread | null = child;
    while (
      current?.lineage.relationshipToParent === "subagent" ||
      current?.lineage.sideChat === true
    ) {
      const parentId: ThreadId | null = current.lineage.parentThreadId;
      if (parentId === null || seen.has(parentId)) return null;
      seen.add(parentId);
      current = yield* readAwarenessThread(parentId);
    }
    return current?.id ?? null;
  });

  const trackSubagentRequest = Effect.fnUntraced(function* (
    threadId: ThreadId,
    threadShell: AgentAwarenessThread | null,
  ) {
    const requestId = waitingApprovalId(threadShell);
    const previous = subagentRequests.get(threadId);
    // An unchanged wait still republishes its parent: a relink catch-up reaches it only here.
    if (threadShell === null || requestId === undefined) {
      if (previous === undefined) return;
      subagentRequests.delete(threadId);
      yield* enqueueTopLevelPublish(previous.topLevelThreadId);
      return;
    }
    const topLevelThreadId =
      previous?.topLevelThreadId ?? (yield* findTopLevelThreadId(threadShell));
    if (topLevelThreadId === null) return;
    subagentRequests.set(threadId, { topLevelThreadId, requestId });
    yield* enqueueTopLevelPublish(topLevelThreadId);
  });

  // The map can miss a child's update while publishing is off or the relay is
  // unlinked, so each waiting child is re-read before its parent is published.
  const currentSubagentRequestFor = Effect.fnUntraced(function* (topLevelThreadId: ThreadId) {
    let pending: SubagentRequestAwareness | null = null;
    for (const [childId, entry] of subagentRequests) {
      if (entry.topLevelThreadId !== topLevelThreadId) continue;
      const child = yield* readAwarenessThread(childId);
      const requestId = waitingApprovalId(child);
      if (child === null || requestId === undefined) {
        subagentRequests.delete(childId);
        continue;
      }
      if (requestId !== entry.requestId) subagentRequests.set(childId, { ...entry, requestId });
      // The newest wait is the one to announce.
      if (pending === null || DateTime.isGreaterThan(child.updatedAt, pending.updatedAt)) {
        pending = {
          requestId,
          updatedAt: child.updatedAt,
          waitsForInput: child.pendingRuntimeRequest?.kind === "user_input",
        };
      }
    }
    return pending;
  });

  const processThreadPublish = Effect.fnUntraced(function* (threadId: ThreadId) {
    const retry = publishRetries.get(threadId);
    if (retry?.timer !== undefined) {
      const timer = retry.timer;
      retry.timer = undefined;
      yield* Fiber.interrupt(timer);
    }
    yield* publishThreadUnsafe(threadId).pipe(
      Effect.tap(() => cancelPublishRetry(threadId)),
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) return Effect.void;
        return Effect.logWarning("agent activity publish failed", {
          threadId,
          cause: Cause.pretty(cause),
        }).pipe(Effect.andThen(schedulePublishRetry(threadId)));
      }),
      Effect.withSpan("AgentAwarenessRelay.publishThread"),
    );
  });

  const worker = yield* makeAgentAwarenessPublishWorker(processThreadPublish);
  const enqueueThreadPublish = (threadId: ThreadId) =>
    cancelPublishRetry(threadId).pipe(Effect.andThen(worker.enqueue(threadId)));
  enqueueTopLevelPublish = enqueueThreadPublish;
  const publishThread: AgentAwarenessRelay["Service"]["publishThread"] = (threadId) =>
    enqueueThreadPublish(threadId).pipe(Effect.andThen(worker.drain));

  schedulePublishRetry = Effect.fnUntraced(function* (threadId: ThreadId) {
    const attempts = publishRetries.get(threadId)?.attempts ?? 0;
    const delayMs =
      RELAY_AGENT_ACTIVITY_RETRY_DELAYS_MS[attempts] ?? RELAY_AGENT_ACTIVITY_STEADY_RETRY_DELAY_MS;
    if (attempts === RELAY_AGENT_ACTIVITY_RETRY_DELAYS_MS.length) {
      yield* Effect.logWarning(
        "agent activity publish retry budget exhausted; retrying every minute",
        {
          threadId,
        },
      );
      yield* settleSquireIntentsUndelivered(threadId);
    }
    const retry = {
      attempts: attempts + 1,
      timer: undefined as Fiber.Fiber<void> | undefined,
    };
    publishRetries.set(threadId, retry);
    const timer = yield* Effect.sleep(delayMs).pipe(
      Effect.andThen(
        Effect.suspend(() => {
          if (publishRetries.get(threadId) !== retry) return Effect.void;
          retry.timer = undefined;
          return worker.enqueue(threadId);
        }),
      ),
      Effect.forkIn(scope),
    );
    if (publishRetries.get(threadId) !== retry) {
      yield* Fiber.interrupt(timer);
    } else {
      retry.timer = timer;
    }
  });

  const publishActiveThreadsUnsafe = Effect.gen(function* () {
    const relayUrl = yield* readSecretString(RELAY_URL_SECRET).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (!relayUrl) {
      yield* Effect.logDebug("agent activity snapshot skipped; relay link credentials unavailable");
      return "unlinked" as const;
    }
    const publishAgentActivity = yield* readPublishAgentActivityEnabled.pipe(
      Effect.orElseSucceed(() => false),
    );
    if (!publishAgentActivity) {
      yield* Effect.logDebug("agent activity snapshot skipped; publication disabled");
      return "disabled" as const;
    }
    const relayConfig = yield* readRelayConfig.pipe(Effect.orElseSucceed(() => null));
    if (!relayConfig) {
      yield* Effect.logDebug("agent activity snapshot skipped; relay link credentials unavailable");
      return "unlinked" as const;
    }
    const environmentId = yield* serverEnvironment.getEnvironmentId;
    const projectSnapshot = yield* projects.snapshot;
    const activitySnapshot = yield* threads.getAgentAwarenessSnapshot();
    // Live children aren't listed, but a waiting one makes its top-level thread wait.
    const liveChildren = yield* Effect.forEach(
      (yield* threads.listActiveShellIndex()).filter(
        (thread) => thread.lineage.relationshipToParent === "subagent" && thread.mayBeLive,
      ),
      (thread) => readAwarenessThread(thread.id),
    );
    const activeThreadIds = resolveAgentAwarenessRelayActiveThreadIds({
      environmentId,
      startedAt,
      projects: projectSnapshot.projects,
      threads: [...activitySnapshot.threads, ...liveChildren.filter((thread) => thread !== null)],
    });
    const { note } = yield* readWaitingRows(relayConfig);
    yield* Effect.forEach(note.rows, enqueueThreadPublish, { discard: true });
    yield* enqueueSquireRows;
    if (activeThreadIds.length === 0) {
      yield* Effect.logDebug("agent activity snapshot has no publishable threads");
      return "published" as const;
    }
    yield* Effect.logInfo("publishing active agent activity snapshot", {
      count: activeThreadIds.length,
    });
    yield* Effect.forEach(activeThreadIds, enqueueThreadPublish, { discard: true });
    yield* worker.drain;
    return "published" as const;
  });

  // Many environments never link, so while unlinked the retry backs off from
  // 5 s to 60 s. A linked environment keeps the 5 s retry, because
  // `lecturn connect publish` can turn publishing on from another process. Keep
  // this untraced: an unlinked environment can retry for the lifetime of the process.
  const publishActiveThreadsWhenConfigured = Effect.fnUntraced(function* (
    logEnabledWhenReady: boolean,
  ) {
    let unlinkedRetryDelayMs = 5_000;
    while (true) {
      const result = yield* publishActiveThreadsUnsafe.pipe(
        Effect.orElseSucceed(() => "failed" as const),
      );
      if (result === "published") {
        if (logEnabledWhenReady) {
          const relayConfig = yield* readRelayConfig.pipe(Effect.orElseSucceed(() => null));
          yield* Effect.logInfo("agent activity publishing enabled after link reconciliation", {
            relayUrl: relayConfig?.url,
          });
        }
        logEnabledWhenReady = false;
        unlinkedRetryDelayMs = 5_000;
        yield* Queue.take(catchUpRequests);
        continue;
      }
      const retryDelayMs = result === "unlinked" ? unlinkedRetryDelayMs : 5_000;
      yield* Effect.race(Effect.sleep(retryDelayMs), Queue.take(catchUpRequests));
      if (result === "unlinked") {
        unlinkedRetryDelayMs = Math.min(unlinkedRetryDelayMs * 2, 60_000);
      }
    }
  });

  const redeliverSuppressedRings = Effect.gen(function* () {
    if (suppressedRingThreadIds.size === 0 || (yield* backgroundPolicy.isUserPresent)) return;
    // Ids stay in the set until a publish without the user present succeeds,
    // so a failed redelivery retries on the next check.
    const threadIds = [...suppressedRingThreadIds];
    yield* Ref.update(publishedStateByThreadRef, (entries) => {
      const next = new Map(entries);
      for (const threadId of threadIds) next.set(threadId, REDELIVER_PUBLISH_IDENTITY);
      return next;
    });
    yield* Effect.forEach(threadIds, worker.enqueue, { discard: true });
  });

  schedulePublishConfirm = (threadId) =>
    Effect.forkIn(
      Effect.sleep("5 seconds").pipe(
        Effect.andThen(worker.enqueue(threadId)),
        Effect.catchCause((cause) =>
          Effect.logWarning("deferred agent activity confirmation failed", {
            threadId,
            cause: Cause.pretty(cause),
          }),
        ),
      ),
      scope,
    ).pipe(Effect.asVoid);

  const start: AgentAwarenessRelay["Service"]["start"] = Effect.fn("AgentAwarenessRelay.start")(
    function* () {
      const [relayConfig, publishEnabled] = yield* Effect.all([
        readRelayConfig.pipe(Effect.orElseSucceed(() => null)),
        readPublishAgentActivityEnabled.pipe(Effect.orElseSucceed(() => false)),
      ]);
      const startupState = resolveAgentActivityPublishingStartupState({
        relayConfigured: relayConfig !== null,
        publishEnabled,
      });
      switch (startupState) {
        case "waiting-for-link":
          yield* Effect.logInfo(
            "agent activity publishing standby; waiting for Lecturn Connect link reconciliation",
          );
          break;
        case "disabled":
          yield* Effect.logInfo(
            "agent activity publishing disabled by Lecturn Connect configuration",
          );
          break;
        case "enabled":
          yield* Effect.logInfo("agent activity publishing enabled", {
            relayUrl: relayConfig?.url,
          });
          break;
      }
      yield* forkParked(
        Effect.sleep("1 second").pipe(
          Effect.andThen(publishActiveThreadsWhenConfigured(startupState !== "enabled")),
        ),
      );
      if (Option.isSome(squireAttention)) {
        const squireChanges = yield* squireAttention.value.subscribe;
        // Unlinked too: an intent a crash left without its mobile row records
        // `no_transport` instead of waiting for a link that may never come.
        yield* forkParked(Effect.sleep("1 second").pipe(Effect.andThen(enqueueSquireRows)));
        yield* forkParked(Stream.runForEach(squireChanges, enqueueThreadPublish));
      }
      if (Option.isSome(watches)) {
        yield* forkParked(
          Effect.gen(function* () {
            for (const watch of (yield* watches.value.list({})).watches) {
              yield* worker.enqueue(ThreadIdSchema.make(`pr-watch:${watch.id}`));
            }
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("PR activity publication failed", { cause: Cause.pretty(cause) }),
            ),
            Effect.andThen(Effect.sleep("30 seconds")),
            Effect.forever,
          ),
        );
      }
      yield* forkParked(
        // Start on the first interval too: startup scheduling must not introduce an
        // extra immediate retry alongside the first scheduled presence check.
        Effect.sleep("30 seconds").pipe(Effect.andThen(redeliverSuppressedRings), Effect.forever),
      );
      yield* forkParked(
        Stream.runForEach(threads.streamDomainEvents, (event) => {
          const threadId = eventThreadId(event);
          if (!shouldPublishAgentAwarenessEvent(event)) {
            return Effect.void;
          }
          return Effect.logDebug("agent activity publishing queued thread publish", {
            eventType: event.type,
            threadId,
          }).pipe(Effect.andThen(enqueueThreadPublish(threadId)));
        }),
      );
    },
  );

  return AgentAwarenessRelay.of({
    publishThread,
    drain: worker.drain,
    requestCatchUp: Effect.fn("AgentAwarenessRelay.requestCatchUp")(function () {
      return Queue.offer(catchUpRequests, undefined).pipe(Effect.asVoid);
    }),
    start,
  });
});

export const layer = Layer.effect(AgentAwarenessRelay, make).pipe(
  Layer.provide(TeamPolicyLive.pipe(Layer.provide(FetchHttpClient.layer))),
  // The repository holds no state, so this copy cannot diverge from AppsLayer's.
  Layer.provide(AppRegistrationRepositoryLayer),
);
