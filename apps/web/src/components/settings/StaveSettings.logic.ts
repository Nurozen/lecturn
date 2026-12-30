import { msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import type { StaveBinarySource, StaveStatus } from "@lecturn/contracts";

const BINARY_SOURCE_LABELS: Readonly<Record<StaveBinarySource, string>> = {
  settings: msg("from settings", { $context: "where the Stave binary was found" }),
  env: msg("from LECTURN_STAVE_PATH", { $context: "where the Stave binary was found" }),
  bootstrap: msg("from the desktop bundle", { $context: "where the Stave binary was found" }),
  bundled: msg("bundled", { $context: "where the Stave binary was found" }),
  path: msg("on PATH", { $context: "where the Stave binary was found" }),
};

export function formatStaveBinarySource(
  source: StaveBinarySource,
  resolve: MessageResolver,
): string {
  return resolve(BINARY_SOURCE_LABELS[source]);
}

export interface StaveStatusSummary {
  /** Headline shown in the Status row control slot. */
  readonly text: string;
  /** Muted secondary line: the binary path, the lookup error, or the query error. */
  readonly detail: string | null;
  /** Monospace detail (a filesystem path) rather than prose. */
  readonly detailIsPath: boolean;
  /** Offer the "Set up" action: a config file is missing on this machine. */
  readonly needsSetup: boolean;
}

/**
 * Reduces `stave.getStatus` (or its absence) to the copy the Status row
 * renders. A query error never throws; it lands on the detail line so the
 * rest of the section stays usable.
 */
export function summarizeStaveStatus(
  input: {
    readonly status: StaveStatus | null;
    readonly error: string | null;
    readonly isPending: boolean;
  },
  resolve: MessageResolver,
): StaveStatusSummary {
  const { status, error, isPending } = input;
  if (status === null) {
    return isPending || error === null
      ? { text: resolve(msg("Checking…")), detail: null, detailIsPath: false, needsSetup: false }
      : {
          text: resolve(msg("Status unavailable")),
          detail: error,
          detailIsPath: false,
          needsSetup: false,
        };
  }

  const needsSetup = !status.configExists;
  if (status.runnable === null) {
    return {
      text: needsSetup
        ? resolve(msg("Stave is not set up on this machine"))
        : resolve(msg("Stave binary not found")),
      detail: error ?? status.runnableError?.message ?? null,
      detailIsPath: false,
      needsSetup,
    };
  }

  if (needsSetup) {
    return {
      text: resolve(msg("Stave is not set up on this machine")),
      detail: error ?? status.runnable.path,
      detailIsPath: error === null,
      needsSetup,
    };
  }

  const version = status.runnable.version ?? resolve(msg("unknown version"));
  return {
    text: resolve(
      msg("stave {version} ({source})", {
        version,
        source: formatStaveBinarySource(status.runnable.source, resolve),
        $context: "the Stave program, its version and where it was found",
      }),
    ),
    detail: error ?? status.runnable.path,
    detailIsPath: error === null,
    needsSetup: false,
  };
}
