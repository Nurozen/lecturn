import * as Dialog from "../../../components/ui/Dialog";
import { useMobileSagaIndex } from "../../../state/stave";
import { resolveRepositoryScope } from "@lecturn/client-runtime/state/repositoryScope";
import { useProjects } from "../../../state/entities";
import { useOpenPullRequest } from "../../../native/useOpenPullRequest";
import { tryOpenExternalUrl } from "../../../lib/openExternalUrl";
import {
  type GitActionRequestInput,
  buildMenuItems,
  getGitActionDisabledReason,
  requiresDefaultBranchConfirmation,
} from "@lecturn/client-runtime/state/vcs";
import type { ThreadRepositorySection } from "@lecturn/client-runtime/state/thread-repositories";
import { isStaveProject, type ProjectGitTarget } from "@lecturn/client-runtime/state/projectGit";
import { sourceControlClients } from "@lecturn/client-runtime/source-control-clients";
import { changeRequestTermKind } from "../../../lib/changeRequestTerm";
import { EnvironmentId, ThreadId, type ProjectId, WS_METHODS } from "@lecturn/contracts";
import {
  CommonActions,
  StackActions,
  useNavigation,
  type StaticScreenProps,
} from "@react-navigation/native";
import { T, useGT, useMessages } from "gt-react-native";
import { createEnvironmentRpcQueryAtomFamily } from "@lecturn/client-runtime/state/runtime";
import { connectionAtomRuntime } from "../../../connection/runtime";
import { WatchPullRequestButton } from "../../pull-request-watch/WatchPullRequestButton";
import { use, useEffect, useState } from "react";
import { View } from "react-native";
import { RefreshControl } from "../../../components/ui/RefreshControl";
import { NativeScrollView } from "../../../native/NativeScrollViewMarker";

import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppBar } from "../../../components/ui/AppBar";
import { ListRow } from "../../../components/ui/ListRow";
import { ListSection } from "../../../components/ui/ListSection";
import { groupedListInsets } from "../../../components/ui/listMetrics";
import { ScreenContent } from "../../../components/ui/ScreenContent";
import { SheetPane } from "../../../components/ui/SheetPane";
import { InspectorSheetContext } from "../../layout/workspace-inspector-sheet";
import { AppText as Text } from "../../../components/ui/AppText";
import { filesystemEnvironment } from "../../../state/filesystem";
import { useEnvironmentQuery } from "../../../state/query";
import {
  gitRepositoryRouteParams,
  gitRepositoryTargetFromRoute,
  type GitRepositoryRouteParams,
} from "../../../state/thread-git-target";
import {
  unpinRepositoryFromThread,
  useThreadRepositoryPins,
} from "../../../state/thread-repository-pins";
import { offersProjectRepositories } from "../../../state/projectRepositories";
import { useThreadSelection } from "../../../state/use-thread-selection";
import { useSelectedThreadGitActions } from "../../../state/use-selected-thread-git-actions";
import { useSelectedThreadGitState } from "../../../state/use-selected-thread-git-state";
import { useSelectedThreadWorktree } from "../../../state/use-selected-thread-worktree";
import { vcsEnvironment } from "../../../state/vcs";
import { menuItemIconName, statusSummary } from "./gitSheetComponents";
import { ThreadRepositoryRows } from "./ThreadRepositoryRows";
import {
  LinkedPullRequestRow,
  linkedPullRequestKey,
  useLinkedPullRequestLines,
} from "../LinkedPullRequestList";
import { useLinkedPullRequestActions } from "../useLinkedPullRequestActions";
import { PullRequestGlyph } from "../../pull-requests/pullRequestGlyphs";

const spacePullRequests = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:project-pull-requests",
  tag: WS_METHODS.pullRequestsList,
  staleTimeMs: 30_000,
});

