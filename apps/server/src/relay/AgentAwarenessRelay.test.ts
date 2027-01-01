import { assert, describe, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AppId,
  AuthSessionId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderInstanceId,
  RpcClientId,
  RunId,
  RuntimeRequestId,
  type SquireError,
  SquireCardId,
  SquireId,
  ThreadId,
  TurnItemId,
} from "@lecturn/contracts";
import { RelayAgentActivityState } from "@lecturn/contracts/relay";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import * as EnvironmentKeys from "../cloud/environmentKeys.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as BackgroundPolicyModule from "../background/BackgroundPolicy.ts";
import { BackgroundPolicy } from "../background/BackgroundPolicy.ts";
import * as HostPowerMonitor from "../background/HostPowerMonitor.ts";
import { TeamPolicy } from "../cloud/TeamPolicy.ts";
import {
  CLOUD_LINKED_USER_ID,
  PUBLISH_AGENT_ACTIVITY_SECRET,
  RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
  RELAY_ISSUER_SECRET,
  RELAY_URL_SECRET,
} from "../cloud/config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import {
  type AppRegistrationRecord,
  AppRegistrationRepository,
} from "../persistence/AppRegistrations.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import type { PersistenceSqlError } from "../persistence/Errors.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SquireMobileAttention from "../squire/SquireMobileAttention.ts";
import * as SquirePresence from "../squire/SquirePresence.ts";
import * as SquireRepository from "../squire/SquireRepository.ts";
import * as SquireSwitch from "../squire/SquireSwitch.ts";
import { squireRow } from "../squire/testkit/scopeHarness.ts";
import * as AgentAwarenessRelay from "./AgentAwarenessRelay.ts";
import * as HostProcess from "@lecturn/shared/HostProcess";

const THREAD_ID = ThreadId.make("relay-thread");
const SECOND_THREAD_ID = ThreadId.make("relay-thread-2");
const PROJECT_ID = ProjectId.make("relay-project");
const RELAY_APP_ID = AppId.make("dev.rocketwright");
const NOW = "2026-09-04T12:00:00.000Z";

function shell(overrides: Partial<OrchestrationV2ThreadShell> = {}): OrchestrationV2ThreadShell {
  return {
    id: THREAD_ID,
    projectId: PROJECT_ID,
    title: "Thread",
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test-model" },
    runtimeMode: "full-access",
    interactionMode: "default",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: THREAD_ID, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    activeRunId: null,
    latestVisibleMessage: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    lastVisitedAt: null,
    deletedAt: null,
    branch: null,
    linkedPullRequest: null,
    status: "running",
    activityRunStatus: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    latestRunId: null,
    latestRunRequestedAt: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: null,
    latestUserMessageAt: null,
    createdAt: DateTime.makeUnsafe(NOW),
    updatedAt: DateTime.makeUnsafe(NOW),
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    ...overrides,
  };
}

const CHILD_THREAD_ID = ThreadId.make("relay-child-thread");

function waitingChild(
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  return shell({
    id: CHILD_THREAD_ID,
    title: "Child",
    lineage: {
      rootThreadId: THREAD_ID,
      parentThreadId: THREAD_ID,
      relationshipToParent: "subagent",
    },
    createdBy: "agent",
    creationSource: "mcp",
    activityRunStatus: "running",
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make("child-request"),
      kind: "command",
      createdAt: DateTime.makeUnsafe(NOW),
    },
    ...overrides,
  });
}

const PublishPayload = Schema.Struct({
  state: Schema.NullOr(RelayAgentActivityState),
  userPresent: Schema.optional(Schema.Boolean),
});
const decodePublishPayload = Schema.decodeUnknownSync(Schema.fromJsonString(PublishPayload));
const unused = () => Effect.die("Unexpected test dependency call");

describe("startup agent activity", () => {
  it("publishes active work and only terminal runs completed after startup", () => {
    const startedAt = DateTime.toEpochMillis(DateTime.makeUnsafe(NOW));
    const oldCompleted = ThreadId.make("old-completed");
    const newCompleted = ThreadId.make("new-completed");
    const oldFailed = ThreadId.make("old-failed");
    const newFailed = ThreadId.make("new-failed");
    const ids = AgentAwarenessRelay.resolveAgentAwarenessRelayActiveThreadIds({
      environmentId: EnvironmentId.make("relay-env"),
      startedAt,
      projects: [{ id: PROJECT_ID, title: "Project" }],
      threads: [
        shell(),
        shell({
          id: oldCompleted,
          status: "completed",
          latestRunCompletedAt: DateTime.makeUnsafe("2026-09-04T11:59:00.000Z"),
        }),
        shell({
          id: newCompleted,
          status: "completed",
          latestRunCompletedAt: DateTime.makeUnsafe("2026-09-04T12:00:01.000Z"),
        }),
        shell({
          id: oldFailed,
          status: "failed",
          latestRunCompletedAt: DateTime.makeUnsafe("2026-09-04T11:59:00.000Z"),
        }),
        shell({
          id: newFailed,
          status: "failed",
          latestRunCompletedAt: DateTime.makeUnsafe("2026-09-04T12:00:01.000Z"),
        }),
        shell({ id: ThreadId.make("idle"), status: "idle" }),
        shell({ id: ThreadId.make("missing-project"), projectId: ProjectId.make("missing") }),
      ],
    });
    assert.deepStrictEqual(ids, [THREAD_ID, newCompleted, newFailed]);
  });
});

const linkedSecretValues = () =>
  new Map<string, Uint8Array>([
    [PUBLISH_AGENT_ACTIVITY_SECRET, new TextEncoder().encode("true")],
    [RELAY_URL_SECRET, new TextEncoder().encode("https://relay.example.test")],
    [RELAY_ISSUER_SECRET, new TextEncoder().encode("https://relay.example.test")],
    [RELAY_ENVIRONMENT_CREDENTIAL_SECRET, new TextEncoder().encode("credential-1")],
  ]);

const makeTestRelay = Effect.fnUntraced(function* (
  options: {
    readonly respond?: (attempt: number) => Response;
    readonly failSecretRead?: (name: string) => boolean;
    readonly linked?: boolean;
    readonly readShell?: (threadId: ThreadId) => Effect.Effect<OrchestrationV2ThreadShell | null>;
    readonly domainEvents?: Stream.Stream<OrchestrationV2DomainEvent>;
    /** Lecturn: organization policy for activity publishing (default allowed). */
    readonly canPublishActivity?: boolean;
    /** Lecturn: whether a client reports the user present (default away). */
    readonly userPresent?: () => boolean;
    /** Lecturn: binds the project to a connected app with this name. */
    readonly app?: { readonly name: string; readonly projectTitle?: string };
    /** Lecturn: the Squire phone row's source (LECTURN_SQUIRE on). */
    readonly squire?: SquireMobileAttention.SquireMobileAttention["Service"];
    readonly catchUpThreads?: ReadonlyArray<OrchestrationV2ThreadShell>;
    /** Lecturn: threads the active index lists with work that may still be live. */
    readonly liveThreads?: ReadonlyArray<OrchestrationV2ThreadShell>;
    /** Lecturn: secrets on disk, shared by the server processes of a restart test. */
    readonly secretValues?: Map<string, Uint8Array>;
    readonly failSecretWrite?: (name: string) => boolean;
    readonly projectRemoved?: boolean;
  } = {},
) {
  const values =
    options.secretValues ?? new Map(options.linked === false ? [] : linkedSecretValues());
  const secretReads: string[] = [];
  const secretWrites: string[] = [];
  const secrets = ServerSecretStore.ServerSecretStore.of({
    get: (name) =>
      Effect.suspend(() => {
        secretReads.push(name);
        if (options.failSecretRead?.(name)) {
          return Effect.fail(
            new ServerSecretStore.SecretStoreReadError({
              resource: name,
              cause: "temporary read failure",
            }),
          );
        }
        return Effect.succeed(Option.fromUndefinedOr(values.get(name)));
      }),
    create: (name, value) => Effect.sync(() => void values.set(name, value)),
    set: (name, value) =>
      Effect.suspend(() => {
        secretWrites.push(name);
        if (options.failSecretWrite?.(name)) {
          return Effect.fail(
            new ServerSecretStore.SecretStorePersistError({ resource: name, cause: "disk full" }),
          );
        }
        values.set(name, value);
        return Effect.void;
      }),
    remove: (name) => Effect.sync(() => void values.delete(name)),
    getOrCreateRandom: unused,
  });
  const currentShell = yield* Ref.make<OrchestrationV2ThreadShell | null>(shell());
  const shellReads: ThreadId[] = [];
  const catchUp = { activitySnapshotReads: 0 };
  const threads = ThreadManagementService.ThreadManagementService.of({
    getThreadShell: unused,
    getShellSnapshot: unused,
    getAgentAwarenessSnapshot: (threadId) =>
      threadId === undefined
        ? Effect.sync(() => {
            catchUp.activitySnapshotReads += 1;
            return { snapshotSequence: 1, threads: options.catchUpThreads ?? [] };
          })
        : Effect.sync(() => shellReads.push(threadId)).pipe(
            Effect.andThen(options.readShell?.(threadId) ?? Ref.get(currentShell)),
            Effect.map((thread) => ({
              snapshotSequence: 1,
              threads: thread === null ? [] : [thread],
            })),
          ),
    listActiveSubagentThreadIds: unused,
    listAppOwnedChildThreadIds: unused,
    countThreads: unused,
    listActiveShellIndex: () =>
      Effect.succeed(
        (options.liveThreads ?? []).map((thread) => ({
          ...thread,
          mayBeLive: true,
          hasRemoteTasks: false,
        })),
      ),
    listOlderSettledThreads: unused,
    readShellSnapshot: unused,
    getThreadTitles: unused,
    getThreadLinkMetadata: unused,
    ensureLegacyTranscript: unused,
    dispatch: unused,
    searchThread: () => Effect.die("unused"),
    searchThreadStream: () => Stream.empty,
    getThreadHistoryPage: () => Effect.die("unused"),
    getTimelinePage: () => Effect.die("Unused timeline read"),
    getMessageCount: () => Effect.die("unused message count"),
    getRunCount: () => Effect.die("unused run count"),
    getMessagesById: () => Effect.die("unused messages by id"),
    getTurnItem: () => Effect.die("unused turn item read"),
    getThreadRecords: () => Effect.die("unused record read"),
    getThreadProjection: unused,
    getCheckpointContext: unused,
    getThreadSnapshot: unused,
    getThreadTranscript: unused,
    getThreadSnapshotWindow: unused,
    getProjectThreadRecords: () => Effect.die("unused project record read"),
    listProjectThreads: unused,
    sendToThread: unused,
    submitRunOutput: unused,
    assertProviderInstanceEnabled: unused,
    isProviderInstanceEnabledForProject: unused,
    hasReceipt: unused,
    waitForThread: unused,
    settleAfterRun: unused,
    settleThread: unused,
    interruptThread: unused,
    stopWorkflow: () => Effect.die("unused stopWorkflow"),
    forceStopThread: () => Effect.die("unused forceStopThread"),
    awaitBackgroundTasks: unused,
    stopDelegatedTasks: unused,
    getThreadEventSequence: unused,
    recoverDelegatedTask: unused,
    cancelDelegatedTask: unused,
    delegatedTaskResultPending: unused,
    streamStoredEvents: Stream.empty,
    streamStoredEventsFrom: () => Stream.empty,
    streamDomainEvents: options.domainEvents ?? Stream.empty,
  });
  const publications: Array<{
    readonly url: string;
    readonly authorization: string | null;
    readonly state: RelayAgentActivityState | null;
    readonly userPresent: boolean | undefined;
  }> = [];
  const fetch: typeof globalThis.fetch = Object.assign(
    (
      input: Parameters<typeof globalThis.fetch>[0],
      init?: Parameters<typeof globalThis.fetch>[1],
    ) => {
      const body = init?.body;
      if (typeof body !== "string" && !(body instanceof Uint8Array)) {
        return Promise.reject(new Error("Expected a serialized activity publish payload"));
      }
      const payload = decodePublishPayload(
        typeof body === "string" ? body : new TextDecoder().decode(body),
      );
      publications.push({
        url: String(input),
        authorization: new Headers(init?.headers).get("authorization"),
        state: payload.state,
        userPresent: payload.userPresent,
      });
      try {
        return Promise.resolve(
          options.respond?.(publications.length) ?? Response.json({ ok: true, deliveries: [] }),
        );
      } catch (error) {
        return Promise.reject(error);
      }
    },
    { preconnect: () => {} },
  );
  const project = {
    id: PROJECT_ID,
    title: options.app?.projectTitle ?? "Project",
    workspaceRoot: "/workspace",
    defaultModelSelection: null,
    scripts: [],
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
  };
  const make =
    options.squire === undefined
      ? AgentAwarenessRelay.make
      : AgentAwarenessRelay.make.pipe(
          Effect.provideService(SquireMobileAttention.SquireMobileAttention, options.squire),
        );
  const relay = yield* make.pipe(
    Effect.provide(EnvironmentKeys.layer),
    Effect.provideService(ServerSecretStore.ServerSecretStore, secrets),
    Effect.provideService(TeamPolicy, {
      checkProvider: () => Effect.void,
      canPublishActivity: Effect.succeed(options.canPublishActivity ?? true),
    }),
    Effect.provideService(BackgroundPolicy, {
      isUserPresent: Effect.sync(() => options.userPresent?.() ?? false),
    } as unknown as BackgroundPolicy["Service"]),
    Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
    Effect.provideService(ServerEnvironment.ServerEnvironment, {
      getEnvironmentId: Effect.succeed(EnvironmentId.make("relay-environment")),
      getDescriptor: unused(),
    }),
    Effect.provideService(ProjectService.ProjectService, {
      create: unused,
      bootstrap: unused,
      update: unused,
      delete: unused,
      refresh: unused,
      getByWorkspaceRoot: unused,
      workspaceScanDirectory: unused,
      snapshot: Effect.succeed({ projects: [project], updatedAt: NOW }),
      listPage: unused,
      getShell: unused,
      listShells: unused,
      getById: () =>
        options.projectRemoved === true ? Effect.succeedNone : Effect.succeedSome(project),
    }),
    Effect.provideService(ProjectStore.ProjectStoreV2, {
      get: () =>
        Effect.succeedSome(
          options.app === undefined
            ? {}
            : { appBinding: { appId: RELAY_APP_ID, workspaceRoot: "/workspace" } },
        ),
    } as unknown as ProjectStore.ProjectStoreV2["Service"]),
    Effect.provideService(AppRegistrationRepository, {
      get: (appId: AppId) =>
        Effect.succeed(
          options.app !== undefined && appId === RELAY_APP_ID
            ? Option.some({
                appId,
                registration: { name: options.app.name },
              } as unknown as AppRegistrationRecord)
            : Option.none(),
        ),
    } as unknown as AppRegistrationRepository["Service"]),
    Effect.provideService(FetchHttpClient.Fetch, fetch),
    Effect.provide(NodeCrypto.layer),
  );
  return {
    relay,
    secrets,
    secretReads,
    secretWrites,
    currentShell,
    shellReads,
    publications,
    catchUp,
  };
});

