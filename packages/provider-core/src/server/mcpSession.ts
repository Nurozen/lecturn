import type { EnvironmentId, ProviderInstanceId, ThreadId } from "@lecturn/contracts";
import type * as Effect from "effect/Effect";

/**
 * Sent by MCP clients that cannot defer tools themselves. The Lecturn MCP server then
 * lists only a core set plus `tool_search`, which lists the rest on demand.
 */
export const MCP_TOOL_EXPOSURE_HEADER = "lecturn-tool-exposure";

export interface McpProviderSessionConfig {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly providerSessionId: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly endpoint: string;
  readonly authorizationHeader: string;
  /** Omit preview_* instructions when the user withholds agent browser access. */
  readonly browserToolsAvailable: boolean;
  readonly capabilities?: ReadonlySet<string>;
  readonly agentDeviceEnvironment?: Readonly<Record<string, string>>;
  /** True while a delegated task this thread started will wake it with its result. */
  readonly hasPendingWake?: Effect.Effect<boolean>;
  /**
   * Lecturn: set on a connected app's threads. Lecturn's MCP server gates the
   * app's tools itself, so adapters keep the provider's own approval prompt off
   * them. `toolNames` are the prefixed names cached when the credential
   * was issued; a fresh registration may not have listed any yet.
   */
  readonly app?: {
    readonly appId: string;
    readonly toolPrefix: string;
    readonly toolNames: ReadonlyArray<string>;
  };
}

/**
 * Lecturn: the name prefix of the tools Lecturn's MCP server gates itself on
 * this thread, so adapters keep the provider's own approval prompt off them:
 * a connected app's tools, or a Squire home's role tools. A Squire credential
 * lists nothing else, and its tools all start `squire_`.
 */
export function lecturnGatedToolPrefix(
  config: Pick<McpProviderSessionConfig, "app" | "capabilities"> | undefined,
): string | undefined {
  if (config === undefined) return undefined;
  return config.capabilities?.has("squire") === true ? "squire" : config.app?.toolPrefix;
}

export function withAgentDeviceEnvironment(
  base: NodeJS.ProcessEnv,
  config:
    | { readonly agentDeviceEnvironment?: McpProviderSessionConfig["agentDeviceEnvironment"] }
    | undefined,
): NodeJS.ProcessEnv {
  const extra = config?.agentDeviceEnvironment;
  if (!extra) return base;
  const separator = extra.PATH_SEPARATOR ?? ":";
  const basePath = base.PATH ?? base.Path;
  const { PATH: shimDir, PATH_SEPARATOR: _separator, ...rest } = extra;
  return {
    ...base,
    ...rest,
    ...(shimDir ? { PATH: basePath ? `${shimDir}${separator}${basePath}` : shimDir } : {}),
  };
}
