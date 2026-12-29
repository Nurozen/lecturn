import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  AppId,
  EnvironmentId,
  OrchestratorMcpFailure,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationProjectShell,
  type OrchestrationV2ThreadShell,
} from "@lecturn/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { McpSchema, McpServer, Tool, Toolkit } from "effect/ai";

import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpToolAccess from "./McpToolAccess.ts";
import { idleThreadProjection, liveThreadShell } from "./McpToolAccess.testkit.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";
import {
  assertFullAccess,
  assertTargetWithinLimits,
  readCaller,
  readThread,
  resolveProjectId,
} from "./threadAccess.ts";

const appId = AppId.make("dev.rocketwright.app");
const appProject = ProjectId.make("project:app");
const otherProject = ProjectId.make("project:other");
const appThread = ThreadId.make("thread:app");
const appSibling = ThreadId.make("thread:app-sibling");
const otherThread = ThreadId.make("thread:other");

const inProject = (threadId: ThreadId, projectId: ProjectId): OrchestrationV2ThreadShell => ({
  ...liveThreadShell(threadId),
  projectId,
});

const shells = new Map([
  [appThread, inProject(appThread, appProject)],
  [appSibling, inProject(appSibling, appProject)],
  [otherThread, inProject(otherThread, otherProject)],
]);

const projectShell = (id: ProjectId, bound: boolean) =>
  ({
    id,
    title: id,
    workspaceRoot: `/work/${id}`,
    defaultModelSelection: null,
    scripts: [],
    ...(bound ? { appBinding: { appId, workspaceRoot: `/work/${id}` } } : {}),
  }) as unknown as OrchestrationProjectShell;

const threadsLayer = Layer.mock(ThreadManagement.ThreadManagementService)({
  getThreadShell: (threadId) => Effect.succeed(shells.get(threadId) ?? null),
  getThreadRecords: (threadId) =>
    Effect.succeed(idleThreadProjection(shells.get(threadId) ?? liveThreadShell(threadId))),
  getProjectThreadRecords: ({ threadId }) =>
    Effect.succeed(
      idleThreadProjection(shells.get(threadId) ?? liveThreadShell(threadId)),
    ) as never,
  listProjectThreads: ({ projectId }) =>
    Effect.succeed([...shells.values()].filter((shell) => shell.projectId === projectId)),
  getShellSnapshot: (input) =>
    Effect.succeed({
      threads: [...shells.values()].filter((shell) => input?.threadIds?.includes(shell.id)),
    } as never),
});

const projectsLayer = Layer.mock(ProjectService.ProjectService)({
  getShell: (projectId) => Effect.succeedSome(projectShell(projectId, projectId === appProject)),
  getById: (projectId) =>
    Effect.succeedSome({ ...projectShell(projectId, projectId === appProject), deletedAt: null }),
});

const threadScope = (threadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment"),
  requestNamespace: `provider:${threadId}`,
  thread: {
    threadId,
    providerSessionId: `provider:${threadId}`,
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["orchestration", "worktree"]),
  issuedAt: 0,
});

const appCaller: McpInvocationContext.McpInvocationScope = {
  ...threadScope(appThread),
  capabilities: new Set(["orchestration", "worktree", "app"]),
  app: { appId, projectId: appProject },
};
const plainCaller = threadScope(otherThread);

const outcome = <A, R>(effect: Effect.Effect<A, OrchestratorMcpFailure, R>) =>
  effect.pipe(
    Effect.as("ok"),
    Effect.catchTags({ OrchestratorMcpFailure: (failure) => Effect.succeed(failure.code) }),
  );

const asCaller = (scope: McpInvocationContext.McpInvocationScope) =>
  Effect.provide(
    Layer.mergeAll(threadsLayer, Layer.succeed(McpInvocationContext.McpInvocationContext, scope)),
  );

