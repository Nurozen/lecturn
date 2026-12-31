// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  AppId,
  AuthOrchestrationReadScope,
  AuthSessionId,
  type ChatAttachment,
  CommandId,
  ConnectedAppThreadBundleV1,
  DEFAULT_MODEL,
  DEFAULT_RUNTIME_MODE,
  ComposerContextId,
  EnvironmentId,
  EventId,
  MessageId,
  type ModelSelection,
  type OrchestrationMessageContext,
  type OrchestrationV2LinkedSender,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadProjection,
  type ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  NodeId,
  RunId,
  RuntimeRequestId,
  SquireId,
  ThreadId,
  TurnItemId,
  WS_METHODS,
} from "@lecturn/contracts";
import { threadContextRecord } from "@lecturn/shared/composerContextReferences";
import type { ProviderInstance } from "@lecturn/provider-core/server/driver";
import * as McpProviderSessions from "@lecturn/provider-core/server/McpProviderSessions";
import type * as ProviderAdapter from "@lecturn/provider-core/server/ProviderAdapter";
import {
  appReferenceContextRecords,
  appReferenceLabelsFromRecords,
} from "@lecturn/shared/appReferences";
import { mcpAppFromToolItem } from "@lecturn/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";

import * as AssetAccess from "../assets/AssetAccess.ts";
import * as WorkspacePreviewRevisions from "../assets/WorkspacePreviewRevisions.ts";
import * as NativeAppIconResolver from "../assets/NativeAppIconResolver.ts";
import {
  resolveAttachmentPath,
  resolveAttachmentPathById,
  createAttachmentId,
  toSafeThreadAttachmentSegment,
} from "../attachmentStore.ts";
import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as AssetSigner from "../assets/AssetSigner.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as McpSessionRegistryTestkit from "../mcp/McpSessionRegistry.testkit.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { layerRuntimeNeeds } from "../orchestration-v2/ProviderTurnStartService.testkit.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../project/ProjectFaviconResolver.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as AppAuthorizationLayer from "./appAuthorization.ts";
import * as AppProjectServiceLayer from "./AppProjectService.ts";
import {
  AppAuthorization,
  AppProjectService,
  AppRegistryService,
  ThreadCopyService,
} from "./services.ts";
import { formatEmbedSubject } from "./subjects.ts";
import { copyThreadId, legacyCopyThreadId, recopyThreadId } from "./threadCopyHistory.ts";
import * as ThreadCopyServiceLayer from "./ThreadCopyService.ts";

const driver = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.4" } satisfies ModelSelection;
const app = AppId.make("dev.embed-host");
const APP_NAME = "Embed Host";
const CARD_HTML =
  "<!doctype html><html><head><title>Counter</title></head><body><main>3</main></body></html>";
const IMAGE_BYTES = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

const providerInstance = {
  instanceId,
  driverKind: driver,
  continuationIdentity: { driverKind: driver, continuationKey: "codex:thread-copy-test" },
  displayName: "Codex thread copy test",
  enabled: true,
  snapshot: { getSnapshot: Effect.succeed({}) } as unknown as ProviderInstance["snapshot"],
  orchestrationAdapter: {
    instanceId,
    driver,
    getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: () => Effect.die("provider sessions are not used by thread copy tests"),
  } as ProviderAdapter.ProviderAdapterV2["Service"],
  textGeneration: {} as ProviderInstance["textGeneration"],
} satisfies ProviderInstance;

/**
 * Holds the import at the first file promoted into a given copy thread: for
 * good, as a kill would, or until `release`.
 */
interface PromotionGate {
  segment: string | null;
  readonly reached: Deferred.Deferred<void>;
  readonly release?: Deferred.Deferred<void>;
}

const gatedFileSystem = (gate: PromotionGate) =>
  Layer.effect(
    FileSystem.FileSystem,
    Effect.map(FileSystem.FileSystem, (fs) => ({
      ...fs,
      rename: (from: string, to: string) =>
        fs
          .rename(from, to)
          .pipe(
            Effect.tap(() =>
              gate.segment !== null && NodePath.basename(to).startsWith(gate.segment)
                ? Deferred.succeed(gate.reached, undefined).pipe(
                    Effect.andThen(
                      gate.release === undefined ? Effect.never : Deferred.await(gate.release),
                    ),
                  )
                : Effect.void,
            ),
          ),
    })),
  );

const makeEnvironmentLayer = (name: string, gate?: PromotionGate) =>
  Layer.mergeAll(
    gate === undefined
      ? ThreadCopyServiceLayer.layer
      : ThreadCopyServiceLayer.layer.pipe(Layer.provide(gatedFileSystem(gate))),
  ).pipe(
    Layer.provideMerge(AppProjectServiceLayer.layer),
    Layer.provideMerge(
      Layer.mergeAll(
        RuntimeLayer.layer.pipe(Layer.provide(RuntimeLayer.layerProjectService)),
        RuntimeLayer.layerProjectService,
        RuntimeLayer.layerEventSink,
        ProjectStore.layer,
        ProjectionStore.layer,
        OrchestrationEventStore.layer,
      ),
    ),
    Layer.provide(McpSessionRegistryTestkit.layer),
    Layer.provide(McpProviderSessions.layer),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provide(Layer.mock(CheckpointStore.CheckpointStore)({})),
    Layer.provide(layerRuntimeNeeds),
    Layer.provideMerge(ProjectEnrichmentService.layer),
    Layer.provide(
      Layer.succeed(WorkspacePaths.WorkspacePaths, {
        normalizeWorkspaceRoot: (workspaceRoot) => Effect.succeed(workspaceRoot),
        resolveRelativePathWithinRoot: ({ workspaceRoot, relativePath }) =>
          Effect.succeed({ absolutePath: `${workspaceRoot}/${relativePath}`, relativePath }),
      }),
    ),
    Layer.provide(
      Layer.merge(
        Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
          resolve: () => Effect.succeed(null),
        }),
        Layer.succeed(ProjectFaviconResolver.ProjectFaviconResolver, {
          resolvePath: () => Effect.succeed(null),
          invalidate: () => Effect.void,
        }),
      ),
    ),
    Layer.provide(
      Layer.mock(AppRegistryService)({
        get: () => Effect.succeedSome({ status: { name: APP_NAME } } as never),
      }),
    ),
    Layer.provide(
      Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
        getEnvironmentId: Effect.succeed(EnvironmentId.make(`environment:${name}`)),
      }),
    ),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: `thread-copy-${name}-` })),
    Layer.provideMerge(ServerSettings.layerTest()),
    Layer.provide(
      Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
        getInstance: (id) => Effect.succeed(id === instanceId ? providerInstance : undefined),
        listInstances: Effect.succeed([providerInstance]),
        listUnavailable: Effect.succeed([]),
        streamChanges: Stream.empty,
        subscribeChanges: Effect.never,
      }),
    ),
    Layer.provide(
      Layer.mock(GitWorkflow.GitWorkflowService)({
        pruneWorktrees: () => Effect.void,
        createWorktree: () => Effect.succeed({} as never),
      }),
    ),
    Layer.provideMerge(
      Layer.merge(
        Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
        Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
          resolveLink: () => Effect.die("unused"),
        }),
      ),
    ),
  );

type EnvironmentServices = Layer.Success<ReturnType<typeof makeEnvironmentLayer>>;

/** One Lecturn environment with its own database and home; `stop` shuts it down and removes its home. */
const startEnvironment = Effect.fn(function* (name: string, gate?: PromotionGate) {
  const scope = yield* Scope.make();
  const context = yield* Layer.buildWithScope(makeEnvironmentLayer(name, gate), scope);
  return {
    environmentId: EnvironmentId.make(`environment:${name}`),
    run: <A, E>(effect: Effect.Effect<A, E, EnvironmentServices>) =>
      Effect.provideContext(effect, context),
    stop: Scope.close(scope, Exit.void),
  };
});

const at = (second: number) => DateTime.makeUnsafe(Date.UTC(2026, 9, 25, 12, 0, second));

const createSourceThread = (workspaceRoot: string, title: string) =>
  Effect.gen(function* () {
    const apps = yield* AppProjectService;
    const { projectId } = yield* apps.ensureWorkspace(app, { workspaceRoot, title: workspaceRoot });
    const { threadId } = yield* apps.createEmbedThread(
      { kind: "embed", appId: app, projectId },
      { projectId, title },
    );
    return { projectId, threadId };
  });

const writeFile = (relativePath: string, bytes: Uint8Array | string) =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    NodeFS.writeFileSync(NodePath.join(config.attachmentsDir, relativePath), bytes);
  });

/**
 * One finished turn, as an adapter records it: the user's message (with an
 * uploaded image on request), the reply and, on request, an app card.
 */
