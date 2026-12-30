import type {
  EnvironmentId,
  ProjectId,
  StaveLifecycleActionOperation,
  StaveLifecycleSettings,
  StaveProjectInfo,
  StaveProjectNotice,
} from "@lecturn/contracts";
import { msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

export function lifecycleOperation(input: {
  projectId: ProjectId;
  workspaceRoot: string;
  createdAt?: string | null | undefined;
  action: StaveLifecycleActionOperation["action"];
  policy: StaveLifecycleSettings;
  force?: boolean;
}): StaveLifecycleActionOperation | null {
  const destructive = input.action === "retry" || input.action === "archiveNow";
  if (destructive && !input.createdAt) return null;
  if (input.action === "retry" && input.policy.onProjectDelete === "keep") return null;
  return {
    kind: "lifecycleAction",
    projectId: input.projectId,
    workspaceRoot: input.workspaceRoot,
    ...(input.createdAt ? { expectedManifestCreatedAt: input.createdAt } : {}),
    action: input.action,
    ...(input.action === "retry" && input.policy.onProjectDelete !== "keep"
      ? { target: input.policy.onProjectDelete }
      : {}),
    force: destructive && (input.force ?? false),
    memory:
      input.action === "retry" && input.policy.onProjectDelete === "destroy"
        ? input.policy.memoryFateOnDestroy
        : "keep",
  };
}

export function lifecycleNoticeLabel(
  notice: StaveProjectNotice | null | undefined,
  resolve: MessageResolver,
): string | null {
  switch (notice?.kind) {
    case "archive_scheduled":
      return notice.code === "archive_suggested"
        ? resolve(msg("Archive suggested"))
        : resolve(msg("Archive pending"));
    case "refused":
      return resolve(msg("Cleanup refused"));
    case "pending_cleanup":
      return resolve(msg("Cleanup pending"));
    default:
      return null;
  }
}

export function lifecycleNoticeDescription(
  notice: StaveProjectNotice,
  policy: StaveLifecycleSettings,
  resolve: MessageResolver,
): string {
  if (notice.message) return notice.message;
  if (notice.kind === "archive_scheduled") {
    if (policy.onAllThreadsSettled === "suggest")
      return resolve(msg("All threads are settled. You can archive this space when ready."));
    if (notice.at)
      return resolve(
        msg("This space is scheduled to archive after {date}.", {
          date: new Date(notice.at).toLocaleString(),
        }),
      );
    return resolve(msg("This space is scheduled to archive."));
  }
  return notice.code
    ? resolve(msg("Cleanup needs attention: {code}.", { code: notice.code }))
    : resolve(msg("Space cleanup needs your attention."));
}

/**
 * The saga board an archived space returns the user to: the live saga it was a
 * member of, in the same environment. Null when it had none (or the saga is
 * gone), which lands home.
 */
export function staveArchiveLandingSaga<
  Project extends {
    readonly environmentId: EnvironmentId;
    readonly stave?: StaveProjectInfo | null | undefined;
  },
>(
  projects: ReadonlyArray<Project>,
  space: { readonly environmentId: EnvironmentId; readonly sagaId?: string | undefined },
): Project | null {
  if (!space.sagaId) return null;
  return (
    projects.find(
      (project) =>
        project.environmentId === space.environmentId &&
        (project.stave?.isSaga === true || project.stave?.kind === "saga") &&
        project.stave.state !== "archived" &&
        project.stave.spaceId === space.sagaId,
    ) ?? null
  );
}