function ProjectPullRequests(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const projects = useProjects();
  const sagaIndex = useMobileSagaIndex(projects, true);
  const projectIds = [
    ...new Set([
      props.projectId,
      ...resolveRepositoryScope({
        projects,
        sagaIndex,
        roots: [{ environmentId: props.environmentId, projectId: props.projectId }],
      }).flatMap((target) => target.projectIds),
    ]),
  ];
  const query = useEnvironmentQuery(
    spacePullRequests({
      environmentId: props.environmentId,
      input: { projectIds, state: "open", limit: 50 },
    }),
  );
  const groups = new Map<string, NonNullable<typeof query.data>["entries"][number][]>();
  for (const pr of query.data?.entries ?? []) {
    const key = `${pr.host} / ${pr.repository}`;
    const group = groups.get(key) ?? [];
    group.push(pr);
    groups.set(key, group);
  }
  return (
    <ListSection title={gt("Pull requests")}>
      {query.error ? <PullRequestsNotice text={query.error} /> : null}
      {query.isPending && !query.data ? (
        <PullRequestsNotice text={gt("Loading pull requests…")} />
      ) : null}
      {query.data?.entries.length === 0 && query.data.errors.length === 0 ? (
        <PullRequestsNotice text={gt("No open pull requests.")} />
      ) : null}
      {[...groups].map(([repository, prs]) => (
        <View key={repository}>
          <PullRequestsNotice text={repository} />
          {prs.map((pr) => (
            <View key={pr.number}>
              <ListRow
                icon={PullRequestGlyph.pullRequest}
                label={`#${pr.number} ${pr.title}`}
                description={[
                  `${pr.headBranch} → ${pr.baseBranch}`,
                  ...(pr.isDraft ? [gt("Draft")] : []),
                ].join(" · ")}
                onPress={() => {
                  void tryOpenExternalUrl(pr.url, "pull-request");
                }}
              />
              <WatchPullRequestButton
                environmentId={props.environmentId}
                threadId={props.threadId}
                reference={{
                  projectId: pr.projectId,
                  host: pr.host,
                  repository: pr.repository,
                  number: pr.number,
                }}
              />
            </View>
          ))}
        </View>
      ))}
      {query.data?.errors.map((error) => (
        <PullRequestsNotice key={`${error.projectId}:${error.message}`} text={error.message} />
      ))}
      {query.data?.truncated ? (
        <PullRequestsNotice text={gt("Showing the first 50 open pull requests per repository.")} />
      ) : null}
      <ListRow icon="arrow.clockwise" label={gt("Refresh pull requests")} onPress={query.refresh} />
    </ListSection>
  );
}

function PullRequestsNotice(props: { readonly text: string }) {
  return (
    <Text textRole="footnote" className="px-4 pt-3 text-foreground-muted">
      {props.text}
    </Text>
  );
}