describe("thread access for a connected app's thread", () => {
  // Lecturn (D72): the bare-uuid hint must not confirm a thread outside the app's project.
  it.effect("hints an mcp: thread only within the caller's reach", () =>
    Effect.gen(function* () {
      const bareAppMcp = ThreadId.make("7a1c2e3f-0b4d-4e5f-8a9b-0c1d2e3f4a5b");
      const bareOtherMcp = ThreadId.make("9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d");
      const mcpShells = new Map([
        [`mcp:${bareAppMcp}`, inProject(ThreadId.make(`mcp:${bareAppMcp}`), appProject)],
        [`mcp:${bareOtherMcp}`, inProject(ThreadId.make(`mcp:${bareOtherMcp}`), otherProject)],
      ]);
      const mcpThreads = Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: (threadId) =>
          Effect.succeed(shells.get(threadId) ?? mcpShells.get(threadId) ?? null),
      });
      const message = (threadId: ThreadId, scope: McpInvocationContext.McpInvocationScope) =>
        readThread(threadId).pipe(
          Effect.as(""),
          Effect.catchTags({
            OrchestratorMcpFailure: (failure) => Effect.succeed(failure.message),
          }),
          Effect.provide(
            Layer.mergeAll(
              mcpThreads,
              Layer.succeed(McpInvocationContext.McpInvocationContext, scope),
            ),
          ),
        );
      expect(yield* message(bareAppMcp, appCaller)).toContain(`mcp:${bareAppMcp}`);
      expect(yield* message(bareOtherMcp, appCaller)).toBe("The thread was not found.");
      expect(yield* message(bareOtherMcp, plainCaller)).toContain(`mcp:${bareOtherMcp}`);
    }),
  );

  it.effect("reads threads of its own project only", () =>
    Effect.gen(function* () {
      expect(yield* outcome(readThread(appSibling)).pipe(asCaller(appCaller))).toBe("ok");
      expect(yield* outcome(readThread()).pipe(asCaller(appCaller))).toBe("ok");
      expect(yield* outcome(readThread(otherThread)).pipe(asCaller(appCaller))).toBe(
        "capability_denied",
      );
      expect(yield* outcome(readThread(appSibling)).pipe(asCaller(plainCaller))).toBe("ok");
    }),
  );

  it.effect("resolves no project but its own", () =>
    Effect.gen(function* () {
      const resolve = (projectId: ProjectId | undefined) =>
        readCaller().pipe(Effect.flatMap((context) => resolveProjectId(context, projectId)));
      expect(yield* resolve(undefined).pipe(asCaller(appCaller))).toBe(appProject);
      expect(yield* resolve(appProject).pipe(asCaller(appCaller))).toBe(appProject);
      expect(yield* outcome(resolve(otherProject)).pipe(asCaller(appCaller))).toBe(
        "capability_denied",
      );
      expect(yield* resolve(appProject).pipe(asCaller(plainCaller))).toBe(appProject);
    }),
  );

  it.effect("never changes projects or environment settings, even in full access", () =>
    Effect.gen(function* () {
      const check = readCaller().pipe(Effect.flatMap((context) => assertFullAccess(context, "")));
      expect(yield* outcome(check).pipe(asCaller(appCaller))).toBe("capability_denied");
      expect(yield* outcome(check).pipe(asCaller(plainCaller))).toBe("ok");
    }),
  );
});

const probe = {
  success: Schema.Struct({ ran: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagement.ThreadManagementService,
  ],
};
const ProbeToolkit = Toolkit.make(
  Tool.make("writes_threads", { ...probe, parameters: Schema.Struct({ threadId: ThreadId }) }),
);
const probeServer = McpHttpServer.toolkitRegistration(
  ProbeToolkit,
  McpToolAccess.toLayer(ProbeToolkit, {
    writes_threads: McpToolAccess.writesThreads(
      (input) => [input.threadId],
      () => Effect.succeed({ ran: "ok" }),
    ),
  }),
).pipe(Layer.provideMerge(McpHttpServer.layerInProcessMcpServer), Layer.provideMerge(threadsLayer));

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "mcp-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const decodeOutcome = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Union([Schema.Struct({ ran: Schema.String }), Schema.Struct({ code: Schema.String })]),
  ),
);

const callWrite = (scope: McpInvocationContext.McpInvocationScope, threadId: ThreadId) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) =>
      server.callTool({ name: "writes_threads", arguments: { threadId } }),
    ),
    Effect.flatMap(({ content }) =>
      decodeOutcome(content.map((part) => (part.type === "text" ? part.text : "")).join("")),
    ),
    Effect.map((result) => ("code" in result ? result.code : result.ran)),
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provideService(McpSchema.McpServerClient, mcpClient),
  );

describe("thread writes from a connected app's thread", () => {
  it.effect("reach threads of the app's own project only", () =>
    Effect.gen(function* () {
      expect(yield* callWrite(appCaller, appSibling)).toBe("ok");
      expect(yield* callWrite(appCaller, otherThread)).toBe("capability_denied");
      expect(yield* callWrite(plainCaller, appSibling)).toBe("ok");
    }).pipe(Effect.provide(probeServer)),
  );
});

const orchestratorLayer = OrchestratorMcpService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      threadsLayer,
      projectsLayer,
      NodeServices.layer,
      NodeCrypto.layer,
      ServerSettings.layerTest(),
      Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
      Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
        list: () => Effect.succeed([]),
      }),
      Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
      Layer.mock(GitVcsDriver.GitVcsDriver)({}),
      Layer.mock(SecretRequests.SecretRequests)({}),
      Layer.mock(RemoteDelegation.RemoteDelegation)({}),
      Layer.mock(ScheduledTaskService.ScheduledTaskService)({
        list: () => Effect.succeed({ tasks: [] }) as never,
      }),
    ),
  ),
);

