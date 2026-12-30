import { msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import type { ServerProvider } from "@lecturn/contracts";
import { formatProviderDriverKindLabel } from "../providerModels";

export function providerDetectionLabel(provider: ServerProvider, resolve: MessageResolver): string {
  const name = provider.displayName?.trim() || formatProviderDriverKindLabel(provider.driver);
  if (
    provider.installed &&
    provider.auth.status === "unauthenticated" &&
    provider.discovery?.status !== "detecting" &&
    provider.discovery?.status !== "timed-out"
  ) {
    return resolve(msg("{name} needs sign-in", { name }));
  }
  switch (provider.discovery?.status) {
    case "detecting":
      return provider.discovery.phase === "shell"
        ? resolve(msg("Loading shell environment…"))
        : resolve(msg("Detecting {name}…", { name }));
    case "timed-out":
      return resolve(msg("{name} detection timed out", { name }));
    case "ready":
      return resolve(msg("{name} detection is ready", { name }));
    default:
      return resolve(msg("{name} detection failed", { name }));
  }
}

/** Recovery guidance under a failed detection label. */
export function providerDetectionHint(provider: ServerProvider, resolve: MessageResolver): string {
  if (
    provider.installed &&
    provider.auth.status === "unauthenticated" &&
    provider.discovery?.status !== "timed-out"
  ) {
    return resolve(
      msg("The executable was found. Sign in from provider settings, then refresh its status."),
    );
  }
  return provider.discovery?.status === "timed-out"
    ? resolve(
        msg(
          "Detection took too long, which can happen when this machine is busy. Retry, or check the executable path in provider settings.",
        ),
      )
    : resolve(
        msg(
          "Retry detection or configure the executable path in provider settings. Check that the project folder still exists.",
        ),
      );
}

export function providerDetectionSendBlock(
  provider: ServerProvider | null | undefined,
  resolve: MessageResolver,
): string | null {
  // A cached installed flag does not prove the executable is on the current PATH.
  if (
    provider?.discovery?.status === "detecting" ||
    provider?.discovery?.status === "timed-out" ||
    provider?.discovery?.status === "error"
  ) {
    return providerDetectionLabel(provider, resolve);
  }
  return null;
}

export function isProviderExecutableError(error: string): boolean {
  // ENOENT by itself can describe a missing project directory or user file.
  return /Provider detection (?:is still running|did not finish successfully)|Failed to spawn (?:Codex App Server|.*provider|Claude)|spawn\s+(?:[^\n]*[/\\])?(?:codex|claude|cursor(?:-agent)?|agent|grok|copilot|opencode|antigravity)(?:\.(?:exe|cmd))?\s+ENOENT/i.test(
    error,
  );
}

/** Cached discovery snapshots do not describe work happening on an offline environment. */
export function shouldShowProviderDetection(provider: ServerProvider, connected: boolean): boolean {
  return (
    connected &&
    provider.enabled &&
    (provider.discovery?.status === "detecting" ||
      provider.discovery?.status === "timed-out" ||
      (provider.discovery?.status === "error" && provider.installed))
  );
}
