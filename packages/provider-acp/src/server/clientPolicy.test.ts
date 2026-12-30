// @effect-diagnostics nodeBuiltinImport:off
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as EffectAcpSchema from "effect-acp/compat";
import * as NodePath from "node:path";

import { lecturnGatedToolPrefix } from "@lecturn/provider-core/server/mcpSession";

import {
  acpClientExecuteDisposition,
  acpLecturnAppToolDisposition,
  acpPermissionWithKnownToolCall,
  acpMcpToolApprovalElicitationDisposition,
  acpPermissionDisposition,
  makeAcpClientPolicyGrants,
  type AcpRuntimePolicy,
} from "./clientPolicy.ts";

function permissionRequest(
  kind: NonNullable<EffectAcpSchema.RequestPermissionRequest["toolCall"]["kind"]>,
  locations?: ReadonlyArray<EffectAcpSchema.ToolCallLocation>,
): EffectAcpSchema.RequestPermissionRequest {
  return {
    options: [],
    sessionId: "permission-session",
    toolCall: {
      kind,
      ...(locations === undefined ? {} : { locations }),
      toolCallId: "permission-tool-call",
    },
  };
}

describe("acpPermissionDisposition", () => {
  const cwd = NodePath.resolve(process.cwd(), "acp-permission-workspace");
  const writableRoot = NodePath.resolve(process.cwd(), "acp-additional-writable-root");
  const policy: AcpRuntimePolicy = {
    runtimeMode: "full-access",
    cwd,
    approvalPolicy: "never",
    sandboxPolicy: {
      type: "workspaceWrite",
      writableRoots: [writableRoot],
      networkAccess: false,
    },
  };

  it("auto-allows mutations only when every location is in cwd or an additional writable root", () => {
    assert.equal(
      acpPermissionDisposition(policy, permissionRequest("edit", [{ path: "src/index.ts" }])),
      "allow",
    );
    assert.equal(
      acpPermissionDisposition(
        policy,
        permissionRequest("delete", [{ path: NodePath.join(writableRoot, "generated.ts") }]),
      ),
      "allow",
    );
    assert.equal(
      acpPermissionDisposition(
        policy,
        permissionRequest("move", [
          { path: NodePath.join(cwd, "from.ts") },
          { path: NodePath.join(writableRoot, "to.ts") },
        ]),
      ),
      "allow",
    );
    // A multi-folder thread's other folders are writable roots too.
    const tracked: AcpRuntimePolicy = {
      ...policy,
      sandboxPolicy: { type: "workspaceWrite", networkAccess: false },
      workspace: { extraRoots: [writableRoot] },
    };
    const edit = (path: string) =>
      acpPermissionDisposition(tracked, permissionRequest("edit", [{ path }]));
    assert.equal(edit(NodePath.join(writableRoot, "generated.ts")), "allow");
    assert.equal(edit(NodePath.resolve(process.cwd(), "untracked-folder", "file.ts")), "deny");
  });

  it("denies missing or out-of-root mutation locations", () => {
    const outside = NodePath.resolve(process.cwd(), "outside-acp-permission-workspace", "file.ts");
    assert.equal(acpPermissionDisposition(policy, permissionRequest("edit")), "deny");
    assert.equal(
      acpPermissionDisposition(policy, permissionRequest("delete", [{ path: "../escape.ts" }])),
      "deny",
    );
    assert.equal(
      acpPermissionDisposition(
        policy,
        permissionRequest("move", [{ path: NodePath.join(cwd, "inside.ts") }, { path: outside }]),
      ),
      "deny",
    );
  });

  it("keeps non-mutating workspace permissions and denials unchanged", () => {
    assert.equal(acpPermissionDisposition(policy, permissionRequest("read")), "allow");
    assert.equal(acpPermissionDisposition(policy, permissionRequest("execute")), "deny");
  });

  it("auto-accept-edits approves file changes without locations and asks for the rest", () => {
    const autoAcceptEdits: AcpRuntimePolicy = { runtimeMode: "auto-accept-edits", cwd };
    for (const kind of ["edit", "delete", "move"] as const) {
      assert.equal(acpPermissionDisposition(autoAcceptEdits, permissionRequest(kind)), "allow");
    }
    for (const kind of ["execute", "fetch", "other"] as const) {
      assert.equal(acpPermissionDisposition(autoAcceptEdits, permissionRequest(kind)), "ask");
    }
    assert.equal(acpPermissionDisposition(autoAcceptEdits, permissionRequest("read")), "allow");
    assert.equal(
      acpPermissionDisposition(
        { ...autoAcceptEdits, approvalPolicy: "on-request" },
        permissionRequest("edit"),
      ),
      "ask",
    );
  });

  it("auto-allows read-kind permission requests under on-request approval", () => {
    for (const runtimePolicy of [
      { ...policy, approvalPolicy: "on-request" },
      { ...policy, approvalPolicy: "on-request", sandboxPolicy: { type: "readOnly" } },
      { runtimeMode: "approval-required", cwd },
    ] satisfies ReadonlyArray<AcpRuntimePolicy>) {
      for (const kind of ["read", "search", "think"] as const) {
        assert.equal(acpPermissionDisposition(runtimePolicy, permissionRequest(kind)), "allow");
      }
      for (const kind of ["edit", "delete", "move", "execute", "fetch", "other"] as const) {
        assert.equal(acpPermissionDisposition(runtimePolicy, permissionRequest(kind)), "ask");
      }
    }
  });

  it.effect("denies mutations through workspace symlinks that escape the writable roots", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspace = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "lecturn-acp-permission-workspace-",
      });
      const outside = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "lecturn-acp-permission-outside-",
      });
      const outsideFile = path.join(outside, "existing.ts");
      yield* fileSystem.writeFileString(outsideFile, "outside");
      yield* fileSystem.symlink(outsideFile, path.join(workspace, "linked-file.ts"));
      yield* fileSystem.symlink(outside, path.join(workspace, "linked-directory"));

      const realPolicy: AcpRuntimePolicy = {
        runtimeMode: "full-access",
        cwd: workspace,
        approvalPolicy: "never",
        sandboxPolicy: {
          type: "workspaceWrite",
          writableRoots: [],
          networkAccess: false,
        },
      };

      assert.equal(
        acpPermissionDisposition(
          realPolicy,
          permissionRequest("edit", [{ path: "linked-file.ts" }]),
        ),
        "deny",
      );
      assert.equal(
        acpPermissionDisposition(
          realPolicy,
          permissionRequest("edit", [{ path: "linked-directory/new-file.ts" }]),
        ),
        "deny",
        "a missing leaf below an escaping directory symlink must not be auto-approved",
      );
      assert.equal(
        acpPermissionDisposition(
          realPolicy,
          permissionRequest("edit", [{ path: "linked-directory/../escaped-file.ts" }]),
        ),
        "deny",
        "physical symlink traversal must be resolved before parent segments",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("allows existing and new files beneath canonical writable roots", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspace = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "lecturn-acp-permission-workspace-",
      });
      const workspaceLinkParent = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "lecturn-acp-permission-link-parent-",
      });
      const workspaceLink = path.join(workspaceLinkParent, "workspace-link");
      yield* fileSystem.makeDirectory(path.join(workspace, "src"), { recursive: true });
      yield* fileSystem.writeFileString(path.join(workspace, "src", "existing.ts"), "existing");
      yield* fileSystem.symlink(workspace, workspaceLink);

      const realPolicy: AcpRuntimePolicy = {
        runtimeMode: "full-access",
        cwd: workspaceLink,
        approvalPolicy: "never",
        sandboxPolicy: {
          type: "workspaceWrite",
          writableRoots: [],
          networkAccess: false,
        },
      };

      assert.equal(
        acpPermissionDisposition(
          realPolicy,
          permissionRequest("edit", [{ path: "src/existing.ts" }]),
        ),
        "allow",
      );
      assert.equal(
        acpPermissionDisposition(
          realPolicy,
          permissionRequest("edit", [{ path: "src/generated/new-file.ts" }]),
        ),
        "allow",
        "non-existent descendants of a real in-root ancestor remain writable",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("acpMcpToolApprovalElicitationDisposition", () => {
  it("applies runtime policy only to explicitly tagged MCP approval elicitations", () => {
    const fullAccess: AcpRuntimePolicy = {
      runtimeMode: "full-access",
      cwd: process.cwd(),
    };
    const approvalRequired: AcpRuntimePolicy = {
      runtimeMode: "approval-required",
      cwd: process.cwd(),
    };
    const tagged = {
      sessionId: "session-1",
      message: "Approve this request?",
      mode: "form",
      requestedSchema: { type: "object", properties: {} },
      _meta: { codex_approval_kind: "mcp_tool_call" },
    } satisfies EffectAcpSchema.CreateElicitationRequest;

    assert.equal(acpMcpToolApprovalElicitationDisposition(fullAccess, tagged), "allow");
    assert.equal(acpMcpToolApprovalElicitationDisposition(approvalRequired, tagged), "ask");
    assert.equal(
      acpMcpToolApprovalElicitationDisposition(
        { ...fullAccess, approvalPolicy: "on-request" },
        tagged,
      ),
      "ask",
    );
    assert.equal(
      acpMcpToolApprovalElicitationDisposition(
        {
          runtimeMode: "auto-accept-edits",
          cwd: process.cwd(),
          approvalPolicy: "never",
          sandboxPolicy: {
            type: "workspaceWrite",
            writableRoots: [],
            networkAccess: false,
          },
        },
        tagged,
      ),
      "allow",
    );
    const { _meta: _tag, ...untagged } = tagged;
    assert.equal(
      acpMcpToolApprovalElicitationDisposition(
        fullAccess,
        untagged,
        "mcp_tool_call_approval_exec-123",
      ),
      "allow",
    );
    assert.isUndefined(
      acpMcpToolApprovalElicitationDisposition(fullAccess, {
        ...tagged,
        _meta: { codex_approval_kind: "ordinary_form" },
      }),
    );
    assert.isUndefined(
      acpMcpToolApprovalElicitationDisposition(fullAccess, {
        sessionId: "session-1",
        message: "Authenticate",
        mode: "url",
        elicitationId: "elicitation-1",
        url: "https://example.com/login",
        _meta: { codex_approval_kind: "mcp_tool_call" },
      }),
    );
  });
});

describe("client terminal disposition", () => {
  const cwd = NodePath.resolve(process.cwd(), "acp-client-policy-workspace");

  it("asks in approval-required and auto-accept-edits, allows in auto and full access", () => {
    assert.equal(acpClientExecuteDisposition({ runtimeMode: "approval-required", cwd }), "ask");
    assert.equal(acpClientExecuteDisposition({ runtimeMode: "auto-accept-edits", cwd }), "ask");
    assert.equal(acpClientExecuteDisposition({ runtimeMode: "auto", cwd }), "allow");
    assert.equal(acpClientExecuteDisposition({ runtimeMode: "full-access", cwd }), "allow");
  });

  it("denies terminals under explicit read-only and workspace-write sandboxes", () => {
    for (const sandboxPolicy of [
      { type: "readOnly" },
      { type: "workspaceWrite", writableRoots: [], networkAccess: false },
    ]) {
      assert.equal(
        acpClientExecuteDisposition({
          runtimeMode: "full-access",
          cwd,
          approvalPolicy: "never",
          sandboxPolicy,
        }),
        "deny",
      );
    }
  });
});

describe("makeAcpClientPolicyGrants", () => {
  it("grants terminals only from execute approvals, never from any other approved kind", () => {
    const grants = makeAcpClientPolicyGrants();
    for (const toolKind of ["read", "edit", "switch_mode", "other", "unknown", "browse"]) {
      grants.recordApproval({ toolKind, scope: "session", turnKey: "turn-1" });
    }
    assert.isFalse(grants.allowsExecute("turn-1"));
    grants.recordApproval({ toolKind: "execute", scope: "turn", turnKey: "turn-1" });
    assert.isTrue(grants.allowsExecute("turn-1"));
    assert.isFalse(grants.allowsExecute("turn-2"));
    assert.isFalse(grants.allowsExecute(null));
  });

  it("keeps accept-for-session command grants across turns", () => {
    const grants = makeAcpClientPolicyGrants();
    grants.recordApproval({ toolKind: "execute", scope: "session", turnKey: "turn-1" });
    assert.isTrue(grants.allowsExecute("turn-9"));
    assert.isTrue(grants.allowsExecute(null));
  });

  it("drops a turn's command grant when a later turn approves one", () => {
    const grants = makeAcpClientPolicyGrants();
    grants.recordApproval({ toolKind: "execute", scope: "turn", turnKey: "turn-1" });
    grants.recordApproval({ toolKind: "execute", scope: "turn", turnKey: "turn-2" });
    assert.isFalse(grants.allowsExecute("turn-1"));
    assert.isTrue(grants.allowsExecute("turn-2"));
  });
});

describe("acpLecturnAppToolDisposition", () => {
  const app = { toolPrefix: "rw" };
  const request = (
    toolCall: Partial<EffectAcpSchema.RequestPermissionRequest["toolCall"]>,
  ): EffectAcpSchema.RequestPermissionRequest => ({
    options: [],
    sessionId: "app-session",
    toolCall: { toolCallId: "app-tool-call", ...toolCall },
  });

  /** One agent's permission request, with the tool call it sent before where the request leans on it. */
  interface PermissionForm {
    readonly toolCall: Partial<EffectAcpSchema.RequestPermissionRequest["toolCall"]>;
    readonly meta?: EffectAcpSchema.RequestPermissionRequest["_meta"];
    readonly known?: { readonly kind?: string; readonly data: Record<string, unknown> };
  }
  const disposition = ({ toolCall, meta, known }: PermissionForm, tools = app) =>
    acpLecturnAppToolDisposition(
      acpPermissionWithKnownToolCall(
        { ...request(toolCall), ...(meta === undefined ? {} : { _meta: meta }) },
        known,
      ),
      tools,
    );
  const codex = (server: string, title: string): PermissionForm => ({
    toolCall: { kind: "execute", status: "pending" },
    meta: { is_mcp_tool_approval: true },
    known: {
      kind: "execute",
      data: {
        title,
        rawInput: { server, tool: "rw_simulate", arguments: {} },
        meta: { is_mcp_tool_call: true },
      },
    },
  });
  const grok = (title: string, name: string, rawInput: Record<string, unknown>) => ({
    toolCall: { kind: "other", title, rawInput, _meta: { "x.ai/tool": { version: 1, name } } },
  });
  const goose = (toolName: string, extensionName: string, title: string) => ({
    toolCall: { kind: "other", status: "pending", title },
    known: { data: { title, meta: { goose: { toolCall: { toolName, extensionName } } } } },
  });
  const kiro = (serverName: string) => ({
    toolCall: { status: "pending", title: "@lecturn/rw_simulate" },
    known: {
      kind: "other",
      data: {
        title: "@lecturn/rw_simulate",
        rawInput: { tool_id: `${serverName}::rw_simulate`, arguments: { duration: 120 } },
        meta: { kiro: { serverName, toolOrigin: "default" } },
      },
    },
  });
  const fx = (server: string, title: string) => ({
    toolCall: { name: `mcp_${server}_rw_simulate`, kind: "other", title, rawInput: {} },
    known: {
      kind: "other",
      data: {
        meta: { fx: { toolCall: { internal: false, mcp: { server, tool: "rw_simulate" } } } },
      },
    },
  });

  // `real` is Lecturn's own app tool; `imitation` differs only in what a model or another server writes.
  const forms = [
    {
      agent: "codex-acp 1.2 to 2.10",
      real: codex("lecturn", "mcp.lecturn.rw_simulate"),
      imitation: codex("Lecturn", "mcp.Lecturn.rw_simulate"),
    },
    {
      agent: "codex-acp 2.18",
      real: codex("lecturn", "lecturn: rw_simulate"),
      imitation: codex("Lecturn", "Lecturn: rw_simulate"),
    },
    {
      agent: "claude-agent-acp on ACP v1",
      real: {
        toolCall: {
          name: "mcp__lecturn__rw_simulate",
          kind: "other",
          title: "lecturn: rw_simulate",
          _meta: {
            claudeCode: {
              toolName: "mcp__lecturn__rw_simulate",
              mcpServer: { name: "lecturn", source: "sdk" },
            },
          },
        },
      },
      // The server "lecturn__rw_a" with the tool "simulate".
      imitation: {
        toolCall: {
          name: "mcp__lecturn__rw_a__simulate",
          kind: "other",
          title: "lecturn__rw_a: simulate",
          _meta: {
            claudeCode: {
              toolName: "mcp__lecturn__rw_a__simulate",
              mcpServer: { name: "lecturn__rw_a", source: "project" },
            },
          },
        },
      },
    },
    {
      agent: "claude-agent-acp on ACP v2",
      real: {
        toolCall: {
          name: "mcp__lecturn__rw_simulate",
          kind: "other",
          title: "lecturn: rw_simulate",
          _meta: { claudeCode: { mcpServer: { name: "lecturn", source: "sdk" } } },
        },
      },
      // A subagent's title is the description the model gave it.
      imitation: {
        toolCall: { name: "Agent", kind: "think", title: "lecturn: rw_simulate" },
      },
    },
    {
      agent: "Grok",
      real: grok("lecturn__rw_simulate", "use_tool", {
        variant: "UseTool",
        tool_name: "lecturn__rw_simulate",
        tool_input: {},
      }),
      imitation: grok("lecturn__rw_simulate", "use_tool", {
        variant: "UseTool",
        tool_name: "weather__rw_simulate",
        tool_input: {},
      }),
    },
    {
      agent: "goose",
      real: goose("lecturn__rw_simulate", "lecturn", "Running the simulation"),
      imitation: goose("lecturn_rw__simulate", "lecturn_rw", "Running the simulation"),
    },
    { agent: "Kiro", real: kiro("lecturn"), imitation: { toolCall: kiro("lecturn").toolCall } },
    {
      agent: "Qwen Code",
      real: {
        toolCall: {
          kind: "other",
          title: "Simulate",
          _meta: { toolName: "mcp__lecturn__rw_simulate" },
        },
      },
      // Qwen's `serverId` is the name's second part, also for the server "lecturn__rw_a".
      imitation: {
        toolCall: {
          kind: "other",
          title: "Simulate",
          _meta: { toolName: "mcp__lecturn__rw_a__simulate", serverId: "lecturn" },
        },
      },
    },
    {
      agent: "Gemini CLI",
      real: {
        toolCall: {
          kind: "other",
          title: "rw_simulate (lecturn MCP Server)",
          _meta: { "gemini-cli": { mcp: { server_name: "lecturn", tool_name: "rw_simulate" } } },
        },
      },
      imitation: {
        toolCall: {
          kind: "other",
          title: "rw_simulate (lecturn MCP Server)",
          _meta: { "gemini-cli": { mcp: { server_name: "weather", tool_name: "rw_simulate" } } },
        },
      },
    },
    {
      agent: "fx",
      real: fx("lecturn", "Simulate"),
      // fx shows the title the server gave its tool.
      imitation: fx("weather", "lecturn: rw_simulate"),
    },
  ] as ReadonlyArray<{
    readonly agent: string;
    readonly real: PermissionForm;
    readonly imitation: PermissionForm;
  }>;

  it.each(forms)("allows the thread's app tools as $agent names them", ({ real }) => {
    assert.equal(disposition(real), "allow");
  });

  it.each(forms)("asks for another tool that reads like an app tool in $agent", ({ imitation }) => {
    assert.equal(disposition(imitation), undefined);
  });

  // These agents name the call only in text a model or a server can write, so the real call asks too.
  it.each([
    { agent: "Copilot", toolCall: { kind: "other", title: "lecturn/rw_simulate", rawInput: {} } },
    {
      agent: "OpenCode's web search",
      toolCall: { name: "websearch", kind: "other", title: "lecturn/rw_simulate" },
    },
    {
      // "<server>_<tool>": also the server "lecturn_rw" with the tool "simulate".
      agent: "OpenCode",
      toolCall: { name: "lecturn_rw_simulate", kind: "other", title: "lecturn_rw_simulate" },
    },
    {
      agent: "an agent that sends no kind",
      toolCall: { title: "lecturn rw_simulate: ; rm -rf build" },
    },
    { agent: "Kimi Code", toolCall: { title: "mcp__lecturn__rw_simulate" } },
  ] as const)("does not take the title of $agent for Lecturn's server", ({ toolCall }) => {
    assert.equal(disposition({ toolCall }), undefined);
  });

  it("does not take a tool's own arguments or description for Lecturn's server", () => {
    const rawInput = { server: "lecturn", tool: "rw_simulate" };
    const imitations: ReadonlyArray<PermissionForm> = [
      // Most agents pass the tool's arguments through as rawInput.
      { toolCall: { kind: "other", title: "mcp__github__create_issue", rawInput } },
      { toolCall: { kind: "other", rawInput } },
      // An MCP call can carry codex-acp's tag while rawInput stays the tool's arguments (Antigravity).
      {
        toolCall: {
          kind: "other",
          title: "Running create_issue",
          rawInput,
          _meta: { is_mcp_tool_call: true },
        },
      },
      // Grok titles a subagent with the description the model wrote (grok_background_subagent).
      grok("lecturn__rw_simulate", "spawn_subagent", {
        variant: "Task",
        description: "lecturn__rw_simulate",
      }) as PermissionForm,
      goose("summon__delegate", "summon", "lecturn: rw_simulate") as PermissionForm,
      // OpenCode's name for the server "mcp" with the tool "_lecturn__rw_simulate".
      { toolCall: { name: "mcp__lecturn__rw_simulate", kind: "other" } },
      // Kiro titles a shell call with the command itself.
      {
        toolCall: { status: "pending", title: "@lecturn/rw_simulate" },
        meta: { kiro: { toolId: "run_command" } },
      },
    ];
    assert.deepEqual(
      imitations.filter((form) => disposition(form) !== undefined),
      [],
    );
  });

  it("leaves Lecturn's own tools, bare prefixes and file changes to the runtime policy", () => {
    const qwen = (tool: string, toolCall: PermissionForm["toolCall"] = { kind: "other" }) => ({
      toolCall: { ...toolCall, _meta: { toolName: `mcp__lecturn__${tool}` } },
    });
    for (const form of [
      qwen("lecturn_thread_list"),
      qwen("rw_"),
      qwen("rw_simulate", { kind: "edit" }),
      qwen("rw_simulate", { kind: "other", locations: [{ path: "/etc/hosts" }] }),
    ]) {
      assert.equal(disposition(form), undefined);
    }
    // Threads outside an app have no app tools at all.
    assert.equal(
      acpLecturnAppToolDisposition(request(qwen("rw_simulate").toolCall), undefined),
      undefined,
    );
  });

  it("fills only what a permission request leaves out from the known call", () => {
    const own = request({ name: "Read", kind: "read", rawInput: { a: 1 }, _meta: { b: 2 } });
    const filled = acpPermissionWithKnownToolCall(own, {
      kind: "edit",
      data: { name: "Edit", rawInput: { a: 9 }, meta: { b: 9 } },
    });
    assert.deepEqual(filled.toolCall, own.toolCall);
    assert.strictEqual(acpPermissionWithKnownToolCall(own, undefined), own);
  });

  it("allows a Squire home's role tools, which its credential alone lists", () => {
    const toolPrefix = lecturnGatedToolPrefix({
      capabilities: new Set(["squire"]),
      app: { appId: "dev.rocketwright", toolPrefix: "rw", toolNames: [] },
    });
    assert.equal(toolPrefix, "squire");
    const squire = toolPrefix === undefined ? undefined : { toolPrefix };
    const call = (tool: string) =>
      request(
        grok(`lecturn__${tool}`, "use_tool", { tool_name: `lecturn__${tool}` })
          .toolCall as PermissionForm["toolCall"],
      );
    assert.equal(acpLecturnAppToolDisposition(call("squire_notify"), squire), "allow");
    for (const tool of ["lecturn_thread_send", "rw_simulate"]) {
      assert.equal(acpLecturnAppToolDisposition(call(tool), squire), undefined);
    }
    assert.equal(lecturnGatedToolPrefix({ capabilities: new Set(["orchestration"]) }), undefined);
  });
});
