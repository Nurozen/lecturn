import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProviderInstanceId,
  ProviderInteractionMode,
  RuntimeMode,
  ThreadId,
} from "@lecturn/contracts";
import { McpProviderSessions } from "@lecturn/provider-core/server/McpProviderSessions";
import { MCP_TOOL_EXPOSURE_HEADER } from "@lecturn/provider-core/server/mcpSession";
import * as NodeSqliteClient from "@lecturn/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer, Tool } from "effect/ai";
import { HttpBody, HttpClient, HttpRouter } from "effect/http";

import { AssetSigner } from "../assets/AssetSigner.ts";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { ServerConfig } from "../config.ts";
import { DeviceService } from "../device/DeviceService.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { GitManager } from "../git/GitManager.ts";
import { GitWorkflowService } from "../git/GitWorkflowService.ts";
import { TaskFolders } from "../workspace/TaskFolders.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { TOOL_SEARCH } from "../mcp/McpToolExposure.ts";
import { PreviewAutomationBroker } from "../mcp/PreviewAutomationBroker.ts";
import * as AppToolInterceptor from "../mcp/toolkits/app/AppToolInterceptor.ts";
import { APP_THREAD_TOOLS } from "../mcp/toolkits/app/appThreadTools.ts";
import {
  CLAUDE_PROVIDER,
  makeClaudeQueryOptions,
} from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import { EventSinkV2 } from "../orchestration-v2/EventSink.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { ProviderAdapterRegistryV2 } from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { ThreadIssueService } from "../orchestration-v2/ThreadIssueService.ts";
import { ThreadLaunchService } from "../orchestration-v2/ThreadLaunchService.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ThreadSearch } from "../orchestration-v2/ThreadSearch.ts";
import { PeerForwarding } from "../peer/PeerForwarding.ts";
import { PeerLinkRequests } from "../peer/PeerLinkRequests.ts";
import { PeerLinks } from "../peer/PeerLinks.ts";
import { RemoteDelegation } from "../peer/RemoteDelegation.ts";
import { PreviewManager } from "../preview/Manager.ts";
import { Workflows } from "../workflows/Workflows.ts";
import { PreviewBrowser } from "../preview/PreviewBrowser.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectCloneTracker } from "../project/ProjectCloneTracker.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ProjectSetupScriptRunner } from "../project/ProjectSetupScriptRunner.ts";
import { IssueService } from "../issue/IssueService.ts";
import { PullRequestReviewGuideService } from "../pullRequest/PullRequestReviewGuideService.ts";
import { PullRequestService } from "../pullRequest/PullRequestService.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import { SecretRequests } from "../secrets/SecretRequests.ts";
import { FeedbackStore } from "../feedback/FeedbackStore.ts";
import { AnalyticsService } from "../telemetry/AnalyticsService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { SourceControlRepositoryService } from "../sourceControl/SourceControlRepositoryService.ts";
import { StaveAdmission } from "../stave/StaveAdmission.ts";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import { VcsStatusBroadcaster } from "../vcs/VcsStatusBroadcaster.ts";
import { buildCodexAdditionalContext } from "./CodexDeveloperInstructions.ts";
import { DocumentText } from "./DocumentText.ts";
import { EnvironmentThemeService } from "../environmentTheme.ts";
import { ProviderRegistry } from "./ProviderRegistry.ts";
import { LECTURN_MCP_READING_TOOLS } from "./acp/AntigravityAcpSupport.ts";
import budget from "./agentContextBudget.json" with { type: "json" };

const callingThreads = RuntimeMode.literals.flatMap((runtimeMode) =>
  ProviderInteractionMode.literals.map((interactionMode) =>
    liveThreadShell(ThreadId.make(`thread:${runtimeMode}:${interactionMode}`), {
      runtimeMode,
      interactionMode,
    }),
  ),
);

