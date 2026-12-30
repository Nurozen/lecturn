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
  const writableRoots = sandboxPolicy.writableRoots;
  if (Array.isArray(writableRoots)) {
    for (const writableRoot of writableRoots) {
      if (typeof writableRoot !== "string") continue;
      const resolved = resolveAcpPermissionPath(writableRoot, cwd);
      if (resolved === undefined) continue;
      const canonicalRoot = acpCanonicalPathForContainment(resolved);
      if (canonicalRoot !== undefined) roots.push(canonicalRoot);
    }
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

// Only forms that name Lecturn's server count, never a bare tool name: a bare
// "rw_x" title could be anything the agent chose to call it.
const LECTURN_QUALIFIED_TOOL = [
  /^(?:mcp[-_]{1,2})?lecturn[-_.:/ ]{1,3}(?<tool>[A-Za-z0-9][A-Za-z0-9_-]*)(?::.*)?$/i,
  /^(?<tool>[A-Za-z0-9][A-Za-z0-9_-]*) \(lecturn MCP Server\)(?::.*)?$/i,
  // Kiro titles an MCP call "@<server>/<tool>".
  /^@lecturn\/(?<tool>[A-Za-z0-9][A-Za-z0-9_-]*)$/i,
];

/**
 * The MCP call codex-acp describes in `rawInput`. Other agents put the tool's own arguments there,
 * some under the same tag (Antigravity), so the agent's title must name the same call.
 */
function codexAcpMcpCall(toolCall: EffectAcpSchema.RequestPermissionRequest["toolCall"]) {
  const rawInput = unknownRecord(toolCall.rawInput);
  if (unknownRecord(toolCall._meta)?.is_mcp_tool_call !== true) return undefined;
  if (typeof rawInput?.server !== "string" || typeof rawInput.tool !== "string") return undefined;
  const { server, tool } = rawInput;
  const title = toolCall.title?.trim();
  return title === `mcp.${server}.${tool}` || title === `${server}: ${tool}`
    ? { server, tool }
    : undefined;
}

/** The tool's name in the agent's own metadata, for agents that put it there. */
function acpMetadataToolNames(request: EffectAcpSchema.RequestPermissionRequest) {
  const meta = unknownRecord(request.toolCall._meta);
  const grokTool = unknownRecord(meta?.["x.ai/tool"])?.name;
  return [
    meta?.toolName,
    unknownRecord(meta?.claudeCode)?.toolName,
    unknownRecord(unknownRecord(meta?.goose)?.toolCall)?.toolName,
    // Grok calls every MCP tool through `use_tool` and names the tool in the title.
    grokTool === "use_tool" ? undefined : grokTool,
    // Kiro's permission request names the tool in `_meta.kiro.toolId` beside the call.
    unknownRecord(unknownRecord(request._meta)?.kiro)?.toolId,
  ].filter((name) => typeof name === "string");
}

function acpLecturnToolNames(request: EffectAcpSchema.RequestPermissionRequest) {
  const { toolCall } = request;
  const rawInput = unknownRecord(toolCall.rawInput);
  const meta = unknownRecord(toolCall._meta);
  const names: Array<string> = [];
  const codexCall = codexAcpMcpCall(toolCall);
  if (codexCall !== undefined && /^lecturn$/i.test(codexCall.server)) names.push(codexCall.tool);
  const onLecturnServer =
    typeof meta?.serverId === "string" && /^lecturn$/i.test(meta.serverId.trim());
  if (onLecturnServer && typeof meta.toolName === "string") names.push(meta.toolName.trim());
  // Kiro: `_meta.kiro.serverName` plus `rawInput.tool_id` "<server>::<tool>".
  const kiroServer = unknownRecord(meta?.kiro)?.serverName;
  if (typeof kiroServer === "string" && /^lecturn$/i.test(kiroServer.trim())) {
    const toolId = typeof rawInput?.tool_id === "string" ? rawInput.tool_id.trim() : "";
    const tool = /^lecturn::(?<tool>[A-Za-z0-9][A-Za-z0-9_-]*)$/i.exec(toolId)?.groups?.tool;
    if (tool !== undefined) names.push(tool);
  }
  // A command's title is free text the agent wrote, so it never names an app tool.
  if (toolCall.kind === "execute") return names;
  // Other titles can be the model's words too (a subagent's description), so a title
  // counts only while the agent's metadata names no tool of its own.
  const candidates = acpMetadataToolNames(request);
  if ((candidates.length === 0 || onLecturnServer) && typeof toolCall.title === "string") {
    candidates.push(toolCall.title);
  }
  for (const candidate of candidates) {
    for (const pattern of LECTURN_QUALIFIED_TOOL) {
      const tool = pattern.exec(candidate.trim())?.groups?.tool;
      if (tool !== undefined) names.push(tool);
    }
  }
  return names;
}

/**
 * Kiro's permission request carries only the call's id, title and status, and
 * codex-acp's only its id, kind and status; the rest arrived on the `tool_call`
 * under the same id. Fill what the request leaves out, so identity and the
 * mutation check see them.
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
  return acpLecturnToolNames(request).some(
    (tool) => tool.length > prefix.length && tool.startsWith(prefix),
  )
    ? "allow"
    : undefined;
}
