import {
  staveArchiveUndo,
  undoStaveArchive,
  type StaveArchiveUndo,
} from "@lecturn/client-runtime/state/stave-archive";
import type { EnvironmentId, StaveOperationResult } from "@lecturn/contracts";
import { msg } from "gt-react";

import { m } from "../../i18n/messages";
import { webStaveArchiveClient } from "../../lib/staveArchiveClient";
import { notifyStaveMutation } from "../../staveMutation";
import { toastManager } from "../ui/toast";

const UNDO_TOAST_TIMEOUT_MS = 10_000;

/**
 * "Space archived" / "Saga archived" with an Undo that restores the archive
 * entries the operation produced. Does nothing for any other result, so
 * callers can pass every finished operation's result.
 */
export function showStaveArchiveUndoToast(
  environmentId: EnvironmentId,
  result: StaveOperationResult | undefined,
): void {
  const undo = result === undefined ? null : staveArchiveUndo(result, m);
  if (undo === null) return;
  // The button stays clickable while the toast animates out.
  let undone = false;
  const toastId = toastManager.add({
    type: "success",
    title: undo.title,
    description: undo.description,
    timeout: UNDO_TOAST_TIMEOUT_MS,
    actionProps: {
      children: m(msg("Undo")),
      onClick: () => {
        if (undone) return;
        undone = true;
        toastManager.close(toastId);
        void restoreArchive(environmentId, undo);
      },
    },
  });
}

async function restoreArchive(environmentId: EnvironmentId, undo: StaveArchiveUndo) {
  const isSaga = undo.kind === "saga";
  const progressId = toastManager.add({
    type: "loading",
    title: isSaga ? m(msg("Restoring saga…")) : m(msg("Restoring space…")),
    timeout: 0,
  });
  const final = await undoStaveArchive(webStaveArchiveClient(environmentId), undo, m);
  // A failed restore may still have moved some entries back.
  notifyStaveMutation(environmentId);
  toastManager.close(progressId);
  if (final.status === "failed") {
    toastManager.add({
      type: "error",
      title: isSaga ? m(msg("Could not restore saga")) : m(msg("Could not restore space")),
      description: final.message,
    });
  } else {
    toastManager.add({
      type: "success",
      title: isSaga ? m(msg("Saga restored")) : m(msg("Space restored")),
    });
  }
}
