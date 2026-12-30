// @effect-diagnostics nodeBuiltinImport:off
import type { RuntimeMode } from "@lecturn/contracts";
import type * as EffectAcpSchema from "effect-acp/compat";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export interface AcpRuntimePolicy {
  readonly runtimeMode: RuntimeMode;
  readonly cwd: string | null;
  readonly approvalPolicy?: unknown;
  readonly sandboxPolicy?: unknown;
  readonly workspace?: { readonly extraRoots: ReadonlyArray<string> } | undefined;
}

export type AcpPermissionDisposition = "allow" | "ask" | "deny";

export function unknownRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function resolveAcpPermissionPath(path: string, cwd: string | null): string | undefined {
  const trimmed = path.trim();
  if (trimmed.length === 0) return undefined;
  if (NodePath.isAbsolute(trimmed)) return trimmed;
  if (cwd === null || cwd.trim().length === 0) return undefined;
  return `${cwd}${cwd.endsWith(NodePath.sep) ? "" : NodePath.sep}${trimmed}`;
}

function acpPathIsWithinRoot(path: string, root: string): boolean {
  const relative = NodePath.relative(root, path);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${NodePath.sep}`) &&
      !NodePath.isAbsolute(relative))
  );
}

// Canonicalize existing ancestors for symlink-aware checks of new paths; fail closed on errors.
function acpCanonicalPathForContainment(path: string): string | undefined {
  // realpath must resolve symlinks before ..; lexical normalization can hide traversal.
  let candidate = path;
  const missingSuffix: Array<string> = [];

  while (true) {
    try {
      return NodePath.resolve(NodeFS.realpathSync.native(candidate), ...missingSuffix);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") {
        return undefined;
      }
    }

    try {
      NodeFS.lstatSync(candidate);
      return undefined;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") {
        return undefined;
      }
    }

    const parent = NodePath.dirname(candidate);
    if (parent === candidate) return undefined;
    missingSuffix.unshift(NodePath.basename(candidate));
    candidate = parent;
  }
}

interface AcpPolicyOperation {
  readonly kind: string | null | undefined;
  readonly locations: ReadonlyArray<{ readonly path: string }> | null | undefined;
}

function acpPolicyRequiresApproval(runtimePolicy: AcpRuntimePolicy): boolean {
  return runtimePolicy.approvalPolicy === undefined
    ? runtimePolicy.runtimeMode === "approval-required"
    : runtimePolicy.approvalPolicy !== "never";
}

function isAcpReadKind(toolKind: string): boolean {
  return toolKind === "read" || toolKind === "search" || toolKind === "think";
}

/** Reads never ask; an absent sandbox implies read-only in approval-required mode. */
function acpReadDisposition(runtimePolicy: AcpRuntimePolicy): "allow" | "deny" {
  switch (unknownRecord(runtimePolicy.sandboxPolicy)?.type) {
    case undefined:
    case "readOnly":
    case "workspaceWrite":
    case "dangerFullAccess":
    case "externalSandbox":
      return "allow";
    default:
      return "deny";
  }
}

function acpWorkspaceWriteAllowsMutation(
  runtimePolicy: AcpRuntimePolicy,
  sandboxPolicy: Record<string, unknown>,
  locations: AcpPolicyOperation["locations"],
): boolean {
  const cwd =
    typeof runtimePolicy.cwd === "string" && runtimePolicy.cwd.trim().length > 0
      ? (resolveAcpPermissionPath(runtimePolicy.cwd, process.cwd()) ?? null)
      : null;
  const roots: Array<string> = [];
  if (cwd !== null) {
    const canonicalCwd = acpCanonicalPathForContainment(cwd);
    if (canonicalCwd !== undefined) roots.push(canonicalCwd);
  }
  const writableRoots = [
    ...(Array.isArray(sandboxPolicy.writableRoots) ? sandboxPolicy.writableRoots : []),
    ...(runtimePolicy.workspace?.extraRoots ?? []),
  ];
  for (const writableRoot of writableRoots) {
    if (typeof writableRoot !== "string") continue;
    const resolved = resolveAcpPermissionPath(writableRoot, cwd);
    if (resolved === undefined) continue;
    const canonicalRoot = acpCanonicalPathForContainment(resolved);
    if (canonicalRoot !== undefined) roots.push(canonicalRoot);
  }
  if (roots.length === 0) return false;

  if (locations === undefined || locations === null || locations.length === 0) {
    return false;
  }
  for (const location of locations) {
    const resolved = resolveAcpPermissionPath(location.path, cwd);
    const canonicalPath =
      resolved === undefined ? undefined : acpCanonicalPathForContainment(resolved);
    if (
      canonicalPath === undefined ||
      !roots.some((root) => acpPathIsWithinRoot(canonicalPath, root))
    ) {
      return false;
    }
  }
  return true;
}

function acpOperationDisposition(
  runtimePolicy: AcpRuntimePolicy,
  operation: AcpPolicyOperation,
): AcpPermissionDisposition {
  const toolKind = operation.kind ?? "other";
  if (isAcpReadKind(toolKind)) {
    return acpReadDisposition(runtimePolicy);
  }
  if (acpPolicyRequiresApproval(runtimePolicy)) {
    return "ask";
  }

  const sandboxPolicy = unknownRecord(runtimePolicy.sandboxPolicy);
  switch (sandboxPolicy?.type) {
    case "readOnly":
      return "deny";
    case "workspaceWrite":
      if (isAcpMutationKind(toolKind)) {
        return acpWorkspaceWriteAllowsMutation(
          runtimePolicy,
          sandboxPolicy ?? {},
          operation.locations,
        )
          ? "allow"
          : "deny";
      }
      return "deny";
    case "dangerFullAccess":
    case "externalSandbox":
      return "allow";
    case undefined:
      if (runtimePolicy.runtimeMode === "approval-required") return "deny";
      if (
        runtimePolicy.runtimeMode === "auto-accept-edits" &&
        runtimePolicy.approvalPolicy === undefined &&
        !isAcpMutationKind(toolKind)
      ) {
        return "ask";
      }
      return "allow";
    default:
      return "deny";
  }
}

function isAcpMutationKind(toolKind: string): boolean {
  return toolKind === "edit" || toolKind === "delete" || toolKind === "move";
}

export function acpPermissionDisposition(
  runtimePolicy: AcpRuntimePolicy,
  request: EffectAcpSchema.RequestPermissionRequest,
): AcpPermissionDisposition {
  return acpOperationDisposition(runtimePolicy, {
    kind: request.toolCall.kind,
    locations: request.toolCall.locations,
  });
}

export function acpMcpToolApprovalElicitationDisposition(
  runtimePolicy: AcpRuntimePolicy,
  request: EffectAcpSchema.CreateElicitationRequest,
  nativeRequestId?: string,
): "ask" | "allow" | undefined {
  if (
    request.mode !== "form" ||
    (unknownRecord(request._meta)?.codex_approval_kind !== "mcp_tool_call" &&
      nativeRequestId?.startsWith("mcp_tool_call_approval_") !== true)
  ) {
    return undefined;
  }
  // Lecturn's authenticated MCP endpoint enforces scope; only explicit approval mode needs a user prompt.
  return acpPolicyRequiresApproval(runtimePolicy) ? "ask" : "allow";
}

export function acpClientExecuteDisposition(
  runtimePolicy: AcpRuntimePolicy,
): AcpPermissionDisposition {
  return acpOperationDisposition(runtimePolicy, { kind: "execute", locations: undefined });
}

export interface AcpApprovalGrantInput {
  /** The approved request's ACP tool kind, after ID-only requests take their tracked call's kind. */
  readonly toolKind: string;
  readonly scope: "session" | "turn";
  readonly turnKey: string;
}

export interface AcpClientPolicyGrants {
  readonly recordApproval: (input: AcpApprovalGrantInput) => void;
  readonly allowsExecute: (turnKey: string | null) => boolean;
}

/** ACP cannot link commands to terminals; approved execute requests grant execution for the turn or accepted session. */
export function makeAcpClientPolicyGrants(): AcpClientPolicyGrants {
  let sessionExecute = false;
  let turnExecute: string | null = null;
  return {
    recordApproval: (input) => {
      // Other kinds also show as command cards, but approving them must not open terminals.
      if (input.toolKind !== "execute") return;
      if (input.scope === "session") {
        sessionExecute = true;
      } else {
        turnExecute = input.turnKey;
      }
    },
    allowsExecute: (turnKey) => sessionExecute || (turnKey !== null && turnExecute === turnKey),
  };
}

/** Lecturn: the connected app whose tools this thread reaches on Lecturn's MCP server. */
export interface AcpLecturnAppTools {
  readonly toolPrefix: string;
}

const LECTURN_SERVER = "lecturn";

/**
 * The tool in `<lead>lecturn__<tool>`. A tool holding the separator does not count: the server
 * "lecturn__rw" would give its tools the same names.
 */
function lecturnToolInName(name: unknown, lead = ""): string | undefined {
  const start = `${lead}${LECTURN_SERVER}__`;
  if (typeof name !== "string" || !name.startsWith(start)) return undefined;
  const tool = name.slice(start.length);
  return tool.includes("__") ? undefined : tool;
}

/** The tool of a call whose agent reports the server and the tool in fields of their own. */
function lecturnToolOf(server: unknown, tool: unknown): string | undefined {
  return server === LECTURN_SERVER && typeof tool === "string" ? tool : undefined;
}

/**
 * The tool this call runs on Lecturn's MCP server, read only from fields the agent's harness fills in.
 * Titles never count alone: a model or another server can write them. An agent without such a field
 * (Copilot, OpenCode, Antigravity) follows the runtime policy.
 */
function acpLecturnToolName(request: EffectAcpSchema.RequestPermissionRequest): string | undefined {
  const { toolCall } = request;
  const meta = unknownRecord(toolCall._meta);
  const rawInput = unknownRecord(toolCall.rawInput);

  // Claude's `name` counts only beside its own metadata: OpenCode names the tool
  // "_lecturn__x" of a server "mcp" the same way.
  const claude = unknownRecord(meta?.claudeCode);
  if (claude !== undefined) {
    const name = claude.toolName ?? toolCall.name;
    const server = unknownRecord(claude.mcpServer)?.name;
    return server === undefined || server === LECTURN_SERVER
      ? lecturnToolInName(name, "mcp__")
      : undefined;
  }

  // codex-acp. Other agents put the tool's own arguments in `rawInput`, some under the same tag
  // (Antigravity), so the approval's tag and the title must agree with it.
  if (meta?.is_mcp_tool_call === true) {
    const tool = lecturnToolOf(rawInput?.server, rawInput?.tool);
    const named =
      toolCall.title === `mcp.${LECTURN_SERVER}.${tool}` ||
      toolCall.title === `${LECTURN_SERVER}: ${tool}`;
    return named && unknownRecord(request._meta)?.is_mcp_tool_approval === true ? tool : undefined;
  }

  // Grok runs MCP tools through `use_tool`, which dispatches on `tool_name` and repeats it as the title.
  const grokTool = unknownRecord(meta?.["x.ai/tool"])?.name;
  if (grokTool === "use_tool") {
    return toolCall.title === rawInput?.tool_name
      ? lecturnToolInName(rawInput?.tool_name)
      : undefined;
  }
  if (grokTool !== undefined) return lecturnToolInName(grokTool);

  const goose = unknownRecord(unknownRecord(meta?.goose)?.toolCall);
  if (goose !== undefined) {
    return goose.extensionName === LECTURN_SERVER ? lecturnToolInName(goose.toolName) : undefined;
  }

  const kiro = unknownRecord(meta?.kiro);
  if (kiro !== undefined) {
    const start = `${LECTURN_SERVER}::`;
    const toolId = rawInput?.tool_id;
    return typeof toolId === "string" && toolId.startsWith(start)
      ? lecturnToolOf(kiro.serverName, toolId.slice(start.length))
      : undefined;
  }

  const gemini = unknownRecord(unknownRecord(meta?.["gemini-cli"])?.mcp);
  if (gemini !== undefined) return lecturnToolOf(gemini.server_name, gemini.tool_name);

  const fx = unknownRecord(unknownRecord(unknownRecord(meta?.fx)?.toolCall)?.mcp);
  if (fx !== undefined) return lecturnToolOf(fx.server, fx.tool);

  // Qwen Code. Its `serverId` is cut from this same name, so it adds nothing.
  return lecturnToolInName(meta?.toolName, "mcp__");
}

/**
 * Kiro's permission request carries only the call's id, title and status, codex-acp's only its id,
 * kind and status, and goose's and fx's no metadata; the rest arrived on the `tool_call` under the
 * same id. Fill what the request leaves out, so identity and the mutation check see them.
 */
export function acpPermissionWithKnownToolCall(
  request: EffectAcpSchema.RequestPermissionRequest,
  known: { readonly kind?: string; readonly data: Record<string, unknown> } | undefined,
): EffectAcpSchema.RequestPermissionRequest {
  if (known === undefined) return request;
  const { toolCall } = request;
  const knownMeta = unknownRecord(known.data.meta) as
    | NonNullable<EffectAcpSchema.RequestPermissionRequest["toolCall"]["_meta"]>
    | undefined;
  return {
    ...request,
    toolCall: {
      ...toolCall,
      ...(toolCall.name == null && typeof known.data.name === "string"
        ? { name: known.data.name }
        : {}),
      ...(toolCall.title == null && typeof known.data.title === "string"
        ? { title: known.data.title }
        : {}),
      ...(toolCall.kind == null && known.kind !== undefined ? { kind: known.kind } : {}),
      ...(toolCall.rawInput == null && known.data.rawInput !== undefined
        ? { rawInput: known.data.rawInput }
        : {}),
      ...(toolCall._meta == null && knownMeta !== undefined ? { _meta: knownMeta } : {}),
    },
  };
}

/**
 * Lecturn's MCP server gates connected-app tools itself (static gates and
 * app-decided ones, by runtime mode), so a native ACP prompt for one would
 * ask the user twice. File mutations never qualify: an app tool is not
 * one, whatever it is called.
 */
export function acpLecturnAppToolDisposition(
  request: EffectAcpSchema.RequestPermissionRequest,
  app: AcpLecturnAppTools | undefined,
): "allow" | undefined {
  if (app === undefined || isAcpMutationKind(request.toolCall.kind ?? "other")) return undefined;
  if ((request.toolCall.locations?.length ?? 0) > 0) return undefined;
  const prefix = `${app.toolPrefix}_`;
  const tool = acpLecturnToolName(request);
  return tool !== undefined && tool.length > prefix.length && tool.startsWith(prefix)
    ? "allow"
    : undefined;
}