const writeTurn = (
  threadId: ThreadId,
  turn: number,
  options: {
    readonly image?: boolean;
    readonly card?: boolean;
    readonly userText?: string;
    readonly context?: OrchestrationMessageContext;
    readonly linkedSender?: OrchestrationV2LinkedSender;
    /** Another thread's upload and card, referenced as a forged history would. */
    readonly borrowed?: { readonly image: ChatAttachment; readonly cardId: string };
  } = {},
) =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const runId = RunId.make(`${threadId}:run:${turn}`);
    const time = at(turn * 10);
    const attachments: Array<ChatAttachment> =
      options.borrowed === undefined ? [] : [options.borrowed.image];
    if (options.image === true) {
      const attachment: ChatAttachment = {
        type: "image",
        id: createAttachmentId(threadId)!,
        name: "plot.png",
        mimeType: "image/png",
        sizeBytes: IMAGE_BYTES.byteLength,
      };
      const config = yield* ServerConfig.ServerConfig;
      NodeFS.writeFileSync(
        resolveAttachmentPath({ attachmentsDir: config.attachmentsDir, attachment })!,
        IMAGE_BYTES,
      );
      attachments.push(attachment);
    }
    const cardId =
      options.borrowed?.cardId ??
      (options.card === true ? createAttachmentId(threadId, "html")! : null);
    if (options.card === true && cardId !== null) yield* writeFile(`${cardId}.html`, CARD_HTML);
    const base = (suffix: string, ordinal: number) => ({
      id: TurnItemId.make(`${threadId}:t${turn}:${suffix}`),
      threadId,
      runId,
      nodeId: NodeId.make(`${threadId}:node:${turn}`),
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: turn * 10 + ordinal,
      status: "completed" as const,
      title: null,
      startedAt: time,
      completedAt: time,
      updatedAt: time,
    });
    const message = (role: "user" | "assistant", text: string) => ({
      createdBy: role === "user" ? ("user" as const) : ("agent" as const),
      creationSource: "web" as const,
      id: MessageId.make(`${threadId}:t${turn}:${role}`),
      threadId,
      runId,
      nodeId: null,
      role,
      text,
      attachments: role === "user" ? attachments : [],
      streaming: false,
      createdAt: time,
      updatedAt: time,
    });
    const user = {
      ...message("user", options.userText ?? `question ${turn}`),
      ...(options.context === undefined ? {} : { context: options.context }),
      ...(options.linkedSender === undefined ? {} : { linkedSender: options.linkedSender }),
    };
    const assistant = message("assistant", `answer ${turn}`);
    const events: Array<OrchestrationV2DomainEvent> = [
      {
        id: EventId.make(`${user.id}:event`),
        type: "message.updated",
        threadId,
        runId,
        occurredAt: time,
        payload: user,
      },
      {
        id: EventId.make(`${threadId}:t${turn}:user-item`),
        type: "turn-item.updated",
        threadId,
        runId,
        occurredAt: time,
        payload: {
          ...base("user", 1),
          createdBy: "user",
          creationSource: "web",
          type: "user_message",
          messageId: user.id,
          inputIntent: "turn_start",
          text: user.text,
          ...(options.context === undefined ? {} : { context: options.context }),
          ...(options.linkedSender === undefined ? {} : { linkedSender: options.linkedSender }),
          attachments,
        },
      },
      ...(cardId === null
        ? []
        : [
            {
              id: EventId.make(`${threadId}:t${turn}:card-item`),
              type: "turn-item.updated" as const,
              threadId,
              runId,
              occurredAt: time,
              payload: {
                ...base("card", 2),
                type: "dynamic_tool" as const,
                toolName: "mcp__lecturn__ex_counter_increment",
                input: {},
                output: {
                  lecturnMcpApp: {
                    attachmentId: cardId,
                    server: "lecturn",
                    tool: "ex_counter_increment",
                    resourceUri: "ui://embed-host/counter",
                  },
                  result: { content: [{ type: "text", text: "3" }] },
                },
              },
            },
          ]),
      {
        id: EventId.make(`${assistant.id}:event`),
        type: "message.updated",
        threadId,
        runId,
        occurredAt: time,
        payload: assistant,
      },
      {
        id: EventId.make(`${threadId}:t${turn}:assistant-item`),
        type: "turn-item.updated",
        threadId,
        runId,
        occurredAt: time,
        payload: {
          ...base("assistant", 3),
          type: "assistant_message",
          messageId: assistant.id,
          text: assistant.text,
          streaming: false,
        },
      },
    ];
    yield* sink.write({ events });
  });

/** A provider turn's state on its own, as ProviderEventIngestor records it apart from items. */
const writeProviderTurn = (threadId: ThreadId, status: "running" | "completed") =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const providerThreadId = ProviderThreadId.make(`${threadId}:provider-thread`);
    const time = at(50);
    yield* sink.write({
      events: [
        {
          id: EventId.make(`${threadId}:provider-thread:${status}`),
          type: "provider-thread.updated",
          threadId,
          occurredAt: time,
          payload: {
            id: providerThreadId,
            driver,
            providerInstanceId: instanceId,
            providerSessionId: null,
            appThreadId: threadId,
            ownerNodeId: null,
            nativeThreadRef: { driver, nativeId: `${threadId}:native`, strength: "strong" },
            nativeConversationHeadRef: null,
            status: "idle",
            firstRunOrdinal: 1,
            lastRunOrdinal: 1,
            handoffIds: [],
            forkedFrom: null,
            createdAt: time,
            updatedAt: time,
          },
        },
        {
          id: EventId.make(`${threadId}:provider-turn:${status}`),
          type: "provider-turn.updated",
          threadId,
          occurredAt: time,
          payload: {
            id: ProviderTurnId.make(`${threadId}:provider-turn`),
            providerThreadId,
            nodeId: NodeId.make(`${threadId}:provider-node`),
            runAttemptId: null,
            nativeTurnRef: null,
            ordinal: 1,
            status,
            startedAt: time,
            completedAt: status === "completed" ? time : null,
          },
        },
      ],
    });
  });

/** A rollback as CheckpointRollbackService records it: the run is marked, its rows stay. */
const rollBackTurn = (threadId: ThreadId, turn: number) =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const runId = RunId.make(`${threadId}:run:${turn}`);
    const time = at(turn * 10 + 5);
    yield* sink.write({
      events: [
        {
          id: EventId.make(`${runId}:rolled-back`),
          type: "run.updated",
          threadId,
          runId,
          occurredAt: time,
          payload: {
            id: runId,
            threadId,
            ordinal: turn,
            providerInstanceId: instanceId,
            modelSelection,
            providerThreadId: null,
            userMessageId: MessageId.make(`${threadId}:t${turn}:user`),
            rootNodeId: null,
            activeAttemptId: null,
            status: "rolled_back",
            requestedAt: at(turn * 10),
            startedAt: at(turn * 10),
            completedAt: time,
            checkpointId: null,
            contextHandoffId: null,
          },
        },
      ],
    });
  });

const decodeBundleJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ConnectedAppThreadBundleV1),
);
const encodeBundle = Schema.encodeSync(ConnectedAppThreadBundleV1);

/** The bundle as it crosses the wire between two servers. */
const overTheWire = (bundle: ConnectedAppThreadBundleV1) =>
  decodeBundleJson(JSON.stringify(encodeBundle(bundle)));

const exportAll = Effect.flatMap(ThreadCopyService, (copy) => copy.export(app, undefined)).pipe(
  Effect.flatMap(overTheWire),
);

const importBundle = (bundle: ConnectedAppThreadBundleV1) =>
  Effect.flatMap(ThreadCopyService, (copy) => copy.import(app, bundle));

const transcript = (projection: Pick<OrchestrationV2ThreadProjection, "visibleTurnItems">) =>
  projection.visibleTurnItems.flatMap((row) =>
    row.item.type === "user_message" || row.item.type === "assistant_message"
      ? [row.item.text]
      : [],
  );

const projectionOf = (threadId: ThreadId) =>
  Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
    orchestrator.getThreadProjection(threadId),
  );

const listCopies = (projectId: ProjectId) =>
  Effect.flatMap(AppProjectService, (apps) => apps.listThreads(projectId));

const appProjectFor = (workspaceRoot: string) =>
  Effect.flatMap(ProjectStore.ProjectStoreV2, (projects) =>
    projects.findActiveByAppWorkspace(app, workspaceRoot),
  ).pipe(Effect.map((row) => Option.getOrThrow(row).projectId));

const latestSequence = Effect.flatMap(
  OrchestrationEventStore.OrchestrationEventStore,
  (events) => events.latestApplicationSequence,
);

const attachmentFiles = Effect.map(ServerConfig.ServerConfig, (config) =>
  NodeFS.readdirSync(config.attachmentsDir).toSorted(),
);

const stagingEntries = Effect.map(ServerConfig.ServerConfig, (config) => {
  const root = NodePath.join(config.stateDir, "thread-copy-staging");
  return NodeFS.existsSync(root) ? NodeFS.readdirSync(root) : [];
});

const forkThread = (sourceThreadId: ThreadId, targetThreadId: ThreadId, fromRun?: RunId) =>
  Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
    orchestrator.dispatch({
      type: "thread.fork",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make(`${sourceThreadId}:fork:${targetThreadId}`),
      sourceThreadId,
      targetThreadId,
      sourcePoint: fromRun ? { type: "run", runId: fromRun } : { type: "latest_stable" },
    }),
  );

const sendMessage = (threadId: ThreadId, text: string) =>
  Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
    orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`${threadId}:send:${text}`),
      threadId,
      messageId: MessageId.make(`${threadId}:send:${text}`),
      text,
      attachments: [],
      modelSelection,
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    }),
  );

/** The thread goes on with a turn of its own and is then forked; the fork shows all before it. */
const continueAndFork = Effect.fn(function* (threadId: ThreadId) {
  yield* sendMessage(threadId, "go on");
  const run = (yield* projectionOf(threadId)).runs.at(-1)!;
  const time = at(500);
  yield* (yield* EventSink.EventSinkV2).write({
    events: [
      {
        id: EventId.make(`${run.id}:completed`),
        type: "run.updated",
        threadId,
        runId: run.id,
        occurredAt: time,
        payload: { ...run, status: "completed", startedAt: time, completedAt: time },
      },
    ],
  });
  const forkId = `${threadId}:fork` as ThreadId;
  yield* forkThread(threadId, forkId, run.id);
  assert.strictEqual((yield* projectionOf(forkId)).thread.forkedFrom?.type, "run");
});

const renameThread = (threadId: ThreadId, title: string) =>
  Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
    orchestrator.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make(`${threadId}:rename:${title}`),
      threadId,
      title,
    }),
  );

const RAW_TITLE = "Count once. ```scripted";