describe("AgentAwarenessRelay", () => {
  it("does not alert for a fork child's creation but publishes an imported thread", () => {
    // Lecturn: the child starts from its parent's record and never ran work of its own.
    assert.isFalse(
      AgentAwarenessRelay.shouldPublishAgentAwarenessEvent({
        type: "thread.created",
        payload: {
          lineage: {
            rootThreadId: THREAD_ID,
            parentThreadId: THREAD_ID,
            relationshipToParent: "fork",
          },
        },
      }),
    );
    assert.isTrue(
      AgentAwarenessRelay.shouldPublishAgentAwarenessEvent({
        type: "thread.created",
        payload: {
          lineage: { rootThreadId: THREAD_ID, parentThreadId: null, relationshipToParent: null },
        },
      }),
    );
    assert.isTrue(
      AgentAwarenessRelay.shouldPublishAgentAwarenessEvent({ type: "thread.imported" }),
    );
  });

  it.effect(
    "does not read or transmit thread activity when organization publishing is disabled",
    () =>
      Effect.gen(function* () {
        const { relay, shellReads, publications } = yield* makeTestRelay({
          canPublishActivity: false,
        });
        yield* relay.publishThread(THREAD_ID);
        assert.equal(shellReads.length, 0);
        assert.equal(publications.length, 0);
      }),
  );

  // Mobile's alerts come from these publishes; Projects-mode filters must not reach them.
  it.effect("publishes approval and completion for a connected app's thread", () =>
    Effect.gen(function* () {
      const { relay, currentShell, publications } = yield* makeTestRelay();
      const app = { appOrigin: "app-credential", appData: "rocket:1" } as const;
      yield* Ref.set(
        currentShell,
        shell({
          ...app,
          pendingRuntimeRequest: {
            id: RuntimeRequestId.make("approval-1"),
            kind: "command",
            createdAt: DateTime.makeUnsafe(NOW),
          },
        }),
      );
      yield* relay.publishThread(THREAD_ID);
      yield* Ref.set(
        currentShell,
        shell({
          ...app,
          status: "completed",
          latestRunCompletedAt: DateTime.add(yield* DateTime.now, { seconds: 1 }),
        }),
      );
      yield* relay.publishThread(THREAD_ID);
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      assert.deepEqual(
        publications.map((publication) => [publication.state?.phase, publication.state?.deepLink]),
        [
          ["waiting_for_approval", "/threads/relay-environment/relay-thread"],
          ["completed", "/threads/relay-environment/relay-thread"],
        ],
      );
    }),
  );

  it.effect("titles an app thread's push with the app name and leaves others alone", () =>
    Effect.gen(function* () {
      const plain = yield* makeTestRelay();
      yield* plain.relay.publishThread(THREAD_ID);
      const app = yield* makeTestRelay({ app: { name: "RocketWright" } });
      yield* app.relay.publishThread(THREAD_ID);
      const sameName = yield* makeTestRelay({
        app: { name: "RocketWright", projectTitle: "RocketWright" },
      });
      yield* sameName.relay.publishThread(THREAD_ID);
      assert.deepEqual(
        [plain, app, sameName].map(({ publications }) => publications[0]?.state?.projectTitle),
        ["Project", "RocketWright: Project", "RocketWright"],
      );
    }),
  );

  it.effect("tells the relay whether the user is present at publish time", () =>
    Effect.gen(function* () {
      let present = true;
      const { relay, currentShell, publications } = yield* makeTestRelay({
        userPresent: () => present,
      });
      yield* relay.publishThread(THREAD_ID);
      present = false;
      yield* Ref.set(currentShell, shell({ title: "Renamed thread" }));
      yield* relay.publishThread(THREAD_ID);
      assert.deepEqual(
        publications.map((publication) => publication.userPresent),
        [true, false],
      );
    }),
  );

  it.effect("rings once after the user leaves when a thread needed input while present", () =>
    Effect.gen(function* () {
      let present = true;
      const { relay, currentShell, publications } = yield* makeTestRelay({
        userPresent: () => present,
      });
      yield* Ref.set(
        currentShell,
        shell({
          status: "waiting",
          pendingRuntimeRequest: { kind: "user_input" } as never,
        }),
      );
      yield* relay.start();
      yield* relay.publishThread(THREAD_ID);
      assert.deepEqual(
        publications.map((publication) => [publication.state?.phase, publication.userPresent]),
        [["waiting_for_input", true]],
      );

      // Still present at the next check: nothing is redelivered.
      yield* TestClock.adjust("30 seconds");
      yield* relay.drain;
      assert.equal(publications.length, 1);

      present = false;
      yield* TestClock.adjust("30 seconds");
      yield* relay.drain;
      assert.deepEqual(
        publications.map((publication) => [publication.state?.phase, publication.userPresent]),
        [
          ["waiting_for_input", true],
          ["waiting_for_input", false],
        ],
      );

      yield* TestClock.adjust("2 minutes");
      yield* relay.drain;
      assert.equal(publications.length, 2);
    }).pipe(Effect.scoped),
  );

  it.effect("publishes the parent as needing approval while its subagent waits", () =>
    Effect.gen(function* () {
      const shells = yield* Ref.make(
        new Map<ThreadId, OrchestrationV2ThreadShell>([
          [THREAD_ID, shell({ status: "running" })],
          [CHILD_THREAD_ID, waitingChild({ pendingRuntimeRequest: null })],
        ]),
      );
      const setShell = (next: OrchestrationV2ThreadShell) =>
        Ref.update(shells, (current) => new Map(current).set(next.id, next));
      const { relay, publications } = yield* makeTestRelay({
        readShell: (threadId) =>
          Ref.get(shells).pipe(Effect.map((current) => current.get(threadId) ?? null)),
      });
      yield* relay.publishThread(THREAD_ID);
      yield* setShell(shell({ status: "completed" }));
      yield* setShell(waitingChild());
      yield* relay.publishThread(CHILD_THREAD_ID);
      assert.equal(publications.length, 2);
      assert.isTrue(publications[1]?.url.includes(`/threads/${THREAD_ID}/`) ?? false);
      assert.equal(publications[1]?.state?.phase, "waiting_for_approval");

      // A rename keeps the same request's alert time, so the phone doesn't re-alert.
      yield* setShell(
        shell({
          status: "completed",
          title: "Renamed thread",
          updatedAt: DateTime.makeUnsafe("2026-09-04T12:01:00.000Z"),
        }),
      );
      yield* relay.publishThread(THREAD_ID);
      assert.equal(publications.length, 3);
      assert.equal(publications[2]?.state?.threadTitle, "Renamed thread");
      assert.equal(publications[2]?.state?.updatedAt, publications[1]?.state?.updatedAt);

      yield* setShell(waitingChild({ pendingRuntimeRequest: null }));
      yield* relay.publishThread(CHILD_THREAD_ID);
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      assert.equal(publications.length, 4);
      assert.equal(publications[3]?.state?.phase, "completed");
    }),
  );

  it.effect.each(["child", "child of a child"] as const)(
    "publishes the parent once for an approval of a %s whose run has ended",
    (asker) =>
      Effect.gen(function* () {
        const middle = waitingChild({
          id: ThreadId.make("relay-middle-thread"),
          pendingRuntimeRequest: null,
          activityRunStatus: null,
          status: "completed",
        });
        const ask = waitingChild(
          asker === "child"
            ? {}
            : {
                lineage: {
                  rootThreadId: THREAD_ID,
                  parentThreadId: middle.id,
                  relationshipToParent: "subagent",
                },
              },
        );
        const parent = shell({ status: "completed" });
        let child: OrchestrationV2ThreadShell = {
          ...ask,
          status: "completed",
          activityRunStatus: null,
        };
        const { relay, publications } = yield* makeTestRelay({
          readShell: (id) =>
            Effect.sync(() => (id === child.id ? child : id === middle.id ? middle : parent)),
        });
        const phases = () => publications.map(({ state }) => state?.phase);
        yield* relay.publishThread(CHILD_THREAD_ID);
        assert.deepStrictEqual(phases(), ["waiting_for_approval"]);
        assert.isTrue(publications[0]?.url.includes(`/threads/${THREAD_ID}/`) ?? false);

        // Later events of the child, its run starting and ending included, ring nobody again.
        child = { ...child, status: "running", activityRunStatus: "running" };
        yield* relay.publishThread(CHILD_THREAD_ID);
        child = {
          ...child,
          status: "completed",
          activityRunStatus: null,
          updatedAt: DateTime.makeUnsafe("2026-09-04T12:03:00.000Z"),
        };
        yield* relay.publishThread(CHILD_THREAD_ID);
        yield* TestClock.adjust("5 seconds");
        yield* relay.drain;
        assert.deepStrictEqual(phases(), ["waiting_for_approval"]);

        child = { ...child, pendingRuntimeRequest: null };
        yield* relay.publishThread(CHILD_THREAD_ID);
        yield* TestClock.adjust("5 seconds");
        yield* relay.drain;
        assert.deepStrictEqual(phases(), ["waiting_for_approval", "completed"]);
      }),
  );

  it.effect.each(["before", "after"] as const)(
    "shows the second child's wait once the first, last changed %s it, is answered",
    (order) =>
      Effect.gen(function* () {
        const secondAt = "2026-09-04T12:02:00.000Z";
        const first = waitingChild({
          updatedAt: DateTime.makeUnsafe(`2026-09-04T12:0${order === "before" ? 1 : 3}:00.000Z`),
        });
        const second = waitingChild({
          id: ThreadId.make("relay-second-child"),
          pendingRuntimeRequest: {
            id: RuntimeRequestId.make("second-request"),
            kind: "command",
            createdAt: DateTime.makeUnsafe(secondAt),
          },
          updatedAt: DateTime.makeUnsafe(secondAt),
        });
        const shells = new Map([shell({ status: "completed" }), first].map((it) => [it.id, it]));
        const { relay, publications } = yield* makeTestRelay({
          readShell: (id) => Effect.sync(() => shells.get(id) ?? null),
        });
        const show = Effect.fnUntraced(function* (child: OrchestrationV2ThreadShell) {
          shells.set(child.id, child);
          yield* relay.publishThread(child.id);
          yield* TestClock.adjust("5 seconds");
          yield* relay.drain;
        });
        yield* show(first);
        yield* show(second);
        yield* show({
          ...first,
          pendingRuntimeRequest: null,
          updatedAt: DateTime.makeUnsafe("2026-09-04T12:04:00.000Z"),
        });
        assert.deepStrictEqual(
          publications.map(({ state }) => state?.phase),
          ["waiting_for_approval", "waiting_for_approval"],
        );
        assert.equal(publications[1]?.state?.updatedAt, secondAt);
      }),
  );

  describe("a waiting row that outlives its server process", () => {
    const NOTE = "agent-activity-waiting-rows";
    const text = (value: string) => new TextEncoder().encode(value);
    const request = (id: string) => ({
      id: RuntimeRequestId.make(`request:${id}`),
      kind: "command" as const,
      createdAt: DateTime.makeUnsafe(NOW),
    });
    const asking = (id = THREAD_ID) =>
      shell({ id, activityRunStatus: "waiting", pendingRuntimeRequest: request(id) });
    const askingChild = (id = CHILD_THREAD_ID) =>
      waitingChild({ ...ended, id, pendingRuntimeRequest: request(id) });
    // Its run finished before any process of these tests started.
    const ended = {
      status: "completed",
      activityRunStatus: null,
      pendingRuntimeRequest: null,
      latestRunCompletedAt: DateTime.makeUnsafe("1969-12-31T23:59:00.000Z"),
    } as const;

    const settle = (relay: AgentAwarenessRelay.AgentAwarenessRelay["Service"]) =>
      TestClock.adjust("5 seconds").pipe(Effect.andThen(relay.drain), Effect.repeat({ times: 2 }));

    /** One server process, up to the end of its start. */
    const serve = Effect.fnUntraced(function* (
      secretValues: Map<string, Uint8Array>,
      threads: ReadonlyArray<OrchestrationV2ThreadShell>,
      options: Parameters<typeof makeTestRelay>[0] = {},
    ) {
      const isChild = (thread: OrchestrationV2ThreadShell) =>
        thread.lineage.relationshipToParent === "subagent";
      const served = yield* makeTestRelay({
        secretValues,
        readShell: (id) => Effect.succeed(threads.find((thread) => thread.id === id) ?? null),
        catchUpThreads: threads.filter((thread) => !isChild(thread)),
        liveThreads: threads.filter(isChild),
        ...options,
      });
      yield* served.relay.start();
      yield* settle(served.relay);
      return { ...served, phases: () => served.publications.map(({ state }) => state?.phase) };
    });
    /** A process that shows these threads' rows and is gone. */
    const servedBefore = (...threads: ReadonlyArray<OrchestrationV2ThreadShell>) =>
      Effect.gen(function* () {
        const secretValues = linkedSecretValues().set(CLOUD_LINKED_USER_ID, text("user-1"));
        const { phases } = yield* serve(secretValues, threads);
        assert.include(phases(), "waiting_for_approval");
        return secretValues;
      }).pipe(Effect.scoped);
    const cleared = [undefined];

    it.effect.each([
      ["the thread's own", "a crash"],
      ["the thread's own", "a clean quit"],
      ["a child's", "a crash"],
      ["a child's", "a clean quit"],
    ] as const)("clears %s question that %s ended, once and without a sound", ([owner, end]) =>
      Effect.gen(function* () {
        const secretValues = linkedSecretValues();
        const threads = owner === "a child's" ? [shell(ended), askingChild()] : [asking()];
        const first = serve(secretValues, threads);
        const { phases } = yield* end === "a crash" ? first : Effect.scoped(first);
        assert.deepStrictEqual(phases(), ["waiting_for_approval"]);

        const recovered = threads.map((thread) => ({
          ...thread,
          ...ended,
          ...(thread.activityRunStatus === null ? {} : { status: "interrupted" as const }),
        }));
        const second = yield* serve(secretValues, recovered).pipe(Effect.scoped);
        assert.deepStrictEqual(second.phases(), cleared);
        assert.isTrue(second.publications[0]?.url.includes(`/threads/${THREAD_ID}/`));
        assert.isFalse(secretValues.has(NOTE));

        const third = yield* serve(secretValues, recovered).pipe(Effect.scoped);
        assert.deepStrictEqual(third.phases(), []);
      }).pipe(Effect.scoped),
    );

    it.effect("keeps the row noted until the relay has taken the clearing", () =>
      Effect.gen(function* () {
        const secretValues = yield* servedBefore(asking());
        let online = false;
        const respond = () => {
          if (!online) throw new Error("offline");
          return Response.json({ ok: true, deliveries: [] });
        };
        const offline = yield* serve(secretValues, [shell(ended)], { respond }).pipe(Effect.scoped);
        assert.isNotEmpty(offline.publications);
        assert.isTrue(secretValues.has(NOTE));

        const { relay, phases } = yield* serve(secretValues, [shell(ended)], { respond });
        assert.isTrue(secretValues.has(NOTE));
        const tries = phases().length;
        online = true;
        yield* TestClock.adjust("16 seconds");
        yield* relay.drain;
        assert.deepStrictEqual(phases().slice(tries), cleared);
        assert.isFalse(secretValues.has(NOTE));
      }).pipe(Effect.scoped),
    );

    it.effect("sends nothing for threads that showed no waiting row", () =>
      Effect.gen(function* () {
        const secretValues = yield* servedBefore(asking());
        const others = Array.from({ length: 60 }, (_, index) =>
          shell({ ...ended, id: ThreadId.make(`old-${index}`) }),
        );
        const { publications } = yield* serve(secretValues, [shell(ended), ...others]);
        assert.lengthOf(publications, 1);
        assert.isTrue(publications[0]?.url.includes(`/threads/${THREAD_ID}/`));
      }).pipe(Effect.scoped),
    );

    it.effect.each([
      ["running", shell(), false],
      ["waiting_for_approval", { ...asking(), pendingRuntimeRequest: request("new") }, true],
    ] as const)("keeps a newer state, %s", ([phase, thread, noted]) =>
      Effect.gen(function* () {
        const secretValues = yield* servedBefore(asking());
        const { phases } = yield* serve(secretValues, [thread]);
        assert.deepStrictEqual(phases(), [phase]);
        assert.equal(secretValues.has(NOTE), noted);
      }).pipe(Effect.scoped),
    );

    it.effect("keeps the parent's row while another child still asks", () =>
      Effect.gen(function* () {
        const other = ThreadId.make("relay-other-child");
        const secretValues = yield* servedBefore(shell(ended), askingChild(), askingChild(other));
        const { phases } = yield* serve(secretValues, [
          shell(ended),
          { ...askingChild(), pendingRuntimeRequest: null },
          askingChild(other),
        ]);
        assert.deepStrictEqual(phases(), ["waiting_for_approval"]);
        assert.isTrue(secretValues.has(NOTE));
      }).pipe(Effect.scoped),
    );

    it.effect("notes the row before sending it, and sends it when it cannot be noted", () =>
      Effect.gen(function* () {
        for (const diskFull of [false, true]) {
          const secretValues = linkedSecretValues();
          const noted: Array<boolean> = [];
          const { phases } = yield* serve(secretValues, [asking()], {
            failSecretWrite: () => diskFull,
            respond: () => {
              noted.push(secretValues.has(NOTE));
              return Response.json({ ok: true, deliveries: [] });
            },
          }).pipe(Effect.scoped);
          assert.deepStrictEqual(phases(), ["waiting_for_approval"]);
          assert.deepStrictEqual(noted, [!diskFull]);
        }
      }),
    );

    it.effect("notes the row at the next publish when the first write failed", () =>
      Effect.gen(function* () {
        const secretValues = linkedSecretValues();
        let diskFull = true;
        let title = "First title";
        const { relay } = yield* serve(secretValues, [asking()], {
          failSecretWrite: () => diskFull,
          readShell: () => Effect.sync(() => ({ ...asking(), title })),
        });
        assert.isFalse(secretValues.has(NOTE));
        diskFull = false;
        title = "Another title";
        yield* relay.publishThread(THREAD_ID);
        assert.isTrue(secretValues.has(NOTE));
      }).pipe(Effect.scoped),
    );

    it.effect("starts an empty note when another account links without a restart", () =>
      Effect.gen(function* () {
        const secretValues = linkedSecretValues().set(CLOUD_LINKED_USER_ID, text("user-1"));
        const note = () => JSON.parse(new TextDecoder().decode(secretValues.get(NOTE)));
        const { relay } = yield* serve(secretValues, [asking(), asking(SECOND_THREAD_ID)]);
        const before = note();
        assert.sameMembers(before.rows, [THREAD_ID, SECOND_THREAD_ID]);
        secretValues.set(RELAY_ENVIRONMENT_CREDENTIAL_SECRET, text("credential-2"));
        secretValues.set(CLOUD_LINKED_USER_ID, text("user-2"));
        yield* relay.publishThread(SECOND_THREAD_ID);
        assert.deepStrictEqual(note().rows, [SECOND_THREAD_ID]);
        assert.notEqual(note().link, before.link);
      }).pipe(Effect.scoped),
    );

    it.effect.each(["half a file", "an empty file", "another format", "a failed read"] as const)(
      "starts and publishes with %s for a note",
      (state) =>
        Effect.gen(function* () {
          const secretValues = yield* servedBefore(asking());
          const whole = secretValues.get(NOTE)!;
          if (state === "half a file") secretValues.set(NOTE, whole.slice(0, whole.length / 2));
          if (state === "an empty file") secretValues.set(NOTE, new Uint8Array());
          if (state === "another format") secretValues.set(NOTE, text(`{"version":2,"rows":[]}`));
          const { phases, publications } = yield* serve(
            secretValues,
            [shell(ended), asking(SECOND_THREAD_ID)],
            { failSecretRead: (name) => state === "a failed read" && name === NOTE },
          );
          assert.deepStrictEqual(phases(), ["waiting_for_approval"]);
          assert.isTrue(publications[0]?.url.includes(`/threads/${SECOND_THREAD_ID}/`));
          const rewritten = new TextDecoder().decode(secretValues.get(NOTE));
          assert.include(rewritten, SECOND_THREAD_ID);
        }).pipe(Effect.scoped),
    );

    it.effect.each(["30 hours", "30 days"] as const)(
      "after %s clears every noted row with one silent message, and none at the next start",
      (age) =>
        Effect.gen(function* () {
          const ids = [THREAD_ID, SECOND_THREAD_ID, ThreadId.make("relay-third-thread")];
          const secretValues = yield* servedBefore(...ids.map((id) => asking(id)));
          yield* TestClock.adjust(age);
          const later = ids.map((id) => shell({ ...ended, id }));
          const { phases, publications } = yield* serve(secretValues, later).pipe(Effect.scoped);
          assert.deepStrictEqual(phases(), [undefined, undefined, undefined]);
          for (const id of ids)
            assert.isTrue(publications.some(({ url }) => url.includes(`/threads/${id}/`)));
          assert.isFalse(secretValues.has(NOTE));
          const second = yield* serve(secretValues, later);
          assert.deepStrictEqual(second.phases(), []);
        }).pipe(Effect.scoped),
    );

    it.effect("writes thread ids only, and only when the set of waiting threads changes", () =>
      Effect.gen(function* () {
        const secretValues = linkedSecretValues();
        const ids = Array.from({ length: 40 }, (_, index) => ThreadId.make(`waiting-${index}`));
        let title = "Secret title";
        const { relay, secretWrites, publications } = yield* serve(secretValues, [], {
          readShell: (id) => Effect.sync(() => ({ ...asking(id), title })),
        });
        yield* Effect.forEach(ids, relay.publishThread, { concurrency: "unbounded" });
        title = "Another title";
        yield* Effect.forEach(ids, relay.publishThread, { concurrency: "unbounded" });
        assert.lengthOf(publications, 80);
        assert.lengthOf(secretWrites, 40);
        const note = JSON.parse(new TextDecoder().decode(secretValues.get(NOTE)));
        assert.sameMembers(Object.keys(note), ["link", "rows"]);
        assert.match(note.link, /^[0-9a-f]{16}$/);
        assert.sameMembers(note.rows, ids);
      }).pipe(Effect.scoped),
    );

    it.effect.each(["no account", "another account", "the same account, linked again"] as const)(
      "after a restart with %s sends nothing to the wrong place",
      (link) =>
        Effect.gen(function* () {
          const secretValues = yield* servedBefore(asking());
          if (link === "no account") {
            secretValues.delete(RELAY_URL_SECRET);
            secretValues.delete(RELAY_ENVIRONMENT_CREDENTIAL_SECRET);
          } else {
            secretValues.set(RELAY_ENVIRONMENT_CREDENTIAL_SECRET, text("credential-2"));
          }
          if (link === "another account") secretValues.set(CLOUD_LINKED_USER_ID, text("user-2"));
          const { phases } = yield* serve(secretValues, [shell(ended)]);
          assert.deepStrictEqual(
            phases(),
            link === "the same account, linked again" ? cleared : [],
          );
        }).pipe(Effect.scoped),
    );

    // The relay keeps the rows of an unlinked account and shows them once it links again.
    it.effect.each([
      ["the same account", "user-1", cleared],
      ["another account", "user-2", []],
    ] as const)("keeps the note unchanged while unlinked, until %s links", ([, userId, expected]) =>
      Effect.gen(function* () {
        const secretValues = yield* servedBefore(asking());
        const linked = new Map(secretValues);
        const link = [RELAY_URL_SECRET, RELAY_ENVIRONMENT_CREDENTIAL_SECRET, CLOUD_LINKED_USER_ID];
        for (const name of link) secretValues.delete(name);
        yield* Effect.gen(function* () {
          const threads = [shell(ended), asking(SECOND_THREAD_ID)];
          const { relay, phases } = yield* serve(secretValues, threads);
          yield* relay.publishThread(SECOND_THREAD_ID);
          assert.deepStrictEqual(phases(), []);
        }).pipe(Effect.scoped);
        assert.deepStrictEqual(secretValues.get(NOTE), linked.get(NOTE));

        for (const name of link) secretValues.set(name, linked.get(name)!);
        secretValues.set(CLOUD_LINKED_USER_ID, text(userId));
        const { relay, phases } = yield* serve(secretValues, [shell(ended)]);
        yield* relay.publishThread(THREAD_ID);
        assert.deepStrictEqual(phases(), [...expected]);
        assert.isFalse(secretValues.has(NOTE));
      }).pipe(Effect.scoped),
    );

    it.effect("keeps the note while the link is only half removed", () =>
      Effect.gen(function* () {
        const secretValues = yield* servedBefore(asking());
        secretValues.delete(CLOUD_LINKED_USER_ID);
        const { relay, phases } = yield* serve(secretValues, [shell(ended)]);
        yield* relay.publishThread(THREAD_ID);
        assert.deepStrictEqual(phases(), []);
        assert.isTrue(secretValues.has(NOTE));
      }).pipe(Effect.scoped),
    );

    it.effect("clears the row once publishing is switched on again", () =>
      Effect.gen(function* () {
        const secretValues = yield* servedBefore(asking());
        secretValues.set(PUBLISH_AGENT_ACTIVITY_SECRET, text("false"));
        const { relay, phases } = yield* serve(secretValues, [shell(ended)]);
        assert.deepStrictEqual(phases(), []);
        secretValues.set(PUBLISH_AGENT_ACTIVITY_SECRET, text("true"));
        yield* relay.requestCatchUp();
        yield* settle(relay);
        assert.deepStrictEqual(phases(), cleared);
      }).pipe(Effect.scoped),
    );

    it.effect.each(["deleted", "archived", "without its project"] as const)(
      "clears the row of a thread that came back %s",
      (state) =>
        Effect.gen(function* () {
          const secretValues = yield* servedBefore(asking());
          const archived = shell({ ...ended, archivedAt: DateTime.makeUnsafe(NOW) });
          const { phases } = yield* serve(
            secretValues,
            state === "deleted" ? [] : [state === "archived" ? archived : shell(ended)],
            { projectRemoved: state === "without its project" },
          );
          assert.deepStrictEqual(phases(), cleared);
          assert.isFalse(secretValues.has(NOTE));
        }).pipe(Effect.scoped),
    );
  });

  it.effect("keeps a Squire's thread quiet while a subagent below it waits", () =>
    Effect.gen(function* () {
      for (const role of ["home", "probe"] as const) {
        const parent = shell({
          status: "running",
          squire: { squireId: SquireId.make("squire-1"), role },
        });
        const child = waitingChild();
        const { relay, publications } = yield* makeTestRelay({
          readShell: (id) => Effect.succeed(id === child.id ? child : parent),
        });
        yield* relay.publishThread(CHILD_THREAD_ID);
        yield* relay.publishThread(THREAD_ID);
        yield* TestClock.adjust("5 seconds");
        yield* relay.drain;
        assert.deepStrictEqual(
          publications.filter(({ state }) => state !== null),
          [],
          role,
        );
      }
    }),
  );

  it.effect("publishes the parent as needing input when its subagent raises a secret card", () =>
    Effect.gen(function* () {
      const now = DateTime.makeUnsafe(NOW);
      const child = waitingChild({
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("child-secret-card"),
          kind: "user_input",
          createdAt: now,
          blocking: true,
          userOnly: true,
        },
      });
      const parent = shell({ status: "completed" });
      const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
      const pulls = yield* Queue.unbounded<void>();
      const { relay, publications } = yield* makeTestRelay({
        readShell: (threadId) => Effect.succeed(threadId === child.id ? child : parent),
        domainEvents: Stream.fromEffectRepeat(
          Queue.offer(pulls, undefined).pipe(Effect.andThen(Queue.take(events))),
        ),
      });
      yield* relay.start();
      yield* Queue.take(pulls);
      const runId = RunId.make("run:child-secret-card");
      // Recording a secret card emits only this event for the child.
      yield* Queue.offer(events, {
        id: EventId.make("event:child-secret-card"),
        type: "turn-item.updated",
        threadId: CHILD_THREAD_ID,
        runId,
        occurredAt: now,
        payload: {
          id: TurnItemId.make("child-secret-card"),
          threadId: CHILD_THREAD_ID,
          runId,
          nodeId: NodeId.make("node:child-secret-card"),
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "waiting",
          title: "SMS code",
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          type: "secret_request",
          label: "SMS code",
          reason: "The agent needs the code.",
          secretStatus: "pending",
        },
      });
      yield* Queue.take(pulls);
      yield* relay.drain;
      assert.equal(publications.length, 1);
      assert.isTrue(publications[0]?.url.includes(`/threads/${THREAD_ID}/`) ?? false);
      assert.equal(publications[0]?.state?.phase, "waiting_for_input");
    }),
  );

  it.effect(
    "clears the parent's input wait when the user steers its subagent past a link card",
    () =>
      Effect.gen(function* () {
        const now = DateTime.makeUnsafe(NOW);
        let child = waitingChild({
          pendingRuntimeRequest: {
            id: RuntimeRequestId.make("child-link-card"),
            kind: "user_input",
            createdAt: now,
            blocking: true,
            userOnly: true,
          },
        });
        const parent = shell({ status: "completed" });
        const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
        const pulls = yield* Queue.unbounded<void>();
        const { relay, publications } = yield* makeTestRelay({
          readShell: (threadId) => Effect.succeed(threadId === child.id ? child : parent),
          domainEvents: Stream.fromEffectRepeat(
            Queue.offer(pulls, undefined).pipe(Effect.andThen(Queue.take(events))),
          ),
        });
        yield* relay.start();
        yield* Queue.take(pulls);
        const runId = RunId.make("run:child-link-card");
        const item = {
          threadId: CHILD_THREAD_ID,
          runId,
          nodeId: NodeId.make("node:child-link-card"),
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          title: null,
          startedAt: now,
          updatedAt: now,
        } as const;
        yield* Queue.offer(events, {
          id: EventId.make("event:child-link-card"),
          type: "turn-item.updated",
          threadId: CHILD_THREAD_ID,
          runId,
          occurredAt: now,
          payload: {
            ...item,
            id: TurnItemId.make("child-link-card"),
            ordinal: 1,
            status: "waiting",
            completedAt: null,
            type: "link_request",
            url: "https://example.com/login",
            label: "Sign in",
            reason: "The agent needs you to sign in.",
            linkStatus: "pending",
          },
        });
        yield* Queue.take(pulls);
        yield* relay.drain;
        assert.equal(publications[0]?.state?.phase, "waiting_for_input");

        // Steering a running child records only these events for it; the
        // projection then stops counting the link card as pending.
        child = waitingChild({ pendingRuntimeRequest: null });
        yield* Queue.offer(events, {
          id: EventId.make("event:child-steer"),
          type: "turn-item.updated",
          threadId: CHILD_THREAD_ID,
          runId,
          occurredAt: now,
          payload: {
            ...item,
            id: TurnItemId.make("child-steer"),
            ordinal: 2,
            status: "completed",
            completedAt: now,
            createdBy: "user",
            creationSource: "web",
            type: "user_message",
            messageId: MessageId.make("message:child-steer"),
            inputIntent: "steer",
            text: "Skip the login.",
            attachments: [],
          },
        });
        yield* Queue.take(pulls);
        // The relay confirms a move into completed before publishing it.
        yield* TestClock.adjust("5 seconds");
        yield* relay.drain;
        assert.equal(publications.length, 2);
        assert.equal(publications[1]?.state?.phase, "completed");
      }),
  );

  it.effect("republishes a completed parent for its waiting child after a relink", () =>
    Effect.gen(function* () {
      const parent = shell({ status: "completed" });
      const child = waitingChild();
      const { relay, secrets, publications } = yield* makeTestRelay({
        catchUpThreads: [parent, child],
        readShell: (id) => Effect.succeed(id === child.id ? child : parent),
      });
      yield* relay.start();
      yield* TestClock.adjust("1 second");
      yield* relay.drain;
      assert.equal(publications.length, 1);
      assert.equal(publications[0]?.state?.phase, "waiting_for_approval");

      yield* secrets.set(
        RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
        new TextEncoder().encode("credential-2"),
      );
      yield* relay.requestCatchUp();
      yield* TestClock.adjust("1 second");
      yield* relay.drain;
      assert.equal(publications.length, 2);
      assert.equal(publications[1]?.state?.phase, "waiting_for_approval");
    }),
  );

  it.effect("keeps a child's alert time when the parent's own request comes and goes", () =>
    Effect.gen(function* () {
      const shells = yield* Ref.make(
        new Map<ThreadId, OrchestrationV2ThreadShell>([
          [THREAD_ID, shell()],
          [CHILD_THREAD_ID, waitingChild()],
        ]),
      );
      const setParent = (next: OrchestrationV2ThreadShell) =>
        Ref.update(shells, (current) => new Map(current).set(THREAD_ID, next));
      const { relay, publications } = yield* makeTestRelay({
        readShell: (threadId) =>
          Ref.get(shells).pipe(Effect.map((current) => current.get(threadId) ?? null)),
      });
      yield* relay.publishThread(CHILD_THREAD_ID);
      yield* setParent(
        shell({
          updatedAt: DateTime.makeUnsafe("2026-09-04T12:01:00.000Z"),
          pendingRuntimeRequest: {
            id: RuntimeRequestId.make("parent-request"),
            kind: "command",
            createdAt: DateTime.makeUnsafe("2026-09-04T12:01:00.000Z"),
          },
        }),
      );
      yield* relay.publishThread(THREAD_ID);
      yield* setParent(shell({ updatedAt: DateTime.makeUnsafe("2026-09-04T12:02:00.000Z") }));
      yield* relay.publishThread(THREAD_ID);
      assert.deepStrictEqual(
        publications.map(({ state }) => state?.phase),
        ["waiting_for_approval", "waiting_for_approval", "waiting_for_approval"],
      );
      assert.equal(publications[2]?.state?.updatedAt, publications[0]?.state?.updatedAt);
    }),
  );

  it.effect("coalesces queued updates and reruns a thread dirtied during publishing", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const rerunStarted = yield* Deferred.make<void>();
      const releaseRerun = yield* Deferred.make<void>();
      const processed: Array<{ threadId: ThreadId; revision: number }> = [];
      let revision = 1;
      const worker = yield* AgentAwarenessRelay.makeAgentAwarenessPublishWorker((threadId) =>
        Effect.gen(function* () {
          const currentRevision = revision;
          const index = processed.length;
          processed.push({ threadId, revision: currentRevision });
          if (index === 0) {
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(release);
          } else if (threadId === THREAD_ID) {
            yield* Deferred.succeed(rerunStarted, undefined);
            yield* Deferred.await(releaseRerun);
          }
        }),
      );
      yield* worker.enqueue(THREAD_ID);
      yield* Deferred.await(started);
      revision = 2;
      for (let i = 0; i < 100; i++) {
        yield* worker.enqueue(SECOND_THREAD_ID);
        yield* worker.enqueue(THREAD_ID);
      }
      const drained = yield* Deferred.make<void>();
      const draining = yield* worker.drain.pipe(
        Effect.andThen(Deferred.succeed(drained, undefined)),
        Effect.forkChild,
      );
      yield* Deferred.succeed(release, undefined);
      yield* Deferred.await(rerunStarted);
      assert.isFalse(yield* Deferred.isDone(drained));
      yield* Deferred.succeed(releaseRerun, undefined);
      yield* Fiber.join(draining);
      assert.deepEqual(processed, [
        { threadId: THREAD_ID, revision: 1 },
        { threadId: SECOND_THREAD_ID, revision: 2 },
        { threadId: THREAD_ID, revision: 2 },
      ]);
    }),
  );

  it.effect("deduplicates state and republishes title changes", () =>
    Effect.gen(function* () {
      const { relay, currentShell, publications } = yield* makeTestRelay();
      yield* relay.publishThread(THREAD_ID);
      yield* Ref.set(
        currentShell,
        shell({ updatedAt: DateTime.makeUnsafe("2026-09-04T13:00:00Z") }),
      );
      yield* relay.publishThread(THREAD_ID);
      assert.equal(publications.length, 1);
      yield* Ref.set(currentShell, shell({ title: "Renamed thread" }));
      yield* relay.publishThread(THREAD_ID);
      assert.equal(publications.length, 2);
      assert.equal(publications[1]?.state?.threadTitle, "Renamed thread");
    }),
  );

  it.effect("republishes unchanged state with fresh credentials after relinking", () =>
    Effect.gen(function* () {
      const { relay, secrets, publications } = yield* makeTestRelay();
      yield* relay.publishThread(THREAD_ID);
      yield* secrets.set(
        RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
        new TextEncoder().encode("credential-2"),
      );
      yield* relay.publishThread(THREAD_ID);
      assert.equal(publications.length, 2);
      assert.equal(publications[0]?.authorization, "Bearer credential-1");
      assert.equal(publications[1]?.authorization, "Bearer credential-2");
      yield* secrets.set(
        RELAY_URL_SECRET,
        new TextEncoder().encode("https://new-relay.example.test"),
      );
      yield* relay.publishThread(THREAD_ID);
      assert.equal(publications.length, 3);
      assert.isTrue(publications[2]?.url.startsWith("https://new-relay.example.test/") ?? false);
    }),
  );

  it.effect("never publishes activity for a running Squire thread", () =>
    Effect.gen(function* () {
      const { relay, currentShell, publications } = yield* makeTestRelay();
      yield* Ref.set(
        currentShell,
        shell({ squire: { squireId: SquireId.make("squire-1"), role: "home" } }),
      );
      yield* relay.publishThread(THREAD_ID);
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      assert.equal(publications.length, 0);
    }),
  );

  it.effect.each(["completed", "failed"] as const)(
    "publishes a tombstone when a %s thread is settled through a domain event",
    (status) =>
      Effect.gen(function* () {
        const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
        const pulls = yield* Queue.unbounded<void>();
        const { relay, currentShell, publications } = yield* makeTestRelay({
          domainEvents: Stream.fromEffectRepeat(
            Queue.offer(pulls, undefined).pipe(Effect.andThen(Queue.take(events))),
          ),
        });
        yield* relay.start();
        yield* Queue.take(pulls);
        yield* relay.publishThread(THREAD_ID);
        const terminal = shell({ status });
        yield* Ref.set(currentShell, terminal);
        yield* relay.publishThread(THREAD_ID);
        yield* TestClock.adjust("5 seconds");
        yield* relay.drain;
        assert.equal(publications[1]?.state?.phase, status);

        const now = yield* DateTime.now;
        const settled = {
          ...terminal,
          settledOverride: "settled" as const,
          settledAt: now,
          lastVisitedAt: null,
        };
        yield* Ref.set(currentShell, settled);
        yield* Queue.offer(events, {
          id: EventId.make("event:settled"),
          type: "thread.settled",
          threadId: THREAD_ID,
          occurredAt: now,
          payload: settled,
        });
        yield* Queue.take(pulls);
        yield* relay.drain;
        assert.equal(publications.length, 2);
        yield* TestClock.adjust("5 seconds");
        yield* relay.drain;
        assert.equal(publications.length, 3);
        assert.equal(publications[2]?.state, null);
      }),
  );

  it.effect("holds a completion through a continuation gap, then publishes it once", () =>
    Effect.gen(function* () {
      const { relay, currentShell, publications } = yield* makeTestRelay();
      yield* relay.publishThread(THREAD_ID);
      yield* Ref.set(currentShell, shell({ status: "completed" }));
      yield* relay.publishThread(THREAD_ID);
      yield* Ref.set(currentShell, shell());
      yield* relay.publishThread(THREAD_ID);
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      assert.deepEqual(
        publications.map((publication) => publication.state?.phase),
        ["running"],
      );

      yield* Ref.set(currentShell, shell({ status: "completed" }));
      yield* relay.publishThread(THREAD_ID);
      assert.equal(publications.length, 1);
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      assert.deepEqual(
        publications.map((publication) => publication.state?.phase),
        ["running", "completed"],
      );
    }),
  );

  it.effect(
    "clears a completion that landed while snoozed, even when processed after the wake",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(NOW)));
        const { relay, currentShell, publications } = yield* makeTestRelay();
        const snooze = {
          snoozedAt: DateTime.makeUnsafe(NOW),
          snoozedUntil: DateTime.makeUnsafe("2026-09-04T13:00:00.000Z"),
        };
        yield* Ref.set(currentShell, shell(snooze));
        yield* relay.publishThread(THREAD_ID);
        yield* TestClock.adjust("2 hours");
        yield* Ref.set(
          currentShell,
          shell({
            ...snooze,
            status: "completed",
            latestRunCompletedAt: DateTime.makeUnsafe("2026-09-04T12:30:00.000Z"),
          }),
        );
        yield* relay.publishThread(THREAD_ID);
        yield* TestClock.adjust("5 seconds");
        yield* relay.drain;
        assert.deepEqual(
          publications.map((publication) => publication.state?.phase ?? null),
          ["running", null],
        );
      }),
  );

  it.effect("still publishes a completion when the thread settles during the hold", () =>
    Effect.gen(function* () {
      const { relay, currentShell, publications } = yield* makeTestRelay();
      yield* relay.publishThread(THREAD_ID);
      const completed = shell({ status: "completed" });
      yield* Ref.set(currentShell, completed);
      yield* relay.publishThread(THREAD_ID);
      yield* Ref.set(currentShell, {
        ...completed,
        settledOverride: "settled",
        settledAt: yield* DateTime.now,
        lastVisitedAt: null,
      });
      yield* relay.publishThread(THREAD_ID);
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      assert.deepEqual(
        publications.map((publication) => publication.state?.phase ?? null),
        ["running", "completed"],
      );

      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      assert.deepEqual(
        publications.map((publication) => publication.state?.phase ?? null),
        ["running", "completed", null],
      );
    }),
  );

  it.effect("publishes a cleared thread's tombstone once while it stays cleared", () =>
    Effect.gen(function* () {
      const { relay, currentShell, publications } = yield* makeTestRelay();
      yield* relay.publishThread(THREAD_ID);
      const completed = shell({ status: "completed" });
      yield* Ref.set(currentShell, completed);
      yield* relay.publishThread(THREAD_ID);
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      yield* Ref.set(currentShell, {
        ...completed,
        settledOverride: "settled",
        settledAt: yield* DateTime.now,
        lastVisitedAt: null,
      });
      yield* relay.publishThread(THREAD_ID);
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      assert.deepEqual(
        publications.map((publication) => publication.state?.phase ?? null),
        ["running", "completed", null],
      );

      for (let i = 0; i < 3; i++) {
        yield* relay.publishThread(THREAD_ID);
        yield* TestClock.adjust("5 seconds");
        yield* relay.drain;
      }
      assert.deepEqual(
        publications.map((publication) => publication.state?.phase ?? null),
        ["running", "completed", null],
      );
    }),
  );

  it.effect("does not alert an old completion after publishing its thread's tombstone", () =>
    Effect.gen(function* () {
      const oldCompleted = shell({
        status: "completed",
        latestRunCompletedAt: DateTime.makeUnsafe("2026-09-04T11:59:00.000Z"),
      });
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(NOW)));
      const { relay, currentShell, publications } = yield* makeTestRelay();
      yield* Ref.set(currentShell, {
        ...oldCompleted,
        settledOverride: "settled",
        settledAt: DateTime.makeUnsafe(NOW),
        lastVisitedAt: null,
      });
      yield* relay.publishThread(THREAD_ID);
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      assert.deepEqual(
        publications.map((publication) => publication.state),
        [null],
      );

      yield* Ref.set(currentShell, oldCompleted);
      yield* relay.publishThread(THREAD_ID);
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      assert.deepEqual(
        publications.map((publication) => publication.state),
        [null],
      );
    }),
  );

  it.effect("alerts a completion settled during its hold after an earlier tombstone", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(NOW)));
      const { relay, currentShell, publications } = yield* makeTestRelay();
      const settledAt = DateTime.makeUnsafe(NOW);
      yield* Ref.set(currentShell, {
        ...shell({ status: "completed" }),
        settledOverride: "settled",
        settledAt,
        lastVisitedAt: null,
      });
      yield* relay.publishThread(THREAD_ID);
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;

      const completed = shell({
        status: "completed",
        latestRunCompletedAt: DateTime.makeUnsafe("2026-09-04T12:00:06.000Z"),
      });
      yield* Ref.set(currentShell, completed);
      yield* relay.publishThread(THREAD_ID);
      yield* Ref.set(currentShell, {
        ...completed,
        settledOverride: "settled",
        settledAt,
        lastVisitedAt: null,
      });
      yield* relay.publishThread(THREAD_ID);
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      assert.deepEqual(
        publications.map((publication) => publication.state?.phase ?? null),
        [null, "completed", null],
      );
    }),
  );

  it.effect("drops a held completion when a queued continuation hides the thread", () =>
    Effect.gen(function* () {
      const { relay, currentShell, publications } = yield* makeTestRelay();
      yield* relay.publishThread(THREAD_ID);
      yield* Ref.set(currentShell, shell({ status: "completed" }));
      yield* relay.publishThread(THREAD_ID);
      yield* Ref.set(currentShell, shell({ status: "queued" }));
      yield* relay.publishThread(THREAD_ID);
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      assert.notInclude(
        publications.map((publication) => publication.state?.phase ?? null),
        "completed",
      );
    }),
  );

  it.effect("retries a failed completion even after the thread settles", () =>
    Effect.gen(function* () {
      const { relay, currentShell, publications } = yield* makeTestRelay({
        respond: (attempt) =>
          attempt === 2
            ? new Response("unavailable", { status: 503 })
            : Response.json({ ok: true, deliveries: [] }),
      });
      yield* relay.publishThread(THREAD_ID);
      const completed = shell({ status: "completed" });
      yield* Ref.set(currentShell, completed);
      yield* relay.publishThread(THREAD_ID);
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      yield* Ref.set(currentShell, {
        ...completed,
        settledOverride: "settled",
        settledAt: yield* DateTime.now,
        lastVisitedAt: null,
      });
      yield* TestClock.adjust("1 second");
      yield* relay.drain;
      assert.deepEqual(
        publications.map((publication) => publication.state?.phase ?? null),
        ["running", "completed", "completed"],
      );

      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      assert.equal(publications.at(-1)?.state ?? null, null);
    }),
  );

  it.effect("delivers a completion once the network returns after the retry budget runs out", () =>
    Effect.gen(function* () {
      let networkUp = true;
      const delivered: Array<string | null> = [];
      const { relay, currentShell, publications } = yield* makeTestRelay({
        respond: (attempt) => {
          if (!networkUp) throw new TypeError("fetch failed: getaddrinfo EAI_AGAIN");
          delivered.push(publications[attempt - 1]?.state?.phase ?? null);
          return Response.json({ ok: true, deliveries: [] });
        },
      });
      yield* relay.publishThread(THREAD_ID);
      networkUp = false;
      yield* Ref.set(currentShell, shell({ status: "completed" }));
      yield* relay.publishThread(THREAD_ID);
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      for (const delay of [
        "1 second",
        "2 seconds",
        "4 seconds",
        "8 seconds",
        "16 seconds",
      ] as const) {
        yield* TestClock.adjust(delay);
        yield* relay.drain;
      }
      assert.equal(publications.length, 7);
      assert.deepEqual(delivered, ["running"]);

      networkUp = true;
      yield* TestClock.adjust("10 minutes");
      yield* relay.drain;
      assert.deepEqual(delivered, ["running", "completed"]);
    }),
  );

  it.effect("keeps settled live work until its awaited monitor finishes", () =>
    Effect.gen(function* () {
      const { relay, currentShell, publications } = yield* makeTestRelay();
      yield* relay.publishThread(THREAD_ID);
      const held = shell({
        status: "completed",
        settledOverride: "settled",
        pendingBackgroundTasks: [{ taskId: "watch", kind: "monitor", awaited: true }],
      });
      yield* Ref.set(currentShell, held);
      yield* relay.publishThread(THREAD_ID);
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      assert.equal(publications.length, 1);
      assert.equal(publications[0]?.state?.phase, "running");

      yield* Ref.set(currentShell, { ...held, pendingBackgroundTasks: [] });
      yield* relay.publishThread(THREAD_ID);
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      assert.equal(publications.length, 2);
      assert.equal(publications[1]?.state, null);
    }),
  );
  it.effect("publishes a held completion when its background item ends, not on tool output", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
      const pulls = yield* Queue.unbounded<void>();
      const { relay, shellReads, publications } = yield* makeTestRelay({
        readShell: (threadId) => store.getThreadShell(threadId).pipe(Effect.orDie),
        domainEvents: Stream.fromEffectRepeat(
          Queue.offer(pulls, undefined).pipe(Effect.andThen(Queue.take(events))),
        ),
      });
      yield* relay.start();
      yield* Queue.take(pulls);
      const deliver = Effect.fnUntraced(function* (event: OrchestrationV2DomainEvent) {
        yield* store.apply(event);
        yield* Queue.offer(events, event);
        yield* Queue.take(pulls);
        yield* relay.drain;
      });

      const now = yield* DateTime.now;
      const runId = RunId.make("run:held-item");
      const run = {
        id: runId,
        threadId: THREAD_ID,
        ordinal: 1,
        providerInstanceId: ProviderInstanceId.make("codex"),
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test-model" },
        providerThreadId: null,
        userMessageId: MessageId.make("message:held-item"),
        rootNodeId: null,
        activeAttemptId: null,
        status: "running" as const,
        requestedAt: now,
        startedAt: now,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
      };
      const item = (
        id: string,
        fields: Pick<OrchestrationV2TurnItem, "status"> &
          (
            | { readonly type: "dynamic_tool"; readonly toolName: string; readonly input: unknown }
            | {
                readonly type: "assistant_message";
                readonly messageId: MessageId;
                readonly text: string;
                readonly streaming: boolean;
              }
          ),
      ): OrchestrationV2TurnItem => ({
        id: TurnItemId.make(id),
        threadId: THREAD_ID,
        runId,
        nodeId: NodeId.make("node:held-item"),
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        title: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
        ...fields,
      });
      const itemEvent = (id: string, payload: OrchestrationV2TurnItem) =>
        ({
          id: EventId.make(id),
          type: "turn-item.updated",
          threadId: THREAD_ID,
          runId,
          occurredAt: now,
          payload,
        }) satisfies OrchestrationV2DomainEvent;
      const background = { type: "dynamic_tool" as const, toolName: "watch", input: {} };

      yield* deliver({
        id: EventId.make("event:held-item:thread"),
        type: "thread.created",
        threadId: THREAD_ID,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: THREAD_ID,
          projectId: PROJECT_ID,
          title: "Thread",
          providerInstanceId: ProviderInstanceId.make("codex"),
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test-model" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: { rootThreadId: THREAD_ID, parentThreadId: null, relationshipToParent: null },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      });
      yield* deliver({
        id: EventId.make("event:held-item:run"),
        type: "run.created",
        threadId: THREAD_ID,
        runId,
        occurredAt: now,
        payload: run,
      });
      yield* deliver(
        itemEvent("event:held-item:tool", item("item:tool", { ...background, status: "running" })),
      );
      yield* deliver({
        id: EventId.make("event:held-item:run-completed"),
        type: "run.updated",
        threadId: THREAD_ID,
        runId,
        occurredAt: now,
        payload: { ...run, status: "completed", completedAt: now },
      });
      assert.deepEqual(
        publications.map((publication) => publication.state?.phase),
        ["running"],
      );

      const readsBeforeOutput = shellReads.length;
      yield* deliver(
        itemEvent(
          "event:held-item:reply",
          item("item:reply", {
            type: "assistant_message",
            messageId: MessageId.make("message:held-item:reply"),
            text: "Still watching",
            streaming: true,
            status: "running",
          }),
        ),
      );
      yield* deliver(
        itemEvent("event:held-item:tick", item("item:tool", { ...background, status: "running" })),
      );
      assert.equal(shellReads.length, readsBeforeOutput);

      yield* deliver(
        itemEvent("event:held-item:end", item("item:tool", { ...background, status: "completed" })),
      );
      yield* TestClock.adjust("5 seconds");
      yield* relay.drain;
      assert.deepEqual(
        publications.map((publication) => publication.state?.phase),
        ["running", "completed"],
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(ProjectionStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory))),
    ),
  );
});

