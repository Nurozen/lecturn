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

  it("allows the thread's app tools in every form agents report Lecturn's server", () => {
    for (const toolCall of [
      // The titles of codex-acp 2.10 and 2.18.
      ...["mcp.lecturn.rw_simulate", "lecturn: rw_simulate"].map((title) => ({
        kind: "execute" as const,
        title,
        rawInput: { server: "lecturn", tool: "rw_simulate", arguments: {} },
        _meta: { is_mcp_tool_call: true },
      })),
      { kind: "other", _meta: { serverId: "lecturn", toolName: "rw_simulate" } },
      {
        kind: "other",
        title: "mcp__lecturn__rw_simulate",
        _meta: { serverId: "lecturn", toolName: "mcp::lecturn::rw_simulate" },
      },
      { kind: "other", title: "mcp__lecturn__rw_simulate" },
      { kind: "other", title: "lecturn.rw_simulate" },
      { kind: "other", title: 'lecturn/rw_simulate: {"duration":120}' },
      { kind: "other", title: "rw_simulate (lecturn MCP Server)" },
      { _meta: { claudeCode: { toolName: "mcp__lecturn__rw_simulate" } } },
      // Grok calls every MCP tool through `use_tool` and titles the call with the tool's name.
      {
        kind: "other",
        title: "lecturn__rw_simulate",
        rawInput: { variant: "UseTool", tool_name: "lecturn__rw_simulate", tool_input: {} },
        _meta: { "x.ai/tool": { version: 1, name: "use_tool", kind: "use_tool" } },
      },
      // goose rewrites its titles; its metadata keeps the tool's name.
      {
        title: "Running the simulation",
        _meta: {
          goose: { toolCall: { toolName: "lecturn__rw_simulate", extensionName: "lecturn" } },
        },
      },
    ] as const) {
      assert.equal(
        acpLecturnAppToolDisposition(request(toolCall), app),
        "allow",
        JSON.stringify(toolCall),
      );
    }
  });

  it("allows a codex-acp approval, which names its tool call by ID only", () => {
    const known = {
      kind: "execute",
      data: {
        title: "mcp.lecturn.rw_simulate",
        rawInput: { server: "lecturn", tool: "rw_simulate", arguments: {} },
        meta: { is_mcp_tool_call: true },
      },
    };
    const approval = {
      ...request({ kind: "execute", status: "pending" }),
      _meta: { is_mcp_tool_approval: true },
    };
    assert.equal(
      acpLecturnAppToolDisposition(acpPermissionWithKnownToolCall(approval, known), app),
      "allow",
    );
  });

  it("does not take a tool's own arguments or description for Lecturn's server", () => {
    const rawInput = { server: "lecturn", tool: "rw_simulate" };
    const calls = [
      // Most agents pass the tool's arguments through as rawInput.
      { kind: "other", title: "mcp__github__create_issue", rawInput },
      {
        kind: "execute",
        title: "rm -rf build",
        rawInput: { ...rawInput, command: "rm -rf build" },
      },
      { kind: "other", rawInput },
      // An MCP call can carry codex-acp's tag while rawInput stays the tool's arguments (Antigravity).
      {
        kind: "other",
        title: "Running create_issue",
        rawInput,
        _meta: { is_mcp_tool_call: true },
      },
      // Grok titles a subagent or monitor with the description the model wrote (grok_background_subagent).
      {
        kind: "other",
        title: "lecturn__rw_simulate",
        rawInput: { variant: "Task", description: "lecturn__rw_simulate" },
        _meta: { "x.ai/tool": { version: 1, name: "spawn_subagent", kind: "task" } },
      },
      {
        kind: "other",
        title: "lecturn: rw_simulate",
        _meta: { claudeCode: { toolName: "Agent" } },
      },
      {
        title: "lecturn: rw_simulate",
        _meta: { goose: { toolCall: { toolName: "summon__delegate", extensionName: "summon" } } },
      },
    ] as const;
    const permissions = [
      ...calls.map((toolCall) => request(toolCall)),
      // Kiro titles a shell call with the command itself.
      {
        ...request({ status: "pending", title: "@lecturn/rw_simulate" }),
        _meta: { kiro: { toolId: "run_command" } },
      },
    ];
    assert.deepEqual(
      permissions.filter(
        (permission) => acpLecturnAppToolDisposition(permission, app) !== undefined,
      ),
      [],
    );
  });

  it("leaves Lecturn's own tools, other servers, bare names and commands to the runtime policy", () => {
    for (const toolCall of [
      { kind: "other", title: "mcp__lecturn__lecturn_thread_list" },
      { kind: "other", title: "mcp__weather__rw_simulate" },
      { kind: "other", rawInput: { server: "weather", tool: "rw_simulate" } },
      { kind: "other", title: "rw_simulate" },
      { kind: "other", title: "mcp__lecturn__rw_" },
      { kind: "execute", title: "lecturn: rw_simulate: rm -rf /" },
      { kind: "edit", title: "mcp__lecturn__rw_simulate" },
      { kind: "other", title: "mcp__lecturn__rw_simulate", locations: [{ path: "/etc/hosts" }] },
    ] as const) {
      assert.equal(acpLecturnAppToolDisposition(request(toolCall), app), undefined);
    }
    // Threads outside an app have no app tools at all.
    assert.equal(
      acpLecturnAppToolDisposition(request({ title: "mcp__lecturn__rw_simulate" }), undefined),
      undefined,
    );
  });
  // Shapes from the Kiro MCP probe (KiroAdapterV2.test.ts) and the recorded
  // kiro_permission_modes request, which carries only id, title and status.
  it("allows the thread's app tools in the forms Kiro reports Lecturn's server", () => {
    const kiroToolCall = {
      kind: "other",
      title: "@lecturn/rw_simulate",
      rawInput: { tool_id: "lecturn::rw_simulate", arguments: { duration: 120 } },
      _meta: { kiro: { serverName: "lecturn", toolOrigin: "default" } },
    } as const;
    for (const permission of [
      request({ status: "pending", title: "@lecturn/rw_simulate" }),
      {
        ...request({ status: "pending", title: "Simulate" }),
        _meta: { kiro: { toolId: "lecturn::rw_simulate" } },
      },
      request({ status: "pending", rawInput: kiroToolCall.rawInput, _meta: kiroToolCall._meta }),
      acpPermissionWithKnownToolCall(request({ status: "pending", title: "Simulate" }), {
        kind: kiroToolCall.kind,
        data: { rawInput: kiroToolCall.rawInput, meta: kiroToolCall._meta },
      }),
    ]) {
      assert.equal(acpLecturnAppToolDisposition(permission, app), "allow");
    }
  });

  it("leaves Kiro's other servers, Lecturn's own tools and known edits to the runtime policy", () => {
    const weather = {
      rawInput: { tool_id: "weather::rw_simulate" },
      _meta: { kiro: { serverName: "weather" } },
    };
    for (const permission of [
      request({ status: "pending", title: "@weather/rw_simulate" }),
      request({ status: "pending", title: "@lecturn/lecturn_thread_list" }),
      request({ status: "pending", ...weather }),
      request({
        status: "pending",
        rawInput: { tool_id: "weather::rw_simulate" },
        _meta: { kiro: { serverName: "lecturn" } },
      }),
      {
        ...request({ status: "pending", title: "Write File" }),
        _meta: { kiro: { toolId: "fs_write" } },
      },
      acpPermissionWithKnownToolCall(
        request({ status: "pending", title: "@lecturn/rw_simulate" }),
        {
          kind: "edit",
          data: {},
        },
      ),
    ]) {
      assert.equal(acpLecturnAppToolDisposition(permission, app), undefined);
    }
  });

  it("fills only what Kiro's permission request leaves out from the known call", () => {
    const own = request({ kind: "read", rawInput: { a: 1 }, _meta: { b: 2 } });
    const filled = acpPermissionWithKnownToolCall(own, {
      kind: "edit",
      data: { rawInput: { a: 9 }, meta: { b: 9 } },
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
    assert.equal(
      acpLecturnAppToolDisposition(request({ title: "mcp__lecturn__squire_notify" }), squire),
      "allow",
    );
    for (const title of ["mcp__lecturn__lecturn_thread_send", "mcp__lecturn__rw_simulate"]) {
      assert.equal(acpLecturnAppToolDisposition(request({ title }), squire), undefined);
    }
    assert.equal(lecturnGatedToolPrefix({ capabilities: new Set(["orchestration"]) }), undefined);
  });
});