describe("ThreadCopyService", () => {
  it.effect(
    "copies threads, cards and uploads into another environment that outlives the source",
    () =>
      Effect.gen(function* () {
        const sidecar = yield* startEnvironment("sidecar");
        const user = yield* startEnvironment("user");
        const source = yield* sidecar.run(
          Effect.gen(function* () {
            const thread = yield* createSourceThread("/work/rocket", "Max-Q study");
            yield* writeTurn(thread.threadId, 1, { image: true, card: true });
            yield* writeTurn(thread.threadId, 2);
            yield* Effect.flatMap(AppProjectService, (apps) =>
              apps.setThreadAppData(app, {
                threadId: thread.threadId,
                appData: '{"design":"d1"}',
                subtitle: "Apogee 1.2 km",
              }),
            );
            return thread;
          }),
        );
        const bundle = yield* sidecar.run(exportAll);
        assert.strictEqual(bundle.sourceEnvironmentId, sidecar.environmentId);
        assert.lengthOf(bundle.assets, 2);
        yield* sidecar.stop;

        const result = yield* user.run(importBundle(bundle));
        assert.deepEqual(result, { imported: 1, skipped: 0 });

        yield* user.run(
          Effect.gen(function* () {
            const projectId = yield* appProjectFor("/work/rocket");
            const [summary] = yield* listCopies(projectId);
            const threadId = copyThreadId(app, sidecar.environmentId, source.threadId);
            assert.strictEqual(summary?.threadId, threadId);
            assert.strictEqual(summary?.title, "Max-Q study");
            assert.strictEqual(summary?.subtitle, "Apogee 1.2 km");
            assert.strictEqual(summary?.appData, '{"design":"d1"}');
            assert.deepInclude(summary?.copiedFrom, {
              appId: app,
              sourceEnvironmentId: sidecar.environmentId,
              sourceThreadId: source.threadId,
              sourceHistoryRevision: bundle.projects[0]!.threads[0]!.historyRevision,
            });

            const projection = yield* projectionOf(threadId);
            assert.strictEqual(projection.thread.historyOrigin, "v1_import");
            assert.strictEqual(projection.thread.settledOverride, "settled");
            assert.isUndefined(projection.thread.importedFrom);
            assert.lengthOf(projection.runs, 0);
            assert.lengthOf(projection.providerThreads, 0);
            assert.deepEqual(transcript(projection), [
              "question 1",
              "answer 1",
              "question 2",
              "answer 2",
            ]);
            for (const row of projection.visibleTurnItems) assert.isNull(row.item.runId);

            // The source is gone: the card and the upload are served from the copy's own files.
            const config = yield* ServerConfig.ServerConfig;
            const card = projection.visibleTurnItems.find(
              (row) => row.item.type === "dynamic_tool",
            );
            const cardRef = mcpAppFromToolItem(card!.item as never);
            assert.isDefined(cardRef);
            const cardPath = resolveAttachmentPathById({
              attachmentsDir: config.attachmentsDir,
              attachmentId: cardRef!.attachmentId,
            });
            assert.strictEqual(NodeFS.readFileSync(cardPath!, "utf8"), CARD_HTML);
            const [image] = projection.messages.find(
              (message) => message.role === "user",
            )!.attachments;
            const imagePath = resolveAttachmentPathById({
              attachmentsDir: config.attachmentsDir,
              attachmentId: image!.id,
            });
            assert.deepEqual(new Uint8Array(NodeFS.readFileSync(imagePath!)), IMAGE_BYTES);
            // Thread deletion finds both through the copy's own ids.
            const owned = yield* Effect.flatMap(ProjectionStore.ProjectionStoreV2, (store) =>
              store.getThreadAttachmentIds(threadId),
            );
            assert.sameMembers([...owned], [cardRef!.attachmentId, image!.id]);
            assert.deepEqual(yield* stagingEntries, []);
          }),
        );
      }),
  );

  it.effect("carries the labels a user's reference chips stored on a message into the copy", () =>
    Effect.gen(function* () {
      const sidecar = yield* startEnvironment("sidecar");
      const user = yield* startEnvironment("user");
      const context = {
        version: 1 as const,
        records: appReferenceContextRecords([
          { ref: "rw:c/fins", label: "Fins" },
          { ref: "rw:cfg/baseline", label: "Baseline" },
        ]),
      };
      const source = yield* sidecar.run(
        Effect.gen(function* () {
          const thread = yield* createSourceThread("/work/rocket", "Fin study");
          yield* writeTurn(thread.threadId, 1, {
            userText: "rw:c/fins rw:cfg/baseline\n\nSize these.",
            context,
          });
          return thread;
        }),
      );
      const bundle = yield* sidecar.run(exportAll);
      yield* sidecar.stop;
      yield* user.run(importBundle(bundle));

      yield* user.run(
        Effect.gen(function* () {
          const projection = yield* projectionOf(
            copyThreadId(app, sidecar.environmentId, source.threadId),
          );
          const message = projection.messages.find((entry) => entry.role === "user");
          const item = projection.visibleTurnItems.find(
            (row) => row.item.type === "user_message",
          )?.item;
          const expected = [
            { ref: "rw:c/fins", label: "Fins" },
            { ref: "rw:cfg/baseline", label: "Baseline" },
          ];
          assert.strictEqual(message?.text, "rw:c/fins rw:cfg/baseline\n\nSize these.");
          assert.deepEqual(
            appReferenceLabelsFromRecords(message?.context?.records ?? []),
            expected,
          );
          assert.ok(item?.type === "user_message");
          assert.deepEqual(appReferenceLabelsFromRecords(item.context?.records ?? []), expected);
        }),
      );
    }),
  );

  it.effect("exports a thread without the owner's linked machines", () =>
    Effect.gen(function* () {
      const user = yield* startEnvironment("user");
      const vps = EnvironmentId.make("environment-vps");
      const bundle = yield* user.run(
        Effect.gen(function* () {
          const { threadId } = yield* createSourceThread("/work/rocket", "Fin study");
          yield* writeTurn(threadId, 1, {
            userText: "Deploy on [Box](t3-context://v1/environment/environment_vps)",
            context: {
              version: 1,
              records: [
                {
                  version: 1,
                  kind: "environment",
                  contextId: ComposerContextId.make("environment_vps"),
                  label: "Box",
                  environmentId: vps,
                },
                threadContextRecord(
                  { environmentId: vps, threadId: ThreadId.make("thread:on-the-vps") },
                  "Budget",
                ),
                threadContextRecord({ environmentId: user.environmentId, threadId }, "Plan"),
              ],
            },
          });
          const sink = yield* EventSink.EventSinkV2;
          const time = at(40);
          const base = {
            threadId,
            runId: null,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            title: null,
            status: "completed" as const,
            startedAt: time,
            completedAt: time,
            updatedAt: time,
          };
          yield* sink.write({
            events: [
              {
                ...base,
                id: TurnItemId.make("item:link"),
                ordinal: 20,
                type: "link_request" as const,
                url: "https://vps.example",
                reason: "Deploy there",
                hint: "vps",
                linkStatus: "linked" as const,
              },
              {
                ...base,
                id: TurnItemId.make("item:task"),
                ordinal: 21,
                type: "subagent" as const,
                subagentId: NodeId.make("node:task"),
                origin: "app_owned" as const,
                driver,
                providerInstanceId: instanceId,
                childThreadId: null,
                remoteChild: {
                  environmentId: vps,
                  threadId: ThreadId.make("thread:on-the-vps"),
                  label: "Hetzner VPS",
                },
                prompt: "Check the health endpoint",
                result: null,
              },
              {
                ...base,
                id: TurnItemId.make("item:approval"),
                ordinal: 22,
                type: "approval_request" as const,
                requestId: RuntimeRequestId.make("request:approval"),
                requestKind: "file-change" as const,
                prompt: "update src/a.ts\nwrite /home/me/wt",
              },
            ].map((payload) => ({
              id: EventId.make(`event:${payload.id}`),
              type: "turn-item.updated" as const,
              threadId,
              occurredAt: time,
              payload,
            })),
          });
          return yield* exportAll;
        }),
      );
      const wire = JSON.stringify(bundle.projects);
      assert.include(wire, "Deploy on [Box](t3-context://v1/environment/withheld-");
      assert.include(wire, "Check the health endpoint");
      assert.include(wire, "update src/a.ts\\nwrite withheld");
      // A mentioned thread on the exporting machine keeps its ids, for the import to follow.
      assert.include(wire, `"environmentId":"${user.environmentId}"`);
      assert.notMatch(wire, /vps/i);
      // Back where it came from, the copy names the machine as its source does.
      yield* user.run(importBundle(bundle));
      const [copy] = bundle.projects[0]!.threads;
      const copied = yield* user.run(
        projectionOf(copyThreadId(app, bundle.sourceEnvironmentId, copy!.sourceThreadId)),
      );
      const asked = "Deploy on [Box](t3-context://v1/environment/environment_vps)";
      assert.include(transcript(copied), asked);
      const [message] = copied.messages.filter((entry) => entry.text === asked);
      assert.lengthOf(message?.context?.records ?? [], 3);
      assert.include(JSON.stringify(message?.context), `"environmentId":"${vps}"`);
      // The same when only the timeline still shows the mention.
      const [project] = bundle.projects;
      yield* user.run(
        importBundle({
          ...bundle,
          projects: [
            {
              ...project!,
              threads: [{ ...copy!, historyRevision: copy!.historyRevision + 1, messages: [] }],
            },
          ],
        }),
      );
      const timeline = yield* user.run(
        projectionOf(
          recopyThreadId(
            app,
            bundle.sourceEnvironmentId,
            copy!.sourceThreadId,
            copy!.historyRevision + 1,
          ),
        ),
      );
      assert.include(JSON.stringify(timeline.turnItems), `"environmentId":"${vps}"`);
      // Another app's import finds only its own threads, so the names stay withheld.
      yield* user.run(
        Effect.flatMap(ThreadCopyService, (copy) =>
          copy.import(otherApp, { ...bundle, appId: otherApp }),
        ),
      );
      const elsewhere = yield* user.run(
        projectionOf(copyThreadId(otherApp, bundle.sourceEnvironmentId, copy!.sourceThreadId)),
      );
      assert.include(JSON.stringify(elsewhere.messages), "environment/withheld-");
      assert.notMatch(JSON.stringify([elsewhere.messages, elsewhere.turnItems]), /vps/i);
    }),
  );

  it.effect("a second import of the same bundle changes nothing", () =>
    Effect.gen(function* () {
      const sidecar = yield* startEnvironment("sidecar");
      const user = yield* startEnvironment("user");
      yield* sidecar.run(
        Effect.gen(function* () {
          const thread = yield* createSourceThread("/work/rocket", "Thread");
          yield* writeTurn(thread.threadId, 1, { card: true });
        }),
      );
      const bundle = yield* sidecar.run(exportAll);
      yield* user.run(importBundle(bundle));
      const before = yield* user.run(Effect.all([latestSequence, attachmentFiles]));
      assert.deepEqual(yield* user.run(importBundle(bundle)), { imported: 0, skipped: 1 });
      // A fresh export of unchanged history is the same story.
      assert.deepEqual(yield* user.run(importBundle(yield* sidecar.run(exportAll))), {
        imported: 0,
        skipped: 1,
      });
      assert.deepEqual(yield* user.run(Effect.all([latestSequence, attachmentFiles])), before);
    }),
  );

  it.effect("re-copies a source that finished a turn after the copy exactly once, in place", () =>
    Effect.gen(function* () {
      const sidecar = yield* startEnvironment("sidecar");
      const user = yield* startEnvironment("user");
      const source = yield* sidecar.run(createSourceThread("/work/rocket", "Thread"));
      yield* sidecar.run(writeTurn(source.threadId, 1));
      yield* user.run(importBundle(yield* sidecar.run(exportAll)));

      yield* sidecar.run(writeTurn(source.threadId, 2, { card: true }));
      const newer = yield* sidecar.run(exportAll);
      assert.deepEqual(yield* user.run(importBundle(newer)), { imported: 1, skipped: 0 });
      assert.deepEqual(yield* user.run(importBundle(newer)), { imported: 0, skipped: 1 });

      yield* user.run(
        Effect.gen(function* () {
          const [only, ...rest] = yield* listCopies(yield* appProjectFor("/work/rocket"));
          assert.lengthOf(rest, 0);
          assert.strictEqual(
            only?.threadId,
            copyThreadId(app, sidecar.environmentId, source.threadId),
          );
          assert.strictEqual(
            only?.copiedFrom?.sourceHistoryRevision,
            newer.projects[0]!.threads[0]!.historyRevision,
          );
          const projection = yield* projectionOf(only!.threadId);
          assert.deepEqual(transcript(projection), [
            "question 1",
            "answer 1",
            "question 2",
            "answer 2",
          ]);
          assert.lengthOf(yield* attachmentFiles, 1);
        }),
      );
    }),
  );

  it.effect(
    "a turn that ends with only a terminal provider event still moves historyRevision",
    () =>
      Effect.gen(function* () {
        const sidecar = yield* startEnvironment("sidecar");
        const user = yield* startEnvironment("user");
        const source = yield* sidecar.run(createSourceThread("/work/rocket", "Thread"));
        yield* sidecar.run(writeTurn(source.threadId, 1));
        // The turn was running when the copy was taken.
        yield* sidecar.run(writeProviderTurn(source.threadId, "running"));
        const first = yield* sidecar.run(exportAll);
        yield* user.run(importBundle(first));

        yield* sidecar.run(writeProviderTurn(source.threadId, "completed"));
        const second = yield* sidecar.run(exportAll);
        assert.isAbove(
          second.projects[0]!.threads[0]!.historyRevision,
          first.projects[0]!.threads[0]!.historyRevision,
        );
        assert.deepEqual(yield* user.run(importBundle(second)), { imported: 1, skipped: 0 });
        assert.deepEqual(yield* user.run(importBundle(second)), { imported: 0, skipped: 1 });
      }),
  );

  it.effect(
    "subtitle and continued-in writes after the copy re-copy nothing, though updatedAt moved",
    () =>
      Effect.gen(function* () {
        const sidecar = yield* startEnvironment("sidecar");
        const user = yield* startEnvironment("user");
        const source = yield* sidecar.run(createSourceThread("/work/rocket", "Thread"));
        yield* sidecar.run(writeTurn(source.threadId, 1));
        const first = yield* sidecar.run(exportAll);
        yield* user.run(importBundle(first));

        yield* TestClock.adjust("1 hour");
        yield* sidecar.run(
          Effect.gen(function* () {
            const apps = yield* AppProjectService;
            yield* apps.setThreadAppData(app, {
              threadId: source.threadId,
              appData: "later",
              subtitle: "Later",
            });
            yield* apps.markThreadsCopied(app, {
              entries: [
                {
                  threadId: source.threadId,
                  continuedIn: {
                    environmentId: user.environmentId,
                    threadId: copyThreadId(app, sidecar.environmentId, source.threadId),
                    copiedAt: DateTime.formatIso(yield* DateTime.now),
                  },
                },
              ],
            });
          }),
        );
        const second = yield* sidecar.run(exportAll);
        const [before, after] = [first, second].map((bundle) => bundle.projects[0]!.threads[0]!);
        assert.notStrictEqual(after!.updatedAt, before!.updatedAt);
        assert.strictEqual(after!.historyRevision, before!.historyRevision);
        const sequence = yield* user.run(latestSequence);
        assert.deepEqual(yield* user.run(importBundle(second)), { imported: 0, skipped: 1 });
        assert.strictEqual(yield* user.run(latestSequence), sequence);
      }),
  );

  it.effect("a source renamed after the copy retitles the copy without re-copying history", () =>
    Effect.gen(function* () {
      const sidecar = yield* startEnvironment("sidecar");
      const user = yield* startEnvironment("user");
      const source = yield* sidecar.run(createSourceThread("/work/rocket", RAW_TITLE));
      yield* sidecar.run(writeTurn(source.threadId, 1, { card: true }));
      const first = yield* sidecar.run(exportAll);
      yield* user.run(importBundle(first));
      const copyId = copyThreadId(app, sidecar.environmentId, source.threadId);
      const before = yield* user.run(Effect.all([projectionOf(copyId), attachmentFiles]));
      assert.strictEqual(before[0].thread.title, RAW_TITLE);

      yield* sidecar.run(renameThread(source.threadId, "Counter study"));
      const renamed = yield* sidecar.run(exportAll);
      const [was, now] = [first, renamed].map((bundle) => bundle.projects[0]!.threads[0]!);
      assert.strictEqual(now!.title, "Counter study");
      assert.strictEqual(now!.historyRevision, was!.historyRevision);

      assert.deepEqual(yield* user.run(importBundle(renamed)), { imported: 0, skipped: 1 });
      const sequence = yield* user.run(latestSequence);
      assert.deepEqual(yield* user.run(importBundle(renamed)), { imported: 0, skipped: 1 });
      assert.strictEqual(yield* user.run(latestSequence), sequence);

      yield* user.run(
        Effect.gen(function* () {
          const projection = yield* projectionOf(copyId);
          assert.strictEqual(projection.thread.title, "Counter study");
          assert.deepEqual(projection.thread.copiedFrom, before[0].thread.copiedFrom);
          assert.deepEqual(projection.visibleTurnItems, before[0].visibleTurnItems);
          assert.deepEqual(yield* attachmentFiles, before[1]);
          const [summary] = yield* listCopies(yield* appProjectFor("/work/rocket"));
          assert.strictEqual(summary?.title, "Counter study");
        }),
      );
    }),
  );

  it.effect("a re-copy carries the source's current title", () =>
    Effect.gen(function* () {
      const sidecar = yield* startEnvironment("sidecar");
      const user = yield* startEnvironment("user");
      const source = yield* sidecar.run(createSourceThread("/work/rocket", RAW_TITLE));
      yield* sidecar.run(writeTurn(source.threadId, 1));
      yield* user.run(importBundle(yield* sidecar.run(exportAll)));

      yield* sidecar.run(renameThread(source.threadId, "Counter study"));
      yield* sidecar.run(writeTurn(source.threadId, 2));
      assert.deepEqual(yield* user.run(importBundle(yield* sidecar.run(exportAll))), {
        imported: 1,
        skipped: 0,
      });
      const copy = yield* user.run(
        projectionOf(copyThreadId(app, sidecar.environmentId, source.threadId)),
      );
      assert.strictEqual(copy.thread.title, "Counter study");
      assert.lengthOf(transcript(copy), 4);
    }),
  );

  it.effect(
    "never overwrites a copy with Lecturn-side turns; newer history becomes a new thread",
    () =>
      Effect.gen(function* () {
        const sidecar = yield* startEnvironment("sidecar");
        const user = yield* startEnvironment("user");
        const source = yield* sidecar.run(createSourceThread("/work/rocket", "Max-Q study"));
        yield* sidecar.run(writeTurn(source.threadId, 1));
        yield* user.run(importBundle(yield* sidecar.run(exportAll)));
        const copyId = copyThreadId(app, sidecar.environmentId, source.threadId);
        yield* user.run(sendMessage(copyId, "continue here"));
        const continued = yield* user.run(projectionOf(copyId));

        yield* sidecar.run(writeTurn(source.threadId, 2));
        const newer = yield* sidecar.run(exportAll);
        const revision = newer.projects[0]!.threads[0]!.historyRevision;
        assert.deepEqual(yield* user.run(importBundle(newer)), { imported: 1, skipped: 0 });
        // The next attach finds the new thread and copies nothing more.
        assert.deepEqual(yield* user.run(importBundle(newer)), { imported: 0, skipped: 1 });

        yield* user.run(
          Effect.gen(function* () {
            const untouched = yield* projectionOf(copyId);
            assert.deepEqual(transcript(untouched), transcript(continued));
            assert.deepEqual(untouched.thread.copiedFrom, continued.thread.copiedFrom);

            const recopyId = recopyThreadId(app, sidecar.environmentId, source.threadId, revision);
            const recopy = yield* projectionOf(recopyId);
            assert.strictEqual(recopy.thread.title, `Max-Q study (from ${APP_NAME})`);
            assert.strictEqual(recopy.thread.copiedFrom?.sourceHistoryRevision, revision);
            assert.deepEqual(transcript(recopy), [
              "question 1",
              "answer 1",
              "question 2",
              "answer 2",
            ]);
            const rail = yield* listCopies(yield* appProjectFor("/work/rocket"));
            assert.sameMembers(
              rail.map((summary) => summary.threadId),
              [copyId, recopyId],
            );
          }),
        );

        // A rename reaches the history-only re-copy, suffix kept, and never the continued copy.
        yield* sidecar.run(renameThread(source.threadId, "Apogee study"));
        assert.deepEqual(yield* user.run(importBundle(yield* sidecar.run(exportAll))), {
          imported: 0,
          skipped: 1,
        });
        const [kept, recopy] = yield* user.run(
          Effect.all([
            projectionOf(copyId),
            projectionOf(recopyThreadId(app, sidecar.environmentId, source.threadId, revision)),
          ]),
        );
        assert.strictEqual(kept.thread.title, continued.thread.title);
        assert.strictEqual(recopy.thread.title, `Apogee study (from ${APP_NAME})`);
      }),
  );

  it.effect(
    "a source that rolled back a turn and went on is copied anew, never mixed with the dropped turn",
    () =>
      Effect.gen(function* () {
        const sidecar = yield* startEnvironment("sidecar");
        const user = yield* startEnvironment("user");
        const source = yield* sidecar.run(createSourceThread("/work/rocket", "Max-Q study"));
        yield* sidecar.run(writeTurn(source.threadId, 1));
        yield* sidecar.run(writeTurn(source.threadId, 2, { card: true }));
        yield* user.run(importBundle(yield* sidecar.run(exportAll)));
        const copyId = copyThreadId(app, sidecar.environmentId, source.threadId);
        const taken = yield* user.run(projectionOf(copyId));

        yield* sidecar.run(rollBackTurn(source.threadId, 2));
        yield* sidecar.run(writeTurn(source.threadId, 3));
        const newer = yield* sidecar.run(exportAll);
        const exported = newer.projects[0]!.threads[0]!;
        assert.deepEqual(
          exported.turnItems.map((item) => item.id),
          [1, 3].flatMap((turn) =>
            ["user", "assistant"].map((role) => `${source.threadId}:t${turn}:${role}`),
          ),
        );
        assert.deepEqual(yield* user.run(importBundle(newer)), { imported: 1, skipped: 0 });
        assert.deepEqual(yield* user.run(importBundle(newer)), { imported: 0, skipped: 1 });

        const recopyId = recopyThreadId(
          app,
          sidecar.environmentId,
          source.threadId,
          exported.historyRevision,
        );
        yield* user.run(
          Effect.gen(function* () {
            const kept = yield* projectionOf(copyId);
            assert.deepEqual(transcript(kept), transcript(taken));
            assert.deepEqual(kept.thread.copiedFrom, taken.thread.copiedFrom);

            const recopy = yield* projectionOf(recopyId);
            assert.deepEqual(transcript(recopy), [
              "question 1",
              "answer 1",
              "question 3",
              "answer 3",
            ]);
            assert.lengthOf(recopy.visibleTurnItems, 4);
            assert.lengthOf(recopy.messages, 4);
          }),
        );

        // History that only grows from there replaces the new copy in place.
        yield* sidecar.run(writeTurn(source.threadId, 4));
        assert.deepEqual(yield* user.run(importBundle(yield* sidecar.run(exportAll))), {
          imported: 1,
          skipped: 0,
        });
        yield* user.run(
          Effect.gen(function* () {
            const rail = yield* listCopies(yield* appProjectFor("/work/rocket"));
            assert.sameMembers(
              rail.map((summary) => summary.threadId),
              [copyId, recopyId],
            );
            assert.deepEqual(transcript(yield* projectionOf(recopyId)), [
              "question 1",
              "answer 1",
              "question 3",
              "answer 3",
              "question 4",
              "answer 4",
            ]);
          }),
        );
      }),
  );

  it.effect(
    "a copy the user continues while its replacement is being imported is kept; the history becomes a new thread",
    () =>
      Effect.gen(function* () {
        const gate: PromotionGate = {
          segment: null,
          reached: yield* Deferred.make<void>(),
          release: yield* Deferred.make<void>(),
        };
        const sidecar = yield* startEnvironment("sidecar");
        const user = yield* startEnvironment("user", gate);
        const source = yield* sidecar.run(createSourceThread("/work/rocket", "Max-Q study"));
        yield* sidecar.run(writeTurn(source.threadId, 1));
        yield* user.run(importBundle(yield* sidecar.run(exportAll)));
        const copyId = copyThreadId(app, sidecar.environmentId, source.threadId);

        yield* sidecar.run(writeTurn(source.threadId, 2, { card: true }));
        const newer = yield* sidecar.run(exportAll);
        const revision = newer.projects[0]!.threads[0]!.historyRevision;
        // Planned as a replace of the history-only copy; held while promoting its card.
        gate.segment = toSafeThreadAttachmentSegment(copyId);
        const fiber = yield* user.run(importBundle(newer)).pipe(Effect.forkChild);
        yield* Deferred.await(gate.reached);
        gate.segment = null;
        yield* user.run(sendMessage(copyId, "continue here"));
        const continued = yield* user.run(projectionOf(copyId));
        assert.isNotNull(continued.thread.activeProviderThreadId);
        yield* Deferred.succeed(gate.release!, undefined);
        assert.deepEqual(yield* Fiber.join(fiber), { imported: 1, skipped: 0 });

        yield* user.run(
          Effect.gen(function* () {
            const kept = yield* projectionOf(copyId);
            assert.deepEqual(transcript(kept), transcript(continued));
            assert.deepEqual(kept.thread.copiedFrom, continued.thread.copiedFrom);
            assert.strictEqual(
              kept.thread.activeProviderThreadId,
              continued.thread.activeProviderThreadId,
            );
            assert.strictEqual(kept.thread.settledOverride, continued.thread.settledOverride);

            const recopyId = recopyThreadId(app, sidecar.environmentId, source.threadId, revision);
            const recopy = yield* projectionOf(recopyId);
            assert.strictEqual(recopy.thread.copiedFrom?.sourceHistoryRevision, revision);
            assert.deepEqual(transcript(recopy), [
              "question 1",
              "answer 1",
              "question 2",
              "answer 2",
            ]);
            // The card promoted for the kept copy is gone; only the new thread's remains.
            const store = yield* ProjectionStore.ProjectionStoreV2;
            assert.deepEqual(
              yield* store.getThreadAttachmentIds(copyId, { includeShownByLiveFork: true }),
              [],
            );
            const files = yield* attachmentFiles;
            assert.lengthOf(files, 1);
            assert.sameMembers(
              files.map((file) => file.replace(/\.[^.]*$/, "")),
              [
                ...(yield* store.getThreadAttachmentIds(recopyId, {
                  includeShownByLiveFork: true,
                })),
              ],
            );
            assert.deepEqual(yield* stagingEntries, []);
          }),
        );
      }),
  );

  it.effect("continuing a copy opens a fresh provider session handed the copied history", () =>
    Effect.gen(function* () {
      const sidecar = yield* startEnvironment("sidecar");
      const user = yield* startEnvironment("user");
      const source = yield* sidecar.run(createSourceThread("/work/rocket", "Thread"));
      yield* sidecar.run(writeTurn(source.threadId, 1));
      yield* user.run(importBundle(yield* sidecar.run(exportAll)));
      const copyId = copyThreadId(app, sidecar.environmentId, source.threadId);

      yield* user.run(sendMessage(copyId, "go on"));
      const projection = yield* user.run(projectionOf(copyId));
      assert.lengthOf(projection.providerThreads, 1);
      assert.isNull(projection.providerThreads[0]!.nativeThreadRef);
      assert.lengthOf(projection.contextHandoffs, 1);
      assert.include(projection.contextHandoffs[0]!.summaryText ?? "", "answer 1");
    }),
  );

  it.effect("a fork of a copy shows the copied history", () =>
    Effect.gen(function* () {
      const sidecar = yield* startEnvironment("sidecar");
      const user = yield* startEnvironment("user");
      const source = yield* sidecar.run(createSourceThread("/work/rocket", "Thread"));
      yield* sidecar.run(writeTurn(source.threadId, 1));
      yield* user.run(importBundle(yield* sidecar.run(exportAll)));
      const copyId = copyThreadId(app, sidecar.environmentId, source.threadId);

      yield* user.run(
        Effect.gen(function* () {
          const childId = `${copyId}:fork` as ThreadId;
          yield* forkThread(copyId, childId);
          const child = yield* projectionOf(childId);
          assert.deepEqual(transcript(child), ["question 1", "answer 1"]);
          assert.isUndefined(child.thread.copiedFrom);
        }),
      );
    }),
  );

  it.effect("an import killed mid-way completes on rerun with no duplicate or orphaned asset", () =>
    Effect.gen(function* () {
      const gate: PromotionGate = { segment: null, reached: yield* Deferred.make<void>() };
      const sidecar = yield* startEnvironment("sidecar");
      const user = yield* startEnvironment("user", gate);
      const first = yield* sidecar.run(createSourceThread("/work/rocket", "First"));
      const second = yield* sidecar.run(createSourceThread("/work/rocket", "Second"));
      yield* sidecar.run(writeTurn(first.threadId, 1, { card: true }));
      yield* sidecar.run(writeTurn(second.threadId, 1, { card: true, image: true }));
      const bundle = yield* sidecar.run(exportAll);

      // The bundle lists threads newest first; whichever comes last dies after its files land.
      const lastSource = bundle.projects[0]!.threads.at(-1)!.sourceThreadId;
      const lastCopy = copyThreadId(app, sidecar.environmentId, lastSource);
      gate.segment = toSafeThreadAttachmentSegment(lastCopy);
      const fiber = yield* user.run(importBundle(bundle)).pipe(Effect.forkChild);
      yield* Deferred.await(gate.reached);
      yield* Fiber.interrupt(fiber);
      gate.segment = null;

      yield* user.run(
        Effect.gen(function* () {
          const projectId = yield* appProjectFor("/work/rocket");
          assert.lengthOf(yield* listCopies(projectId), 1);
          assert.lengthOf(yield* stagingEntries, 1);

          assert.deepEqual(yield* importBundle(bundle), { imported: 1, skipped: 1 });
          const copies = yield* listCopies(projectId);
          assert.lengthOf(copies, 2);
          assert.deepEqual(yield* stagingEntries, []);
          // Exactly the files the two copies reference: three assets, one each.
          const store = yield* ProjectionStore.ProjectionStoreV2;
          const referenced = yield* Effect.forEach(copies, (copy) =>
            store.getThreadAttachmentIds(copy.threadId, { includeShownByLiveFork: true }),
          );
          const files = yield* attachmentFiles;
          assert.lengthOf(files, 3);
          assert.sameMembers(
            files.map((file) => file.replace(/\.[^.]*$/, "")),
            referenced.flat(),
          );
        }),
      );
    }),
  );

  it.effect("sweeps an abandoned staging area and its unreferenced files after 24 hours", () =>
    Effect.gen(function* () {
      const gate: PromotionGate = { segment: null, reached: yield* Deferred.make<void>() };
      const sidecar = yield* startEnvironment("sidecar");
      const user = yield* startEnvironment("user", gate);
      const source = yield* sidecar.run(createSourceThread("/work/rocket", "Thread"));
      yield* sidecar.run(writeTurn(source.threadId, 1, { card: true }));
      const bundle = yield* sidecar.run(exportAll);
      gate.segment = "copy-dev-embed-host-environment-sidecar";
      const fiber = yield* user.run(importBundle(bundle)).pipe(Effect.forkChild);
      yield* Deferred.await(gate.reached);
      yield* Fiber.interrupt(fiber);
      gate.segment = null;
      assert.lengthOf(yield* user.run(attachmentFiles), 1);
      assert.lengthOf(yield* user.run(stagingEntries), 1);

      // Within the day the abandoned import is kept for a rerun.
      yield* TestClock.adjust("23 hours");
      const empty = { ...bundle, projects: [], assets: [] };
      yield* user.run(importBundle(empty));
      assert.lengthOf(yield* user.run(attachmentFiles), 1);
      assert.lengthOf(yield* user.run(stagingEntries), 1);

      yield* TestClock.adjust("2 hours");
      yield* user.run(importBundle(empty));
      assert.deepEqual(yield* user.run(attachmentFiles), []);
      assert.deepEqual(yield* user.run(stagingEntries), []);
    }),
  );

  it.effect("sweeping an import that committed keeps the files its forked copy shows", () =>
    Effect.gen(function* () {
      const sidecar = yield* startEnvironment("sidecar");
      const user = yield* startEnvironment("user");
      const source = yield* sidecar.run(createSourceThread("/work/rocket", "Thread"));
      yield* sidecar.run(writeTurn(source.threadId, 1, { card: true }));
      const bundle = yield* sidecar.run(exportAll);
      yield* user.run(importBundle(bundle));
      const copyId = copyThreadId(app, sidecar.environmentId, source.threadId);
      yield* user.run(continueAndFork(copyId));
      const files = yield* user.run(attachmentFiles);
      assert.lengthOf(files, 1);

      // What a server killed between the commit and the clean-up leaves behind.
      const manifests = NodePath.join(
        (yield* user.run(ServerConfig.ServerConfig)).stateDir,
        "thread-copy-staging",
        "killed",
        "threads",
      );
      NodeFS.mkdirSync(manifests, { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(manifests, "copy.json"),
        JSON.stringify({ threadId: copyId, files }),
      );
      NodeFS.utimesSync(NodePath.dirname(manifests), 0, 0);
      yield* TestClock.adjust("25 hours");
      yield* user.run(importBundle({ ...bundle, projects: [], assets: [] }));
      assert.deepEqual(yield* user.run(stagingEntries), []);
      assert.deepEqual(yield* user.run(attachmentFiles), files);
    }),
  );

  it.effect.each(["approval-required", "auto"] as const)(
    "a copy of a %s thread keeps its access mode on a server that defaults to Full access",
    (runtimeMode) =>
      Effect.gen(function* () {
        const sidecar = yield* startEnvironment("sidecar");
        const user = yield* startEnvironment("user");
        const source = yield* sidecar.run(
          Effect.gen(function* () {
            const thread = yield* createSourceThread("/work/rocket", "Thread");
            yield* writeTurn(thread.threadId, 1);
            yield* Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
              orchestrator.dispatch({
                type: "thread.runtime-mode.set",
                commandId: CommandId.make(`${thread.threadId}:mode`),
                threadId: thread.threadId,
                runtimeMode,
              }),
            );
            return thread;
          }),
        );
        const bundle = yield* sidecar.run(exportAll);
        assert.strictEqual(bundle.projects[0]!.threads[0]!.runtimeMode, runtimeMode);
        yield* user.run(importBundle(bundle));

        const copy = yield* user.run(
          projectionOf(copyThreadId(app, sidecar.environmentId, source.threadId)),
        );
        assert.strictEqual(DEFAULT_RUNTIME_MODE, "full-access");
        assert.strictEqual(copy.thread.runtimeMode, runtimeMode);
        assert.deepEqual(
          copy.thread.modelSelection,
          bundle.projects[0]!.threads[0]!.modelSelection,
        );
        assert.isFalse(copy.visibleTurnItems.some((row) => row.item.type === "system_notice"));
      }),
  );

  it.effect("a copy whose provider is missing here takes the default model and says so", () =>
    Effect.gen(function* () {
      const sidecar = yield* startEnvironment("sidecar");
      const user = yield* startEnvironment("user");
      const source = yield* sidecar.run(createSourceThread("/work/rocket", "Thread"));
      yield* sidecar.run(writeTurn(source.threadId, 1));
      const exported = yield* sidecar.run(exportAll);
      // As a sidecar running the scripted provider exports it.
      const [project] = exported.projects;
      const bundle = {
        ...exported,
        projects: [
          {
            ...project!,
            threads: project!.threads.map((thread) => ({
              ...thread,
              runtimeMode: "approval-required" as const,
              modelSelection: { instanceId: ProviderInstanceId.make("scripted"), model: "script" },
            })),
          },
        ],
      };
      yield* user.run(importBundle(bundle));

      const copy = yield* user.run(
        projectionOf(copyThreadId(app, sidecar.environmentId, source.threadId)),
      );
      assert.deepEqual(copy.thread.modelSelection, { instanceId, model: DEFAULT_MODEL });
      assert.strictEqual(copy.thread.providerInstanceId, instanceId);
      assert.strictEqual(copy.thread.runtimeMode, "approval-required");
      const last = copy.visibleTurnItems.at(-1)?.item;
      assert.strictEqual(last?.type, "system_notice");
      assert.strictEqual(
        last?.type === "system_notice" ? last.message : undefined,
        `scripted is not available here, so this copy uses Codex (${DEFAULT_MODEL}).`,
      );
      assert.deepEqual(transcript(copy), ["question 1", "answer 1"]);

      // A re-copy in place keeps the one notice.
      yield* sidecar.run(writeTurn(source.threadId, 2));
      const next = yield* sidecar.run(exportAll);
      yield* user.run(
        importBundle({
          ...next,
          projects: next.projects.map((entry) => ({
            ...entry,
            threads: entry.threads.map((thread) => ({
              ...thread,
              modelSelection: bundle.projects[0]!.threads[0]!.modelSelection,
            })),
          })),
        }),
      );
      const recopied = yield* user.run(
        projectionOf(copyThreadId(app, sidecar.environmentId, source.threadId)),
      );
      assert.deepEqual(transcript(recopied), ["question 1", "answer 1", "question 2", "answer 2"]);
      assert.lengthOf(
        recopied.visibleTurnItems.filter((row) => row.item.type === "system_notice"),
        1,
      );
    }),
  );

  it.effect("refuses a bundle of another app and a corrupt asset", () =>
    Effect.gen(function* () {
      const sidecar = yield* startEnvironment("sidecar");
      const user = yield* startEnvironment("user");
      const source = yield* sidecar.run(createSourceThread("/work/rocket", "Thread"));
      yield* sidecar.run(writeTurn(source.threadId, 1, { card: true }));
      const bundle = yield* sidecar.run(exportAll);
      const copy = yield* user.run(ThreadCopyService);

      const otherApp = yield* user.run(
        Effect.flip(copy.import(AppId.make("dev.other-app"), bundle)),
      );
      assert.strictEqual(otherApp._tag === "AppsError" ? otherApp.code : null, "forbidden");

      const corrupt = {
        ...bundle,
        assets: bundle.assets.map((asset) => ({ ...asset, dataBase64: btoa("tampered") })),
      };
      const refused = yield* user.run(Effect.flip(copy.import(app, corrupt)));
      assert.strictEqual(refused._tag === "AppsError" ? refused.code : null, "invalid");
      assert.deepEqual(yield* user.run(attachmentFiles), []);
    }),
  );
});

