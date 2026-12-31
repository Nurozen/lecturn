import { environmentSupportsStave } from "@lecturn/client-runtime/state/stave";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type StaveOperation,
  type StaveProjectInfo,
} from "@lecturn/contracts";
import { useNavigate } from "@tanstack/react-router";
import { msg } from "gt-react";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";

import { m, type MessageResolver } from "../../i18n/messages";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readProjects } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { staveStatus } from "../../state/stave";
import { staveUnsupportedOperation } from "./staveCompatibility.logic";
import { staveArchiveLandingSaga } from "./staveLifecycle.logic";

export interface StaveSpaceConfirmation {
  readonly title: string;
  readonly operation: StaveOperation;
  /** Saga the archived space leaves, captured when the confirmation opens. */
  readonly sagaId?: string | undefined;
}

/**
 * Space settings and the sidebar open the same archive confirmation. A saga
 * member's archive is one reviewed action that leaves the saga first; other
 * spaces skip the server's saga membership scan.
 */
export function staveArchiveSpaceConfirmation(
  workspaceRoot: string,
  stave: StaveProjectInfo,
  resolve: MessageResolver,
): StaveSpaceConfirmation {
  return {
    title: stave.memberOf
      ? resolve(msg("Archive space and leave saga {saga}", { saga: stave.memberOf }))
      : resolve(msg("Archive space")),
    sagaId: stave.memberOf,
    operation: {
      kind: "archiveSpace",
      workspaceRoot,
      expectedManifestCreatedAt: stave.createdAt,
      force: false,
      memory: "keep",
      ...(stave.memberOf ? { sagaRemoveConfirmed: true } : {}),
    },
  };
}

/**
 * Leaves a route inside a space that was just archived: the space is done
 * with, so land on the board of the saga it left, or home. Space settings and
 * the sidebar both land here once the archive succeeds.
 */
export function useStaveArchiveLanding() {
  const navigate = useNavigate();
  return (space: {
    readonly environmentId: EnvironmentId;
    readonly sagaId?: string | undefined;
  }) => {
    const saga = staveArchiveLandingSaga(readProjects(), space);
    if (saga)
      void navigate({
        to: "/sagas/$environmentId/$projectId",
        params: { environmentId: saga.environmentId, projectId: saga.id },
        search: { view: "board" },
        replace: true,
      });
    else void navigate({ to: "/", replace: true });
  };
}

/**
 * Read at menu-open time. Null for sagas, archived spaces (restored from New project →
 * Stave), non-Stave projects and Stave-off environments; disabled for unbound manifests or a
 * binary lacking the operation (the same check space settings applies).
 */
export function readStaveSpaceLifecycleMenuEntry(member: {
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string;
  readonly stave?: StaveProjectInfo | null | undefined;
}): (StaveSpaceConfirmation & { readonly disabled: boolean }) | null {
  const stave = member.stave;
  if (!stave || stave.isSaga || stave.kind === "saga" || stave.state !== "live") return null;
  const config = appAtomRegistry.get(serverEnvironment.configValueAtom(member.environmentId));
  if (!environmentSupportsStave(config) || config?.settings.stave.enabled !== true) return null;
  const status = Option.getOrNull(
    AsyncResult.value(
      appAtomRegistry.get(staveStatus({ environmentId: member.environmentId, input: {} })),
    ),
  );
  return {
    ...staveArchiveSpaceConfirmation(member.workspaceRoot, stave, m),
    disabled:
      !stave.createdAt ||
      !readEnvironmentScope(member.environmentId, AuthOrchestrationOperateScope) ||
      staveUnsupportedOperation(status, "archiveSpace") !== null,
  };
}
