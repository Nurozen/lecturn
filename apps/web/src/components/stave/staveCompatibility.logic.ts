import type { StaveOperation, StaveSpaceStatus, StaveStatus } from "@lecturn/contracts";
import { msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

const OPERATION_LABELS: Record<StaveOperation["kind"], string> = {
  createSpace: msg("Create space"),
  registerRepo: msg("Register repository"),
  removePartialSpace: msg("Remove partial space"),
  setup: msg("Set up Stave"),
  addRepo: msg("Add repository"),
  removeRepo: msg("Remove repository"),
  syncSpace: msg("Sync space"),
  retarget: msg("Retarget repository"),
  archiveSpace: msg("Archive space"),
  destroySpace: msg("Destroy space"),
  restoreSpace: msg("Restore space"),
  memoryAttach: msg("Attach memory"),
  memoryDetach: msg("Detach memory"),
  createSaga: msg("Create saga"),
  sagaAdd: msg("Add saga member"),
  sagaRemove: msg("Remove saga member"),
  sagaSync: msg("Sync saga"),
  sagaArchive: msg("Archive saga"),
  sagaDestroy: msg("Destroy saga"),
  lifecycleAction: msg("Automatic cleanup"),
};

export function staveOperationLabel(kind: string, resolve: MessageResolver): string {
  return resolve(
    Object.hasOwn(OPERATION_LABELS, kind)
      ? OPERATION_LABELS[kind as StaveOperation["kind"]]
      : msg("Additional action"),
  );
}

/**
 * The operation kind the binary lacks, or null when it is available. Optional probe fields
 * preserve compatibility with older integration servers.
 */
export function staveUnsupportedOperation(
  status: StaveStatus | null | undefined,
  operation: StaveOperation | StaveOperation["kind"],
  lifecycleIsSaga?: boolean,
): string | null {
  if (
    typeof operation !== "string" &&
    operation.kind === "lifecycleAction" &&
    (operation.action === "keep" || operation.action === "dismiss")
  )
    return null;
  // Deleted cleanup DTOs do not carry root kind. Their server-side preview resolves it;
  // guessing here could incorrectly block a supported saga action as a space action.
  if (
    typeof operation !== "string" &&
    operation.kind === "lifecycleAction" &&
    lifecycleIsSaga === undefined
  )
    return null;
  const kind =
    typeof operation === "string"
      ? operation
      : operation.kind === "lifecycleAction"
        ? operation.action === "archiveNow" || operation.target === "archive"
          ? lifecycleIsSaga
            ? "sagaArchive"
            : "archiveSpace"
          : lifecycleIsSaga
            ? "sagaDestroy"
            : "destroySpace"
        : operation.kind;
  if (!status?.features?.unsupportedOperations.includes(kind)) return null;
  return kind;
}

export function staveOperationUnavailableReason(
  status: StaveStatus | null | undefined,
  operation: StaveOperation | StaveOperation["kind"],
  resolve: MessageResolver,
  lifecycleIsSaga?: boolean,
): string | null {
  const kind = staveUnsupportedOperation(status, operation, lifecycleIsSaga);
  if (kind === null) return null;
  return resolve(
    msg(
      "{operation} is unavailable with this Stave binary. Select a compatible binary in Settings → Stave.",
      {
        operation: staveOperationLabel(kind, resolve),
        $context: "operation is the name of an action, such as Create space",
      },
    ),
  );
}

export function staveMemoryConfigurationText(
  wiring: StaveSpaceStatus["memoryWiring"],
  resolve: MessageResolver,
): string {
  switch (wiring?.state) {
    case "configured":
      return resolve(
        msg(
          "Memory configuration is ready for supported provider sessions. A live connection has not been verified.",
        ),
      );
    case "absent":
      return resolve(msg("No active Stave memory configuration is available for this space."));
    case "unavailable":
      return wiring.code === "missing_config"
        ? resolve(
            msg(
              "Stave's memory configuration is missing. Reattach the memory store with Stave to regenerate it.",
            ),
          )
        : resolve(
            msg(
              "Stave's memory configuration could not be loaded. Review the space's memory configuration with Stave.",
            ),
          );
    default:
      return resolve(msg("This server has not reported memory wiring status."));
  }
}

export function staveProviderSupportText(
  row: { supported: boolean; limitation?: string },
  resolve: MessageResolver,
): string {
  if (!row.supported) return resolve(msg("Unavailable"));
  if (row.limitation === "external_server_unsupported") return resolve(msg("Local servers only"));
  return row.limitation ? resolve(msg("Supported with limitations")) : resolve(msg("Supported"));
}
