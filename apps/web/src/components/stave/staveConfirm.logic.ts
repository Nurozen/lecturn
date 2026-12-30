import type { StaveOperation, StaveSagaReview } from "@lecturn/contracts";
import { msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

/** Only refusals that Stave explicitly allows --force to bypass offer a retry. */
export function canForceStaveOperation(operation: StaveOperation, code: string | undefined) {
  return (
    !(
      operation.kind === "lifecycleAction" &&
      (operation.action === "keep" || operation.action === "dismiss")
    ) &&
    "force" in operation &&
    !operation.force &&
    (code === "dirty_worktrees" || code === "dependent_spaces")
  );
}

export function forceStaveOperation(operation: StaveOperation): StaveOperation {
  return "force" in operation ? { ...operation, force: true } : operation;
}

export function staveOperationLossCopy(
  operation: StaveOperation,
  resolve: MessageResolver,
): string {
  switch (operation.kind) {
    case "lifecycleAction":
      if (operation.action === "keep")
        return resolve(
          msg(
            "Keep this space and cancel this cleanup episode. Its files and memories remain in place.",
          ),
        );
      if (operation.action === "dismiss")
        return resolve(
          msg(
            "Dismiss this cleanup record. Lecturn will leave the space and its memories in place.",
          ),
        );
      return operation.action === "archiveNow" || operation.target === "archive"
        ? resolve(
            msg(
              "This stops sessions and archives the space. A saga member leaves its saga first. Specs, notes, memories and committed branches survive. Restore it from New project → Stave.",
            ),
          )
        : resolve(
            msg(
              "This permanently removes the space directory, including its spec and notes. Committed branches remain in Stave's repository cache.",
            ),
          );
    case "destroySpace":
    case "removePartialSpace":
      return resolve(
        msg(
          "This permanently removes the space directory, including its spec and notes. Committed branches remain in Stave's repository cache.",
        ),
      );
    case "archiveSpace":
      return resolve(
        msg(
          "This stops sessions, removes worktrees, and moves the space into the archive. A saga member leaves its saga first, dropping other members' ordering edges to it. Its manifest, spec, notes, and committed branches survive. Restore it from New project → Stave.",
        ),
      );
    case "sagaDestroy":
      return resolve(
        msg(
          "This permanently removes the saga and every live member, including their specs and notes, in reverse dependency order. Committed branches remain in Stave's repository cache. A refusal can leave earlier members already removed; review the result before retrying.",
        ),
      );
    case "sagaArchive":
      return resolve(
        msg(
          "This stops sessions and archives the saga and every live member in reverse dependency order. Specs, notes and committed branches survive. A refusal can leave earlier members already archived. Restore it from New project → Stave.",
        ),
      );
    case "sagaRemove":
      return resolve(
        msg(
          "This removes the member from the saga and removes other members' after edges to it. The member's files and project are kept. Rejoining does not restore the removed edges automatically.",
        ),
      );
    case "sagaAdd":
      return operation.after.length > 0
        ? resolve(
            msg(
              "This replaces the member's dependency edges with the selected predecessors. Its files are kept.",
            ),
          )
        : operation.clearAfter
          ? resolve(
              msg("This clears all existing dependency edges for the member. Its files are kept."),
            )
          : resolve(
              msg(
                "This enrolls the space while keeping any existing dependency edges. Its files are kept.",
              ),
            );
    case "removeRepo":
      return resolve(
        msg(
          "This removes the selected checkout from this space. Its committed branch remains in Stave's repository cache.",
        ),
      );
    case "memoryDetach":
      return operation.fate === "destroy"
        ? resolve(
            msg(
              "This detaches the memory and destroys its owned store. An attached store owned elsewhere is kept.",
            ),
          )
        : resolve(msg("This detaches the memory and keeps its store."));
    case "restoreSpace":
      return resolve(
        msg(
          "This rebuilds the archived space's worktrees and moves the project back to its live location.",
        ),
      );
    default:
      return resolve(msg("Review the changes Stave will make to this space before continuing."));
  }
}

export function staveRefusalCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const code = Reflect.get(error, "code");
  return typeof code === "string" ? code : undefined;
}

/** Attach consent only to the operation whose options were reviewed. */
export function bindStaveSagaReview(
  operation: StaveOperation,
  review: StaveSagaReview | undefined,
  lifecycleIsSaga = false,
): StaveOperation | null {
  const requiresReview =
    operation.kind === "sagaArchive" ||
    operation.kind === "sagaDestroy" ||
    (operation.kind === "lifecycleAction" &&
      (lifecycleIsSaga || review !== undefined) &&
      (operation.action === "retry" || operation.action === "archiveNow"));
  if (!requiresReview) return operation;
  if (!review) return null;
  if (
    operation.kind !== "sagaArchive" &&
    operation.kind !== "sagaDestroy" &&
    operation.kind !== "lifecycleAction"
  )
    return null;
  const target =
    operation.kind === "sagaArchive" ||
    (operation.kind === "lifecycleAction" && operation.action === "archiveNow")
      ? "archive"
      : operation.kind === "sagaDestroy"
        ? "destroy"
        : operation.target;
  const root = operation.kind === "lifecycleAction" ? operation.workspaceRoot : operation.sagaRoot;
  if (
    review.target !== target ||
    review.force !== operation.force ||
    review.memory !== operation.memory ||
    review.sagaRoot !== root ||
    (operation.expectedManifestCreatedAt !== undefined &&
      review.sagaCreatedAt !== operation.expectedManifestCreatedAt)
  )
    return null;
  return { ...operation, expectedSagaReview: review.fingerprint };
}
