import type { ToolActivityIcon, ToolActivitySource } from "@lecturn/contracts";
import { lecturnResultMeta, resolveAppToolPresentation } from "@lecturn/shared/appToolPresentation";
import { resolveLecturnMcpToolDefinition } from "@lecturn/shared/lecturnMcpToolPresentation";
import { mcpToolResultOutput as sharedMcpToolResultOutput } from "@lecturn/shared/toolOutput";

export function normalizeMcpText(value: unknown, maxLength = 160): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim().replace(/\s+/gu, " ");
  return text.length > 0 && text.length <= maxLength ? text : undefined;
}

export function normalizeMcpHttpUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 4096) return undefined;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && url.href.length <= 4096
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What a tool item keeps of an MCP `CallToolResult`: shared's output (images stay
 * beside structured content). A result with `lecturn/*` `_meta` (an app row's
 * summary) keeps its MCP shape with only those keys, so the row can read them.
 */
export function mcpToolResultOutput(result: unknown): unknown {
  if (typeof result !== "object" || result === null || Array.isArray(result)) return undefined;
  const record = result as Readonly<Record<string, unknown>>;
  const meta = lecturnResultMeta(record._meta);
  if (meta === undefined) return sharedMcpToolResultOutput(record);
  const structured = record.structuredContent ?? undefined;
  const content = record.content ?? undefined;
  return {
    ...(content === undefined ? {} : { content }),
    ...(structured === undefined ? {} : { structuredContent: structured }),
    _meta: meta,
  };
}

export function mcpToolPresentation(input: {
  readonly toolName?: unknown;
  readonly serverName?: unknown;
  readonly title?: unknown;
  readonly serverDisplayName?: unknown;
  readonly iconUrl?: unknown;
  readonly iconUrlDark?: unknown;
  readonly source?: unknown;
}): {
  readonly title?: string;
  readonly toolIcon?: ToolActivityIcon;
  readonly toolSource?: ToolActivitySource;
} {
  const source =
    typeof input.source === "object" && input.source !== null ? input.source : undefined;
  const qualified =
    typeof input.toolName === "string" ? /^mcp__(.+?)__(.+)$/i.exec(input.toolName) : null;
  const server = normalizeMcpText(input.serverName ?? qualified?.[1] ?? input.serverDisplayName);
  const tool = normalizeMcpText(qualified?.[2] ?? input.toolName);
  const app =
    server && tool ? resolveAppToolPresentation({ serverName: server, toolName: tool }) : null;
  if (app) {
    // The app's declared title reads best; without one, the prefixed name is
    // what the agent called and what the app documents.
    return {
      title: app.title ?? normalizeMcpText(input.title) ?? app.toolName,
      ...(app.toolSource.icon ? { toolIcon: app.toolSource.icon } : {}),
      toolSource: app.toolSource,
    };
  }
  if (server && tool && resolveLecturnMcpToolDefinition(`${server}.${tool}`)) return {};
  const title =
    normalizeMcpText(input.title) ??
    (server && tool ? normalizeMcpText(tool.replace(/[_-]+/gu, " ")) : undefined);
  if (!server) return title ? { title } : {};
  const name =
    normalizeMcpText(input.serverDisplayName) ??
    normalizeMcpText(source && Reflect.get(source, "name")) ??
    normalizeMcpText(server.replace(/[_-]+/gu, " ")) ??
    server;
  const logoUrl =
    normalizeMcpHttpUrl(input.iconUrl) ??
    normalizeMcpHttpUrl(source && Reflect.get(source, "logoUrl"));
  const logoUrlDark =
    normalizeMcpHttpUrl(input.iconUrlDark) ??
    normalizeMcpHttpUrl(source && Reflect.get(source, "logoUrlDark"));
  const icon = logoUrl
    ? { _tag: "themed-logo" as const, logoUrl, ...(logoUrlDark ? { logoUrlDark } : {}) }
    : undefined;
  return {
    ...(title ? { title } : {}),
    ...(icon ? { toolIcon: icon } : {}),
    toolSource: {
      key: `mcp:${server.toLowerCase()}`,
      name,
      kind: "integration",
      ...(icon ? { icon } : {}),
    },
  };
}
