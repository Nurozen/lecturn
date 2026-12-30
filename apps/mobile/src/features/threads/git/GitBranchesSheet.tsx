import { isStaveProject } from "@lecturn/client-runtime/state/projectGit";
import { sanitizeFeatureBranchName } from "@lecturn/shared/git";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useState } from "react";

import { SheetHeader } from "../../../components/ui/SheetHeader";
import { AppText as Text } from "../../../components/ui/AppText";
import { FitSheet } from "../../../components/ui/FitSheet";
import { FormField, FormSection } from "../../../components/ui/FormSection";
import { ListChoiceRow } from "../../../components/ui/ListChoiceRow";
import { ListSection } from "../../../components/ui/ListSection";
import { useEnvironmentQuery } from "../../../state/query";
import { useThreadSelection } from "../../../state/use-thread-selection";
import { useSelectedThreadGitActions } from "../../../state/use-selected-thread-git-actions";
import { useSelectedThreadGitState } from "../../../state/use-selected-thread-git-state";
import { useSelectedThreadWorktree } from "../../../state/use-selected-thread-worktree";
import { vcsEnvironment } from "../../../state/vcs";
import { useRefreshBranchesOnFocus } from "../use-refresh-branches-on-focus";
import { SheetActionButton } from "./gitSheetComponents";

type GitBranchesSheetProps = StaticScreenProps<{
  readonly environmentId: string;
  readonly threadId: string;
  readonly repoKey?: string;
}>;

export function GitBranchesSheet(props: GitBranchesSheetProps) {
  const gt = useGT();
  const navigation = useNavigation();
  const { selectedThread, selectedThreadProject } = useThreadSelection();
  const { selectedThreadGitCwd, selectedThreadGitRepository } = useSelectedThreadWorktree(
    props.route.params.repoKey,
  );
  useRefreshBranchesOnFocus(selectedThread?.environmentId, selectedThreadGitCwd);
  const gitState = useSelectedThreadGitState(props.route.params.repoKey);
  const gitActions = useSelectedThreadGitActions(props.route.params.repoKey);
  const { canChangeThreadBranch } = gitActions;
  // Stave threads always run in the space root, so there is no worktree to
  // create or move to; the sheet only offers branch switching there.
  const worktreesSupported = !isStaveProject(selectedThreadProject);

  const gitStatus = useEnvironmentQuery(
    selectedThread !== null && selectedThreadGitCwd !== null
      ? vcsEnvironment.branch({
          environmentId: selectedThread.environmentId,
          input: { cwd: selectedThreadGitCwd },
        })
      : null,
  );

  const currentBranch = gitStatus.data?.refName ?? selectedThread?.branch ?? null;
  // A Stave space's checkout is its selected repository, not the space root.
  const currentWorktreePath = selectedThreadGitCwd;
  const availableBranches = gitState.selectedThreadBranches;
  const branchesLoading = gitState.selectedThreadBranchesLoading;
  const busy =
    gitState.gitOperationLabel !== null ||
    selectedThreadGitRepository?.mode === "reference" ||
    selectedThreadGitCwd === null;

  const [newBranchName, setNewBranchName] = useState("");
  const [worktreeBaseBranchOverride, setWorktreeBaseBranchOverride] = useState<string | null>(null);
  const worktreeBaseBranch =
    worktreeBaseBranchOverride ?? (currentBranch === null ? "main" : currentBranch);
  const [worktreeBranchName, setWorktreeBranchName] = useState("");

  const disabledExistingBranchNames: Array<string> = [];
  for (const branch of availableBranches) {
    if (branch.worktreePath !== null && branch.worktreePath !== currentWorktreePath) {
      disabledExistingBranchNames.push(branch.name);
    }
  }
  const disabledExistingBranches = new Set(disabledExistingBranchNames);

  return (
    <FitSheet
      header={
        <SheetHeader
          title={worktreesSupported ? gt("Branches & worktrees") : gt("Branches")}
          onClose={() => navigation.goBack()}
        />
      }
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
    >
      {props.route.params.repoKey ? (
        <Text className="text-sm font-lecturn-bold android:px-4 android:pt-2">
          {selectedThreadGitRepository?.repoName ?? gt("Repository unavailable")}
        </Text>
      ) : null}
      <FormSection title={gt("New branch")}>
        <FormField
          value={newBranchName}
          onChangeText={setNewBranchName}
          placeholder="feature/mobile-polish"
          accessibilityLabel={gt("New branch name")}
        />
        <SheetActionButton
          icon="plus"
          label={gt("Create & checkout")}
          tone="primary"
          disabled={!canChangeThreadBranch || busy || newBranchName.trim().length === 0}
          onPress={() => {
            const branch = sanitizeFeatureBranchName(newBranchName.trim());
            if (branch.length === 0) return;
            void gitActions.onCreateSelectedThreadBranch(branch).then((result) => {
              if (result === null || !navigation.isFocused()) return;
              setNewBranchName("");
              navigation.goBack();
            });
          }}
        />
      </FormSection>

      {worktreesSupported ? (
        <FormSection title={gt("New worktree")}>
          <FormField
            label={gt("Base branch")}
            value={worktreeBaseBranch}
            onChangeText={setWorktreeBaseBranchOverride}
            placeholder="main"
            accessibilityLabel={gt("Worktree base branch")}
          />
          <FormField
            label={gt("New branch")}
            value={worktreeBranchName}
            onChangeText={setWorktreeBranchName}
            placeholder="feature/mobile-thread"
            accessibilityLabel={gt("Worktree branch name")}
          />
          <SheetActionButton
            icon="square.split.2x1"
            label={gt("Create worktree")}
            tone="primary"
            disabled={
              !canChangeThreadBranch ||
              busy ||
              worktreeBaseBranch.trim().length === 0 ||
              worktreeBranchName.trim().length === 0
            }
            onPress={() => {
              const baseBranch = worktreeBaseBranch.trim();
              const newBranch = worktreeBranchName.trim();
              if (baseBranch.length === 0 || newBranch.length === 0) return;
              void gitActions
                .onCreateSelectedThreadWorktree({ baseBranch, newBranch })
                .then((result) => {
                  if (result === null || !navigation.isFocused()) return;
                  setWorktreeBranchName("");
                  navigation.goBack();
                });
            }}
          />
        </FormSection>
      ) : null}

      <ListSection
        title={gt("Existing branches")}
        footer={
          branchesLoading
            ? gt("Loading branches...")
            : availableBranches.length === 0
              ? gt("No local branches found.")
              : undefined
        }
      >
        {availableBranches.map((branch, index) => {
          const disabled = disabledExistingBranches.has(branch.name);
          const subtitle = branch.worktreePath
            ? branch.worktreePath === currentWorktreePath
              ? gt("Checked out in this thread")
              : gt("Checked out in another worktree")
            : branch.isDefault
              ? gt("Default branch")
              : gt("Local branch");

          return (
            <ListChoiceRow
              key={branch.name}
              label={branch.name}
              description={subtitle}
              selected={branch.current}
              separated={index > 0}
              disabled={!canChangeThreadBranch || busy || disabled}
              onPress={() => {
                void gitActions.onCheckoutSelectedThreadBranch(branch.name).then((result) => {
                  if (result === null || !navigation.isFocused()) return;
                  navigation.goBack();
                });
              }}
            />
          );
        })}
      </ListSection>
    </FitSheet>
  );
}
