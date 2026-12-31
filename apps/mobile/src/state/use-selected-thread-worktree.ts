import { useMemo } from "react";
import { resolveProjectGitTargets } from "@lecturn/client-runtime/state/projectGit";
import { useThreadGitSelection } from "./thread-git-selection";

import { offersProjectRepositories } from "./projectRepositories";
import {
  resolveThreadGitTarget,
  selectThreadGitRepository,
  type ThreadGitSelection,
} from "./stave-git-target";
import { useSelectedThreadWorktreePath } from "./use-thread-detail";
import { useThreadSelection } from "./use-thread-selection";
import { resolvePreferredThreadWorktreePath } from "../features/terminal/terminalLaunchContext";

/**
 * `selectedThreadCwd` is where files and terminals open. Git surfaces use `selectedThreadGitCwd`:
 * a Stave space selects its checkout apart from the thread, and `selection` names another.
 */
export function useSelectedThreadWorktree(selection?: ThreadGitSelection) {
  const repoKey = typeof selection === "string" ? selection : undefined;
  const repository = typeof selection === "object" ? selection : undefined;
  const { selectedThread, selectedThreadProject } = useThreadSelection();
  const { selectedRepoKey, selectRepository } = useThreadGitSelection(
    selectedThread ? JSON.stringify([selectedThread.environmentId, selectedThread.id]) : null,
  );
  const selectedThreadGitTargets = useMemo(
    () => resolveProjectGitTargets({ project: selectedThreadProject, includeReferences: true }),
    [selectedThreadProject],
  );
  const selectedThreadGitRepository = selectThreadGitRepository(
    selectedThreadGitTargets,
    repoKey ?? selectedRepoKey,
    repoKey !== undefined,
  );
  const pinnedRepositoryMissing = repoKey !== undefined && selectedThreadGitRepository === null;
  const detailWorktreePath = useSelectedThreadWorktreePath();

  const selectedThreadWorktreePath = resolvePreferredThreadWorktreePath({
    threadShellWorktreePath: selectedThread?.worktreePath ?? null,
    threadDetailWorktreePath: detailWorktreePath,
  });
  const selectedThreadBranch = selectedThread?.branch ?? null;
  const gitTarget = useMemo(
    () =>
      resolveThreadGitTarget({
        project: selectedThreadProject,
        selectedRepoKey: repoKey ?? selectedRepoKey,
        thread: { branch: selectedThreadBranch, worktreePath: selectedThreadWorktreePath },
      }),
    [
      repoKey,
      selectedRepoKey,
      selectedThreadBranch,
      selectedThreadProject,
      selectedThreadWorktreePath,
    ],
  );

  const shared = {
    selectedThreadGitTargets,
    selectGitRepository: selectRepository,
    selectedThreadWorktreePath,
    selectedThreadCwd: selectedThreadWorktreePath ?? selectedThreadProject?.workspaceRoot ?? null,
  };
  if (repository !== undefined) {
    // A route must not reach around the Stave manifest, its read-only references, or an app.
    const offered = offersProjectRepositories(selectedThreadProject);
    return {
      ...shared,
      selectedThreadGitRepository: null,
      selectedThreadGitCwd: offered ? repository.cwd : null,
      selectedThreadGitBranch: null,
    };
  }
  return {
    ...shared,
    selectedThreadGitRepository,
    selectedThreadGitCwd: pinnedRepositoryMissing ? null : gitTarget.cwd,
    selectedThreadGitBranch: pinnedRepositoryMissing ? null : gitTarget.branch,
  };
}