// Registration only stores tool definitions, and the calls below end at the mode check or at the
// first service a handler asks, so little more than the calling thread has to be real.
const toolHandlerServices = Layer.mergeAll(
  Layer.mock(AnalyticsService)({}),
  Layer.mock(AssetSigner)({}),
  Layer.mock(DeviceService)({}),
  Layer.mock(DocumentText)({}),
  Layer.mock(EnvironmentThemeService)({}),
  Layer.mock(EventSinkV2)({}),
  Layer.mock(GitVcsDriver)({}),
  Layer.mock(GitWorkflowService)({}),
  Layer.mock(TaskFolders)({}),
  Layer.mock(IssueService)({}),
  Layer.mock(ManagedProjectFolders)({ namedProjectsRoot: "" }),
  Layer.mock(McpProviderSessions)({
    toolResultEpoch: () => Effect.succeed(0),
    recordToolResult: () => Effect.void,
  }),
  Layer.mock(OrchestratorV2)({}),
  Layer.mock(ProjectionStoreV2)({
    getThreadShell: (id) => Effect.succeed(liveThreadShell(id)),
  }),
  Layer.mock(PeerForwarding)({}),
  Layer.mock(PeerLinkRequests)({}),
  Layer.mock(PeerLinks)({}),
  Layer.mock(PreviewAutomationBroker)({}),
  Layer.mock(PreviewBrowser)({}),
  Layer.mock(PreviewManager)({}),
  Layer.mock(Workflows)({}),
  Layer.mock(ProjectCloneTracker)({}),
  Layer.mock(ProjectService)({}),
  Layer.mock(ProjectSetupScriptRunner)({}),
  Layer.mock(ProviderAdapterRegistryV2)({}),
  Layer.mock(ProviderRegistry)({}),
  Layer.mock(PullRequestReviewGuideService)({}),
  Layer.mock(PullRequestService)({ servesProject: () => Effect.succeed(true) }),
  Layer.mock(GitManager)({}),
  Layer.mock(RemoteDelegation)({}),
  Layer.mock(ScheduledTaskService)({}),
  Layer.mock(SecretRequests)({}),
  Layer.mock(FeedbackStore)({}),
  NodeSqliteClient.layer({ filename: ":memory:" }),
  ServerConfig.layerTest(process.cwd(), { prefix: "lecturn-agent-context-budget-" }),
  Layer.mock(ServerEnvironment)({}),
  Layer.mock(ServerSecretStore)({}),
  ServerSettings.layerTest(),
  Layer.mock(SourceControlRepositoryService)({}),
  Layer.mock(StaveAdmission)({}),
  Layer.mock(ThreadIssueService)({}),
  Layer.mock(ThreadLaunchService)({}),
  Layer.mock(ThreadManagementService)({
    getThreadShell: (id) =>
      Effect.succeed(callingThreads.find((thread) => thread.id === id) ?? null),
  }),
  Layer.mock(ThreadSearch)({}),
  Layer.mock(VcsStatusBroadcaster)({}),
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const utf8Bytes = (text: string) => Buffer.byteLength(text, "utf8");

const claudeSystemAppend = () => {
  const { systemPrompt } = makeClaudeQueryOptions({
    modelSelection: {
      instanceId: ProviderInstanceId.make(CLAUDE_PROVIDER),
      model: "claude-opus-5-5",
    },
    nativeThreadId: "context-budget",
    resume: false,
    cwd: null,
    mcpServers: { lecturn: { type: "http", url: "http://127.0.0.1/mcp" } },
  });
  return typeof systemPrompt === "object" && "append" in systemPrompt ? systemPrompt.append : "";
};

const codexAdditionalContext = () =>
  Object.values(
    buildCodexAdditionalContext(
      { model: "gpt-6.1-sol", modelName: "GPT-6.1 Sol", reasoningEffort: "high" },
      { browser: true, device: true },
    ),
  )
    .map((entry) => entry.value)
    .join("");

const layerAdvertisedTools = McpHttpServer.layerTools.pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provide(toolHandlerServices),
);

// Claude Code loads these tools up front instead of behind ToolSearch, outside this budget.
it.effect("only request_secret and send_to_user ask Claude Code to load them up front", () =>
  Effect.gen(function* () {
    const mcp = yield* McpServer.McpServer;
    const alwaysLoad = mcp.tools
      .filter(({ tool }) => tool._meta?.["anthropic/alwaysLoad"] !== undefined)
      .map(({ tool }) => [tool.name, tool._meta]);
    expect(alwaysLoad).toEqual([
      ["request_secret", { "anthropic/alwaysLoad": true }],
      ["send_to_user", { "anthropic/alwaysLoad": true }],
    ]);
  }).pipe(Effect.provide(layerAdvertisedTools)),
);