describe("Squire phone row", () => {
  it.effect("publishes the shared fixture's payload sequence and one mobile row per intent", () =>
    Effect.gen(function* () {
      const scenarios: Record<string, Effect.Success<ReturnType<typeof runSquireScenario>>> = {};
      for (const [name, steps] of Object.entries(squireScenarios)) {
        squireCardSeq = 0;
        scenarios[name] = yield* runSquireScenario(steps);
      }
      const view = (name: string) =>
        scenarios[name]!.map(({ step, publishes, mobile }) => ({
          step,
          publish: publishes.map((publish) =>
            publish.state === null
              ? null
              : `${publish.state.threadTitle}: ${publish.state.headline}`,
          ),
          mobile,
        }));

      assert.deepStrictEqual(view("cards"), [
        { step: "first card", publish: ["Release: 1 open decision"], mobile: ["alerted"] },
        { step: "second card", publish: ["Release: 2 open decisions"], mobile: ["coalesced"] },
        { step: "queue cleared", publish: [null], mobile: [] },
        { step: "next card", publish: ["Release: 1 open decision"], mobile: ["alerted"] },
      ]);
      assert.deepStrictEqual(view("notify"), [
        { step: "notify-only push", publish: ["Release: 1 update"], mobile: ["alerted"] },
        { step: "its FYI dismissed", publish: [null], mobile: [] },
        { step: "second notify-only push", publish: ["Release: 1 update"], mobile: ["alerted"] },
      ]);
      assert.deepStrictEqual(view("digests"), [
        { step: "pushed digest", publish: ["Lead: 1 update"], mobile: ["alerted"] },
      ]);
      // No intent: no row, and nothing owed a delivery row.
      for (const name of ["digest push off", "question alone", "notify off"]) {
        for (const step of view(name)) {
          assert.deepStrictEqual([step.publish, step.mobile], [[], []], `${name}: ${step.step}`);
        }
      }
      // A held intent reaches the phone only by escalating; opened first, or an FYI, never.
      assert.deepStrictEqual(view("held then escalated"), [
        { step: "card while a desktop is active", publish: [], mobile: [] },
        { step: "escalated at 3 min", publish: ["Release: 1 open decision"], mobile: ["alerted"] },
      ]);
      assert.deepStrictEqual(view("opened before escalation"), [
        { step: "card while a desktop is active", publish: [], mobile: [] },
        { step: "opened at 1 min", publish: [], mobile: [] },
        { step: "3 min pass", publish: [], mobile: [] },
      ]);
      assert.deepStrictEqual(view("held FYI"), [
        { step: "notify FYI while a desktop is active", publish: [], mobile: [] },
        { step: "3 min pass", publish: [], mobile: [] },
      ]);

      const publishes = Object.values(scenarios).flatMap((steps) =>
        steps.flatMap((step) => step.publishes),
      );
      for (const publish of publishes) {
        // Presence is SquirePresence's call: the relay must ring a present user's phone.
        assert.isFalse(publish.userPresent);
        const encoded = JSON.stringify(publish.state);
        assert.notInclude(encoded, ITEM_TEXT);
        if (publish.state !== null) {
          assert.strictEqual(publish.state.phase, "waiting_for_input");
          assert.strictEqual(publish.state.threadId, publish.threadId);
          assert.isAtMost(new TextEncoder().encode(encoded).byteLength, 1_024);
        }
      }

      // The relay replays this file (SquireAttentionDelivery.test.ts). Rewrite
      // it with SQUIRE_FIXTURE_WRITE=1 after an intended change, then format it.
      const fs = yield* FileSystem.FileSystem;
      const file = yield* (yield* Path.Path).fromFileUrl(new URL(SQUIRE_FIXTURE, import.meta.url));
      const actual = JSON.stringify({ environmentId: "relay-environment", scenarios }, null, 2);
      if ((yield* HostProcess.Environment).SQUIRE_FIXTURE_WRITE === "1")
        yield* fs.writeFileString(file, `${actual}\n`);
      assert.deepStrictEqual(JSON.parse(actual), JSON.parse(yield* fs.readFileString(file)));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps a long name within the relay's row cap and carries no item text", () =>
    withSquires(
      Effect.gen(function* () {
        const repository = yield* SquireRepository.SquireRepository;
        const release = Option.getOrThrow(yield* repository.getSquire(RELEASE));
        yield* repository.updateSquire({
          id: RELEASE,
          expectedRevision: release.revision,
          patch: { name: "Release ".repeat(100) },
          updatedAt: DateTime.formatIso(yield* DateTime.now),
        });
        const attention = yield* SquireMobileAttention.SquireMobileAttention;
        const { relay, publications } = yield* makeTestRelay({ squire: attention });
        for (let n = 0; n < 40; n += 1) yield* raiseCard({ kind: "steer", push: true });
        yield* relay.publishThread(RELEASE_HOME);
        const state = publications.at(-1)?.state;
        assert.strictEqual(state?.headline, "40 open decisions");
        assert.isAtMost(state?.threadTitle.length ?? Infinity, 120);
        assert.notInclude(JSON.stringify(state), ITEM_TEXT);
        // The relay's 3.2 KB cap holds its five rows; one Squire row stays far below a fifth.
        assert.isAtMost(new TextEncoder().encode(JSON.stringify(state)).byteLength, 640);
      }),
    ),
  );

  it.effect("records no_transport without Connect or team policy", () =>
    Effect.gen(function* () {
      const outcomes = [];
      for (const options of [{ linked: false }, { canPublishActivity: false }] as const) {
        outcomes.push(
          yield* withSquires(
            Effect.gen(function* () {
              const attention = yield* SquireMobileAttention.SquireMobileAttention;
              const { relay, publications } = yield* makeTestRelay({
                squire: attention,
                ...options,
              });
              yield* raiseCard({ kind: "steer", push: true });
              yield* relay.publishThread(RELEASE_HOME);
              yield* raiseCard({ kind: "proposal", push: true });
              yield* relay.publishThread(RELEASE_HOME);
              assert.lengthOf(publications, 0);
              return (yield* mobileDeliveries(RELEASE)).map((row) => row.reason);
            }),
          ),
        );
      }
      assert.deepStrictEqual(outcomes, [
        // Never linked: Connect never turned publishing on.
        ["disabled", "disabled"],
        ["policy", "policy"],
      ]);
    }),
  );

  it.effect("records no_transport once a failed publish exhausts its retries", () =>
    withSquires(
      Effect.gen(function* () {
        const attention = yield* SquireMobileAttention.SquireMobileAttention;
        const { relay, publications } = yield* makeTestRelay({
          squire: attention,
          respond: () => new Response("unavailable", { status: 503 }),
        });
        yield* raiseCard({ kind: "steer", push: true });
        yield* relay.publishThread(RELEASE_HOME);
        // Still owed while a retry may succeed.
        assert.lengthOf(yield* mobileDeliveries(RELEASE), 0);
        for (const delay of [1_000, 2_000, 4_000, 8_000, 16_000]) {
          yield* TestClock.adjust(delay);
          yield* relay.drain;
        }
        assert.lengthOf(publications, 6);
        assert.deepStrictEqual(
          (yield* mobileDeliveries(RELEASE)).map((row) => `${row.outcome}:${row.reason}`),
          ["no_transport:failed"],
        );
      }),
    ),
  );

  it.effect("startup reconciles the rows and an intent a crash left without its mobile row", () =>
    withSquires(
      Effect.gen(function* () {
        // Before this process: Release's intent committed, its publish never ran;
        // the Lead's row may still sit on the relay with an emptied set.
        yield* raiseCard({ kind: "steer", push: true });
        const attention = yield* SquireMobileAttention.SquireMobileAttention;
        const { relay, publications } = yield* makeTestRelay({ squire: attention });
        yield* relay.start();
        yield* TestClock.adjust("1 second");
        yield* relay.drain;
        assert.deepStrictEqual(
          publications
            .map((publication) => [
              publishedThreadId(publication.url),
              publication.state?.headline ?? null,
            ])
            .toSorted(),
          [
            [LEAD_HOME, null],
            [RELEASE_HOME, "1 open decision"],
          ],
        );
        assert.deepStrictEqual(
          (yield* mobileDeliveries(RELEASE)).map((row) => row.outcome),
          ["alerted"],
        );
      }),
    ),
  );

  it.effect("signals a home thread on an intent, an escalation, and an emptied set", () =>
    withSquires(
      Effect.gen(function* () {
        const attention = yield* SquireMobileAttention.SquireMobileAttention;
        const signalled = yield* Queue.unbounded<ThreadId>();
        yield* Stream.runForEach(yield* attention.subscribe, (threadId) =>
          Queue.offer(signalled, threadId),
        ).pipe(Effect.forkScoped);
        const cardId = yield* raiseCard({ kind: "steer", push: true });
        assert.strictEqual(yield* Queue.take(signalled), RELEASE_HOME);
        yield* raiseCard({ kind: "fyi", squireId: LEAD, push: true, source: "digest" });
        assert.strictEqual(yield* Queue.take(signalled), LEAD_HOME);
        yield* closeCard(cardId, "dismissed");
        assert.strictEqual(yield* Queue.take(signalled), RELEASE_HOME);
      }),
    ),
  );

  it.effect("never publishes a Squire's probe or other non-home thread", () =>
    withSquires(
      Effect.gen(function* () {
        const attention = yield* SquireMobileAttention.SquireMobileAttention;
        const { relay, currentShell, publications } = yield* makeTestRelay({ squire: attention });
        yield* raiseCard({ kind: "steer", push: true });
        yield* Ref.set(
          currentShell,
          shell({ id: ThreadId.make("probe"), squire: { squireId: RELEASE, role: "probe" } }),
        );
        yield* relay.publishThread(ThreadId.make("probe"));
        yield* TestClock.adjust("5 seconds");
        yield* relay.drain;
        assert.lengthOf(publications, 0);
        assert.lengthOf(yield* mobileDeliveries(RELEASE), 0);
      }),
    ),
  );
});
// ── Squire phone row ────────────────────────────────────────────

const RELEASE = SquireId.make("squire:release");
const LEAD = SquireId.make("squire:lead");
const RELEASE_HOME = ThreadId.make("squire-home:release");
const LEAD_HOME = ThreadId.make("squire-home:lead");
const SQUIRE_START = Date.parse("2026-11-02T08:00:00.000Z");
/** Every card's title and why carry this, so a leak shows up in the payload. */
const ITEM_TEXT = "ITEM-TEXT";
const SQUIRE_FIXTURE = "../../../../infra/relay/src/agentActivity/squireAttention.fixture.json";

const layerSquireStorage = SquirePresence.layer.pipe(
  Layer.provideMerge(
    BackgroundPolicyModule.layer.pipe(
      Layer.provide(
        Layer.succeed(
          HostPowerMonitor.HostPowerMonitor,
          HostPowerMonitor.HostPowerMonitor.of({
            snapshot: Effect.sync(() => ({
              source: "unknown" as const,
              idle: "unknown" as const,
              idleSeconds: null,
              locked: "unknown" as const,
              suspended: false,
              onBattery: "unknown" as const,
              lowPowerMode: "unknown" as const,
              thermalState: "unknown" as const,
              stale: true,
              updatedAt: DateTime.makeUnsafe(SQUIRE_START),
            })),
            report: () => Effect.void,
            streamChanges: Stream.never,
          }),
        ),
      ),
    ),
  ),
  Layer.provideMerge(
    Layer.mergeAll(
      SquireRepository.layer,
      SquireSwitch.layerTest(true),
      ServerSettings.layerTest({ squire: { phoneAlertsWhileDesktop: "after-3-min" } }),
    ),
  ),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(NodeServices.layer),
);

type SquireStack =
  | Scope.Scope
  | SquireRepository.SquireRepository
  | SquirePresence.SquirePresence
  | BackgroundPolicyModule.BackgroundPolicy
  | SquireMobileAttention.SquireMobileAttention;

/**
 * The clock moves first (a lease sweep would replay from the epoch), the
 * Squires exist before the attention set is built, as after any restart.
 */
const withSquires = <A, E>(body: Effect.Effect<A, E, SquireStack>) =>
  TestClock.setTime(SQUIRE_START).pipe(
    Effect.andThen(
      Effect.gen(function* () {
        const repository = yield* SquireRepository.SquireRepository;
        yield* repository.createSquire(
          squireRow(RELEASE, { name: "Release", home_thread_id: RELEASE_HOME }),
        );
        yield* repository.createSquire(
          squireRow(LEAD, { role: "lead", name: "Lead", home_thread_id: LEAD_HOME }),
        );
        return yield* body.pipe(Effect.provide(SquireMobileAttention.layer));
      }).pipe(Effect.provide(layerSquireStorage)),
    ),
    Effect.scoped,
  );

let squireCardSeq = 0;

/** A card and its intent, as an intent site writes them in one transaction. */
const raiseCard = (input: {
  readonly kind: SquireRepository.SquireCardRow["kind"];
  readonly squireId?: SquireId;
  /** False: Notify Off, a digest with push off, or a question. */
  readonly push: boolean;
  readonly source?: string;
}) =>
  Effect.gen(function* () {
    const repository = yield* SquireRepository.SquireRepository;
    const presence = yield* SquirePresence.SquirePresence;
    const now = DateTime.formatIso(yield* DateTime.now);
    const squireId = input.squireId ?? RELEASE;
    squireCardSeq += 1;
    const cardId = SquireCardId.make(`card:${squireCardSeq}`);
    const targetThreadId = input.kind === "fyi" ? null : ThreadId.make(`thread:${squireCardSeq}`);
    const log = (kind: string, data: Record<string, unknown>) =>
      repository.insertActionLog({
        squire_id: squireId,
        kind,
        room_id: null,
        post_id: null,
        trigger_id: null,
        task_id: null,
        thread_id: targetThreadId,
        card_id: cardId,
        event_id: null,
        run_id: null,
        invocation_key: null,
        execution_key: null,
        data_json: JSON.stringify(data),
        created_at: now,
      });
    yield* repository.transaction(
      Effect.gen(function* () {
        yield* repository.insertCard({
          id: cardId,
          squire_id: squireId,
          owner_squire_id: squireId,
          kind: input.kind,
          status: "open",
          target_thread_id: targetThreadId,
          project_id: null,
          title: `${ITEM_TEXT} title ${squireCardSeq}`,
          why: `${ITEM_TEXT} why`,
          payload_json: "{}",
          evidence_json: "{}",
          trigger_json: "{}",
          intent_json: null,
          origin: "event",
          steer_kind: null,
          routed_task_id: null,
          rule_id: null,
          finding_key: null,
          escalate_at: null,
          opened_at: null,
          executes_at: null,
          attempt: 0,
          command_id: null,
          execution_key: null,
          dedupe_key: null,
          replaced_count: 0,
          ask_json: null,
          resolution: null,
          created_at: now,
          updated_at: now,
        });
        yield* log("card.created", { kind: input.kind });
        if (!input.push) return;
        yield* log("notification.pushed", { kind: input.kind, source: input.source ?? "card" });
        yield* presence.holdIntent({
          squireId,
          cardId,
          kind: input.kind,
          threadId: targetThreadId,
          runId: null,
          now,
        });
      }),
    );
    return cardId;
  });

const closeCard = (cardId: SquireCardId, status: "resolved" | "dismissed") =>
  Effect.gen(function* () {
    const repository = yield* SquireRepository.SquireRepository;
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* repository.updateCard({
      id: cardId,
      fromStatuses: ["open"],
      patch: { status, resolution: status },
      updatedAt: now,
    });
  });

const desktopActive = Effect.gen(function* () {
  const policy = yield* BackgroundPolicyModule.BackgroundPolicy;
  yield* policy.reportClientActivity(AuthSessionId.make("session-1"), RpcClientId.make(1), {
    clientId: "desktop-1",
    clientKind: "desktop-renderer",
    visible: true,
    focused: true,
    recentlyInteracted: true,
    scopes: [],
    ttlMs: 45_000,
    observedAt: yield* DateTime.now,
  });
  assert.isTrue(yield* (yield* SquirePresence.SquirePresence).desktopActive);
});

const mobileDeliveries = (squireId: SquireId) =>
  Effect.gen(function* () {
    const repository = yield* SquireRepository.SquireRepository;
    const rows = yield* repository.listActionLog({
      squireId,
      kinds: ["notification.delivery"],
      limit: 1_000,
    });
    return rows.flatMap((row) => {
      const data = JSON.parse(row.data_json) as {
        readonly outcome: string;
        readonly surface?: string;
        readonly reason?: string;
      };
      return data.surface === "mobile"
        ? [{ id: row.id, cardId: row.card_id, outcome: data.outcome, reason: data.reason }]
        : [];
    });
  });

const publishedThreadId = (url: string) =>
  decodeURIComponent(/\/threads\/([^/]+)\/agent-activity$/.exec(url)?.[1] ?? "");

interface ScenarioStep {
  readonly step: string;
  readonly squireId: SquireId;
  readonly run: Effect.Effect<unknown, PersistenceSqlError | SquireError, SquireStack>;
}

/** Runs each step, then the relay publish its write triggers, and records both sides. */
const runSquireScenario = (steps: ReadonlyArray<ScenarioStep>) =>
  withSquires(
    Effect.gen(function* () {
      const attention = yield* SquireMobileAttention.SquireMobileAttention;
      const { relay, publications } = yield* makeTestRelay({
        squire: attention,
        // The present-user suppression must not apply to Squire rows.
        userPresent: () => true,
      });
      const recorded = [];
      for (const { step, squireId, run } of steps) {
        const publishedBefore = publications.length;
        const deliveredBefore = (yield* mobileDeliveries(squireId)).length;
        yield* run;
        yield* relay.publishThread(squireId === LEAD ? LEAD_HOME : RELEASE_HOME);
        recorded.push({
          step,
          publishes: publications.slice(publishedBefore).map((publication) => ({
            threadId: publishedThreadId(publication.url),
            state: publication.state,
            userPresent: publication.userPresent,
          })),
          mobile: (yield* mobileDeliveries(squireId))
            .slice(deliveredBefore)
            .map((row) =>
              row.reason === undefined ? row.outcome : `${row.outcome}:${row.reason}`,
            ),
        });
      }
      return recorded;
    }),
  );

const squireScenarios = {
  cards: [
    { step: "first card", squireId: RELEASE, run: raiseCard({ kind: "steer", push: true }) },
    { step: "second card", squireId: RELEASE, run: raiseCard({ kind: "proposal", push: true }) },
    {
      step: "queue cleared",
      squireId: RELEASE,
      run: Effect.gen(function* () {
        const repository = yield* SquireRepository.SquireRepository;
        for (const card of yield* repository.listCards({ squireId: RELEASE })) {
          yield* closeCard(card.id, card.kind === "steer" ? "resolved" : "dismissed");
        }
      }),
    },
    { step: "next card", squireId: RELEASE, run: raiseCard({ kind: "steer", push: true }) },
  ],
  notify: [
    {
      step: "notify-only push",
      squireId: RELEASE,
      run: raiseCard({ kind: "fyi", push: true, source: "notify" }),
    },
    {
      step: "its FYI dismissed",
      squireId: RELEASE,
      run: Effect.gen(function* () {
        const repository = yield* SquireRepository.SquireRepository;
        const [fyi] = yield* repository.listCards({ squireId: RELEASE, kinds: ["fyi"] });
        yield* closeCard(fyi!.id, "dismissed");
      }),
    },
    {
      step: "second notify-only push",
      squireId: RELEASE,
      run: raiseCard({ kind: "fyi", push: true, source: "notify" }),
    },
  ],
  digests: [
    {
      step: "pushed digest",
      squireId: LEAD,
      run: raiseCard({ kind: "fyi", squireId: LEAD, push: true, source: "digest" }),
    },
  ],
  "digest push off": [
    {
      step: "digest with push off",
      squireId: LEAD,
      run: raiseCard({ kind: "fyi", squireId: LEAD, push: false }),
    },
  ],
  "question alone": [
    { step: "question card", squireId: RELEASE, run: raiseCard({ kind: "question", push: false }) },
  ],
  "notify off": [
    { step: "steer card", squireId: RELEASE, run: raiseCard({ kind: "steer", push: false }) },
    { step: "proposal card", squireId: RELEASE, run: raiseCard({ kind: "proposal", push: false }) },
    { step: "notify FYI", squireId: RELEASE, run: raiseCard({ kind: "fyi", push: false }) },
  ],
  "held then escalated": [
    {
      step: "card while a desktop is active",
      squireId: RELEASE,
      run: desktopActive.pipe(Effect.andThen(raiseCard({ kind: "steer", push: true }))),
    },
    {
      step: "escalated at 3 min",
      squireId: RELEASE,
      run: TestClock.adjust(SquirePresence.SQUIRE_ESCALATION_DELAY_MS).pipe(
        Effect.andThen(Effect.flatMap(SquirePresence.SquirePresence, (p) => p.escalateDue)),
      ),
    },
  ],
  "opened before escalation": [
    {
      step: "card while a desktop is active",
      squireId: RELEASE,
      run: desktopActive.pipe(Effect.andThen(raiseCard({ kind: "steer", push: true }))),
    },
    {
      step: "opened at 1 min",
      squireId: RELEASE,
      run: Effect.gen(function* () {
        yield* TestClock.adjust("1 minute");
        const repository = yield* SquireRepository.SquireRepository;
        const [card] = yield* repository.listCards({ squireId: RELEASE });
        const presence = yield* SquirePresence.SquirePresence;
        yield* presence.markOpened({ requestId: "open-1", cardIds: [card!.id] });
      }),
    },
    {
      step: "3 min pass",
      squireId: RELEASE,
      run: TestClock.adjust("2 minutes").pipe(
        Effect.andThen(Effect.flatMap(SquirePresence.SquirePresence, (p) => p.escalateDue)),
      ),
    },
  ],
  "held FYI": [
    {
      step: "notify FYI while a desktop is active",
      squireId: RELEASE,
      run: desktopActive.pipe(
        Effect.andThen(raiseCard({ kind: "fyi", push: true, source: "notify" })),
      ),
    },
    {
      step: "3 min pass",
      squireId: RELEASE,
      run: TestClock.adjust(SquirePresence.SQUIRE_ESCALATION_DELAY_MS).pipe(
        Effect.andThen(Effect.flatMap(SquirePresence.SquirePresence, (p) => p.escalateDue)),
      ),
    },
  ],
} satisfies Record<string, ReadonlyArray<ScenarioStep>>;

it.effect("catches up after startup without polling after success", () =>
  Effect.gen(function* () {
    const { relay, secrets, secretReads, catchUp, publications } = yield* makeTestRelay({
      catchUpThreads: [shell()],
    });
    yield* relay.start();
    yield* TestClock.adjust("1 second");
    yield* relay.drain;
    assert.equal(catchUp.activitySnapshotReads, 1);
    assert.equal(publications.length, 1);
    assert.include(publications[0]?.state, {
      threadId: THREAD_ID,
      projectTitle: "Project",
      threadTitle: "Thread",
      phase: "running",
    });

    yield* secrets.set(PUBLISH_AGENT_ACTIVITY_SECRET, new TextEncoder().encode("false"));
    yield* relay.requestCatchUp();
    yield* TestClock.adjust("1 second");
    assert.equal(catchUp.activitySnapshotReads, 1);

    yield* secrets.set(PUBLISH_AGENT_ACTIVITY_SECRET, new TextEncoder().encode("true"));
    yield* relay.requestCatchUp();
    yield* TestClock.adjust("1 second");
    assert.equal(catchUp.activitySnapshotReads, 2);

    const readsBeforeIdle = secretReads.length;
    yield* TestClock.adjust("10 minutes");
    assert.equal(catchUp.activitySnapshotReads, 2);
    assert.equal(secretReads.length, readsBeforeIdle);

    yield* secrets.set(
      RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
      new TextEncoder().encode("credential-2"),
    );
    yield* relay.requestCatchUp();
    yield* TestClock.adjust("1 second");
    yield* relay.drain;
    assert.equal(catchUp.activitySnapshotReads, 3);
    assert.equal(publications.length, 2);
    assert.equal(publications[1]?.state?.threadId, THREAD_ID);
  }),
);