function SpaceRepositoryRow(props: {
  readonly environmentId: EnvironmentId;
  readonly target: ProjectGitTarget;
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly onSelect: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const query = useEnvironmentQuery(
    vcsEnvironment.status({ environmentId: props.environmentId, input: { cwd: props.target.cwd } }),
  );
  const conflicts = query.data?.workingTree.files.filter((file) => file.conflicted).length ?? 0;
  const status = [
    query.data?.refName ?? props.target.branch ?? gt("Detached HEAD"),
    query.error ?? statusSummary(query.data, m),
    ...(conflicts > 0
      ? [
          gt("{count, plural, one {{count} conflict} other {{count} conflicts}}", {
            count: conflicts,
          }),
        ]
      : []),
  ].join(" · ");
  return (
    <ListRow
      icon={props.selected ? "checkmark.circle" : "folder"}
      label={
        props.target.mode === "reference"
          ? gt("{repository} · Read-only reference", { repository: props.target.repoName })
          : props.target.repoName
      }
      description={`${status}\n${props.target.cwd}`}
      disabled={props.disabled}
      onPress={props.onSelect}
    />
  );
}

type GitOverviewSheetProps = StaticScreenProps<
  {
    readonly environmentId: string;
    readonly threadId: string;
  } & GitRepositoryRouteParams
> & {
  readonly presentation?: "sheet" | "inspector";
};

export function GitOverviewSheet(props: GitOverviewSheetProps) {
  const navigation = useNavigation();
  const { environmentId, threadId } = props.route.params;
  const isBlankLink = environmentId.trim().length === 0 || threadId.trim().length === 0;
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- pops the navigator when the route link names a blank environment or thread
  useEffect(() => {
    if (isBlankLink) navigation.goBack();
  }, [isBlankLink, navigation]);
  if (isBlankLink) return null;
  return <GitOverviewSheetContent {...props} />;
}

function GitOverviewSheetContent(props: GitOverviewSheetProps) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const presentation = props.presentation ?? "sheet";
  const isInspector = presentation === "inspector";
  const closeInspectorSheet = use(InspectorSheetContext);
  const presentRoute = (present: () => void) =>
    closeInspectorSheet ? closeInspectorSheet(present) : present();
  const environmentId = EnvironmentId.make(props.route.params.environmentId);
  const threadId = ThreadId.make(props.route.params.threadId);
  const { selectedThread, selectedThreadProject, selectedEnvironmentRuntime } =
    useThreadSelection();
  const openPullRequest = useOpenPullRequest({
    replace: presentation === "sheet",
    context: selectedThread ?? undefined,
  });
  // A tracked repository instead of the thread's own folder: thread-only rows stay off for it.
  const repository = gitRepositoryTargetFromRoute(props.route.params);
  const repositoryParams = gitRepositoryRouteParams(repository);
  const offersRepositories = offersProjectRepositories(selectedThreadProject);
  const {
    selectedThreadGitCwd,
    selectedThreadWorktreePath,
    selectedThreadGitTargets,
    selectedThreadGitRepository,
    selectGitRepository,
  } = useSelectedThreadWorktree(repository);
  const threadRef = { environmentId, threadId };
  const pinnedRepositories = useThreadRepositoryPins(threadRef);
  const isPinnedRepository =
    repository !== undefined &&
    pinnedRepositories.some((pin) => pin.repositoryPath === repository.key);
  const linkedPrLines = useLinkedPullRequestLines(selectedThread, selectedEnvironmentRuntime);
  const linkedPrActions = useLinkedPullRequestActions({
    thread: selectedThread,
    project: selectedThreadProject,
    runtime: selectedEnvironmentRuntime,
  });
  const gitState = useSelectedThreadGitState(repository);
  const gitActions = useSelectedThreadGitActions(repository);
  const { canWriteSourceControl, canChangeThreadBranch } = gitActions;
  const worktreesSupported = !isStaveProject(selectedThreadProject);
  const readOnly = selectedThreadGitRepository?.mode === "reference";
  const repoParams =
    !worktreesSupported && selectedThreadGitRepository
      ? { repoKey: selectedThreadGitRepository.key }
      : {};

  const gitStatus = useEnvironmentQuery(
    selectedThread !== null && selectedThreadGitCwd !== null
      ? vcsEnvironment.status({
          environmentId: selectedThread.environmentId,
          input: { cwd: selectedThreadGitCwd },
        })
      : null,
  );

  const isRepo = selectedThreadGitCwd !== null && (gitStatus.data?.isRepo ?? true);
  // A plain folder that tracks repositories has no branch of its own; its turns still have diffs.
  const projectRepositoryCount = offersRepositories
    ? (selectedThreadProject?.trackedFolders?.length ?? 0)
    : 0;
  const trackedRepositoryCount = isRepo || repository !== undefined ? 0 : projectRepositoryCount;
  // A worktree thread reaches tracked repositories only through its own task folder.
  const taskFolderQuery = useEnvironmentQuery(
    selectedThread !== null && selectedThreadWorktreePath !== null && projectRepositoryCount > 0
      ? filesystemEnvironment.taskFolder({
          environmentId: selectedThread.environmentId,
          input: { worktreePath: selectedThreadWorktreePath },
        })
      : null,
  );
  const taskFolder = taskFolderQuery.data?.taskFolder ?? null;
  // Also for a project that tracks nothing: a thread can change a submodule.
  const listsRepositories =
    repository === undefined && selectedThreadProject !== null && offersRepositories;
  const reachesTracked =
    projectRepositoryCount > 0 && (selectedThreadWorktreePath === null || taskFolder !== null);
  const currentBranchLabel =
    repository !== undefined
      ? repository.name
      : trackedRepositoryCount > 0
        ? // A task folder's plain project folder has no branch; its repositories are on the thread's.
          ((taskFolder === null ? null : selectedThread?.branch) ??
          selectedThreadProject?.title ??
          gt("Repositories"))
        : (gitStatus.data?.refName ??
          selectedThreadGitRepository?.branch ??
          selectedThread?.branch ??
          gt("Detached HEAD"));
  const currentStatusSummary =
    repository !== undefined
      ? gitStatus.data?.isRepo
        ? `${gitStatus.data.refName ?? gt("Detached HEAD")} · ${statusSummary(gitStatus.data, m)}`
        : statusSummary(gitStatus.data, m)
      : taskFolder !== null && trackedRepositoryCount > 0
        ? gt(
            "{count, plural, one {{count} repository worktree} other {{count} repository worktrees}}",
            { count: taskFolder.repositories.length },
          )
        : trackedRepositoryCount > 0
          ? gt("{count, plural, one {{count} repository} other {{count} repositories}}", {
              count: trackedRepositoryCount,
            })
          : statusSummary(gitStatus.data, m);
  const currentWorktreePath = repository === undefined ? selectedThreadWorktreePath : null;
  const gitOperationLabel = gitState.gitOperationLabel;
  const busy = gitOperationLabel !== null;
  const hasPrimaryRemote = gitStatus.data?.hasPrimaryRemote ?? false;
  const isDefaultRef = gitStatus.data?.isDefaultRef ?? false;

  const menuItems = isRepo
    ? buildMenuItems(gitStatus.data, busy, hasPrimaryRemote, m).filter(
        (item) => !readOnly || item.kind === "open_pr",
      )
    : [];

  const sheetMenuItems = menuItems.map((item) => ({
    item: {
      ...item,
      disabled: item.disabled || (!canWriteSourceControl && item.kind !== "open_pr"),
    },
    disabledReason:
      !canWriteSourceControl && item.kind !== "open_pr"
        ? gt("This connection cannot change source control.")
        : getGitActionDisabledReason(
            {
              item,
              gitStatus: gitStatus.data,
              isBusy: busy,
              hasOriginRemote: hasPrimaryRemote,
            },
            m,
          ),
  }));

  const term = changeRequestTermKind(
    sourceControlClients.get(gitStatus.data?.sourceControlProvider?.kind).changeRequest,
  );

  const openExistingPr = async () => {
    const prUrl = gitStatus.data?.pr?.state === "open" ? gitStatus.data.pr.url : null;
    if (!prUrl) {
      Dialog.alert(
        gt("{term, select, mr {No open MR} cr {No open change request} other {No open PR}}", {
          term,
        }),
        gt(
          "{term, select, mr {This branch does not have an open merge request.} cr {This branch does not have an open change request.} other {This branch does not have an open pull request.}}",
          { term },
        ),
      );
      return;
    }
    if (!(await openPullRequest(prUrl))) {
      Dialog.alert(
        gt(
          "{term, select, mr {Unable to open MR} cr {Unable to open change request} other {Unable to open PR}}",
          { term },
        ),
        gt(
          "{term, select, mr {The merge request could not be opened.} cr {The change request could not be opened.} other {The pull request could not be opened.}}",
          { term },
        ),
      );
    }
  };

  const runActionWithPrompt = async (input: GitActionRequestInput) => {
    if (!canWriteSourceControl) return;
    const confirmableAction =
      input.action === "push" ||
      input.action === "create_pr" ||
      input.action === "commit_push" ||
      input.action === "commit_push_pr"
        ? input.action
        : null;
    const branchName = gitStatus.data?.refName;
    if (
      branchName &&
      confirmableAction &&
      !input.featureBranch &&
      requiresDefaultBranchConfirmation(input.action, isDefaultRef)
    ) {
      presentRoute(() =>
        navigation.navigate("GitConfirm", {
          environmentId: String(environmentId),
          threadId: String(threadId),
          ...repoParams,
          ...repositoryParams,
          confirmAction: confirmableAction,
        }),
      );
      return;
    }

    // Close a sheet so the thread shows the action's progress.
    if (!isInspector) navigation.goBack();
    else closeInspectorSheet?.();
    await gitActions.onRunSelectedThreadGitAction(input);
  };

  const onPressMenuItem = async (item: (typeof menuItems)[number]) => {
    if (item.disabled) return;
    if (item.kind === "open_pr") {
      await openExistingPr();
      return;
    }
    if (!canWriteSourceControl) return;
    if (item.dialogAction === "commit") {
      presentRoute(() =>
        navigation.navigate("GitCommit", {
          environmentId: String(environmentId),
          threadId: String(threadId),
          ...repoParams,
          ...repositoryParams,
        }),
      );
      return;
    }
    if (item.dialogAction === "push") {
      await runActionWithPrompt({ action: "push" });
      return;
    }
    if (item.dialogAction === "create_pr") {
      await runActionWithPrompt({ action: "create_pr" });
    }
  };

  const rowStatusDetail = (item: (typeof menuItems)[number]): string | undefined => {
    const status = gitStatus.data;
    if (status == null) {
      return undefined;
    }
    if (item.dialogAction === "commit" && status.hasWorkingTreeChanges) {
      const fileCount = status.workingTree?.files.length ?? 0;
      return gt("{count, plural, one {{count} file changed} other {{count} files changed}}", {
        count: fileCount,
      });
    }
    if (item.dialogAction === "push" && (status.aheadCount ?? 0) > 0) {
      const ahead = status.aheadCount ?? 0;
      return gt("{count, plural, one {{count} commit ahead} other {{count} commits ahead}}", {
        count: ahead,
      });
    }
    if (item.kind === "open_pr" && status.pr?.number != null) {
      return gt(
        "{term, select, mr {MR #{number} {state, select, open {open} closed {closed} merged {merged} other {{state}}}} cr {change request #{number} {state, select, open {open} closed {closed} merged {merged} other {{state}}}} other {PR #{number} {state, select, open {open} closed {closed} merged {merged} other {{state}}}}}",
        {
          term,
          number: status.pr.number,
          state: status.pr.state ?? "open",
        },
      );
    }
    return undefined;
  };

  const behindCount = gitStatus.data?.behindCount ?? 0;
  const pullsLatest = behindCount > 0 && !readOnly;

  const openRepository = (section: ThreadRepositorySection) => {
    const params = {
      environmentId: String(environmentId),
      threadId: String(threadId),
      repositoryCwd: section.cwd,
      repositoryName: section.name,
    };
    // A sheet swaps in place, so closing the repository or running an action lands on the thread.
    if (presentation === "sheet") {
      navigation.dispatch(StackActions.replace("GitOverview", params));
    } else {
      presentRoute(() => navigation.dispatch(StackActions.push("GitOverview", params)));
    }
  };

  // Background refreshes also report pending; using that query flag would stick the RefreshControl spinner.
  const [isRefreshing, setIsRefreshing] = useState(false);
  const handleRefresh = async () => {
    setIsRefreshing(true);
    await gitActions.refreshSelectedThreadGitStatus();
    setIsRefreshing(false);
  };

  const content = (
    <NativeScrollView
      nestedScrollEnabled
      alwaysBounceVertical
      className="flex-1 bg-screen"
      contentInsetAdjustmentBehavior="automatic"
      showsVerticalScrollIndicator={false}
      contentContainerStyle={{
        ...groupedListInsets(isInspector),
        paddingTop: 8,
        paddingBottom: Math.max(insets.bottom, 18) + 18,
      }}
      refreshControl={
        <RefreshControl refreshing={isRefreshing} onRefresh={() => void handleRefresh()} />
      }
    >
      {!worktreesSupported && repository === undefined ? (
        <ListSection
          title={gt("Space repositories")}
          footer={gt(
            "Select a repository for Git actions. Threads keep working across the whole space.",
          )}
        >
          {selectedThreadGitTargets.length === 0 ? (
            <Text textRole="footnote" className="p-4 text-foreground-muted">
              <T>This space has no repositories.</T>
            </Text>
          ) : null}
          {selectedThreadGitTargets.map((target) => (
            <SpaceRepositoryRow
              key={target.key}
              environmentId={environmentId}
              target={target}
              selected={target.key === selectedThreadGitRepository?.key}
              disabled={busy}
              onSelect={() => selectGitRepository(target.key)}
            />
          ))}
        </ListSection>
      ) : null}
      {!worktreesSupported && selectedThreadGitRepository ? (
        <ListSection title={readOnly ? gt("Inspecting reference") : gt("Selected repository")}>
          <Text selectable textRole="footnote" className="p-4 text-foreground-muted">
            {selectedThreadGitRepository.cwd}
          </Text>
        </ListSection>
      ) : null}
      {sheetMenuItems.length > 0 || pullsLatest ? (
        <ListSection>
          {sheetMenuItems.map(({ item, disabledReason }) => (
            <ListRow
              key={`${item.id}-${item.label}`}
              icon={menuItemIconName(item.icon)}
              label={item.label}
              description={disabledReason ?? rowStatusDetail(item)}
              disabled={item.disabled}
              onPress={() => void onPressMenuItem(item)}
            />
          ))}
          {pullsLatest ? (
            <ListRow
              icon="arrow.down.circle"
              label={gt("Pull latest")}
              description={
                canWriteSourceControl
                  ? gt(
                      "{count, plural, one {{count} commit behind upstream} other {{count} commits behind upstream}}",
                      { count: behindCount },
                    )
                  : gt("This connection cannot change source control.")
              }
              disabled={!canWriteSourceControl || busy || !isRepo}
              onPress={() => void gitActions.onPullSelectedThreadBranch()}
            />
          ) : null}
        </ListSection>
      ) : null}

      {listsRepositories ? (
        <ThreadRepositoryRows
          threadRef={threadRef}
          projectId={selectedThreadProject.id}
          threadCwd={selectedThreadGitCwd}
          taskFolder={taskFolder}
          reachesTracked={reachesTracked}
          onTaskFolderChange={taskFolderQuery.refresh}
          explainsEmpty={!isRepo}
          onOpen={openRepository}
        />
      ) : null}

      {repository === undefined || isPinnedRepository ? (
        <ListSection>
          {repository === undefined ? (
            <>
              <ListRow
                icon="text.bubble"
                label={gt("Review changes")}
                description={
                  !worktreesSupported
                    ? gt("Inspect changes and uncommitted edits")
                    : trackedRepositoryCount > 0
                      ? gt("Inspect turn diffs")
                      : gt("Inspect changes, uncommitted edits, and turn diffs")
                }
                disabled={busy || !(isRepo || trackedRepositoryCount > 0)}
                onPress={() => {
                  const params = { environmentId, threadId, ...repoParams };
                  if (presentation === "sheet") {
                    navigation.dispatch(StackActions.replace("ThreadReview", params));
                  } else {
                    presentRoute(() =>
                      navigation.dispatch(CommonActions.navigate("ThreadReview", params)),
                    );
                  }
                }}
              />
              <ListRow
                icon="point.topleft.down.curvedto.point.bottomright.up"
                label={worktreesSupported ? gt("Branches & worktrees") : gt("Branches")}
                description={
                  !canChangeThreadBranch
                    ? worktreesSupported
                      ? gt("View branches and worktrees")
                      : gt("View branches")
                    : worktreesSupported
                      ? gt("Switch branch, create branch, or move to a worktree")
                      : gt("Switch branch or create branch")
                }
                disabled={busy || !isRepo || readOnly}
                onPress={() =>
                  presentRoute(() =>
                    navigation.navigate("GitBranches", {
                      environmentId: String(environmentId),
                      threadId: String(threadId),
                      ...repoParams,
                    }),
                  )
                }
              />
              {linkedPrActions.canLink ? (
                <ListRow
                  icon="link"
                  label={gt(
                    "{term, select, mr {Link merge request} cr {Link change request} other {Link pull request}}",
                    { term: changeRequestTermKind(linkedPrActions.terminology) },
                  )}
                  description={gt(
                    "{term, select, mr {Attach a merge request by URL or number} cr {Attach a change request by URL or number} other {Attach a pull request by URL or number}}",
                    { term: changeRequestTermKind(linkedPrActions.terminology) },
                  )}
                  onPress={linkedPrActions.promptLink}
                />
              ) : null}
            </>
          ) : isPinnedRepository ? (
            <ListRow
              icon="pin.slash"
              label={gt("Remove from this thread")}
              description={gt("The repository stays tracked by the project")}
              disabled={busy}
              onPress={() => {
                unpinRepositoryFromThread(threadRef, repository.key);
                navigation.goBack();
              }}
            />
          ) : null}
        </ListSection>
      ) : null}

      {repository === undefined && linkedPrLines.length > 0 ? (
        <ListSection title={gt("Linked {terms}", { terms: linkedPrActions.terminology.plural })}>
          {linkedPrLines.map((line, index) => (
            <LinkedPullRequestRow
              key={linkedPullRequestKey(line)}
              line={line}
              separator={index < linkedPrLines.length - 1}
              surfaceClassName="text-grouped-card"
              openPullRequest={openPullRequest}
              actions={linkedPrActions}
            />
          ))}
        </ListSection>
      ) : null}

      {selectedThreadProject && repository === undefined ? (
        <ProjectPullRequests
          environmentId={environmentId}
          projectId={selectedThreadProject.id}
          threadId={threadId}
        />
      ) : null}
      {currentWorktreePath ? (
        <ListSection title={gt("Worktree")}>
          <Text selectable textRole="footnote" className="p-4 text-foreground-muted">
            {currentWorktreePath}
          </Text>
        </ListSection>
      ) : null}
    </NativeScrollView>
  );

  const refresh = {
    accessibilityLabel: gt("Refresh repository status"),
    disabled: busy || isRefreshing,
    onPress: () => void handleRefresh(),
  };

  return (
    <SheetPane surface={isInspector ? "screen" : "sheet"}>
      <AppBar
        title={currentBranchLabel}
        subtitle={currentStatusSummary}
        hideBottomBorder={!isInspector}
        onClose={isInspector ? undefined : () => navigation.goBack()}
        refresh={refresh}
      />
      <ScreenContent insetHorizontal={isInspector ? true : undefined}>{content}</ScreenContent>
    </SheetPane>
  );
}