// CI rejects a PR that raises any value above main's agentContextBudget.json, so growth
// needs the agent-context-increase label. Lower the values when the text shrinks.
it.effect("agent context matches the committed budget", () =>
  Effect.gen(function* () {
    const mcp = yield* McpServer.McpServer;
    const measured = {
      claudeSystemAppendBytes: utf8Bytes(claudeSystemAppend()),
      codexAdditionalContextBytes: utf8Bytes(codexAdditionalContext()),
      // The model sees these fields. outputSchema and annotations are protocol metadata.
      mcpToolListJsonBytes: utf8Bytes(
        JSON.stringify(
          mcp.tools.map(({ tool }) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
          })),
        ),
      ),
    };

    expect(
      measured,
      "Set agentContextBudget.json to the measured values. Before you cut text to fit, run the evals that cover it (evals/README.md).",
    ).toEqual(budget);
  }).pipe(Effect.provide(layerAdvertisedTools)),
);

it.effect("every tool has a decision for the threads of connected apps", () =>
  Effect.gen(function* () {
    const mcp = yield* McpServer.McpServer;
    const tools = [...mcp.tools.map(({ tool }) => tool.name), TOOL_SEARCH];
    expect(tools.toSorted()).toEqual(Object.keys(APP_THREAD_TOOLS).toSorted());
  }).pipe(Effect.provide(layerAdvertisedTools)),
);

/** What each tool does outside Lecturn: on a forge, in a tracker, on another machine or page. */
const TOOL_REACH = {
  /** Changes something there, so it is an `OutsideWrite`. The value is a call it accepts. */
  needsFullAccess: {
    pull_request_create: { title: "t", body: "b" },
    pull_request_update: { title: "t" },
    pull_request_respond: { body: "b" },
    pull_request_review: { verdict: "comment", body: "b" },
    pull_request_merge: { expectedHeadSha: "head-1" },
    ci_rerun: {},
    create_issue: { title: "t" },
    comment_on_issue: { key: "1", body: "b" },
    set_issue_state: { key: "1", state: "closed" },
  },
  /** Reaches outside under another rule, which the value names. */
  ownRule: {
    lecturn_feedback: "switched off here; needs the check of the list above before it is on",
    lecturn_project_clone: "only fetches, and writesEnvironment already needs Full access",
    lecturn_environment_link: "writesEnvironment already needs Full access",
    lecturn_environment_unlink: "writesEnvironment already needs Full access",
    device_open: "the user's own device setup decides whether it is a cloud device",
    schedule_task: "its webhook only lets others start this environment's own work",
  },
  /** Drives the thread's own preview browser, whatever page is open in it. */
  previewBrowser: [
    "preview_act",
    "preview_dialog",
    "preview_evaluate",
    "preview_navigate",
    "preview_open",
    "preview_recording_start",
    "preview_recording_stop",
    "preview_resize",
    "preview_set_appearance",
    "preview_snapshot",
    "preview_status",
    "preview_wait_for",
  ],
  /** Only reads there, or changes nothing but Lecturn's own data and checkouts. */
  inside: [
    "ci_logs",
    "create_threads",
    "delegate_task",
    "delete_scheduled_task",
    "device_close",
    "device_list",
    "device_screenshot",
    "html_preview",
    "html_render",
    "lecturn_apps_list",
    "lecturn_attachment_discard",
    "lecturn_attachment_prepare_upload",
    "lecturn_background_wait",
    "lecturn_environment_links",
    "lecturn_environment_preferences_update",
    "lecturn_environment_read",
    "lecturn_pending_request",
    "lecturn_preview_close",
    "lecturn_preview_list",
    "lecturn_project_create",
    "lecturn_project_delete",
    "lecturn_project_list",
    "lecturn_project_read",
    "lecturn_project_update",
    "lecturn_queue",
    "lecturn_submit_output",
    "lecturn_theme_read",
    "lecturn_theme_set",
    "lecturn_thread_configure",
    "lecturn_thread_interrupt",
    "lecturn_thread_launch",
    "lecturn_thread_list",
    "lecturn_thread_organize",
    "lecturn_thread_read",
    "lecturn_thread_search",
    "lecturn_thread_send",
    "lecturn_thread_send_attachments",
    "lecturn_thread_transfer",
    "lecturn_thread_update",
    "lecturn_thread_wait",
    "lecturn_workflow",
    "lecturn_workflow_stop",
    "lecturn_worktree_handoff",
    "lecturn_worktree_list",
    "lecturn_worktree_status",
    "link_issue",
    "link_pull_request",
    "link_pull_requests",
    "list_issues",
    "list_scheduled_tasks",
    "list_thread_issues",
    "list_thread_pull_requests",
    "orchestrator_capabilities",
    "pull_request_list",
    "pull_request_read",
    "read_issue",
    "read_pull_request_guide",
    "request_secret",
    "run_scheduled_task_now",
    "send_to_user",
    "task_cancel",
    "task_status",
    "tool_search",
    "unlink_issue",
    "unlink_pull_request",
    "unlink_pull_requests",
    "unwatch_pull_request",
    "watch_pull_request",
    "write_pull_request_guides",
  ],
} as const;

