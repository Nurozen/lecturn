import { useGT, useMessages } from "gt-react-native";
import { useActiveNewTask } from "../../state/active-new-task";
import { ThreadUndoNotice } from "../home/ThreadUndoNotice";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { pickableProjectGroups } from "@lecturn/client-runtime/state/project-grouping";
import {
  useAppearancePreferences,
  useAndroidFloatingTabs,
} from "../settings/appearance/AppearancePreferencesProvider";
import { threadMoveScopes } from "../home/threadMoveScopes";
import { HierarchyRow } from "../home/HierarchyRow";
import { accountSectionFrames } from "../home/accountSectionFrames";
import { HIERARCHY_LAYOUT_TRANSITION } from "../home/hierarchyMotion";
import { AnimatedLegendList } from "@legendapp/list/reanimated";
import { AccountSurfaceColorContext } from "../../lib/accountTintContext";
import { useAccountRowColors } from "../home/useAccountRowColors";
import {
  useAccountSectionDisplayStates,
  toggleMobileAccountSection,
  isAccountSectionKey,
} from "../home/accountSectionExpansion";
import { useAccountSections, useAccountAttention } from "../home/useAccountSections";
import { AccountSectionHeader } from "../home/AccountSectionHeader";
import { buildSidebarHierarchy } from "./sidebar-hierarchy";
import { useMobileSagaIndex, useSidebarNestSagas } from "../../state/stave";
import { ArcaneBackdrop } from "../../components/ArcaneBackdrop";
import type { ThreadMoveDestination } from "./threadOrder";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@lecturn/client-runtime/state/shell";
import { threadSearchMatchKey } from "@lecturn/client-runtime/state/thread-search";

