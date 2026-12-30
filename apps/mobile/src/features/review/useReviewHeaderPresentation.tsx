import { useEnvironmentQuery } from "../../state/query";
import { offersProjectRepositories } from "../../state/projectRepositories";
import { useSelectedThreadGitActions } from "../../state/use-selected-thread-git-actions";
import { useSelectedThreadGitState } from "../../state/use-selected-thread-git-state";
import { useSelectedThreadWorktree } from "../../state/use-selected-thread-worktree";
import { useThreadSelection } from "../../state/use-thread-selection";
import { vcsEnvironment } from "../../state/vcs";
import { useThreadGitMenuDefinition } from "../threads/ThreadGitControls";
import type { EnvironmentId, ThreadId } from "@lecturn/contracts";
import type { ReviewSectionItem } from "./reviewModel";
import type { AppBarMenuItem, AppBarMenu } from "../../components/ui/AppBar.types";
import type { AppSymbolName } from "../../components/ui/AppSymbol";

interface ReviewHeaderPresentation {
  readonly title: string;
  readonly subtitle: string;
  readonly gitMenu: AppBarMenu | null;
  readonly menuIcon: AppSymbolName;
  readonly refreshAction?: AppBarMenuItem;
}

export function useReviewHeaderPresentation(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** Pinned Stave repository; scopes git state, actions, and the menu to it. */
  readonly repoKey?: string | undefined;
  readonly title: string;
  readonly subtitle: string;
  readonly androidSubtitle: string;
  readonly selectedThreadCwd: string | null;
  readonly selectedSection: ReviewSectionItem | null;
  readonly onRefresh: () => Promise<void>;
}): ReviewHeaderPresentation {
  const { selectedThread, selectedThreadProject } = useThreadSelection();
  const { selectedThreadGitBranch, selectedThreadGitRepository } = useSelectedThreadWorktree(
    props.repoKey,
  );
  const gitState = useSelectedThreadGitState(props.repoKey);
  const gitActions = useSelectedThreadGitActions(props.repoKey);
  const gitStatusQuery = useEnvironmentQuery(
    selectedThread !== null && props.selectedThreadCwd !== null
      ? vcsEnvironment.status({
          environmentId: selectedThread.environmentId,
          input: { cwd: props.selectedThreadCwd },
        })
      : null,
  );
  // Selection-based git hooks apply only to reviews of the selected thread.
  const gitMenuAvailable =
    selectedThread !== null &&
    String(selectedThread.id) === String(props.threadId) &&
    selectedThreadGitRepository?.mode !== "reference";
  const gitMenu = useThreadGitMenuDefinition({
    environmentId: props.environmentId,
    threadId: props.threadId,
    currentBranch: selectedThreadGitBranch,
    ...(props.repoKey ? { repoKey: props.repoKey } : {}),
    tracksRepositories:
      offersProjectRepositories(selectedThreadProject) &&
      (selectedThreadProject?.trackedFolders?.length ?? 0) > 0,
    gitStatus: gitStatusQuery.data,
    gitOperationLabel: gitState.gitOperationLabel,
    onPull: gitActions.onPullSelectedThreadBranch,
    onRunAction: gitActions.onRunSelectedThreadGitAction,
  });
  return {
    title: props.title,
    subtitle: props.subtitle,
    menuIcon: "ellipsis",
    gitMenu: gitMenuAvailable ? gitMenu : null,
  };
}