it.effect("every tool says whether it changes something outside Lecturn", () =>
  Effect.gen(function* () {
    const mcp = yield* McpServer.McpServer;
    const listed = [
      ...Object.keys(TOOL_REACH.needsFullAccess),
      ...Object.keys(TOOL_REACH.ownRule),
      ...TOOL_REACH.previewBrowser,
      ...TOOL_REACH.inside,
    ];
    expect(
      [...mcp.tools.map(({ tool }) => tool.name), TOOL_SEARCH].toSorted(),
      "Put a new tool in TOOL_REACH. One that changes something outside Lecturn needs the OutsideWrite mark and `writesOutside`.",
    ).toEqual(listed.toSorted());
    expect(
      mcp.tools
        .filter(({ annotations }) => Context.get(annotations, McpInvocationContext.OutsideWrite))
        .map(({ tool }) => tool.name)
        .toSorted(),
    ).toEqual(Object.keys(TOOL_REACH.needsFullAccess).toSorted());
  }).pipe(Effect.provide(layerAdvertisedTools)),
);

it.effect("Antigravity runs only the tools marked as reading unasked", () =>
  Effect.gen(function* () {
    // Marked as reading, but they run a page's own scripts, so the user is asked.
    const runsPageScripts = ["html_preview", "html_render"];
    const mcp = yield* McpServer.McpServer;
    expect([...LECTURN_MCP_READING_TOOLS, ...runsPageScripts].toSorted()).toEqual(
      mcp.tools
        .filter(({ annotations }) => Context.get(annotations, Tool.Readonly))
        .map(({ tool }) => tool.name)
        .toSorted(),
    );
  }).pipe(Effect.provide(layerAdvertisedTools)),
);

const threadScope = (threadId: ThreadId): McpInvocationContext.McpThreadInvocationScope => ({
  environmentId: EnvironmentId.make("environment"),
  requestNamespace: "provider",
  thread: {
    threadId,
    providerSessionId: "provider",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["orchestration", "pull-requests", "issues"]),
  issuedAt: 0,
});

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

it.effect.each(
  Object.entries(TOOL_REACH.needsFullAccess).flatMap(([name, input]) =>
    callingThreads.map(({ id, runtimeMode, interactionMode }) => ({
      name,
      input,
      id,
      runtimeMode,
      interactionMode,
      runs: runtimeMode === "full-access" && interactionMode === "default",
    })),
  ),
)("$name from a thread in $runtimeMode and $interactionMode mode runs: $runs", (call) =>
  Effect.gen(function* () {
    const mcp = yield* McpServer.McpServer;
    const answer = yield* Effect.exit(
      mcp
        .callTool({ name: call.name, arguments: call.input })
        .pipe(
          Effect.provideService(McpSchema.McpServerClient, mcpClient),
          Effect.provideService(McpInvocationContext.McpInvocationContext, threadScope(call.id)),
        ),
    );
    const text = JSON.stringify(answer);
    if (call.runs) {
      // Past the mode check, the handler asks a service this test does not have.
      expect(text).toContain("internal server error");
    } else {
      expect(text).toContain("Nothing was changed. This tool acts outside Lecturn");
    }
  }).pipe(Effect.provide(layerAdvertisedTools)),
);

