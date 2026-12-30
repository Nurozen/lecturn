import { msg } from "gt-react";
import { m, type MessageResolver } from "~/i18n/messages";
import {
  APP_STATUS_LABEL,
  appStatusPhase,
  type AppStatusPhase,
} from "@lecturn/client-runtime/state/app-status";
import type { AppHeadlessTools, AppRuntimeCeiling, AppStatus } from "@lecturn/contracts";

export type ConnectedAppStatusTone = "success" | "warning" | "error" | "muted";

const STATUS_TONE = {
  running: "success",
  closed: "muted",
  "pairing-requested": "warning",
  denied: "error",
  revoked: "error",
} as const satisfies Record<AppStatusPhase, ConnectedAppStatusTone>;

export function connectedAppStatus(
  app: Pick<AppStatus, "state" | "live">,
  resolve: MessageResolver,
): {
  readonly label: string;
  readonly tone: ConnectedAppStatusTone;
} {
  const phase = appStatusPhase(app);
  return { label: resolve(APP_STATUS_LABEL[phase]), tone: STATUS_TONE[phase] };
}

const RUNTIME_CEILING_NONE = "none";
export type RuntimeCeilingKey = typeof RUNTIME_CEILING_NONE | NonNullable<AppRuntimeCeiling>;

/** Labels and descriptions are marked with `msg()`; resolve them before showing. */
export const RUNTIME_CEILING_OPTIONS: ReadonlyArray<{
  readonly key: RuntimeCeilingKey;
  readonly label: string;
  readonly description: string;
}> = [
  {
    key: RUNTIME_CEILING_NONE,
    label: msg("Thread's mode"),
    description: msg("Each thread's runtime mode decides whether gated tools ask first."),
  },
  {
    key: "read-only",
    label: msg("Read-only"),
    description: msg("Gated tools never run, whatever the thread's mode."),
  },
  {
    key: "approval-required",
    label: msg("Supervised", { $context: "permission mode, agent asks before acting" }),
    description: msg("Gated tools ask first, even in Auto and Full access threads."),
  },
  {
    key: "auto-accept-edits",
    label: msg("Auto-accept edits"),
    description: msg("Gated tools ask first, even in Auto and Full access threads."),
  },
  {
    key: "auto",
    label: msg("Auto", { $context: "permission mode, provider approves routine actions" }),
    description: msg("Gated tools run without asking in Auto and Full access threads."),
  },
  {
    key: "full-access",
    label: msg("Full access"),
    description: msg("The same as the thread's mode: nothing is capped."),
  },
];

export function runtimeCeilingKey(ceiling: AppRuntimeCeiling): RuntimeCeilingKey {
  return ceiling ?? RUNTIME_CEILING_NONE;
}

export function runtimeCeilingFromKey(key: RuntimeCeilingKey): AppRuntimeCeiling {
  return key === RUNTIME_CEILING_NONE ? null : key;
}

export function runtimeCeilingLabel(ceiling: AppRuntimeCeiling, resolve: MessageResolver): string {
  const key = runtimeCeilingKey(ceiling);
  const label = RUNTIME_CEILING_OPTIONS.find((option) => option.key === key)?.label;
  return label === undefined ? key : resolve(label);
}

function shellQuote(value: string): string {
  if (value !== "" && /^[A-Za-z0-9_@%+=:,./{}-]+$/.test(value)) return value;
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** The exact argv Lecturn will spawn, quoted so it can be pasted into a shell to check it. */
export function formatAppCommandLine(tools: Pick<AppHeadlessTools, "command" | "args">): string {
  return [tools.command, ...tools.args].map(shellQuote).join(" ");
}

export function appEnvEntries(
  tools: Pick<AppHeadlessTools, "env">,
): ReadonlyArray<readonly [string, string]> {
  return Object.entries(tools.env ?? {}).toSorted(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
}

/** What the app credential lets the app do, in the order the settings page lists it. */
export function connectedAppAccess(
  app: Pick<AppStatus, "toolPrefix" | "headlessTools" | "gatedTools" | "embedOrigins" | "name">,
  resolve: MessageResolver,
): ReadonlyArray<{ readonly title: string; readonly detail: string }> {
  const access = [
    {
      title: resolve(msg("Its own workspaces")),
      detail: resolve(
        msg("Creates projects and threads bound to {name}, and reads only those.", {
          name: app.name,
        }),
      ),
    },
    {
      title: resolve(msg("Agent tools")),
      detail: resolve(
        msg("Offers tools named {toolPrefix}_* to agents in its threads.", {
          toolPrefix: app.toolPrefix,
        }),
      ),
    },
  ];
  if (app.gatedTools.length > 0) {
    // Named as agents call them, as the Gated tools list below names them.
    const names = app.gatedTools.map((tool) => `${app.toolPrefix}_${tool}`).join(", ");
    access.push({
      title: resolve(msg("Gated tools")),
      detail: resolve(
        msg(
          "{count, plural, one {{names} follows the runtime ceiling below.} other {{names} follow the runtime ceiling below.}}",
          { names, count: app.gatedTools.length },
        ),
      ),
    });
  }
  if (app.embedOrigins.length > 0) {
    access.push({
      title: resolve(msg("Embedded chat")),
      detail: resolve(
        msg("Shows Lecturn threads inside {origins}.", { origins: app.embedOrigins.join(", ") }),
      ),
    });
  }
  return access;
}

export function deleteConnectedAppConfirmMessage(
  app: Pick<AppStatus, "name">,
  deleteThreads: boolean,
): string {
  return deleteThreads
    ? m(
        msg(
          "Remove {name} and delete its projects and threads?\n\nThe app loses access and its threads are deleted. This cannot be undone.",
          { name: app.name },
        ),
      )
    : m(
        msg(
          "Remove {name}?\n\nThe app loses access and must pair again to reconnect. Its threads stay on this machine.",
          { name: app.name },
        ),
      );
}

export type ConnectedAppAction = "approve" | "deny" | "revoke" | "ceiling" | "delete";

const ACTION_FALLBACK: Readonly<Record<ConnectedAppAction, string>> = {
  approve: msg("Could not approve the app."),
  deny: msg("Could not deny the app."),
  revoke: msg("Could not revoke the app."),
  ceiling: msg("Could not change the runtime ceiling."),
  delete: msg("Could not remove the app."),
};

/**
 * The user-facing reason a command failed. Deleting an app's threads is
 * refused as `unavailable` by servers that cannot do it yet, which leaves the
 * app in place, so the message says so instead of echoing the server's text.
 */
export function connectedAppActionError(
  action: ConnectedAppAction,
  error: unknown,
  options: { readonly deleteThreads?: boolean } = {},
): string {
  if (
    action === "delete" &&
    options.deleteThreads === true &&
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    error._tag === "AppsError" &&
    "code" in error &&
    error.code === "unavailable"
  ) {
    return m(
      msg(
        "This server cannot delete an app's threads yet. Nothing was removed; remove the app alone to keep its threads.",
      ),
    );
  }
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string" &&
    error.message.trim().length > 0
  ) {
    return error.message;
  }
  return m(ACTION_FALLBACK[action]);
}