describe("orchestrator tools for a connected app's thread", () => {
  it.effect("refuse other projects and name the app in thread summaries", () =>
    Effect.gen(function* () {
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;

      const own = yield* service.listThreads(appCaller, {});
      expect(own.projectId).toBe(appProject);
      expect(own.appId).toBe(appId);
      expect(own.threads.map((thread) => thread.threadId)).toEqual([appThread, appSibling]);
      expect(yield* outcome(service.listThreads(appCaller, { projectId: otherProject }))).toBe(
        "capability_denied",
      );

      // An ordinary thread still lists every project; only app projects carry an appId.
      const fromOther = yield* service.listThreads(plainCaller, { projectId: appProject });
      expect(fromOther.appId).toBe(appId);
      const plain = yield* service.listThreads(plainCaller, {});
      expect("appId" in plain).toBe(false);

      expect(yield* outcome(service.readThread(appCaller, { threadId: otherThread }))).toBe(
        "capability_denied",
      );
      expect(
        yield* outcome(service.sendToThread(appCaller, { threadId: otherThread, message: "hi" })),
      ).toBe("capability_denied");
      expect(
        yield* outcome(service.listScheduledTasks(appCaller, { projectId: otherProject })),
      ).toBe("capability_denied");
      expect(yield* outcome(service.listScheduledTasks(appCaller, {}))).toBe("ok");
    }).pipe(Effect.provide(orchestratorLayer)),
  );
});

const bareId = ThreadId.make("5d0b4a3e-8c1f-4a52-9d37-2f6c7e1b9a04");
const claudeCode: McpInvocationContext.McpClientCaller = {
  sessionId: "thread-access",
  label: "Claude Code",
  access: "full-access",
};
const client: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("environment:thread-access"),
  requestNamespace: "client:thread-access",
  thread: undefined,
  client: claudeCode,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

const linksHint =
  "Thread ids belong to one environment: for a thread on a linked one, find it with `lecturn_environment_links` and pass its `environmentId` to a tool that takes one.";

const readBare = (
  existing: ReadonlyArray<OrchestrationV2ThreadShell | ThreadId>,
  scope: McpInvocationContext.McpInvocationScope = client,
  threadId: ThreadId = bareId,
) => {
  const shells = existing.map((shell) =>
    typeof shell === "string" ? liveThreadShell(shell) : shell,
  );
  return readThread(threadId).pipe(
    Effect.flip,
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provide(
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: (threadId) =>
          Effect.succeed(shells.find((shell) => shell.id === threadId) ?? null),
      }),
    ),
  );
};

it.effect("points a bare uuid at the mcp: thread it belongs to", () =>
  Effect.gen(function* () {
    const error = yield* readBare([ThreadId.make(`mcp:${bareId}`)]);

    expect(error.code).toBe("thread_not_found");
    expect(error.message).toBe(
      `The thread was not found. Did you mean \`mcp:${bareId}\`? ${linksHint}`,
    );
  }),
);

it.effect("tells a caller with linked environments that the thread may be on one of them", () =>
  Effect.gen(function* () {
    const error = yield* readBare([], { ...client, linkedEnvironments: true });

    expect(error.code).toBe("thread_not_found");
    expect(error.message).toContain("lecturn_environment_links");
    expect(error.message).toContain("environmentId");

    const linksOff = yield* readBare([], { ...client, linkedEnvironments: false });
    expect(linksOff.message).toBe("The thread was not found.");
    const peerLink = yield* readBare([], {
      ...client,
      linkedEnvironments: true,
      client: { ...claudeCode, linked: true },
    });
    expect(peerLink.message).toBe("The thread was not found.");

    // A thread a fenced link started may not use this environment's links.
    const fencedThread = ThreadId.make("thread:started-by-fenced-link");
    const fenced = yield* readBare(
      [
        {
          ...liveThreadShell(fencedThread),
          linkOrigin: { sessionId: "peer-session", label: "Laptop", access: "auto" },
        },
      ],
      {
        ...client,
        linkedEnvironments: true,
        client: undefined,
        thread: {
          threadId: fencedThread,
          providerSessionId: "provider-session",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
      },
    );
    expect(fenced.message).toBe("The thread was not found.");
  }),
);

it.effect("points an unencoded delegated-task id at the encoded thread it belongs to", () =>
  Effect.gen(function* () {
    const commandId = `command:mcp:${bareId}:delegate-task:0e7d2c41-6b9a-4f3e-8d15-a2c4b6e8f019`;
    const encoded = ThreadId.make(`thread:delegated-task:${encodeURIComponent(commandId)}`);
    const error = yield* readBare(
      [encoded],
      client,
      ThreadId.make(`thread:delegated-task:${commandId}`),
    );

    expect(error.code).toBe("thread_not_found");
    expect(error.message).toContain(`\`${encoded}\``);
  }),
);

it.effect("identifies the target and effective caller ceiling when a thread write is refused", () =>
  Effect.gen(function* () {
    for (const [runtimeMode, interactionMode, code] of [
      ["approval-required", "default", "runtime_mode_escalation_denied"],
      ["full-access", "plan", "interaction_mode_escalation_denied"],
      ["approval-required", "plan", "runtime_mode_escalation_denied"],
    ] as const) {
      const target = liveThreadShell(bareId, { runtimeMode: "full-access" });
      const error = yield* assertTargetWithinLimits({ runtimeMode, interactionMode }, target).pipe(
        Effect.flip,
      );

      expect(error.code).toBe(code);
      expect(error.message).toContain(bareId);
      expect(error.message).toContain("full-access/default");
      expect(error.message).toContain(`${runtimeMode}/${interactionMode}`);
      expect(error.message).not.toMatch(/child|parent mode/i);
    }
  }),
);