it.effect("lists the tools that need Full access only where a call would run", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:changing");
    let modes: Parameters<typeof liveThreadShell>[1] = {};
    const server = McpHttpServer.layerMcpTransport(
      Layer.merge(McpHttpServer.layerTools, McpHttpServer.layerToolSearch),
    ).pipe(
      Layer.provide(AppToolInterceptor.layerNoAppTools),
      Layer.provide(
        Layer.mock(McpSessionRegistry.McpSessionRegistry)({
          resolve: (token) =>
            Effect.succeed(token === "agentToken" ? threadScope(threadId) : undefined),
        }),
      ),
      Layer.provide(
        Layer.succeed(McpHttpServer.McpClientAuthenticator, {
          authenticate: () =>
            Effect.succeed({
              environmentId: EnvironmentId.make("environment"),
              requestNamespace: "client",
              thread: undefined,
              client: { sessionId: "client", label: "client", access: "full-access" as const },
              capabilities: new Set(["orchestration", "worktree", "pull-requests"] as const),
              issuedAt: 0,
            }),
        }),
      ),
      Layer.provide(
        Layer.mock(ThreadManagementService)({
          getThreadShell: (id) => Effect.sync(() => liveThreadShell(id, modes)),
        }),
      ),
      Layer.provide(toolHandlerServices),
    );
    yield* HttpRouter.serve(server, { disableListenLog: true, disableLogger: true }).pipe(
      Layer.build,
    );
    const http = yield* HttpClient.HttpClient;
    const rpc = Effect.fnUntraced(function* (
      token: string,
      method: string,
      params: object,
      extra: Record<string, string> = {},
    ) {
      const headers = {
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
        ...extra,
      };
      const post = (more: Record<string, string>, id: number, name: string, body: object) =>
        http.post("/mcp", {
          headers: { ...headers, ...more },
          body: HttpBody.text(
            JSON.stringify({ jsonrpc: "2.0", id, method: name, params: body }),
            "application/json",
          ),
        });
      const initialized = yield* post({}, 1, "initialize", mcpClient.initializePayload);
      const session = {
        "mcp-session-id": initialized.headers["mcp-session-id"]!,
        "mcp-protocol-version": "2025-06-18",
      };
      return yield* (yield* post(session, 2, method, params)).text;
    });
    const needsFullAccess = Object.keys(TOOL_REACH.needsFullAccess);
    const shown = (text: string) => needsFullAccess.filter((name) => text.includes(`"${name}"`));
    const listed = (token: string) => Effect.map(rpc(token, "tools/list", {}), shown);
    const searched = Effect.map(
      rpc(
        "agentToken",
        "tools/call",
        { name: TOOL_SEARCH, arguments: { query: needsFullAccess.join(" ") } },
        { [MCP_TOOL_EXPOSURE_HEADER]: "deferred" },
      ),
      (text) => needsFullAccess.filter((name) => text.includes(name)),
    );
    const merge = rpc("agentToken", "tools/call", {
      name: "pull_request_merge",
      arguments: TOOL_REACH.needsFullAccess.pull_request_merge,
    });

    expect(yield* listed("agentToken")).toEqual(needsFullAccess);
    expect(yield* searched).toEqual(needsFullAccess);
    // An outside client has no thread whose mode could allow it.
    expect(yield* listed("outside.token")).toEqual([]);

    for (const { runtimeMode, interactionMode } of callingThreads) {
      modes = { runtimeMode, interactionMode };
      const runs = runtimeMode === "full-access" && interactionMode === "default";
      const label = `${runtimeMode} ${interactionMode}`;
      expect(yield* listed("agentToken"), label).toEqual(runs ? needsFullAccess : []);
      expect(yield* searched, label).toEqual(runs ? needsFullAccess : []);
      // The agent may still hold the list from before the mode changed.
      expect((yield* merge).includes("Nothing was changed."), label).toBe(!runs);
    }
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);