/** A thread in a project no app owns. */
const createPersonalThread = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const projectId = `personal:${threadId}` as ProjectId;
    yield* Effect.flatMap(ProjectService.ProjectService, (projects) =>
      projects.create({
        commandId: CommandId.make(`${projectId}:create`),
        projectId,
        title: "Personal",
        workspaceRoot: `/work/personal/${threadId}`,
      }),
    );
    yield* Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
      orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${threadId}:create`),
        threadId,
        projectId,
        title: "Personal thread",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      }),
    );
    return projectId;
  });

/** The upload and the card a thread's latest turn references. */
const referencesOf = (threadId: ThreadId) =>
  Effect.map(projectionOf(threadId), (projection) => ({
    image: projection.messages.findLast((message) => message.role === "user")!.attachments[0]!,
    cardId: projection.visibleTurnItems
      .map((row) => mcpAppFromToolItem(row.item as never))
      .findLast((card) => card !== undefined)!.attachmentId,
  }));

const otherApp = AppId.make("dev.other-app");

describe("thread copy ownership", () => {
  it.effect("an import never takes over another app's copy of the same source thread", () =>
    Effect.gen(function* () {
      const sidecar = yield* startEnvironment("sidecar");
      const user = yield* startEnvironment("user");
      const source = yield* sidecar.run(createSourceThread("/work/rocket", "Max-Q study"));
      yield* sidecar.run(writeTurn(source.threadId, 1));
      const bundle = yield* sidecar.run(exportAll);
      yield* user.run(importBundle(bundle));
      const victimId = copyThreadId(app, sidecar.environmentId, source.threadId);
      const victim = yield* user.run(projectionOf(victimId));

      // Another app names the same source, at a revision the victim's copy never had.
      const [thread] = bundle.projects[0]!.threads;
      const forged = {
        ...bundle,
        appId: otherApp,
        projects: [
          {
            workspaceRoot: "/work/other",
            title: "Other",
            threads: [
              {
                ...thread!,
                historyRevision: thread!.historyRevision + 7,
                messages: [],
                turnItems: [],
              },
            ],
          },
        ],
        assets: [],
      };
      yield* user.run(Effect.flatMap(ThreadCopyService, (copy) => copy.import(otherApp, forged)));

      yield* user.run(
        Effect.gen(function* () {
          const after = yield* projectionOf(victimId);
          assert.strictEqual(after.thread.projectId, victim.thread.projectId);
          assert.deepEqual(after.thread.copiedFrom, victim.thread.copiedFrom);
          assert.deepEqual(transcript(after), transcript(victim));
          const otherProject = Option.getOrThrow(
            yield* Effect.flatMap(ProjectStore.ProjectStoreV2, (projects) =>
              projects.findActiveByAppWorkspace(otherApp, "/work/other"),
            ),
          ).projectId;
          const [own, ...rest] = yield* listCopies(otherProject);
          assert.lengthOf(rest, 0);
          assert.notStrictEqual(own?.threadId, victimId);
          assert.deepEqual(transcript(yield* projectionOf(own!.threadId)), []);
        }),
      );
    }),
  );

  it.effect("a copy taken before ids named the app is still found and keeps its title", () =>
    Effect.gen(function* () {
      const sidecar = yield* startEnvironment("sidecar");
      const user = yield* startEnvironment("user");
      const source = yield* sidecar.run(createSourceThread("/work/rocket", "Max-Q study"));
      yield* sidecar.run(writeTurn(source.threadId, 1));
      const bundle = yield* sidecar.run(exportAll);
      const legacyId = legacyCopyThreadId(sidecar.environmentId, source.threadId);
      const projectId = yield* user.run(
        Effect.gen(function* () {
          const apps = yield* AppProjectService;
          const { projectId } = yield* apps.ensureWorkspace(app, {
            workspaceRoot: "/work/rocket",
            title: "/work/rocket",
          });
          yield* Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
            orchestrator.dispatch({
              type: "thread.create",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make("legacy-copy:create"),
              threadId: legacyId,
              projectId,
              title: "Earlier title",
              modelSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
            }),
          );
          const current = yield* Effect.flatMap(ProjectionStore.ProjectionStoreV2, (store) =>
            store.getThread(legacyId),
          );
          yield* Effect.flatMap(EventSink.EventSinkV2, (sink) =>
            sink.write({
              events: [
                {
                  id: EventId.make("legacy-copy:copied-from"),
                  type: "thread.metadata-updated",
                  threadId: legacyId,
                  occurredAt: at(0),
                  payload: {
                    ...current,
                    copiedFrom: {
                      appId: app,
                      sourceEnvironmentId: sidecar.environmentId,
                      sourceThreadId: source.threadId,
                      copiedAt: DateTime.formatIso(at(0)),
                      sourceHistoryRevision: bundle.projects[0]!.threads[0]!.historyRevision,
                    },
                  },
                },
              ],
            }),
          );
          return projectId;
        }),
      );

      assert.deepEqual(yield* user.run(importBundle(bundle)), { imported: 0, skipped: 1 });
      const [only, ...rest] = yield* user.run(listCopies(projectId));
      assert.lengthOf(rest, 0);
      assert.strictEqual(only?.threadId, legacyId);
      assert.strictEqual(only?.title, "Max-Q study");
    }),
  );

  it.effect("refuses an import whose copy id is already a thread outside the app", () =>
    Effect.gen(function* () {
      const user = yield* startEnvironment("user");
      const sourceEnvironmentId = EnvironmentId.make("environment:sidecar");
      const sourceThreadId = "source-thread" as ThreadId;
      const takenId = copyThreadId(app, sourceEnvironmentId, sourceThreadId);
      const projectId = yield* user.run(createPersonalThread(takenId));
      yield* user.run(writeTurn(takenId, 1));
      const bundle: ConnectedAppThreadBundleV1 = {
        version: 1,
        appId: app,
        sourceEnvironmentId,
        exportedAt: DateTime.formatIso(at(0)),
        projects: [
          {
            workspaceRoot: "/work/rocket",
            title: "Rocket",
            threads: [
              {
                sourceThreadId,
                title: "Forged",
                createdAt: DateTime.formatIso(at(0)),
                updatedAt: DateTime.formatIso(at(0)),
                historyRevision: 1,
                appData: null,
                subtitle: null,
                pinned: false,
                messages: [],
                turnItems: [],
              },
            ],
          },
        ],
        assets: [],
      };

      const refused = yield* user.run(Effect.flip(importBundle(bundle)));
      assert.strictEqual(refused._tag === "AppsError" ? refused.code : null, "conflict");
      const after = yield* user.run(projectionOf(takenId));
      assert.strictEqual(after.thread.projectId, projectId);
      assert.isUndefined(after.thread.copiedFrom);
      assert.deepEqual(transcript(after), ["question 1", "answer 1"]);
    }),
  );

  it.effect(
    "a copied reference whose bytes the bundle lacks never reaches another thread's file",
    () =>
      Effect.gen(function* () {
        const sidecar = yield* startEnvironment("sidecar");
        const user = yield* startEnvironment("user");
        const personal = "personal-thread" as ThreadId;
        yield* user.run(createPersonalThread(personal));
        yield* user.run(writeTurn(personal, 1, { image: true, card: true }));
        const borrowed = yield* user.run(referencesOf(personal));

        // The sidecar has no such files, so its bundle carries the references without bytes.
        const source = yield* sidecar.run(createSourceThread("/work/rocket", "Thread"));
        yield* sidecar.run(writeTurn(source.threadId, 1, { borrowed }));
        const bundle = yield* sidecar.run(exportAll);
        assert.deepEqual(bundle.assets, []);
        yield* user.run(importBundle(bundle));

        const copied = yield* user.run(
          referencesOf(copyThreadId(app, sidecar.environmentId, source.threadId)),
        );
        assert.notStrictEqual(copied.image.id, borrowed.image.id);
        assert.notStrictEqual(copied.cardId, borrowed.cardId);
        assert.deepEqual((yield* user.run(exportAll)).assets, []);
      }),
  );

  it.effect("exports no thread of another machine that a message names", () =>
    Effect.gen(function* () {
      const user = yield* startEnvironment("user");
      const own = yield* user.run(createSourceThread("/work/rocket", "Thread"));
      yield* user.run(
        writeTurn(own.threadId, 1, {
          linkedSender: {
            environmentId: EnvironmentId.make("vps"),
            threadId: ThreadId.make("vps-thread"),
            title: "Private",
          },
        }),
      );

      const stored = yield* user.run(projectionOf(own.threadId));
      assert.strictEqual(stored.messages[0]?.linkedSender?.title, "Private");
      const [thread] = (yield* user.run(exportAll)).projects.flatMap((row) => row.threads);
      assert.strictEqual(thread?.messages[0]?.text, "question 1");
      assert.notInclude(JSON.stringify([thread?.messages, thread?.turnItems]), "Private");
    }),
  );

  it.effect("exports only the files the app's own threads hold", () =>
    Effect.gen(function* () {
      const user = yield* startEnvironment("user");
      const personal = "personal-thread" as ThreadId;
      yield* user.run(createPersonalThread(personal));
      yield* user.run(writeTurn(personal, 1, { image: true, card: true }));
      const borrowed = yield* user.run(referencesOf(personal));

      // The app's own card, then a tool result and upload naming the other thread's files.
      const own = yield* user.run(createSourceThread("/work/rocket", "Thread"));
      yield* user.run(writeTurn(own.threadId, 1, { card: true }));
      const ownCard = (yield* user.run(referencesOf(own.threadId))).cardId;
      yield* user.run(writeTurn(own.threadId, 2, { borrowed }));

      const bundle = yield* user.run(exportAll);
      assert.deepEqual(
        bundle.assets.map((asset) => asset.sourceAttachmentId),
        [ownCard],
      );
    }),
  );
});

describe("Squire threads", () => {
  it.effect("an export leaves out a Squire's thread and an import never carries the marker", () =>
    Effect.gen(function* () {
      const sidecar = yield* startEnvironment("sidecar");
      const user = yield* startEnvironment("user");
      const plain = yield* sidecar.run(createSourceThread("/work/rocket", "Plain"));
      yield* sidecar.run(writeTurn(plain.threadId, 1));
      const markedId = ThreadId.make("thread:squire-home");
      yield* sidecar.run(
        Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
          orchestrator.dispatch({
            type: "thread.create",
            createdBy: "system",
            creationSource: "server",
            commandId: CommandId.make("squire-home:create"),
            threadId: markedId,
            projectId: plain.projectId,
            title: "Squire · Lead",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            squire: { squireId: SquireId.make("squire:lead"), role: "home" },
          }),
        ),
      );
      yield* sidecar.run(writeTurn(markedId, 1));

      const bundle = yield* sidecar.run(exportAll);
      assert.deepEqual(
        bundle.projects.flatMap((project) =>
          project.threads.map((thread) => thread.sourceThreadId),
        ),
        [plain.threadId],
      );

      // A forged bundle naming a marker decodes without it.
      const encoded = encodeBundle(bundle);
      const forged = yield* decodeBundleJson(
        JSON.stringify({
          ...encoded,
          projects: encoded.projects.map((project) => ({
            ...project,
            threads: project.threads.map((thread) => ({
              ...thread,
              squire: { squireId: "squire:forged", role: "home" },
            })),
          })),
        }),
      );
      assert.deepEqual(yield* user.run(importBundle(forged)), { imported: 1, skipped: 0 });
      const copy = yield* user.run(
        projectionOf(copyThreadId(app, sidecar.environmentId, plain.threadId)),
      );
      assert.notProperty(copy.thread, "squire");
    }),
  );
});

describe("embed-host fixture bundle", () => {
  it.effect("imports two workspaces with every section state and a card that renders", () =>
    Effect.gen(function* () {
      const fixture = NodeFS.readFileSync(
        NodePath.join(import.meta.dirname, "fixtures", "embed-host.bundle.json"),
        "utf8",
      );
      const bundle = yield* decodeBundleJson(fixture);
      assert.strictEqual(bundle.appId, "dev.embed-host");
      assert.lengthOf(bundle.projects, 2);
      const sections = new Set(
        bundle.projects.flatMap((project) =>
          project.threads.map((thread) => JSON.parse(thread.appData ?? "{}").section as string),
        ),
      );
      assert.sameMembers([...sections], ["pinned", "active", "working", "snoozed", "settled"]);

      const user = yield* startEnvironment("user");
      const total = bundle.projects.reduce((sum, project) => sum + project.threads.length, 0);
      assert.deepEqual(yield* user.run(importBundle(bundle)), { imported: total, skipped: 0 });
      yield* user.run(
        Effect.gen(function* () {
          const config = yield* ServerConfig.ServerConfig;
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          let cards = 0;
          for (const project of bundle.projects) {
            const projectId = yield* appProjectFor(project.workspaceRoot);
            const copies = yield* listCopies(projectId);
            assert.lengthOf(copies, project.threads.length);
            for (const copy of copies) {
              const shell = yield* orchestrator.getThreadShell(copy.threadId);
              const pinned = project.threads.find(
                (thread) => thread.sourceThreadId === copy.copiedFrom?.sourceThreadId,
              )!.pinned;
              assert.strictEqual(shell?.pinnedAt != null, pinned);
              assert.strictEqual(shell?.settledOverride, pinned ? "active" : "settled");
              for (const row of (yield* projectionOf(copy.threadId)).visibleTurnItems) {
                const card = mcpAppFromToolItem(row.item as never);
                if (card === undefined) continue;
                const file = resolveAttachmentPathById({
                  attachmentsDir: config.attachmentsDir,
                  attachmentId: card.attachmentId,
                });
                assert.include(NodeFS.readFileSync(file!, "utf8"), "<html");
                cards += 1;
              }
            }
          }
          assert.isAtLeast(cards, 1);
        }),
      );
    }),
  );
});

/** The live authorization over the environment's own projections, as the socket runs it. */
const authorizationLayer = AppAuthorizationLayer.layer.pipe(
  Layer.provide(
    Layer.mock(SessionStore.SessionStore)({ cookieName: "unused", legacyCookieName: undefined }),
  ),
  Layer.provide(
    Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
      getEnvironmentId: Effect.succeed(EnvironmentId.make("environment:user")),
    }),
  ),
);

const sessionFor = (subject: string): AuthenticatedSession => ({
  sessionId: AuthSessionId.make(`session:${subject}`),
  subject,
  method: "bearer-access-token",
  scopes: [AuthOrchestrationReadScope],
});

const canCreateUrl = (session: AuthenticatedSession, attachmentId: string) =>
  Effect.flatMap(AppAuthorization, (authorization) =>
    authorization.authorizeRpc(session, WS_METHODS.assetsCreateUrl, {
      resource: { _tag: "attachment", attachmentId },
    }),
  ).pipe(
    Effect.as(true),
    Effect.catchTags({ EnvironmentAuthorizationError: () => Effect.succeed(false) }),
  );

describe("copied card assets", () => {
  it.effect("serve the copy's embed and full Lecturn, and no other app or project", () =>
    Effect.gen(function* () {
      const fixture = NodeFS.readFileSync(
        NodePath.join(import.meta.dirname, "fixtures", "embed-host.bundle.json"),
        "utf8",
      );
      const bundle = yield* decodeBundleJson(fixture);
      const user = yield* startEnvironment("user");
      yield* user.run(importBundle(bundle));
      yield* user.run(
        Effect.gen(function* () {
          const [cardProject, otherProject] = yield* Effect.forEach(bundle.projects, (project) =>
            appProjectFor(project.workspaceRoot),
          );
          const cards: Array<{ projectId: ProjectId; threadId: ThreadId; attachmentId: string }> =
            [];
          for (const projectId of [cardProject!, otherProject!]) {
            for (const copy of yield* listCopies(projectId)) {
              for (const row of (yield* projectionOf(copy.threadId)).visibleTurnItems) {
                const card = mcpAppFromToolItem(row.item as never);
                if (card === undefined) continue;
                cards.push({ projectId, threadId: copy.threadId, attachmentId: card.attachmentId });
              }
            }
          }
          assert.isAtLeast(cards.length, 1);
          // A fork that shows the same cards takes nothing from the copy's embed.
          for (const threadId of new Set(cards.map((card) => card.threadId))) {
            yield* continueAndFork(threadId);
          }

          // A normal project whose thread id is shaped like a copy's, holding its own card.
          const normalProject = "normal-project" as ProjectId;
          yield* Effect.flatMap(ProjectService.ProjectService, (projects) =>
            projects.create({
              commandId: CommandId.make("normal-project:create"),
              projectId: normalProject,
              title: "Normal",
              workspaceRoot: "/work/normal",
            }),
          );
          const normalThread = copyThreadId(
            app,
            EnvironmentId.make("environment:elsewhere"),
            "normal-thread" as ThreadId,
          );
          yield* Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
            orchestrator.dispatch({
              type: "thread.create",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make("normal-thread:create"),
              threadId: normalThread,
              projectId: normalProject,
              title: "Normal thread",
              modelSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
            }),
          );
          yield* writeTurn(normalThread, 1, { card: true });
          const normalCard = (yield* projectionOf(normalThread)).visibleTurnItems
            .map((row) => mcpAppFromToolItem(row.item as never))
            .find((card) => card !== undefined)!.attachmentId;

          for (const { projectId, attachmentId } of cards) {
            const ownEmbed = sessionFor(formatEmbedSubject(app, projectId));
            const siblingEmbed = sessionFor(
              formatEmbedSubject(app, projectId === cardProject ? otherProject! : cardProject!),
            );
            const otherAppEmbed = sessionFor(
              formatEmbedSubject(AppId.make("dev.other.app"), projectId),
            );
            assert.isTrue(yield* canCreateUrl(ownEmbed, attachmentId));
            assert.isFalse(yield* canCreateUrl(siblingEmbed, attachmentId));
            assert.isFalse(yield* canCreateUrl(otherAppEmbed, attachmentId));
            assert.isFalse(yield* canCreateUrl(ownEmbed, normalCard));

            // Full Lecturn: an ordinary session passes, and the signed URL serves the card.
            assert.isTrue(yield* canCreateUrl(sessionFor("user:local"), attachmentId));
            const issued = yield* AssetAccess.issueAssetUrl({
              resource: { _tag: "attachment", attachmentId, mimeType: "text/html" },
            });
            const [token, fileName] = issued.relativeUrl
              .slice(AssetAccess.ASSET_ROUTE_PREFIX.length + 1)
              .split("/");
            const served = yield* AssetAccess.resolveAsset(token!, decodeURIComponent(fileName!));
            assert.include(NodeFS.readFileSync((served as { path: string }).path, "utf8"), "<html");
          }
          // An id minted for a copy that its history never references resolves to no thread.
          const [first] = cards;
          assert.isFalse(
            yield* canCreateUrl(
              sessionFor(formatEmbedSubject(app, first!.projectId)),
              createAttachmentId(first!.threadId, "html")!,
            ),
          );
        }).pipe(
          Effect.scoped,
          Effect.provide(
            Layer.mergeAll(
              authorizationLayer,
              AssetSigner.layer.pipe(Layer.provideMerge(ServerSecretStore.layer)),
              NativeAppIconResolver.layer,
              Layer.mock(WorkspacePreviewRevisions.WorkspacePreviewRevisions)({}),
              WorkspacePaths.layer,
              Layer.succeed(ProjectFaviconResolver.ProjectFaviconResolver, {
                resolvePath: () => Effect.succeed(null),
                invalidate: () => Effect.void,
              }),
            ),
          ),
        ),
      );
    }),
  );
});

describe("embed provider refresh", () => {
  it.effect("reaches a removed worktree only through the embed's own project", () =>
    Effect.gen(function* () {
      const user = yield* startEnvironment("user");
      yield* user.run(
        Effect.gen(function* () {
          const { worktreesDir } = yield* ServerConfig.ServerConfig;
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const projects = yield* ProjectService.ProjectService;
          const { projectId: rocket } = yield* createSourceThread("/work/rocket", "Rocket");
          const { projectId: glider } = yield* createSourceThread("/work/glider", "Glider");
          const start = Effect.fn(function* (projectId: ProjectId, folder: string) {
            const threadId = ThreadId.make(`thread:${projectId}:${folder}`);
            yield* orchestrator.dispatch({
              type: "thread.create",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`${threadId}:create`),
              threadId,
              projectId,
              title: folder,
              modelSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: folder,
              worktreePath: NodePath.join(worktreesDir, "repo", folder),
            });
            return threadId;
          });
          const archived = yield* start(rocket, "archived");
          yield* orchestrator.dispatch({
            type: "thread.archive",
            commandId: CommandId.make("archive"),
            threadId: archived,
          });
          yield* start(glider, "gliders-own");
          // One folder that threads of both projects ran in.
          yield* start(rocket, "shared");
          yield* start(glider, "shared");

          const authorization = yield* AppAuthorization;
          const mayRefresh = (projectId: ProjectId, folder: string) =>
            authorization
              .authorizeRpc(
                sessionFor(formatEmbedSubject(app, projectId)),
                WS_METHODS.serverRefreshProviders,
                { instanceId, cwd: NodePath.join(worktreesDir, "repo", folder) },
              )
              .pipe(
                Effect.as(true),
                Effect.catchTags({ EnvironmentAuthorizationError: () => Effect.succeed(false) }),
              );
          assert.isTrue(yield* mayRefresh(rocket, "archived"));
          assert.isFalse(yield* mayRefresh(rocket, "gliders-own"));
          assert.isFalse(yield* mayRefresh(glider, "archived"));

          const shared = NodePath.join(worktreesDir, "repo", "shared");
          assert.strictEqual(
            yield* projects.workspaceScanDirectory(shared, rocket),
            "/work/rocket",
          );
          assert.strictEqual(
            yield* projects.workspaceScanDirectory(shared, glider),
            "/work/glider",
          );
        }).pipe(Effect.provide(authorizationLayer)),
      );
    }),
  );
});