import { useAtomValue } from "@effect/atom-react";
import { useMemo, useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { GestureDetector, useNativeGesture } from "react-native-gesture-handler";
import type { SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";
import { FLOATING_TABS } from "../layout/workspace/floating-workspace-tabs";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import { useListedProjects, useListedThreadShells, useThreadShells } from "../../state/entities";
import { useThreadSearch } from "../../state/queries";
import { useThreadListV2ShelfPreferences } from "./use-thread-list-v2-shelf-preferences";
import { useThreadListNow } from "./use-thread-list-now";
import { usePendingThreadOrder } from "../../state/thread-order";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import {
  useLaunchingThreads,
  usePendingNewTasks,
  type PendingNewTask,
} from "../../state/use-pending-new-tasks";
import { useQueuedThreadKeys } from "../../state/use-thread-outbox";
import { useWorkspaceState } from "../../state/workspace";
import { useSavedRemoteConnections } from "../../state/use-remote-environment-registry";
import { useThreadListV2 } from "./useThreadListV2";
import { useSidebarRowThreadKey } from "./useSidebarRowThreadKey";
import { useThreadJumpShortcuts } from "../keyboard/threadKeyboardShortcuts";
import { requestThreadMessageJump } from "./threadMessageJump";
import { useThreadListSearchMatches } from "./useThreadListSearchMatches";
import { useHomeListOptions } from "../home/home-list-options";
import {
  buildHomeListFilterMenuItems,
  homeListFilterEnvironments,
} from "../home/home-list-filter-menu";
import {
  buildHomeHierarchyV2Items,
  DEFAULT_GROUP_DISPLAY_STATE,
  homeListItemsAreEqual,
  nextGroupDisplayState,
  type HomeGroupDisplayAction,
  type HomeGroupDisplayState,
  type HomeHierarchyV2Item,
} from "../home/homeListItems";
import {
  buildHomeProjectScopes,
  buildHomeThreadGroups,
  resolveHomeProjectFilterScope,
  sortHomeProjectScopes,
} from "../home/homeThreadList";
import { SwipeableScrollGateProvider, useSwipeableScrollGate } from "../home/thread-swipe-actions";
import { usePendingTaskListActions } from "../home/usePendingTaskListActions";
import { useThreadListActions } from "../home/useThreadListActions";
import { useFabScroll } from "../home/FabScrollContext";
import { WorkspaceListHeader } from "../layout/workspace/WorkspaceListHeader";
import { WorkspaceSidebarColumn } from "../layout/workspace/WorkspaceSidebarColumn";
import { ThreadListGroupHeader, THREAD_ACTIVITY_VIEWABILITY_CONFIG } from "./thread-list-items";
import {
  ThreadListV2PendingRow,
  ThreadListV2Row,
  ThreadListV2SettledShelfHeader,
  ThreadListV2ShowMoreRow,
  ThreadListV2SnoozedShelfHeader,
  ThreadListV2WorkingShelfHeader,
} from "./thread-list-v2-items";
import { useThreadRowProviderInstanceResolver } from "./thread-provider-instance";
import type { ThreadPrPresentation } from "../../state/thread-pr-presentation";
import { ThreadPrDemandProvider } from "../../state/thread-pr-demand";
import {
  isThreadListV2ListItem,
  threadListV2ListItemsAreEqual,
  type ThreadListV2ListItem,
} from "./threadListV2";
import { SquireHomeListRow, useSquireHomeItems } from "../squires/SquireHomeRows";
import { SquireMotionClock } from "../squires/SquireIndicator";
import { isHomeSquireItem } from "../squires/squireHomeItems.logic";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";

type SidebarListItem = (
  | HomeHierarchyV2Item
  | {
      readonly type: "v2-show-more";
      readonly key: string;
      readonly hiddenCount: number;
      readonly state?: "loading" | "failed";
    }
) & { readonly depth?: number };

/** Android hosts the sidebar list on the Material screen surface, so its rows
    and headers keep the compact Home margins. */
const SIDEBAR_ROW_PANE = Platform.OS === "android" ? "screen" : "sidebar";
const SIDEBAR_HEADER_VARIANT = Platform.OS === "android" ? "compact" : "sidebar";
/** Hierarchy groups only supply project/saga structure here (row order comes
    from the v2 partition), so their internal thread order is fixed. */
const HIERARCHY_THREAD_SORT_ORDER = "updated_at";

interface ThreadNavigationSidebarProps {
  readonly width: number;
  readonly visible: boolean;
  readonly selectedThreadKey: string | null;
  readonly onOpenSettings: () => void;
  readonly onOpenEnvironmentSettings: () => void;
  readonly onNewThreadOnBranch: (thread: EnvironmentThreadShell) => void;
  readonly onNewThreadInProject: (project: EnvironmentProject) => void;
  readonly onOpenPendingTask: (pendingTask: PendingNewTask) => void;
  readonly onSearchQueryChange: (query: string) => void;
  /** Only the scoping fields are needed: forking selects a child thread whose
      full shell has not arrived yet. */
  readonly onSelectThread: (thread: Pick<EnvironmentThreadShell, "environmentId" | "id">) => void;
  readonly onOpenThreadPullRequests: (
    thread: EnvironmentThreadShell,
    pr: ThreadPrPresentation,
  ) => void;
  readonly onRequestVisibility: () => void;
  readonly searchQuery: string;
}

export function ThreadNavigationSidebar(props: ThreadNavigationSidebarProps) {
  // Lecturn: one motion clock for every Squire indicator in the sidebar list.
  return (
    <ThreadPrDemandProvider visible={props.visible}>
      <SquireMotionClock>
        <WorkspaceSidebarColumn width={props.width}>
          <ThreadNavigationSidebarPane {...props} />
        </WorkspaceSidebarColumn>
      </SquireMotionClock>
    </ThreadPrDemandProvider>
  );
}

function ThreadNavigationSidebarPane(props: ThreadNavigationSidebarProps) {
  const gt = useGT();
  const messages = useMessages();
  const accountSections = useAccountSections();
  const attention = useAccountAttention(accountSections);
  const floatingTabsEnabled = useAndroidFloatingTabs();
  const { themeVariables: materialTheme } = useAppearancePreferences();
  const drawerColor = materialTheme["--color-drawer"];

  const insets = useSafeAreaInsets();
  const { fabClearance, fabSize } = useAndroidControlSizing();
  const projects = useListedProjects();
  const threads = useListedThreadShells();
  const allThreadShells = useThreadShells();
  const selectedThreadKey = useSidebarRowThreadKey(props.selectedThreadKey);
  const { environments: workspaceEnvironments, state: catalogState } = useWorkspaceState();
  const { savedConnectionsById } = useSavedRemoteConnections();
  const openSwipeableRef = useRef<SwipeableMethods | null>(null);
  const sidebarScrollGesture = useNativeGesture();
  const {
    archiveThread,
    confirmDeleteThread,
    settleThread,
    snoozeThread,
    unsnoozeThread,
    unsettleThread,
    pinThread,
    unpinThread,
    setThreadAutoSettle,
    moveThread,
    renameThread,
    regenerateThreadTitle,
    forkThread,
  } = useThreadListActions();
  const nestSagas = useSidebarNestSagas();
  const pendingTasks = usePendingNewTasks();
  const launchingThreads = useLaunchingThreads(threads);
  const activeNewTask = useActiveNewTask();
  const queuedThreadKeys = useQueuedThreadKeys();
  const selectDetail = useSelectWorkspaceDetail();
  const { confirmDeletePendingTask } = usePendingTaskListActions((params) =>
    selectDetail({ name: "Thread", params }),
  );
  const environments = homeListFilterEnvironments(workspaceEnvironments);
  const availableEnvironmentIds = new Set(
    environments.map((environment) => environment.environmentId),
  );
  const { options, setSelectedEnvironmentId, setSelectedProjectKey } =
    useHomeListOptions(availableEnvironmentIds);
  const searchEnvironmentIds =
    options.selectedEnvironmentId === null
      ? workspaceEnvironments
          .filter((environment) => environment.connectionState === "connected")
          .map((environment) => environment.environmentId)
      : workspaceEnvironments.some(
            (environment) =>
              environment.environmentId === options.selectedEnvironmentId &&
              environment.connectionState === "connected",
          )
        ? [options.selectedEnvironmentId]
        : [];
  const projectScopes = useMemo(
    () =>
      buildHomeProjectScopes(
        {
          accountSections,
          projects,
          environmentId: options.selectedEnvironmentId,
          projectGroupingMode: options.projectGroupingMode,
        },
        messages,
      ),
    [
      accountSections,
      projects,
      options.selectedEnvironmentId,
      options.projectGroupingMode,
      messages,
    ],
  );
  const projectFilterOptions = pickableProjectGroups(
    sortHomeProjectScopes({
      scopes: projectScopes,
      threads,
      pendingTasks: [],
      projectSortOrder: "updated_at",
    }),
  ).map((scope) => ({
    key: scope.key,
    label: scope.title,
  }));
  const projectTitleByProjectKey = useMemo(
    () =>
      new Map(
        projectScopes.flatMap((scope) =>
          scope.projectRefs.map(
            (projectRef) =>
              [
                scopedProjectKey(projectRef.environmentId, projectRef.projectId),
                scope.title,
              ] as const,
          ),
        ),
      ),
    [projectScopes],
  );
  const selectedProjectScope = resolveHomeProjectFilterScope(projectScopes, projects, options);
  const threadSearch = useThreadSearch(
    searchEnvironmentIds,
    props.searchQuery,
    selectedProjectScope === null
      ? {}
      : { projectIds: selectedProjectScope.projectRefs.map((ref) => ref.projectId) },
  );
  // This map reaches LegendList's extraData, which re-renders every row whenever it changes
  // identity; the hook keeps it stable.
  const threadSearchMatchByKey = useThreadListSearchMatches(threads, threadSearch);
  const matchedThreadKeys = new Set(threadSearchMatchByKey.keys());
  const selectedProjectKey = selectedProjectScope?.key ?? null;
  const selectedProjectRefs =
    selectedProjectScope === null
      ? null
      : new Set(
          selectedProjectScope.projectRefs.map((projectRef) =>
            scopedProjectKey(projectRef.environmentId, projectRef.projectId),
          ),
        );
  const scopedProjects =
    selectedProjectRefs === null
      ? projects
      : projects.filter((project) =>
          selectedProjectRefs.has(scopedProjectKey(project.environmentId, project.id)),
        );
  const scopedThreads =
    selectedProjectRefs === null
      ? threads
      : threads.filter((thread) =>
          selectedProjectRefs.has(scopedProjectKey(thread.environmentId, thread.projectId)),
        );
  const scopedPendingTasks =
    selectedProjectRefs === null
      ? pendingTasks
      : pendingTasks.filter((pendingTask) =>
          selectedProjectRefs.has(
            scopedProjectKey(pendingTask.environmentId, pendingTask.projectId),
          ),
        );
  const sagaIndex = useMobileSagaIndex(scopedProjects, nestSagas && props.visible);
  const groups = buildHomeThreadGroups({
    accountSections,
    includeStaveProjects: nestSagas,
    sagaIndex,
    projects: scopedProjects,
    threads: scopedThreads,
    pendingTasks: scopedPendingTasks,
    queuedThreadKeys,
    environmentId: options.selectedEnvironmentId,
    searchQuery: props.searchQuery,
    matchedThreadKeys,
    projectSortOrder: options.projectSortOrder,
    threadSortOrder: HIERARCHY_THREAD_SORT_ORDER,
    projectGroupingMode: options.projectGroupingMode,
    resolve: messages,
  });
  const [groupDisplayStates, setGroupDisplayStates] = useState<
    ReadonlyMap<string, HomeGroupDisplayState>
  >(() => new Map());
  const updateGroupDisplay = (key: string, action: HomeGroupDisplayAction) => {
    if (isAccountSectionKey(key) && action === "toggle-collapsed") {
      toggleMobileAccountSection(key);
      return;
    }
    setGroupDisplayStates((previous) => {
      const next = new Map(previous);
      next.set(
        key,
        nextGroupDisplayState(
          previous.get(key) ?? {
            ...DEFAULT_GROUP_DISPLAY_STATE,
            collapsed: key.startsWith("settled:"),
          },
          action,
        ),
      );
      return next;
    });
  };
  const hasSearchQuery = props.searchQuery.trim().length > 0;
  const accountDisplayStates = useAccountSectionDisplayStates(groupDisplayStates);
  const projectByKey = useMemo(() => {
    const map = new Map<string, EnvironmentProject>();
    for (const project of projects) {
      map.set(scopedProjectKey(project.environmentId, project.id), project);
    }
    return map;
  }, [projects]);

  const {
    loaded: shelfPreferencesLoaded,
    settledShelfExpanded,
    snoozedShelfExpanded,
    workingShelfEnabled,
    workingShelfExpanded,
    toggleSettledShelf,
    toggleSnoozedShelf,
    toggleWorkingShelf,
  } = useThreadListV2ShelfPreferences();
  const now = useThreadListNow(threads);
  const listEnvironments = useAtomValue(threadListEnvironmentsAtom);
  const {
    providersByEnvironmentId,
    machineByEnvironmentId,
    settlementEnvironmentIds,
    snoozeEnvironmentIds,
    snoozePresetsByEnvironmentId,
    pinningEnvironmentIds,
    autoSettleOptOutEnvironmentIds,
    pinReorderEnvironmentIds,
    activeReorderEnvironmentIds,
    titleRegenerationEnvironmentIds,
    forkingEnvironmentIds,
  } = listEnvironments;
  const moveScopes = threadMoveScopes(
    buildHomeThreadGroups({
      accountSections,
      projects,
      threads,
      includeStaveProjects: nestSagas,
      sagaIndex,
      environmentId: null,
      searchQuery: "",
      projectSortOrder: options.projectSortOrder,
      threadSortOrder: HIERARCHY_THREAD_SORT_ORDER,
      projectGroupingMode: options.projectGroupingMode,
    }),
    sagaIndex,
  );
  const pendingOrder = usePendingThreadOrder(moveScopes);
  const handleMoveThread = (thread: EnvironmentThreadShell, direction: ThreadMoveDestination) => {
    const scope = moveScopes.get(scopedProjectKey(thread.environmentId, thread.projectId));
    if (scope) void moveThread(thread, direction, scope);
  };
  const resolveProviderInstance = useThreadRowProviderInstanceResolver(providersByEnvironmentId);
  const {
    layout: threadListV2Layout,
    items: threadListV2Items,
    contentOnlyThreadKeys,
    olderSettledShelf,
  } = useThreadListV2({
    threads: launchingThreads,
    allThreads: allThreadShells,
    moveScopes,
    pendingTasks,
    environmentId: options.selectedEnvironmentId,
    projectRefs: selectedProjectScope === null ? null : selectedProjectScope.projectRefs,
    searchQuery: props.searchQuery,
    searchMatches: threadSearchMatchByKey,
    settlementEnvironmentIds,
    snoozeEnvironmentIds,
    pinReorderEnvironmentIds,
    activeReorderEnvironmentIds,
    queuedThreadKeys,
    settledLimit: Number.POSITIVE_INFINITY,
    now,
    pendingOrder,
    shelfPreferencesLoaded,
    workingShelfEnabled,
    workingShelfExpanded,
    snoozedShelfExpanded,
    settledShelfExpanded: true,
    selectedThreadKey,
  });
  // Lecturn: the Squires section above the project tree, as on Home.
  const squireItems = useSquireHomeItems({
    environments,
    selectedEnvironmentId: options.selectedEnvironmentId,
    searching: hasSearchQuery,
  });
  const listItems = ((): readonly SidebarListItem[] => {
    const items: SidebarListItem[] = buildHomeHierarchyV2Items(
      {
        accountSections,
        groups,
        items: threadListV2Items,
        sagaIndex,
        displayStates: accountDisplayStates,
        searching: hasSearchQuery,
        selectedThreadKey,
        squires: squireItems,
      },
      messages,
    );
    if (settledShelfExpanded && threadListV2Layout.hiddenSettledCount > 0) {
      items.push({
        type: "v2-show-more",
        key: "v2-show-more",
        hiddenCount: threadListV2Layout.hiddenSettledCount,
        ...(olderSettledShelf.loading
          ? { state: "loading" as const }
          : olderSettledShelf.failed
            ? { state: "failed" as const }
            : {}),
      });
    }
    return items;
  })();
  const hierarchyGuides = buildSidebarHierarchy(listItems);

  const handleSwipeableWillOpen = (methods: SwipeableMethods) => {
    if (openSwipeableRef.current !== methods) {
      openSwipeableRef.current?.close();
      openSwipeableRef.current = methods;
    }
  };
  const handleSwipeableClose = (methods: SwipeableMethods) => {
    if (openSwipeableRef.current === methods) {
      openSwipeableRef.current = null;
    }
  };
  // Destructure callback props; capturing all props would invalidate these row-closing handlers on unrelated changes.
  const { onSelectThread, onOpenThreadPullRequests } = props;
  // A row listed for a message match opens the thread at that message, by
  // tap or by shortcut.
  const handleSelectThread = (thread: EnvironmentThreadShell) => {
    const key = threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id });
    const messageId = contentOnlyThreadKeys.has(key)
      ? threadSearchMatchByKey.get(key)?.messageId
      : undefined;
    if (messageId) {
      requestThreadMessageJump(scopedThreadKey(thread.environmentId, thread.id), messageId);
    }
    onSelectThread(thread);
    openSwipeableRef.current?.close();
  };
  const handleOpenThreadPullRequests = (
    thread: EnvironmentThreadShell,
    pr: ThreadPrPresentation,
  ) => {
    onOpenThreadPullRequests(thread, pr);
    openSwipeableRef.current?.close();
  };
  // Fork-then-open: select the child immediately; the detail pane shows its
  // loading state until the child's shell arrives over the socket.
  const handleForkThread = async (thread: EnvironmentThreadShell) => {
    const child = await forkThread(thread);
    if (child === null) {
      return;
    }
    openSwipeableRef.current?.close();
    onSelectThread({ environmentId: child.environmentId, id: child.threadId });
  };
  const handleScrollBeginDrag = () => {
    openSwipeableRef.current?.close();
  };
  const onFabScroll = useFabScroll();
  const { swipeEnabled, scrollGateHandlers } = useSwipeableScrollGate({
    onScroll: onFabScroll,
    onScrollBeginDrag: handleScrollBeginDrag,
  });
  // Recycle equality needs project/search data for titles and favicons; keep the minute clock on items to limit updates.
  const listExtraData = {
    queuedThreadKeys,
    hierarchyGuides,
    activeNewTask,
    selectedThreadKey: selectedThreadKey ?? "",
    projectByKey,
    projectTitleByProjectKey,
    savedConnectionsById,
    listEnvironments,
    threadSearchMatchByKey,
    workingShelfEnabled,
  };
  // Jump shortcuts walk the rendered thread rows in order; hierarchy headers
  // and collapsed groups contribute none.
  const shortcutItems = listItems.filter((item): item is SidebarListItem & ThreadListV2ListItem =>
    isThreadListV2ListItem(item),
  );
  useThreadJumpShortcuts(shortcutItems, handleSelectThread, props.onOpenPendingTask);
  const sidebarItemsAreEqual = (previous: SidebarListItem, item: SidebarListItem): boolean => {
    if (previous.depth !== item.depth) return false;
    if (isThreadListV2ListItem(previous) && isThreadListV2ListItem(item)) {
      if (previous.type === "v2-settled-shelf" && item.type === "v2-settled-shelf") {
        if (previous.groupKey !== item.groupKey) return false;
      }
      if (previous.settledBranch !== item.settledBranch) return false;
      return threadListV2ListItemsAreEqual(previous, item);
    }
    if (
      (previous.type === "header" || previous.type === "account-header") &&
      (item.type === "header" || item.type === "account-header")
    ) {
      return homeListItemsAreEqual(previous, item);
    }
    if (previous.type === "v2-show-more" && item.type === "v2-show-more") {
      return previous.hiddenCount === item.hiddenCount && previous.state === item.state;
    }
    if (isHomeSquireItem(previous) && isHomeSquireItem(item)) {
      return homeListItemsAreEqual(previous, item);
    }
    return false;
  };
  const renderListRow = ({ item }: { readonly item: SidebarListItem }) => {
    if (isHomeSquireItem(item)) return <SquireHomeListRow item={item} pane={SIDEBAR_ROW_PANE} />;
    switch (item.type) {
      case "account-header":
        return (
          <AccountSectionHeader
            item={item}
            onToggle={() => updateGroupDisplay(item.key, "toggle-collapsed")}
          />
        );
      case "v2-pending": {
        const pendingScopeKey = scopedProjectKey(
          item.pendingTask.environmentId,
          item.pendingTask.projectId,
        );
        return (
          <ThreadListV2PendingRow
            pendingTask={item.pendingTask}
            selected={
              activeNewTask?.pendingKey === item.pendingTask.key ||
              (item.pendingTask.kind === "pending" &&
                scopedThreadKey(
                  item.pendingTask.environmentId,
                  item.pendingTask.message.threadId,
                ) === selectedThreadKey)
            }
            project={projectByKey.get(pendingScopeKey) ?? null}
            environmentLabel={
              Object.keys(savedConnectionsById).length > 1
                ? (savedConnectionsById[item.pendingTask.environmentId]?.environmentLabel ?? null)
                : null
            }
            environmentMachine={machineByEnvironmentId.get(item.pendingTask.environmentId)}
            pane="sidebar"
            showPendingDivider={item.showPendingDivider}
            onSelectPendingTask={props.onOpenPendingTask}
            onDeletePendingTask={confirmDeletePendingTask}
            fullSwipeWidth={props.width - 20}
            onSwipeableClose={handleSwipeableClose}
            onSwipeableWillOpen={handleSwipeableWillOpen}
            simultaneousSwipeGesture={sidebarScrollGesture}
          />
        );
      }
      case "v2-thread": {
        const thread = item.item.thread;
        const scopeKey = scopedProjectKey(thread.environmentId, thread.projectId);
        return (
          <ThreadListV2Row
            nested
            onNewThreadOnBranch={props.onNewThreadOnBranch}
            thread={thread}
            variant={item.item.variant}
            hasQueuedMessages={item.hasQueuedMessages}
            snoozed={item.item.snoozed}
            pinned={item.item.pinned}
            wokeAt={item.item.wokeAt}
            snoozePresetMinute={item.snoozePresetMinute ?? ""}
            snoozeWakeLabelText={item.snoozeWakeLabelText}
            timeLabel={item.timeLabel}
            project={projectByKey.get(scopeKey) ?? null}
            providerInstance={resolveProviderInstance(thread)}
            providers={providersByEnvironmentId.get(thread.environmentId)}
            environmentLabel={
              Object.keys(savedConnectionsById).length > 1
                ? (savedConnectionsById[thread.environmentId]?.environmentLabel ?? null)
                : null
            }
            environmentMachine={machineByEnvironmentId.get(thread.environmentId)}
            searchMatch={
              // Only rows listed for their messages show one and open at it.
              contentOnlyThreadKeys.has(
                threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
              )
                ? threadSearchMatchByKey.get(
                    threadSearchMatchKey({
                      environmentId: thread.environmentId,
                      threadId: thread.id,
                    }),
                  )
                : undefined
            }
            searchQuery={threadSearch.query}
            pane={SIDEBAR_ROW_PANE}
            selected={
              !activeNewTask &&
              scopedThreadKey(thread.environmentId, thread.id) === selectedThreadKey
            }
            fullSwipeWidth={props.width - 20}
            onSelectThread={handleSelectThread}
            onOpenThreadPullRequests={handleOpenThreadPullRequests}
            onDeleteThread={confirmDeleteThread}
            onArchiveThread={archiveThread}
            onForkThread={handleForkThread}
            forkSupported={forkingEnvironmentIds.has(thread.environmentId)}
            onRenameThread={renameThread}
            onRegenerateThreadTitle={regenerateThreadTitle}
            titleRegenerationSupported={titleRegenerationEnvironmentIds.has(thread.environmentId)}
            settlementSupported={settlementEnvironmentIds.has(thread.environmentId)}
            onSettleThread={settleThread}
            snoozeSupported={snoozeEnvironmentIds.has(thread.environmentId)}
            snoozePresets={snoozePresetsByEnvironmentId.get(thread.environmentId)}
            pinningSupported={pinningEnvironmentIds.has(thread.environmentId)}
            autoSettleOptOutSupported={autoSettleOptOutEnvironmentIds.has(thread.environmentId)}
            reorderSupported={
              item.item.pinned
                ? pinReorderEnvironmentIds.has(thread.environmentId)
                : !workingShelfEnabled && activeReorderEnvironmentIds.has(thread.environmentId)
            }
            canMoveUp={item.canMoveUp}
            canMoveDown={item.canMoveDown}
            onSnoozeThread={snoozeThread}
            onUnsnoozeThread={unsnoozeThread}
            onUnsettleThread={unsettleThread}
            onPinThread={pinThread}
            onUnpinThread={unpinThread}
            onSetThreadAutoSettle={setThreadAutoSettle}
            onMoveThread={handleMoveThread}
            onSwipeableClose={handleSwipeableClose}
            onSwipeableWillOpen={handleSwipeableWillOpen}
            simultaneousSwipeGesture={sidebarScrollGesture}
          />
        );
      }
      case "v2-working-shelf":
        return (
          <ThreadListV2WorkingShelfHeader
            count={item.count}
            disabled={item.disabled}
            expanded={item.expanded}
            onToggle={toggleWorkingShelf}
            pane="sidebar"
          />
        );
      case "v2-snoozed-shelf":
        return (
          <ThreadListV2SnoozedShelfHeader
            count={item.count}
            disabled={item.disabled}
            expanded={item.expanded}
            onToggle={toggleSnoozedShelf}
            pane={SIDEBAR_ROW_PANE}
          />
        );
      case "v2-settled-shelf":
        return (
          <ThreadListV2SettledShelfHeader
            count={item.count}
            disabled={item.disabled}
            expanded={item.expanded}
            onToggle={
              item.groupKey
                ? () => updateGroupDisplay(item.groupKey!, "toggle-collapsed")
                : toggleSettledShelf
            }
            pane={SIDEBAR_ROW_PANE}
          />
        );
      case "v2-show-more":
        return (
          <ThreadListV2ShowMoreRow
            pane={SIDEBAR_ROW_PANE}
            hiddenCount={item.hiddenCount}
            {...(item.state === undefined ? {} : { state: item.state })}
            onPress={() => olderSettledShelf.retry()}
          />
        );
      case "header":
        return (
          <ThreadListGroupHeader
            variant={SIDEBAR_HEADER_VARIANT}
            collapsed={item.collapsed}
            isFirst={item.isFirst}
            depth={0}
            memberStatus={item.memberStatus}
            groupKey={item.group.key}
            onGroupAction={updateGroupDisplay}
            // Same gating as the compact Home list: aggregated groups have no
            // single target project, and pending-project groups hold a
            // placeholder shell rather than a real project.
            newThreadTarget={item.group.newThreadTarget}
            onNewThread={props.onNewThreadInProject}
            project={item.group.representative}
            threadCount={item.group.threads.length + item.group.pendingTasks.length}
            title={item.group.title}
            firstThread={item.group.threads[0]}
            onSelectThread={handleSelectThread}
          />
        );
    }
  };
  const header = (
    <WorkspaceListHeader
      accessibilityLabel={gt("{appName}, Threads", { appName: "Lecturn" })}
      onOpenEnvironments={props.onOpenEnvironmentSettings}
      onOpenSettings={props.onOpenSettings}
      search={{
        value: props.searchQuery,
        onChangeText: props.onSearchQueryChange,
        placeholder: gt("Search", { $context: "search field placeholder" }),
        accessibilityLabel: gt("Search threads"),
      }}
      filter={{
        customized: options.selectedEnvironmentId !== null || selectedProjectKey !== null,
        items: buildHomeListFilterMenuItems(
          {
            accountSections,
            accountAttention: attention,
            environments,
            projects: projectFilterOptions,
            selectedEnvironmentId: options.selectedEnvironmentId,
            selectedProjectKey,
            onEnvironmentChange: setSelectedEnvironmentId,
            onProjectChange: setSelectedProjectKey,
          },
          messages,
        ),
      }}
      sidebar={{
        width: props.width,
        visible: props.visible,
        onRequestVisibility: props.onRequestVisibility,
      }}
    />
  );
  const accountRowColors = useAccountRowColors(listItems);
  const sectionFrames = accountSectionFrames(listItems);
  const renderListItem = (rowProps: { readonly item: SidebarListItem }) => (
    <AccountSurfaceColorContext.Provider value={accountRowColors.get(rowProps.item.key)}>
      <HierarchyRow
        depth={rowProps.item.depth ?? 0}
        settled={
          "settledBranch" in rowProps.item &&
          rowProps.item.type !== "v2-settled-shelf" &&
          Boolean(rowProps.item.settledBranch)
        }
        frame={sectionFrames.get(rowProps.item.key)}
        guides={hierarchyGuides.get(rowProps.item.key)}
      >
        {renderListRow(rowProps)}
      </HierarchyRow>
    </AccountSurfaceColorContext.Provider>
  );

  const showAddEnvironment =
    !catalogState.isLoadingConnections &&
    !catalogState.hasReadyEnvironment &&
    !catalogState.hasConnectingEnvironment;
  const listEmpty = (
    <View>
      <Text
        className={
          Platform.OS === "android"
            ? "px-4 py-4 text-center text-sm text-drawer-foreground-muted"
            : "px-2 py-4 text-sm text-drawer-foreground-muted"
        }
      >
        {catalogState.isLoadingConnections
          ? gt("Loading threads…")
          : showAddEnvironment
            ? gt("No environments connected")
            : props.searchQuery.trim().length > 0
              ? threadSearch.isPending
                ? gt("Searching thread messages…")
                : threadSearch.failed
                  ? gt("Couldn't search thread messages")
                  : gt("No matching threads")
              : selectedProjectScope !== null
                ? gt("No threads in {project}", {
                    // Keep the template. Given the bare member, the React Compiler assumes
                    // gt() may change the scope and stops caching what the list rows receive.
                    project: `${selectedProjectScope.title}`,
                  })
                : gt("No threads yet")}
      </Text>
      {showAddEnvironment ? (
        <View className={Platform.OS === "android" ? "self-center" : "px-2"}>
          <Button
            tone="primary"
            size="compact"
            icon="plus"
            label={gt("Add environment")}
            onPress={props.onOpenEnvironmentSettings}
          />
        </View>
      ) : null}
    </View>
  );

  if (Platform.OS === "ios") {
    return (
      <>
        {header}
        <View className="flex-1">
          <ArcaneBackdrop emphasis="sidebar" />
          <SwipeableScrollGateProvider enabled={swipeEnabled}>
            <GestureDetector gesture={sidebarScrollGesture}>
              <AnimatedLegendList
                renderScrollComponent={NativeScrollView}
                itemLayoutAnimation={HIERARCHY_LAYOUT_TRANSITION}
                viewabilityConfig={THREAD_ACTIVITY_VIEWABILITY_CONFIG}
                data={listItems}
                drawDistance={500}
                estimatedItemSize={80}
                extraData={listExtraData}
                getItemType={(item) => item.type}
                itemsAreEqual={sidebarItemsAreEqual}
                keyExtractor={(item) => item.key}
                renderItem={renderListItem}
                automaticallyAdjustsScrollIndicatorInsets
                // The column lays the list under its bar, glass or solid; UIKit insets it past both.
                contentInsetAdjustmentBehavior="automatic"
                contentContainerStyle={[
                  styles.threadListContent,
                  {
                    paddingBottom: Math.max(insets.bottom, 16) + 16,
                    paddingTop: 6,
                  },
                ]}
                keyboardDismissMode="on-drag"
                keyboardShouldPersistTaps="handled"
                {...scrollGateHandlers}
                recycleItems
                scrollEventThrottle={16}
                showsVerticalScrollIndicator={false}
                style={styles.threadList}
                ListEmptyComponent={listEmpty}
              />
            </GestureDetector>
          </SwipeableScrollGateProvider>
          <ThreadUndoNotice visible={props.visible} />
        </View>
      </>
    );
  }

  // Android: the bar floats below the list.
  return (
    <View testID="thread-navigation-sidebar" className="flex-1 bg-header">
      <ArcaneBackdrop emphasis="sidebar" />
      <View
        className="flex-1"
        style={{
          marginHorizontal: 4,
          paddingBottom: insets.bottom,
          backgroundColor: drawerColor,
          borderTopLeftRadius: 28,
          borderTopRightRadius: 28,
          overflow: "hidden",
        }}
      >
        {listItems.length === 0 ? (
          <View className="flex-1 items-center justify-center">{listEmpty}</View>
        ) : (
          <SwipeableScrollGateProvider enabled={swipeEnabled}>
            <GestureDetector gesture={sidebarScrollGesture}>
              {/* oxlint-disable-next-line lecturn/require-registered-list-scroll -- The Android sidebar has no native header to register with. */}
              <AnimatedLegendList
                itemLayoutAnimation={HIERARCHY_LAYOUT_TRANSITION}
                viewabilityConfig={THREAD_ACTIVITY_VIEWABILITY_CONFIG}
                data={listItems}
                drawDistance={500}
                estimatedItemSize={80}
                extraData={listExtraData}
                getItemType={(item) => item.type}
                itemsAreEqual={sidebarItemsAreEqual}
                keyExtractor={(item) => item.key}
                renderItem={renderListItem}
                contentContainerStyle={{
                  paddingBottom: floatingTabsEnabled
                    ? FLOATING_TABS.bottom + FLOATING_TABS.edge + fabSize
                    : Math.max(insets.bottom, 16) + fabClearance - insets.bottom,
                  paddingTop: 6,
                }}
                keyboardDismissMode="on-drag"
                keyboardShouldPersistTaps="handled"
                {...scrollGateHandlers}
                recycleItems
                scrollEventThrottle={16}
                showsVerticalScrollIndicator={false}
                style={styles.threadList}
                ListEmptyComponent={listEmpty}
              />
            </GestureDetector>
          </SwipeableScrollGateProvider>
        )}
      </View>
      {header}
      <ThreadUndoNotice visible={props.visible} />
    </View>
  );
}

const styles = StyleSheet.create({
  threadList: {
    flex: 1,
  },
  threadListContent: {
    paddingHorizontal: 8,
  },
});
