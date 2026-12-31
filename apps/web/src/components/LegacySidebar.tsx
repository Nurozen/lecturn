import { msg, T, useGT, useMessages } from "gt-react";
import { m } from "~/i18n/messages";
import { asLaunchingThread } from "@lecturn/client-runtime/state/thread-inbox";
import { SidebarFolderDrop } from "./sidebar/SidebarFolderDrop";
import { resolveThreadPullRequestRef } from "@lecturn/client-runtime/state/threadPullRequests";
import { threadKey as entityThreadKey } from "@lecturn/client-runtime/state/entities";
import { accountByEnvironmentIdAtom } from "../cloud/connectAccounts";
import { useRevealActiveThread } from "./sidebar/useRevealActiveThread";
import { useSidebarAccountStyle } from "./sidebar/useSidebarAccountStyle";
import { SidebarHierarchyPanel } from "./sidebar/SidebarHierarchyPanel";
import { StaveLifecycleBadge } from "./stave/StaveLifecycleBadge";
import { useSagaSidebarTree } from "./stave/useSagaSidebarTree";
import { projectsForProjectsMode } from "@lecturn/client-runtime/state/app-projects";
import { attachSidebarTree } from "../lib/sidebarTree";
import { useSupportsMultiplePullRequests } from "~/hooks/useSupportsMultiplePullRequests";
import { resolveThreadCurrentPullRequestLink } from "@lecturn/client-runtime/thread-pull-requests";
import { Spinner } from "~/components/ui/spinner";
import {
  flattenSagaSidebarTree,
  staveSagaMemberBadges,
  threadsForSagaProject,
} from "./stave/staveSaga.logic";
import { StaveConfirmDialog } from "./stave/StaveConfirmDialog";
import { readStaveSpaceLifecycleMenuEntry } from "./stave/staveSpaceLifecycle";
import { openStaveWizard } from "../staveWizard";
import { staveStatus } from "../state/stave";
import { AsyncResult } from "effect/reactivity";
import * as Option from "effect/Option";
import {
  environmentSupportsStave,
  staveFeatureAvailable,
} from "@lecturn/client-runtime/state/stave";
import type { StaveOperation } from "@lecturn/contracts";
import { prepareStaveProjectDeletion } from "../lib/staveProjectDeletion";
import {
  SettingsIcon,
  ArchiveIcon,
  ArrowUpDownIcon,
  ChevronRightIcon,
  FolderPlusIcon,
  Globe2Icon,
  SearchIcon,
  SquarePenIcon,
  TriangleAlertIcon,
} from "lucide-react";
import {
  ChangeRequestStatusIcon,
  prStatusIndicator,
  PrStatusTooltipContent,
  ThreadTerminalStatusButton,
  ThreadStatusLabel,
  ThreadWorktreeIndicator,
  useLinkedThreadPullRequest,
} from "./ThreadStatusIndicators";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import { ProjectFavicon } from "./ProjectFavicon";
import { useAtomValue } from "@effect/atom-react";
import { autoAnimate, type AnimationController } from "@formkit/auto-animate";
import React, {
  createContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  memo,
  useContext,
  useRef,
  useState,
} from "react";
import { cn } from "~/lib/utils";
import { useShallow } from "zustand/react/shallow";
import {
  DndContext,
  type DragCancelEvent,
  type CollisionDetection,
  PointerSensor,
  type DragStartEvent,
  closestCorners,
  pointerWithin,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { restrictToFirstScrollableAncestor, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { CSS } from "@dnd-kit/utilities";
import {
  AuthOrchestrationOperateScope,
  AuthPreviewOperateScope,
  type ContextMenuItem,
  type EnvironmentId,
  ProjectId,
  type ScopedThreadRef,
  type ResolvedKeybindingsConfig,
  type SidebarProjectGroupingMode,
  resolveEnvironmentMachineKind,
  ThreadId,
} from "@lecturn/contracts";
import {
  parseScopedThreadKey,
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@lecturn/client-runtime/environment";
import { safeErrorLogAttributes } from "@lecturn/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@lecturn/client-runtime/state/runtime";
import { threadRuntimeCanArchive } from "@lecturn/client-runtime/state/models";
import { useNavigate, useRouter } from "@tanstack/react-router";
import {
  MAX_SIDEBAR_THREAD_PREVIEW_COUNT,
  MIN_SIDEBAR_THREAD_PREVIEW_COUNT,
  type SidebarProjectSortOrder,
  type SidebarThreadPreviewCount,
  type SidebarThreadSortOrder,
} from "@lecturn/contracts/settings";
import { isDesktopLocalConnectionTarget, isWslConnectionTarget } from "../connection/desktopLocal";
import { useDesktopLocalBootstraps } from "../connection/useDesktopLocalBootstraps";
import { isElectron } from "../env";
import { useStableCallback } from "../hooks/useStableCallback";
import { useOpenPrLink } from "../lib/openPullRequestLink";
import { releaseProjectDraftUploads } from "../lib/composerDraftUploads";
import { isMacPlatform } from "../lib/utils";
import { useSidebarPendingFileDropStore } from "../sidebarPendingFileDropStore";
import { makeWorkspaceFileDropHandlers } from "./chat/workspaceFileDrop";
import {
  readEnvironmentSupportsForking,
  readThreadShell,
  useProject,
  useProjects,
  useDelegatedUnderParent,
  useHiddenThreadKeys,
  useThreadShellsForProjectRefs,
  useVisibleThreadShells,
  waitForProjectRemoval,
} from "../state/entities";
import { readForkAtLatestTurn, useForkThread } from "../hooks/useForkThread";
import { useThreadRunningTerminalIds } from "../state/terminalSessions";
import { useThreadDiscoveredPorts } from "../portDiscoveryState";
import { openDiscoveredPort } from "./preview/openDiscoveredPort";
import { useAtomCommand } from "../state/use-atom-command";
import {
  ORCHESTRATION_OPERATE_DENIED_MESSAGE,
  useOrchestrationCommand,
} from "../state/use-orchestration-command";
import { previewEnvironment } from "../state/preview";
import { readEnvironmentScope, useEnvironmentScope } from "../state/session";
import {
  legacyProjectCwdPreferenceKey,
  resolveProjectExpanded,
  useUiStateStore,
} from "../uiStateStore";
import {
  resolveShortcutCommand,
  shortcutLabelForCommand,
  threadJumpCommandForIndex,
  threadJumpIndexFromCommand,
  threadTraversalDirectionFromCommand,
} from "../keybindings";
import { isModelPickerOpen } from "../modelPickerVisibility";
import { ensureLocalApi, readLocalApi } from "../localApi";
import { useComposerDraftStore, usePromotingDraftThreadKeys } from "../composerDraftStore";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useDesktopUpdateState } from "../state/desktopUpdate";

import { useThreadActions } from "../hooks/useThreadActions";
import { projectEnvironment } from "../state/projects";
import { threadEnvironment, useEnvironmentThread } from "../state/threads";
import { readUnloadedThreadCount } from "../state/olderSettledShelf";
import { useEnvironment, useEnvironments, usePrimaryEnvironmentId } from "../state/environments";
import { buildThreadRouteParams, resolveActiveThreadRouteRef } from "../threadRoutes";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { copyThreadReference } from "../lib/copyThreadReference";
import { threadChipCopyTarget } from "@lecturn/client-runtime/thread-reference";
import { RelativeTime } from "./RelativeTime";
import { Kbd } from "./ui/kbd";
import {
  getArm64IntelBuildWarningDescription,
  getDesktopUpdateActionError,
  getDesktopUpdateInstallConfirmationMessage,
  isDesktopUpdateButtonDisabled,
  resolveDesktopUpdateButtonAction,
  shouldShowArm64IntelBuildWarning,
  shouldToastDesktopUpdateActionResult,
} from "./desktopUpdate.logic";
import { showDesktopUpdateDownloadedToast } from "./desktopUpdate.toast";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "./ui/alert";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { Menu, MenuGroup, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "./ui/menu";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "./ui/number-field";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";
import {
  SidebarContent,
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar,
} from "./ui/sidebar";
import {
  getThreadKeysToDeselectAfterDelete,
  useThreadSelectionStore,
} from "../threadSelectionStore";
import { isCommandPaletteOpen, openCommandPalette } from "../commandPaletteBus";
import { readCanImportSessions } from "./ImportSessionPalette";
import {
  archiveSelectedThreadEntries,
  buildMultiSelectThreadContextMenuItems,
  deleteSelectedThreadEntries,
  filterSidebarV2VisibleThreads,
  getSidebarThreadIdsToPrewarm,
  resolveAdjacentThreadId,
  isContextMenuPointerDown,
  isSidebarNestedLinkClick,
  isTrailingDoubleClick,
  resolveProjectStatusIndicator,
  resolveSidebarThreadStatus,
  resolveThreadLastVisitedAt,
  resolveThreadStatusPill,
  orderItemsByPreferredIds,
  shouldClearThreadSelectionOnMouseDown,
  sortProjectsForSidebar,
  useSidebarRowSubscriptionLease,
  setFileDragActive,
  threadShortcutContext,
  useThreadJumpHintsVisible,
  ThreadStatusPill,
} from "./Sidebar.logic";
import { createSidebarShiftGuard } from "./Sidebar.shiftGuard";
import { sortThreads } from "@lecturn/client-runtime/state/thread-sort";
import { SidebarChromeFooter, SidebarChromeHeader } from "./sidebar/SidebarChrome";
import { AppsModeSwitch } from "./apps/AppsModeSwitch";
import {
  namedSnapshotsPerAccount,
  projectKeyMapPerAccount,
  useSidebarSegmentation,
} from "./sidebar/accountProjectGroups";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useIsMobile } from "~/hooks/useMediaQuery";
import { CommandDialogTrigger } from "./ui/command";
import { useClientSettings, updateClientSettings } from "~/hooks/useSettings";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../state/server";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { canShareWithGuestAtom, isGuestShareableThread } from "./chat/guestShareAvailability";
import { openGuestShareDialog } from "./chat/guestShareDialogState";
import {
  derivePhysicalProjectKey,
  deriveProjectGroupingOverrideKey,
  getProjectOrderKey,
  selectProjectGroupingSettings,
} from "@lecturn/client-runtime/state/project-grouping";
import type { SidebarThreadSummary } from "../types";
import {
  buildPhysicalToLogicalProjectKeyMap,
  buildSidebarProjectSnapshots,
  type SidebarProjectGroupMember,
  type SidebarProjectSnapshot,
} from "../sidebarProjectGrouping";
import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import { type SidebarRouteReveal, useActiveRowReveal } from "./sidebar/routeReveal";
const SIDEBAR_SORT_LABELS: Record<SidebarProjectSortOrder, string> = {
  updated_at: msg("Last user message"),
  created_at: msg("Created at"),
  manual: msg("Manual"),
};
const SIDEBAR_THREAD_SORT_LABELS: Record<SidebarThreadSortOrder, string> = {
  updated_at: msg("Last user message"),
  created_at: msg("Created at"),
};
const SIDEBAR_LIST_ANIMATION_OPTIONS = {
  duration: 400,
  easing: "ease-out",
} as const;
const EMPTY_THREAD_JUMP_LABELS = new Map<string, string>();
const PROJECT_GROUPING_MODE_LABELS: Record<SidebarProjectGroupingMode, string> = {
  repository: msg("Group by repository", { $context: "sidebar project grouping mode" }),
  repository_path: msg("Group by repository path", { $context: "sidebar project grouping mode" }),
  separate: msg("Keep separate", { $context: "sidebar project grouping mode" }),
};
const SIDEBAR_ICON_ACTION_BUTTON_CLASS =
  "inline-flex h-6 min-w-6 cursor-pointer items-center justify-center rounded-md px-0.75 text-icon-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring";

function SidebarThreadDetailPrewarmer({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  useEnvironmentThread(threadRef.environmentId, threadRef.threadId);
  return null;
}

function clampSidebarThreadPreviewCount(value: number): SidebarThreadPreviewCount {
  return Math.min(
    MAX_SIDEBAR_THREAD_PREVIEW_COUNT,
    Math.max(MIN_SIDEBAR_THREAD_PREVIEW_COUNT, value),
  ) as SidebarThreadPreviewCount;
}

function formatProjectMemberActionLabel(
  member: SidebarProjectGroupMember,
  groupedProjectCount: number,
): string {
  if (groupedProjectCount <= 1) {
    return member.title;
  }

  return member.environmentLabel
    ? `${member.environmentLabel}: ${member.workspaceRoot}`
    : member.workspaceRoot;
}

function projectExpansionPreferenceKeys(project: SidebarProjectSnapshot): string[] {
  return [
    project.projectKey,
    ...project.memberProjects.map((member) => member.physicalProjectKey),
    ...project.memberProjects.map((member) => legacyProjectCwdPreferenceKey(member.workspaceRoot)),
  ];
}

const PROJECT_GROUPING_MODE_DESCRIPTIONS: Record<SidebarProjectGroupingMode, string> = {
  repository: msg("Projects from the same repository share one sidebar row."),
  repository_path: msg(
    "Projects group only when both the repository and repo-relative path match.",
  ),
  separate: msg("Every project path gets its own sidebar row."),
};

function buildThreadJumpLabelMap(input: {
  keybindings: ResolvedKeybindingsConfig;
  platform: string;
  threadJumpCommandByKey: ReadonlyMap<
    string,
    NonNullable<ReturnType<typeof threadJumpCommandForIndex>>
  >;
}): ReadonlyMap<string, string> {
  if (input.threadJumpCommandByKey.size === 0) {
    return EMPTY_THREAD_JUMP_LABELS;
  }

  const shortcutLabelOptions = {
    platform: input.platform,
    context: {
      terminalFocus: false,
      terminalOpen: false,
    },
  } as const;
  const mapping = new Map<string, string>();
  for (const [threadKey, command] of input.threadJumpCommandByKey) {
    const label = shortcutLabelForCommand(input.keybindings, command, shortcutLabelOptions);
    if (label) {
      mapping.set(threadKey, label);
    }
  }
  return mapping.size > 0 ? mapping : EMPTY_THREAD_JUMP_LABELS;
}

interface SidebarThreadRowProps {
  navigationParent?: string | undefined;
  thread: SidebarThreadSummary;
  orderedProjectThreadKeys: readonly string[];
  isActive: boolean;
  openPullRequestsInRightPanel: boolean;
  jumpLabel: string | null;
  appSettingsConfirmThreadArchive: boolean;
  renamingThreadKey: string | null;
  renamingTitle: string;
  setRenamingTitle: (title: string) => void;
  startThreadRename: (threadKey: string, title: string) => void;
  renamingInputRef: React.RefObject<HTMLInputElement | null>;
  renamingCommittedRef: React.RefObject<boolean>;
  confirmingArchiveThreadKey: string | null;
  setConfirmingArchiveThreadKey: React.Dispatch<React.SetStateAction<string | null>>;
  confirmArchiveButtonRefs: React.RefObject<Map<string, HTMLButtonElement>>;
  handleThreadClick: (
    event: React.MouseEvent,
    threadRef: ScopedThreadRef,
    orderedProjectThreadKeys: readonly string[],
  ) => void;
  navigateToThread: (threadRef: ScopedThreadRef) => Promise<void>;
  handleMultiSelectContextMenu: (position: { x: number; y: number }) => Promise<void>;
  handleThreadContextMenu: (
    threadRef: ScopedThreadRef,
    position: { x: number; y: number },
  ) => Promise<void>;
  clearSelection: () => void;
  commitRename: (threadRef: ScopedThreadRef, newTitle: string) => Promise<void>;
  cancelRename: () => void;
  attemptArchiveThread: (threadRef: ScopedThreadRef) => Promise<void>;
  openPrLink: (
    event: React.MouseEvent<HTMLElement>,
    prUrl: string,
    threadRef?: ScopedThreadRef,
  ) => boolean;
  onFileDropThreads: (threadRef: ScopedThreadRef, files: File[]) => void;
}

function checkTaskPermission(environmentId: EnvironmentId): boolean {
  if (readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return true;
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title: m(msg("Action unavailable")),
      description: m(ORCHESTRATION_OPERATE_DENIED_MESSAGE),
    }),
  );
  return false;
}

// The active row reports itself, so a route change scrolls to it once it mounts.
const RevealActiveRowContext = createContext<(row: HTMLElement | null, threadKey: string) => void>(
  () => {},
);

const SidebarThreadRow = memo(function SidebarThreadRow(props: SidebarThreadRowProps) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const sidebarAccountStyle = useSidebarAccountStyle();
  const {
    orderedProjectThreadKeys,
    isActive,
    openPullRequestsInRightPanel,
    jumpLabel,
    appSettingsConfirmThreadArchive,
    renamingThreadKey,
    renamingTitle,
    setRenamingTitle,
    startThreadRename,
    renamingInputRef,
    renamingCommittedRef,
    confirmingArchiveThreadKey,
    setConfirmingArchiveThreadKey,
    confirmArchiveButtonRefs,
    handleThreadClick,
    navigateToThread,
    handleMultiSelectContextMenu,
    handleThreadContextMenu,
    clearSelection,
    commitRename,
    cancelRename,
    attemptArchiveThread,
    openPrLink,
    onFileDropThreads,
  } = props;
  const listedThreadKey = scopedThreadKey(
    scopeThreadRef(props.thread.environmentId, props.thread.id),
  );
  const isLaunching = usePromotingDraftThreadKeys().includes(listedThreadKey);
  const thread = isLaunching ? asLaunchingThread(props.thread) : props.thread;
  const canOperateThread = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const canOperatePreview = useEnvironmentScope(thread.environmentId, AuthPreviewOperateScope);
  const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
  const threadAccountId = useAtomValue(accountByEnvironmentIdAtom).get(thread.environmentId);
  const [isFileDragOver, setIsFileDragOver] = useState(false);
  const revealActiveRow = useContext(RevealActiveRowContext);
  const { leaseLiveStatus, rowRef } = useSidebarRowSubscriptionLease(isActive);
  const [borderRow, setBorderRow] = useState<HTMLElement | null>(null);
  useRevealActiveThread(borderRow, isActive);
  const [borderVisible, setBorderVisible] = useState(false);
  const attachRow = (node: HTMLElement | null) => {
    if (node === null) return undefined;
    const releaseLease = rowRef(node);
    setBorderRow(node);
    // The row keeps its element, so clearing the state here would only cost a render.
    return () => releaseLease?.();
  };
  const sidebarStatus = resolveSidebarThreadStatus(thread);
  // Worktree setup was part of "working" before it got its own status.
  const isWorking = sidebarStatus === "preparing" || sidebarStatus === "working";
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- IntersectionObserver and page visibility gate the working row's border animation
  useEffect(() => {
    if (!borderRow || !isWorking) return;
    let visible = false;
    const sync = () => setBorderVisible(visible && !document.hidden);
    const observer =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(
            (entries) => {
              visible = entries.at(-1)?.isIntersecting === true;
              sync();
            },
            { root: borderRow.closest<HTMLElement>('[data-slot="scroll-area-viewport"]') },
          );
    observer?.observe(borderRow);
    document.addEventListener("visibilitychange", sync);
    return () => {
      observer?.disconnect();
      document.removeEventListener("visibilitychange", sync);
      setBorderVisible(false);
    };
  }, [borderRow, isWorking]);
  const localLastVisitedAt = useUiStateStore((state) => state.threadLastVisitedAtById[threadKey]);
  const lastVisitedAt = resolveThreadLastVisitedAt(thread.lastVisitedAt, localLastVisitedAt);
  const isSelected = useThreadSelectionStore((state) => state.selectedThreadKeys.has(threadKey));
  const runningTerminalIds = useThreadRunningTerminalIds({
    environmentId: thread.environmentId,
    threadId: thread.id,
  });
  const isMobile = useIsMobile();
  const discoveredPorts = useThreadDiscoveredPorts({
    environmentId: thread.environmentId,
    threadId: thread.id,
  });
  const openPreview = useAtomCommand(previewEnvironment.open, {
    reportFailure: false,
  });
  const environment = useEnvironment(thread.environmentId);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const isRemoteThread = thread.environmentId !== primaryEnvironmentId;
  const remoteEnvLabel = environment?.label ?? null;
  const remoteMachine = resolveEnvironmentMachineKind(environment?.serverConfig ?? null);
  const isDesktopLocalThread =
    environment !== null && isDesktopLocalConnectionTarget(environment.entry.target);
  const threadEnvironmentLabel = isRemoteThread
    ? (remoteEnvLabel ??
      (isDesktopLocalThread
        ? gt("Local", { $context: "machine location" })
        : gt("Remote", { $context: "machine location" })))
    : null;
  const isThreadRunning = !threadRuntimeCanArchive(thread.runtime);
  const threadStatus = resolveThreadStatusPill({
    thread: {
      ...thread,
      lastVisitedAt,
    },
  });
  const threadProject = useProject(scopeProjectRef(thread.environmentId, thread.projectId));
  const linkedPullRequestStatus = useLinkedThreadPullRequest(
    thread.environmentId,
    thread.linkedPullRequest,
    leaseLiveStatus,
    thread.pullRequests,
    // Stave projects infer a branch PR only from a single editable checkout.
    resolveThreadPullRequestRef(
      { linkedPullRequest: null, branchPullRequest: thread.branchPullRequest },
      threadProject,
    ),
  );
  const pr = linkedPullRequestStatus?.pr ?? null;
  const supportsMultiplePullRequests = useSupportsMultiplePullRequests(thread.environmentId);
  // Hooks must precede this ref's plain uses for the compiler to cache it.
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const fileDropHandlers = makeWorkspaceFileDropHandlers({
    setDragActive: (active) => setFileDragActive(setIsFileDragOver, active),
    addFiles: (files) => {
      onFileDropThreads(threadRef, files);
    },
    addFolders: () => {},
  });
  const isHighlighted = isActive || isSelected;
  const handleOpenDiscoveredPort = (event: React.MouseEvent<HTMLButtonElement>) => {
    const port = discoveredPorts[0];
    if (!port || !canOperatePreview) return;
    event.preventDefault();
    event.stopPropagation();
    navigateToThread(threadRef);
    void (async () => {
      const result = await openDiscoveredPort({ threadRef, port, openPreview });
      if (result._tag === "Success" || isAtomCommandInterrupted(result)) {
        return;
      }
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Unable to open preview"),
          description:
            error instanceof Error ? error.message : gt("The preview could not be opened."),
        }),
      );
    })();
  };
  const currentLinkedPr = supportsMultiplePullRequests
    ? resolveThreadCurrentPullRequestLink(thread.pullRequests)
    : null;
  const prStatus = prStatusIndicator(
    pr,
    linkedPullRequestStatus?.sourceControlProvider,
    resolveMessage,
  );
  const isConfirmingArchive =
    canOperateThread && confirmingArchiveThreadKey === threadKey && !isThreadRunning;
  const threadMetaClassName = isConfirmingArchive
    ? "pointer-events-none opacity-0"
    : canOperateThread && !isThreadRunning
      ? "pointer-events-none transition-opacity duration-150 max-sm:pr-6 group-hover/menu-sub-item:opacity-0 group-focus-within/menu-sub-item:opacity-0"
      : "pointer-events-none";
  const clearConfirmingArchive = () => {
    setConfirmingArchiveThreadKey((current) => (current === threadKey ? null : current));
  };
  const handleMouseLeave = () => {
    clearConfirmingArchive();
  };
  const handleBlurCapture = (event: React.FocusEvent<HTMLLIElement>) => {
    const currentTarget = event.currentTarget;
    requestAnimationFrame(() => {
      if (currentTarget.contains(document.activeElement)) {
        return;
      }
      clearConfirmingArchive();
    });
  };
  const handleRowClick = (event: React.MouseEvent) => {
    handleThreadClick(event, threadRef, orderedProjectThreadKeys);
  };
  const handleRowDoubleClick = (event: React.MouseEvent) => {
    if (!readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope)) return;
    if (renamingThreadKey === threadKey) return;
    // Mobile navigation closes the sidebar on the first tap, so rename stays in the context menu.
    if (isMobile) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if ((event.target as HTMLElement).closest("button, a")) return;
    event.preventDefault();
    startThreadRename(threadKey, thread.title);
  };
  const handleRowKeyDown = (event: React.KeyboardEvent) => {
    if (event.target !== event.currentTarget) return;
    if (
      event.key === "F2" &&
      renamingThreadKey !== threadKey &&
      readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope)
    ) {
      event.preventDefault();
      startThreadRename(threadKey, thread.title);
      return;
    }
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    navigateToThread(threadRef);
  };
  const handleRowContextMenu = (event: React.MouseEvent) => {
    event.preventDefault();
    const hasSelection = useThreadSelectionStore.getState().hasSelection();
    if (hasSelection && isSelected) {
      void (async () => {
        const result = await settlePromise(() =>
          handleMultiSelectContextMenu({
            x: event.clientX,
            y: event.clientY,
          }),
        );
        if (result._tag === "Failure") {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt("Thread action failed"),
              description: error instanceof Error ? error.message : gt("An error occurred."),
            }),
          );
        }
      })();
      return;
    }

    if (hasSelection) {
      clearSelection();
    }
    void (async () => {
      const result = await settlePromise(() =>
        handleThreadContextMenu(threadRef, {
          x: event.clientX,
          y: event.clientY,
        }),
      );
      if (result._tag === "Failure") {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Thread action failed"),
            description: error instanceof Error ? error.message : gt("An error occurred."),
          }),
        );
      }
    })();
  };
  const handlePrClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
    const url = prStatus?.url ?? currentLinkedPr?.url;
    if (!url) return;
    const openedInRightPanel = openPrLink(
      event,
      url,
      openPullRequestsInRightPanel ? threadRef : undefined,
    );
    if (openedInRightPanel && openPullRequestsInRightPanel && !isActive) {
      navigateToThread(threadRef);
    }
  };
  const handleRenameInputRef = (element: HTMLInputElement | null) => {
    if (element && renamingInputRef.current !== element) {
      renamingInputRef.current = element;
      element.focus();
      element.select();
    }
  };
  const handleRenameInputChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setRenamingTitle(event.target.value);
  };
  const handleRenameInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      renamingCommittedRef.current = true;
      void commitRename(threadRef, renamingTitle);
    } else if (event.key === "Escape") {
      event.preventDefault();
      renamingCommittedRef.current = true;
      cancelRename();
    }
  };
  const handleRenameInputBlur = () => {
    if (!renamingCommittedRef.current) {
      void commitRename(threadRef, renamingTitle);
    }
  };
  // Stop dblclick propagation so word selection cannot restart rename and discard edits.
  const handleRenameInputClick = (event: React.MouseEvent<HTMLInputElement>) => {
    event.stopPropagation();
  };
  const handleConfirmArchiveRef = (element: HTMLButtonElement | null) => {
    if (element) {
      confirmArchiveButtonRefs.current.set(threadKey, element);
    } else {
      confirmArchiveButtonRefs.current.delete(threadKey);
    }
  };
  const stopPropagationOnPointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    event.stopPropagation();
  };
  const handleConfirmArchiveClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    clearConfirmingArchive();
    void attemptArchiveThread(threadRef);
  };
  const handleStartArchiveConfirmation = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (!checkTaskPermission(thread.environmentId)) return;
    setConfirmingArchiveThreadKey(threadKey);
    requestAnimationFrame(() => {
      confirmArchiveButtonRefs.current.get(threadKey)?.focus();
    });
  };
  const handleArchiveImmediateClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    void attemptArchiveThread(threadRef);
  };

  return (
    <SidebarMenuSubItem
      ref={attachRow}
      className="w-full"
      data-thread-item
      data-stave-space={threadProject?.stave ? "" : undefined}
      style={sidebarAccountStyle([thread.environmentId])}
      {...fileDropHandlers}
      onMouseLeave={handleMouseLeave}
      onBlurCapture={handleBlurCapture}
    >
      <div
        ref={isActive ? (node) => revealActiveRow(node, threadKey) : undefined}
        role="button"
        tabIndex={0}
        data-sidebar-row={threadKey}
        data-sidebar-parent={props.navigationParent}
        aria-current={isActive ? "page" : undefined}
        data-active={isActive}
        data-slot="sidebar-menu-sub-button"
        data-sidebar="menu-sub-button"
        data-size="sm"
        data-lecturn-thread-surface
        data-thread-project={`${thread.environmentId}:${thread.projectId}`}
        data-thread-account={threadAccountId}
        data-thread-active={isActive || undefined}
        data-account-selected={isActive || isSelected || undefined}
        data-testid={`thread-row-${thread.id}`}
        className={cn(
          "relative isolate flex h-8 w-full min-w-0 cursor-pointer select-none items-center gap-2 overflow-hidden rounded-md px-2 text-left text-xs outline-hidden focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring group-data-[collapsible=icon]:hidden [&>span:last-child]:truncate [&>svg:not([class*='size-'])]:size-4 [&>svg]:shrink-0 [&>svg]:text-sidebar-muted-foreground",
          isActive
            ? "bg-sidebar-row-active font-medium text-sidebar-foreground hover:bg-sidebar-row-active"
            : isSelected
              ? "bg-sidebar-row-selected text-sidebar-foreground hover:bg-sidebar-row-active"
              : "text-sidebar-muted-foreground/80 hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
          isWorking && "lecturn-thread-active",
          isWorking && borderVisible && "lecturn-thread-active-visible",
          isFileDragOver && "ring-1 ring-inset ring-primary/70",
        )}
        onClick={handleRowClick}
        onDoubleClick={handleRowDoubleClick}
        onKeyDown={handleRowKeyDown}
        onContextMenu={handleRowContextMenu}
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
          {prStatus && pr && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <a
                    href={prStatus.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={prStatus.tooltip}
                    className={`inline-flex items-center justify-center ${prStatus.colorClass} cursor-pointer rounded-sm outline-hidden focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring`}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={handlePrClick}
                  >
                    <ChangeRequestStatusIcon
                      state={pr.state}
                      isDraft={pr.isDraft}
                      className="size-3"
                    />
                  </a>
                }
              />
              <TooltipPopup side="top">
                <PrStatusTooltipContent status={prStatus} />
              </TooltipPopup>
            </Tooltip>
          )}
          {!pr && currentLinkedPr ? (
            <a
              href={currentLinkedPr.url}
              target="_blank"
              rel="noopener noreferrer"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={handlePrClick}
              className="text-muted-foreground"
              aria-label={gt("PR #{number}, status pending", { number: currentLinkedPr.number })}
            >
              <PullRequestGlyph.pullRequest className="size-3" />
            </a>
          ) : null}
          {threadStatus &&
            (isWorking ? (
              <span className="sr-only">{resolveMessage(threadStatus.label)}</span>
            ) : (
              <ThreadStatusLabel status={threadStatus} />
            ))}
          {canOperateThread && renamingThreadKey === threadKey ? (
            <input
              ref={handleRenameInputRef}
              className="min-w-0 flex-1 truncate rounded border border-ring bg-transparent px-0.5 text-sm outline-none"
              value={renamingTitle}
              onChange={handleRenameInputChange}
              onKeyDown={handleRenameInputKeyDown}
              onBlur={handleRenameInputBlur}
              onClick={handleRenameInputClick}
              onDoubleClick={handleRenameInputClick}
            />
          ) : (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span
                    className="min-w-0 flex-1 truncate text-sm"
                    data-testid={`thread-title-${thread.id}`}
                  >
                    {thread.title}
                  </span>
                }
              />
              <TooltipPopup side="top">{thread.title}</TooltipPopup>
            </Tooltip>
          )}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {canOperatePreview && discoveredPorts.length > 0 && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={gt("Open {address}", {
                      address: `localhost:${discoveredPorts[0]?.port ?? ""}`,
                    })}
                    className="inline-flex cursor-pointer items-center justify-center text-success-foreground outline-hidden focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                    onClick={handleOpenDiscoveredPort}
                  />
                }
              >
                <Globe2Icon className="size-3" />
              </TooltipTrigger>
              <TooltipPopup side="top">
                {gt("Open {address}", { address: `localhost:${discoveredPorts[0]?.port}` })}
                {discoveredPorts.length > 1 ? ` (+${discoveredPorts.length - 1})` : ""}
              </TooltipPopup>
            </Tooltip>
          )}
          <ThreadWorktreeIndicator thread={thread} />
          <ThreadTerminalStatusButton
            threadRef={threadRef}
            terminalIds={runningTerminalIds}
            onThreadActivate={navigateToThread}
          />
          <div
            className={`flex min-w-12 justify-end ${
              isRemoteThread ? "max-sm:min-w-24" : "max-sm:min-w-20"
            }`}
          >
            {isConfirmingArchive ? (
              <button
                ref={handleConfirmArchiveRef}
                type="button"
                data-thread-selection-safe
                data-testid={`thread-archive-confirm-${thread.id}`}
                aria-label={gt("Confirm archive {title}", { title: thread.title })}
                className="absolute top-1/2 right-1 inline-flex h-5 -translate-y-1/2 cursor-pointer items-center rounded-md bg-destructive/12 px-2 text-3xs font-medium text-destructive transition-colors hover:bg-destructive/18 focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-destructive/40"
                onPointerDown={stopPropagationOnPointerDown}
                onClick={handleConfirmArchiveClick}
              >
                <T>Confirm</T>
              </button>
            ) : canOperateThread && !isThreadRunning ? (
              appSettingsConfirmThreadArchive ? (
                <div className="pointer-events-none absolute top-1/2 right-0.5 -translate-y-1/2 opacity-0 transition-opacity duration-150 max-sm:pointer-events-auto max-sm:opacity-100 group-hover/menu-sub-item:pointer-events-auto group-hover/menu-sub-item:opacity-100 group-focus-within/menu-sub-item:pointer-events-auto group-focus-within/menu-sub-item:opacity-100">
                  <button
                    type="button"
                    data-thread-selection-safe
                    data-testid={`thread-archive-${thread.id}`}
                    aria-label={gt("Archive {title}", { title: thread.title })}
                    className={SIDEBAR_ICON_ACTION_BUTTON_CLASS}
                    onPointerDown={stopPropagationOnPointerDown}
                    onClick={handleStartArchiveConfirmation}
                  >
                    <ArchiveIcon className="size-3.5" />
                  </button>
                </div>
              ) : (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <div className="pointer-events-none absolute top-1/2 right-0.5 -translate-y-1/2 opacity-0 transition-opacity duration-150 max-sm:pointer-events-auto max-sm:opacity-100 group-hover/menu-sub-item:pointer-events-auto group-hover/menu-sub-item:opacity-100 group-focus-within/menu-sub-item:pointer-events-auto group-focus-within/menu-sub-item:opacity-100">
                        <button
                          type="button"
                          data-thread-selection-safe
                          data-testid={`thread-archive-${thread.id}`}
                          aria-label={gt("Archive {title}", { title: thread.title })}
                          className={SIDEBAR_ICON_ACTION_BUTTON_CLASS}
                          onPointerDown={stopPropagationOnPointerDown}
                          onClick={handleArchiveImmediateClick}
                        >
                          <ArchiveIcon className="size-3.5" />
                        </button>
                      </div>
                    }
                  />
                  <TooltipPopup side="top">
                    <T>Archive</T>
                  </TooltipPopup>
                </Tooltip>
              )
            ) : null}
            <span className={threadMetaClassName}>
              <span className="inline-flex items-center gap-1">
                {isRemoteThread && !isDesktopLocalThread && (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <span
                          aria-label={
                            threadEnvironmentLabel ?? gt("Remote", { $context: "machine location" })
                          }
                          className="inline-flex items-center justify-center"
                        />
                      }
                    >
                      <EnvironmentMachineIcon
                        kind={remoteMachine}
                        className="size-3 text-muted-foreground/40"
                      />
                    </TooltipTrigger>
                    <TooltipPopup side="top">{threadEnvironmentLabel}</TooltipPopup>
                  </Tooltip>
                )}
                {jumpLabel ? (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <span
                          aria-label={jumpLabel}
                          data-jump-hint
                          className="inline-flex h-5 items-center rounded-full border border-border/80 bg-background/90 px-1.5 font-mono text-3xs font-medium tracking-tight text-foreground shadow-sm"
                        />
                      }
                    >
                      {jumpLabel}
                    </TooltipTrigger>
                    <TooltipPopup side="top">{jumpLabel}</TooltipPopup>
                  </Tooltip>
                ) : (
                  <span
                    className={`text-3xs tabular-nums ${
                      isHighlighted ? "text-foreground" : "text-secondary-label"
                    }`}
                  >
                    <RelativeTime
                      timestamp={thread.latestUserMessageAt ?? thread.updatedAt ?? thread.createdAt}
                    />
                  </span>
                )}
              </span>
            </span>
          </div>
        </div>
      </div>
    </SidebarMenuSubItem>
  );
});

interface SidebarProjectThreadListProps {
  projectKey: string;
  projectExpanded: boolean;
  hasOverflowingThreads: boolean;
  hiddenThreadStatus: ThreadStatusPill | null;
  orderedProjectThreadKeys: readonly string[];
  renderedThreads: readonly SidebarThreadSummary[];
  showEmptyThreadState: boolean;
  shouldShowThreadPanel: boolean;
  isThreadListExpanded: boolean;
  activeRouteThreadKey: string | null;
  openPullRequestsInRightPanel: boolean;
  threadJumpLabelByKey: ReadonlyMap<string, string>;
  appSettingsConfirmThreadArchive: boolean;
  renamingThreadKey: string | null;
  renamingTitle: string;
  setRenamingTitle: (title: string) => void;
  startThreadRename: (threadKey: string, title: string) => void;
  renamingInputRef: React.RefObject<HTMLInputElement | null>;
  renamingCommittedRef: React.RefObject<boolean>;
  confirmingArchiveThreadKey: string | null;
  setConfirmingArchiveThreadKey: React.Dispatch<React.SetStateAction<string | null>>;
  confirmArchiveButtonRefs: React.RefObject<Map<string, HTMLButtonElement>>;
  attachThreadListAutoAnimateRef: (node: HTMLElement | null) => void;
  handleThreadClick: (
    event: React.MouseEvent,
    threadRef: ScopedThreadRef,
    orderedProjectThreadKeys: readonly string[],
  ) => void;
  navigateToThread: (threadRef: ScopedThreadRef) => Promise<void>;
  onFileDropThreads: (threadRef: ScopedThreadRef, files: File[]) => void;
  handleMultiSelectContextMenu: (position: { x: number; y: number }) => Promise<void>;
  handleThreadContextMenu: (
    threadRef: ScopedThreadRef,
    position: { x: number; y: number },
  ) => Promise<void>;
  clearSelection: () => void;
  commitRename: (threadRef: ScopedThreadRef, newTitle: string) => Promise<void>;
  cancelRename: () => void;
  attemptArchiveThread: (threadRef: ScopedThreadRef) => Promise<void>;
  openPrLink: (
    event: React.MouseEvent<HTMLElement>,
    prUrl: string,
    threadRef?: ScopedThreadRef,
  ) => boolean;
  expandThreadListForProject: (projectKey: string) => void;
  collapseThreadListForProject: (projectKey: string) => void;
}

const SidebarProjectThreadList = memo(function SidebarProjectThreadList(
  props: SidebarProjectThreadListProps,
) {
  const {
    projectKey,
    projectExpanded,
    hasOverflowingThreads,
    hiddenThreadStatus,
    orderedProjectThreadKeys,
    renderedThreads,
    showEmptyThreadState,
    shouldShowThreadPanel,
    isThreadListExpanded,
    activeRouteThreadKey,
    openPullRequestsInRightPanel,
    threadJumpLabelByKey,
    appSettingsConfirmThreadArchive,
    renamingThreadKey,
    renamingTitle,
    setRenamingTitle,
    startThreadRename,
    renamingInputRef,
    renamingCommittedRef,
    confirmingArchiveThreadKey,
    setConfirmingArchiveThreadKey,
    confirmArchiveButtonRefs,
    attachThreadListAutoAnimateRef,
    handleThreadClick,
    navigateToThread,
    onFileDropThreads,
    handleMultiSelectContextMenu,
    handleThreadContextMenu,
    clearSelection,
    commitRename,
    cancelRename,
    attemptArchiveThread,
    openPrLink,
    expandThreadListForProject,
    collapseThreadListForProject,
  } = props;
  const shiftGuardRef = useRef<ReturnType<typeof createSidebarShiftGuard> | null>(null);
  const attachThreadList = (node: HTMLElement | null) => {
    attachThreadListAutoAnimateRef(node);
    shiftGuardRef.current?.dispose();
    shiftGuardRef.current = node ? createSidebarShiftGuard(node) : null;
  };
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- records the rows each commit moved, so a click already on its way cannot land on a row that slid under it
  useLayoutEffect(() => {
    shiftGuardRef.current?.update();
  });
  const showMoreButtonRender = <button type="button" />;
  const showLessButtonRender = <button type="button" />;

  return (
    <SidebarHierarchyPanel open={shouldShowThreadPanel}>
      <SidebarMenuSub
        role="presentation"
        ref={attachThreadList}
        className="relative mx-0.5 my-0 w-full translate-x-0 overflow-hidden empty:hidden sm:mx-1"
      >
        {showEmptyThreadState ? (
          <SidebarMenuSubItem className="w-full" data-thread-selection-safe>
            <div
              data-thread-selection-safe
              className="flex h-8 w-full translate-x-0 items-center px-2 text-left text-xs text-sidebar-muted-foreground/75"
            >
              <span>
                <T>No threads yet</T>
              </span>
            </div>
          </SidebarMenuSubItem>
        ) : null}
        {renderedThreads.map((thread) => {
          const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
          return (
            <SidebarThreadRow
              key={threadKey}
              thread={thread}
              navigationParent={projectExpanded ? `project:${projectKey}` : undefined}
              orderedProjectThreadKeys={orderedProjectThreadKeys}
              isActive={activeRouteThreadKey === threadKey}
              openPullRequestsInRightPanel={openPullRequestsInRightPanel}
              jumpLabel={threadJumpLabelByKey.get(threadKey) ?? null}
              appSettingsConfirmThreadArchive={appSettingsConfirmThreadArchive}
              renamingThreadKey={renamingThreadKey}
              renamingTitle={renamingTitle}
              setRenamingTitle={setRenamingTitle}
              startThreadRename={startThreadRename}
              renamingInputRef={renamingInputRef}
              renamingCommittedRef={renamingCommittedRef}
              confirmingArchiveThreadKey={confirmingArchiveThreadKey}
              setConfirmingArchiveThreadKey={setConfirmingArchiveThreadKey}
              confirmArchiveButtonRefs={confirmArchiveButtonRefs}
              handleThreadClick={handleThreadClick}
              navigateToThread={navigateToThread}
              onFileDropThreads={onFileDropThreads}
              handleMultiSelectContextMenu={handleMultiSelectContextMenu}
              handleThreadContextMenu={handleThreadContextMenu}
              clearSelection={clearSelection}
              commitRename={commitRename}
              cancelRename={cancelRename}
              attemptArchiveThread={attemptArchiveThread}
              openPrLink={openPrLink}
            />
          );
        })}

        {projectExpanded && hasOverflowingThreads && !isThreadListExpanded && (
          <SidebarMenuSubItem className="w-full">
            <SidebarMenuSubButton
              render={showMoreButtonRender}
              data-sidebar-row={`project:${projectKey}:more`}
              data-sidebar-parent={`project:${projectKey}`}
              data-thread-selection-safe
              size="sm"
              onClick={() => {
                expandThreadListForProject(projectKey);
              }}
            >
              <span className="flex min-w-0 flex-1 items-center gap-2">
                {hiddenThreadStatus && <ThreadStatusLabel status={hiddenThreadStatus} compact />}
                <span>
                  <T>Show more</T>
                </span>
              </span>
            </SidebarMenuSubButton>
          </SidebarMenuSubItem>
        )}
        {projectExpanded && hasOverflowingThreads && isThreadListExpanded && (
          <SidebarMenuSubItem className="w-full">
            <SidebarMenuSubButton
              render={showLessButtonRender}
              data-sidebar-row={`project:${projectKey}:less`}
              data-sidebar-parent={`project:${projectKey}`}
              data-thread-selection-safe
              size="sm"
              onClick={() => {
                collapseThreadListForProject(projectKey);
              }}
            >
              <span>
                <T>Show less</T>
              </span>
            </SidebarMenuSubButton>
          </SidebarMenuSubItem>
        )}
      </SidebarMenuSub>
    </SidebarHierarchyPanel>
  );
});

interface SidebarProjectItemProps {
  project: SidebarProjectSnapshot;
  isThreadListExpanded: boolean;
  activeRouteThreadKey: string | null;
  openPullRequestsInRightPanel: boolean;
  newThreadShortcutLabel: string | null;
  handleNewThread: ReturnType<typeof useNewThreadHandler>;
  archiveThread: ReturnType<typeof useThreadActions>["archiveThread"];
  deleteThread: ReturnType<typeof useThreadActions>["deleteThread"];
  markThreadUnread: ReturnType<typeof useThreadActions>["markThreadUnread"];
  threadJumpLabelByKey: ReadonlyMap<string, string>;
  attachThreadListAutoAnimateRef: (node: HTMLElement | null) => void;
  expandThreadListForProject: (projectKey: string) => void;
  collapseThreadListForProject: (projectKey: string) => void;
  dragInProgressRef: React.RefObject<boolean>;
  suppressProjectClickAfterDragRef: React.RefObject<boolean>;
  suppressProjectClickForContextMenuRef: React.RefObject<boolean>;
  isManualProjectSorting: boolean;
  dragHandleProps: SortableProjectHandleProps | null;
}

function resolveProjectThreadStatus(
  thread: SidebarThreadSummary,
  lastVisitedAtByThreadKey: ReadonlyMap<string, string | undefined>,
) {
  const lastVisitedAt = lastVisitedAtByThreadKey.get(
    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
  );
  return resolveThreadStatusPill({
    thread: {
      ...thread,
      ...(lastVisitedAt !== null && lastVisitedAt !== undefined ? { lastVisitedAt } : {}),
    },
  });
}

// Separate hooks keep array caches independent of the route-dependent panel.
function useProjectThreads(project: SidebarProjectSnapshot) {
  const threadSortOrder = useClientSettings<SidebarThreadSortOrder>(
    (settings) => settings.sidebarThreadSortOrder,
  );
  // Complete, so removal counts and draft cleanup see tag-hidden threads; rows skip them.
  const sidebarThreads = useThreadShellsForProjectRefs(project.memberProjectRefs);
  const hiddenThreadKeys = useHiddenThreadKeys();
  const delegatedUnderParent = useDelegatedUnderParent();
  const threadLastVisitedAts = useUiStateStore(
    useShallow((state) =>
      sidebarThreads.map(
        (thread) =>
          state.threadLastVisitedAtById[
            scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))
          ] ?? null,
      ),
    ),
  );
  const sidebarThreadByKey = new Map(
    sidebarThreads.map(
      (thread) =>
        [scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)), thread] as const,
    ),
  );
  const memberProjectByScopedKey = new Map(
    project.memberProjects.map((member) => [
      scopedProjectKey(scopeProjectRef(member.environmentId, member.id)),
      member,
    ]),
  );
  const memberThreadCountByPhysicalKey = new Map<string, number>(
    project.memberProjects.map((member) => [member.physicalProjectKey, 0] as const),
  );
  for (const thread of sidebarThreads) {
    const member = memberProjectByScopedKey.get(
      scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId)),
    );
    if (!member) {
      continue;
    }
    memberThreadCountByPhysicalKey.set(
      member.physicalProjectKey,
      (memberThreadCountByPhysicalKey.get(member.physicalProjectKey) ?? 0) + 1,
    );
  }
  const lastVisitedAtByThreadKey = new Map(
    sidebarThreads.map((thread, index) => [
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      resolveThreadLastVisitedAt(thread.lastVisitedAt, threadLastVisitedAts[index] ?? undefined),
    ]),
  );
  const shownThreads =
    hiddenThreadKeys.size === 0
      ? sidebarThreads
      : sidebarThreads.filter(
          (thread) =>
            !hiddenThreadKeys.has(
              entityThreadKey({ environmentId: thread.environmentId, threadId: thread.id }),
            ),
        );
  const visibleProjectThreads = sortThreads(
    filterSidebarV2VisibleThreads(shownThreads, null, delegatedUnderParent),
    threadSortOrder,
  );
  const projectStatus = resolveProjectStatusIndicator(
    visibleProjectThreads.map((thread) =>
      resolveProjectThreadStatus(thread, lastVisitedAtByThreadKey),
    ),
  );
  const orderedProjectThreadKeys = visibleProjectThreads.map((thread) =>
    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
  );
  return {
    sidebarThreads,
    sidebarThreadByKey,
    memberProjectByScopedKey,
    memberThreadCountByPhysicalKey,
    lastVisitedAtByThreadKey,
    visibleProjectThreads,
    projectStatus,
    orderedProjectThreadKeys,
  };
}

function useProjectThreadPanel(input: {
  visibleProjectThreads: readonly SidebarThreadSummary[];
  lastVisitedAtByThreadKey: ReadonlyMap<string, string | undefined>;
  activeRouteThreadKey: string | null;
  projectExpanded: boolean;
  isThreadListExpanded: boolean;
}) {
  const {
    visibleProjectThreads,
    lastVisitedAtByThreadKey,
    activeRouteThreadKey,
    projectExpanded,
    isThreadListExpanded,
  } = input;
  const sidebarThreadPreviewCount = useClientSettings<SidebarThreadPreviewCount>(
    (settings) => settings.sidebarThreadPreviewCount,
  );
  const activeThreadKey = activeRouteThreadKey ?? undefined;
  const activeThread = activeThreadKey
    ? (visibleProjectThreads.find(
        (thread) =>
          scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === activeThreadKey,
      ) ?? null)
    : null;
  const pinnedCollapsedThread = projectExpanded ? null : activeThread;
  // The open thread stays listed past the preview cut, as it does in a
  // collapsed project, so it alone does not overflow the preview.
  const hasOverflowingThreads = visibleProjectThreads.some(
    (thread, index) =>
      index >= sidebarThreadPreviewCount &&
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) !== activeThreadKey,
  );
  const previewThreads =
    isThreadListExpanded || !hasOverflowingThreads
      ? visibleProjectThreads
      : visibleProjectThreads.slice(0, sidebarThreadPreviewCount);
  const visibleThreadKeys = new Set(
    [...previewThreads, ...(activeThread ? [activeThread] : [])].map((thread) =>
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
    ),
  );
  const renderedThreads = pinnedCollapsedThread
    ? [pinnedCollapsedThread]
    : visibleProjectThreads.filter((thread) =>
        visibleThreadKeys.has(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))),
      );
  const hiddenThreads = visibleProjectThreads.filter(
    (thread) =>
      !visibleThreadKeys.has(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))),
  );
  return {
    hasOverflowingThreads,
    hiddenThreadStatus: resolveProjectStatusIndicator(
      hiddenThreads.map((thread) => resolveProjectThreadStatus(thread, lastVisitedAtByThreadKey)),
    ),
    renderedThreads,
    showEmptyThreadState: visibleProjectThreads.length === 0,
    shouldShowThreadPanel: projectExpanded || pinnedCollapsedThread !== null,
  };
}

const SidebarProjectItem = memo(function SidebarProjectItem(props: SidebarProjectItemProps) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const {
    project,
    isThreadListExpanded,
    activeRouteThreadKey,
    openPullRequestsInRightPanel,
    newThreadShortcutLabel,
    handleNewThread,
    archiveThread,
    deleteThread,
    markThreadUnread,
    threadJumpLabelByKey,
    attachThreadListAutoAnimateRef,
    expandThreadListForProject,
    collapseThreadListForProject,
    dragInProgressRef,
    suppressProjectClickAfterDragRef,
    suppressProjectClickForContextMenuRef,
    isManualProjectSorting,
    dragHandleProps,
  } = props;
  const environmentMachine = project.allRemoteMembersAreWsl
    ? "linux"
    : project.allRemoteMembersAreDesktopLocal
      ? "laptop"
      : "cloud";
  const appSettingsConfirmThreadDelete = useClientSettings<boolean>(
    (settings) => settings.confirmThreadDelete,
  );
  const appSettingsConfirmThreadArchive = useClientSettings<boolean>(
    (settings) => settings.confirmThreadArchive,
  );
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const [sagaConfirmation, setSagaConfirmation] = useState<{
    member: SidebarProjectGroupMember;
    operation: StaveOperation;
    title: string;
  } | null>(null);
  const deleteProject = useOrchestrationCommand(projectEnvironment.delete, {
    reportFailure: false,
  });
  const updateProject = useOrchestrationCommand(projectEnvironment.update, {
    reportFailure: false,
  });
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const { forkThreadAtLatestTurn } = useForkThread();
  const router = useRouter();
  const queuePendingFileDrop = useSidebarPendingFileDropStore((s) => s.queuePendingFileDrop);
  const clearPendingFileDrop = useSidebarPendingFileDropStore((s) => s.clearPendingFileDrop);
  const { isMobile, setOpenMobile } = useSidebar();
  const setProjectExpanded = useUiStateStore((state) => state.setProjectExpanded);
  const toggleThreadSelection = useThreadSelectionStore((state) => state.toggleThread);
  const rangeSelectTo = useThreadSelectionStore((state) => state.rangeSelectTo);
  const clearSelection = useThreadSelectionStore((state) => state.clearSelection);
  const removeFromSelection = useThreadSelectionStore((state) => state.removeFromSelection);
  const setSelectionAnchor = useThreadSelectionStore((state) => state.setAnchor);
  const { copyToClipboard: copyThreadIdToClipboard } = useCopyToClipboard<{
    threadId: ThreadId;
  }>({
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Failed to copy thread ID"),
          description: error instanceof Error ? error.message : gt("An error occurred."),
        }),
      );
    },
  });
  const { copyToClipboard: copyPathToClipboard } = useCopyToClipboard<{
    path: string;
  }>({
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Failed to copy path"),
          description: error instanceof Error ? error.message : gt("An error occurred."),
        }),
      );
    },
  });
  const openPrLink = useOpenPrLink();
  const {
    sidebarThreads,
    sidebarThreadByKey,
    memberProjectByScopedKey,
    memberThreadCountByPhysicalKey,
    projectStatus,
    visibleProjectThreads,
    orderedProjectThreadKeys,
    lastVisitedAtByThreadKey,
  } = useProjectThreads(project);
  const readSidebarThreadByKey = useStableCallback(() => sidebarThreadByKey);
  const projectPreferenceKeys = projectExpansionPreferenceKeys(project);
  const projectExpanded = useUiStateStore((state) =>
    resolveProjectExpanded(state.projectExpandedById, projectPreferenceKeys),
  );
  const [renamingThreadKey, setRenamingThreadKey] = useState<string | null>(null);
  const [renamingTitle, setRenamingTitle] = useState("");
  const [confirmingArchiveThreadKey, setConfirmingArchiveThreadKey] = useState<string | null>(null);
  const [projectRenameTarget, setProjectRenameTarget] = useState<SidebarProjectGroupMember | null>(
    null,
  );
  const [projectRenameTitle, setProjectRenameTitle] = useState("");
  const canRenameProject = useEnvironmentScope(
    projectRenameTarget?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const [projectGroupingTarget, setProjectGroupingTarget] =
    useState<SidebarProjectGroupMember | null>(null);
  const [projectGroupingSelection, setProjectGroupingSelection] = useState<
    SidebarProjectGroupingMode | "inherit"
  >("inherit");
  const renamingCommittedRef = useRef(false);
  const renamingOriginalTitleRef = useRef("");
  const renamingInputRef = useRef<HTMLInputElement | null>(null);
  const confirmArchiveButtonRefs = useRef(new Map<string, HTMLButtonElement>());
  const {
    hasOverflowingThreads,
    hiddenThreadStatus,
    renderedThreads,
    showEmptyThreadState,
    shouldShowThreadPanel,
  } = useProjectThreadPanel({
    visibleProjectThreads,
    lastVisitedAtByThreadKey,
    activeRouteThreadKey,
    projectExpanded,
    isThreadListExpanded,
  });

  const handleProjectButtonClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (suppressProjectClickForContextMenuRef.current) {
      suppressProjectClickForContextMenuRef.current = false;
      // A keyboard-made click (detail 0) never follows a context menu.
      if (event.detail !== 0) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }
    if (dragInProgressRef.current) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (suppressProjectClickAfterDragRef.current) {
      suppressProjectClickAfterDragRef.current = false;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (useThreadSelectionStore.getState().hasSelection()) {
      clearSelection();
    }
    setProjectExpanded(projectPreferenceKeys, !projectExpanded);
  };

  const handleProjectButtonKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    if (dragInProgressRef.current) {
      return;
    }
    setProjectExpanded(projectPreferenceKeys, !projectExpanded);
  };

  const handleProjectButtonPointerDownCapture = (event: React.PointerEvent<HTMLButtonElement>) => {
    suppressProjectClickForContextMenuRef.current = false;
    if (
      isContextMenuPointerDown({
        button: event.button,
        ctrlKey: event.ctrlKey,
        isMac: isMacPlatform(navigator.platform),
      })
    ) {
      event.stopPropagation();
    }

    suppressProjectClickAfterDragRef.current = false;
  };

  const openProjectRenameDialog = (member: SidebarProjectGroupMember) => {
    if (!checkTaskPermission(member.environmentId)) return;
    setProjectRenameTarget(member);
    setProjectRenameTitle(member.title);
  };

  const openProjectGroupingDialog = (member: SidebarProjectGroupMember) => {
    const overrideKey = deriveProjectGroupingOverrideKey(member);
    setProjectGroupingTarget(member);
    setProjectGroupingSelection(
      projectGroupingSettings.sidebarProjectGroupingOverrides?.[overrideKey] ?? "inherit",
    );
  };

  const removeProject = async (
    member: SidebarProjectGroupMember,
    staveSagaRemoveConfirmed = false,
    staveSagaTeardown?: Awaited<
      ReturnType<typeof prepareStaveProjectDeletion>
    >["staveSagaTeardown"],
  ) => {
    const memberProjectRef = scopeProjectRef(member.environmentId, member.id);
    const result = await deleteProject({
      environmentId: member.environmentId,
      input: {
        projectId: member.id,
        force: true,
        staveSagaRemoveConfirmed,
        ...(staveSagaTeardown ? { staveSagaTeardown } : {}),
      },
    });
    if (result._tag === "Failure") {
      return result;
    }
    await waitForProjectRemoval(memberProjectRef);
    const draftStore = useComposerDraftStore.getState();
    releaseProjectDraftUploads(
      memberProjectRef,
      sidebarThreads
        .filter(
          (thread) =>
            thread.environmentId === member.environmentId && thread.projectId === member.id,
        )
        .map((thread) => scopeThreadRef(thread.environmentId, thread.id)),
    );
    const projectDraftThread = draftStore.getDraftThreadByProjectRef(memberProjectRef);
    if (projectDraftThread) {
      draftStore.clearDraftThread(projectDraftThread.draftId);
    }
    draftStore.clearProjectDraftThreadId(memberProjectRef);
    return result;
  };

  const memberLocationLines = (member: SidebarProjectGroupMember) => [
    gt("Path: {path}", { path: member.workspaceRoot }),
    ...(member.environmentLabel
      ? [gt("Environment: {environment}", { environment: member.environmentLabel })]
      : []),
  ];

  const handleRemoveProject = async (member: SidebarProjectGroupMember) => {
    if (!checkTaskPermission(member.environmentId)) return;
    const api = readLocalApi();
    if (!api) {
      return;
    }

    const memberProjectRef = scopeProjectRef(member.environmentId, member.id);
    const memberThreadCount =
      (memberThreadCountByPhysicalKey.get(member.physicalProjectKey) ?? 0) +
      readUnloadedThreadCount(
        [{ environmentId: member.environmentId, id: member.id }],
        sidebarThreads,
      );
    if (memberThreadCount > 0) {
      const warningToastId = toastManager.add(
        stackedThreadToast({
          type: "warning",
          title: gt("Project is not empty"),
          description: gt("Delete all threads in this project before removing it."),
          actionVariant: "destructive",
          actionProps: {
            children: gt("Delete anyway"),
            onClick: () => {
              void (async () => {
                toastManager.close(warningToastId);
                await new Promise<void>((resolve) => {
                  window.setTimeout(resolve, 180);
                });
                if (!checkTaskPermission(member.environmentId)) return;

                const latestProjectThreads = Array.from(readSidebarThreadByKey().values()).filter(
                  (thread) =>
                    thread.environmentId === memberProjectRef.environmentId &&
                    thread.projectId === memberProjectRef.projectId,
                );
                const threadCount =
                  latestProjectThreads.length +
                  readUnloadedThreadCount(
                    [{ environmentId: member.environmentId, id: member.id }],
                    latestProjectThreads,
                  );
                const staveDeletion = await prepareStaveProjectDeletion(member);
                const confirmed = await api.dialogs.confirm(
                  threadCount > 0
                    ? [
                        gt(
                          '{count, plural, one {Remove project "{label}" and delete its {count} thread?} other {Remove project "{label}" and delete its {count} threads?}}',
                          { count: threadCount, label: member.title },
                        ),
                        ...memberLocationLines(member),
                        gt(
                          "This permanently clears conversation history for those threads and any archived threads.",
                        ),
                        ...(staveDeletion.lines.length > 0
                          ? staveDeletion.lines
                          : [gt("This removes only this project entry.")]),
                        gt("This action cannot be undone."),
                      ].join("\n")
                    : [
                        gt('Remove project "{label}"?', { label: member.title }),
                        ...memberLocationLines(member),
                        gt("This permanently clears any archived conversation history."),
                        ...(staveDeletion.lines.length > 0
                          ? staveDeletion.lines
                          : [gt("This removes only this project entry.")]),
                      ].join("\n"),
                  { variant: "destructive" },
                );
                if (!confirmed) {
                  return;
                }

                const result = await removeProject(
                  member,
                  staveDeletion.staveSagaRemoveConfirmed,
                  staveDeletion.staveSagaTeardown,
                );
                if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
                  const error = squashAtomCommandFailure(result);
                  toastManager.add(
                    stackedThreadToast({
                      type: "error",
                      title: gt('Failed to remove "{title}"', { title: member.title }),
                      description:
                        error instanceof Error
                          ? error.message
                          : gt("Unknown error removing project."),
                    }),
                  );
                }
              })().catch((error) => {
                const message =
                  error instanceof Error ? error.message : gt("Unknown error removing project.");
                console.error("Failed to remove project", {
                  projectId: member.id,
                  environmentId: member.environmentId,
                  ...safeErrorLogAttributes(error),
                });
                toastManager.add(
                  stackedThreadToast({
                    type: "error",
                    title: gt('Failed to remove "{title}"', { title: member.title }),
                    description: message,
                  }),
                );
              });
            },
          },
        }),
      );
      return;
    }

    const staveDeletion = await prepareStaveProjectDeletion(member);
    const message = [
      gt('Remove project "{label}"?', { label: member.title }),
      ...memberLocationLines(member),
      gt("This permanently clears any archived conversation history."),
      ...(staveDeletion.lines.length > 0
        ? staveDeletion.lines
        : [gt("This removes only this project entry.")]),
    ].join("\n");
    const confirmed = await api.dialogs.confirm(message, { variant: "destructive" });
    if (!confirmed) {
      return;
    }

    const result = await removeProject(
      member,
      staveDeletion.staveSagaRemoveConfirmed,
      staveDeletion.staveSagaTeardown,
    );
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      const message =
        error instanceof Error ? error.message : gt("Unknown error removing project.");
      console.error("Failed to remove project", {
        projectId: member.id,
        environmentId: member.environmentId,
        ...safeErrorLogAttributes(error),
      });
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt('Failed to remove "{title}"', { title: member.title }),
          description: message,
        }),
      );
    }
  };

  const handleProjectButtonContextMenu = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    suppressProjectClickForContextMenuRef.current = true;
    void (async () => {
      const api = readLocalApi();
      if (!api) return;

      const actionHandlers = new Map<string, () => Promise<void> | void>();
      const makeLeaf = (
        action: "import-session" | "rename" | "grouping" | "copy-path" | "delete",
        member: SidebarProjectGroupMember,
        options?: {
          destructive?: boolean;
          disabled?: boolean;
        },
      ): ContextMenuItem<string> => {
        const id = `${action}:${member.physicalProjectKey}`;
        actionHandlers.set(id, () => {
          switch (action) {
            case "import-session":
              openCommandPalette({
                open: "import-session",
                projectRef: scopeProjectRef(member.environmentId, member.id),
              });
              return;
            case "rename":
              openProjectRenameDialog(member);
              return;
            case "grouping":
              openProjectGroupingDialog(member);
              return;
            case "copy-path":
              copyPathToClipboard(member.workspaceRoot, { path: member.workspaceRoot });
              return;
            case "delete":
              return handleRemoveProject(member);
          }
        });

        return {
          id,
          label: formatProjectMemberActionLabel(member, project.groupedProjectCount),
          ...(options?.destructive ? { destructive: true } : {}),
          ...(options?.disabled ? { disabled: true } : {}),
        };
      };

      const buildTargetedItem = (
        action: "import-session" | "rename" | "grouping" | "copy-path" | "delete",
        label: string,
        options?: {
          destructive?: boolean;
          isDisabled?: (member: SidebarProjectGroupMember) => boolean;
        },
      ): ContextMenuItem<string> => {
        if (project.memberProjects.length === 1) {
          const singleMember = project.memberProjects[0]!;
          return {
            ...makeLeaf(action, singleMember, {
              ...(options?.destructive ? { destructive: true } : {}),
              ...(options?.isDisabled?.(singleMember) ? { disabled: true } : {}),
            }),
            label,
            ...(action === "delete" ? { icon: "trash" } : {}),
          };
        }

        return {
          id: `${action}:submenu`,
          label,
          ...(action === "delete" ? { icon: "trash" } : {}),
          children: project.memberProjects.map((member) =>
            makeLeaf(action, member, {
              ...(options?.destructive ? { destructive: true } : {}),
              ...(options?.isDisabled?.(member) ? { disabled: true } : {}),
            }),
          ),
        };
      };

      const sagaItems: ContextMenuItem<string>[] = project.memberProjects.flatMap((member) => {
        const config = appAtomRegistry.get(serverEnvironment.configValueAtom(member.environmentId));
        if (
          !member.stave?.isSaga ||
          !environmentSupportsStave(config) ||
          !config?.settings.stave.enabled
        )
          return [];
        const location =
          project.memberProjects.length > 1
            ? (member.environmentLabel ?? member.workspaceRoot)
            : null;
        const addId = `stave-add:${member.physicalProjectKey}`;
        const archiveId = `stave-archive:${member.physicalProjectKey}`;
        const status = Option.getOrNull(
          AsyncResult.value(
            appAtomRegistry.get(staveStatus({ environmentId: member.environmentId, input: {} })),
          ),
        );
        const disabled =
          !staveFeatureAvailable({ config, settings: config.settings, status }) ||
          !readEnvironmentScope(member.environmentId, AuthOrchestrationOperateScope) ||
          !member.stave.createdAt;
        actionHandlers.set(addId, () =>
          openStaveWizard({
            environmentId: member.environmentId,
            kind: "space",
            saga: { root: member.workspaceRoot },
          }),
        );
        actionHandlers.set(archiveId, () => {
          if (member.stave?.createdAt)
            setSagaConfirmation({
              member,
              title: gt("Archive saga"),
              operation: {
                kind: "sagaArchive",
                sagaRoot: member.workspaceRoot,
                expectedManifestCreatedAt: member.stave.createdAt,
                force: false,
                memory: "keep",
              },
            });
        });
        return [
          {
            id: addId,
            label:
              location === null
                ? gt("Add member", { $context: "adds a space to a saga" })
                : gt("Add member ({location})", {
                    location,
                    $context: "adds a space to a saga",
                  }),
            disabled,
          },
          {
            id: archiveId,
            label:
              location === null
                ? gt("Archive saga")
                : gt("Archive saga ({location})", { location }),
            disabled,
          },
        ];
      });
      // Stave spaces archive with the same confirmation as space settings.
      const spaceItems: ContextMenuItem<string>[] = project.memberProjects.flatMap((member) => {
        const entry = readStaveSpaceLifecycleMenuEntry(member);
        if (!entry) return [];
        const id = `stave-space-lifecycle:${member.physicalProjectKey}`;
        actionHandlers.set(id, () => {
          if (!entry.disabled)
            setSagaConfirmation({ member, title: entry.title, operation: entry.operation });
        });
        const suffix =
          project.memberProjects.length > 1
            ? ` (${member.environmentLabel ?? member.workspaceRoot})`
            : "";
        return [{ id, label: `${entry.title}${suffix}`, disabled: entry.disabled }];
      });
      actionHandlers.set("project-settings", () => {
        if (isMobile) setOpenMobile(false);
        void router.navigate({
          to: "/projects/$projectKey",
          params: { projectKey: project.settingsProjectKey ?? project.projectKey },
        });
      });

      const clicked = await api.contextMenu.show(
        [
          ...sagaItems,
          ...(project.memberProjects.some((member) => readCanImportSessions(member.environmentId))
            ? [
                buildTargetedItem("import-session", gt("Import session…"), {
                  isDisabled: (member) => !readCanImportSessions(member.environmentId),
                }),
              ]
            : []),
          ...spaceItems,
          buildTargetedItem("rename", gt("Rename"), {
            isDisabled: (member) =>
              !readEnvironmentScope(member.environmentId, AuthOrchestrationOperateScope),
          }),
          buildTargetedItem("grouping", gt("Group into...")),
          buildTargetedItem("copy-path", gt("Copy Path")),
          { id: "project-settings", label: gt("Project settings"), icon: "settings" },
          buildTargetedItem("delete", gt("Remove"), {
            destructive: true,
            isDisabled: (member) =>
              !readEnvironmentScope(member.environmentId, AuthOrchestrationOperateScope),
          }),
        ],
        {
          x: event.clientX,
          y: event.clientY,
        },
      );

      if (!clicked) {
        return;
      }

      await actionHandlers.get(clicked)?.();
    })();
  };

  const navigateToThread = (threadRef: ScopedThreadRef) => {
    if (useThreadSelectionStore.getState().selectedThreadKeys.size > 0) {
      clearSelection();
    }
    setSelectionAnchor(scopedThreadKey(threadRef));
    if (isMobile) {
      setOpenMobile(false);
    }
    return router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
    });
  };
  const handleThreadFileDrop = async (threadRef: ScopedThreadRef, files: File[]) => {
    const dropId = queuePendingFileDrop({ threadRef, files });
    const targetPathname = router.buildLocation({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
    }).pathname;
    if (targetPathname === router.state.location.pathname) return;
    try {
      await navigateToThread(threadRef);
      if (targetPathname !== router.state.location.pathname) {
        clearPendingFileDrop(dropId);
      }
    } catch {
      clearPendingFileDrop(dropId);
    }
  };

  const handleThreadClick = (
    event: React.MouseEvent,
    threadRef: ScopedThreadRef,
    orderedProjectThreadKeys: readonly string[],
  ) => {
    if (isSidebarNestedLinkClick(event.target)) return;
    const isMac = isMacPlatform(navigator.platform);
    const isModClick = isMac ? event.metaKey : event.ctrlKey;
    const isShiftClick = event.shiftKey;
    const threadKey = scopedThreadKey(threadRef);
    const currentSelectionCount = useThreadSelectionStore.getState().selectedThreadKeys.size;

    if (isModClick) {
      event.preventDefault();
      toggleThreadSelection(threadKey);
      return;
    }

    if (isShiftClick) {
      event.preventDefault();
      rangeSelectTo(threadKey, orderedProjectThreadKeys);
      return;
    }

    // Ignore trailing double-clicks after modifier handling so rename does not navigate or break selection.
    if (isTrailingDoubleClick(event.detail)) {
      return;
    }

    if (currentSelectionCount > 0) {
      clearSelection();
    }
    setSelectionAnchor(threadKey);
    if (isMobile) {
      setOpenMobile(false);
    }
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
    });
  };

  const handleMultiSelectContextMenu = async (position: { x: number; y: number }) => {
    const api = readLocalApi();
    if (!api) return;
    const threadKeys = [...useThreadSelectionStore.getState().selectedThreadKeys];
    if (threadKeys.length === 0) return;
    const count = threadKeys.length;
    const selectedThreadEntries = threadKeys.flatMap((threadKey) => {
      const threadRef = parseScopedThreadKey(threadKey);
      const thread = threadRef ? readThreadShell(threadRef) : null;
      return threadRef && thread ? [{ threadKey, threadRef, thread }] : [];
    });
    const hasRunningThread = selectedThreadEntries.some(
      ({ thread }) => !threadRuntimeCanArchive(thread.runtime),
    );
    const canOperateSelection = selectedThreadEntries.every(({ threadRef }) =>
      readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope),
    );

    const clicked = await api.contextMenu.show(
      buildMultiSelectThreadContextMenuItems({ count, hasRunningThread }).map((item) =>
        item.id === "archive" || item.id === "delete"
          ? { ...item, disabled: item.disabled || !canOperateSelection }
          : item,
      ),
      position,
    );

    if (clicked === "mark-unread") {
      for (const { threadRef } of selectedThreadEntries) {
        markThreadUnread(threadRef);
      }
      clearSelection();
      return;
    }

    if (
      (clicked === "archive" || clicked === "delete") &&
      !selectedThreadEntries.every(({ threadRef }) => checkTaskPermission(threadRef.environmentId))
    ) {
      return;
    }

    if (clicked === "archive") {
      if (appSettingsConfirmThreadArchive) {
        const confirmed = await api.dialogs.confirm(
          gt("{count, plural, one {Archive {count} thread?} other {Archive {count} threads?}}", {
            count,
          }),
        );
        if (!confirmed) return;
      }
      if (
        !selectedThreadEntries.every(({ threadRef }) =>
          checkTaskPermission(threadRef.environmentId),
        )
      ) {
        return;
      }

      const archiveOutcome = await archiveSelectedThreadEntries({
        entries: selectedThreadEntries,
        archive: ({ threadRef }, onArchived) => archiveThread(threadRef, { onArchived }),
      });
      for (const failure of archiveOutcome.followupFailures) {
        if (isAtomCommandInterrupted(failure)) continue;
        const error = squashAtomCommandFailure(failure);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Thread archived, but navigation failed"),
            description: error instanceof Error ? error.message : gt("An error occurred."),
          }),
        );
      }
      if (archiveOutcome.mutationFailure) {
        removeFromSelection(archiveOutcome.archivedThreadKeys);
        if (!isAtomCommandInterrupted(archiveOutcome.mutationFailure)) {
          const error = squashAtomCommandFailure(archiveOutcome.mutationFailure);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt("Failed to archive threads"),
              description: error instanceof Error ? error.message : gt("An error occurred."),
            }),
          );
        }
        return;
      }
      removeFromSelection(threadKeys);
      return;
    }

    if (clicked !== "delete") return;

    if (appSettingsConfirmThreadDelete) {
      const confirmed = await api.dialogs.confirm(
        [
          gt("{count, plural, one {Delete {count} thread?} other {Delete {count} threads?}}", {
            count,
          }),
          gt("This permanently clears conversation history for these threads."),
        ].join("\n"),
        { variant: "destructive" },
      );
      if (!confirmed) return;
    }
    if (
      !selectedThreadEntries.every(({ threadRef }) => checkTaskPermission(threadRef.environmentId))
    ) {
      return;
    }

    const { deletedThreadKeys, firstFailure } = await deleteSelectedThreadEntries({
      entries: selectedThreadEntries,
      delete: ({ threadRef }, deletedThreadKeys) => deleteThread(threadRef, { deletedThreadKeys }),
    });
    if (firstFailure !== null) {
      const firstError = squashAtomCommandFailure(firstFailure);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Failed to delete threads"),
          description: firstError instanceof Error ? firstError.message : gt("An error occurred."),
        }),
      );
    }
    removeFromSelection(
      getThreadKeysToDeselectAfterDelete(threadKeys, deletedThreadKeys, (threadKey) => {
        const threadRef = parseScopedThreadKey(threadKey);
        return threadRef !== null && readThreadShell(threadRef) !== null;
      }),
    );
  };

  const createThreadForProjectMember = (member: SidebarProjectGroupMember) => {
    if (isMobile) {
      setOpenMobile(false);
    }
    void (async () => {
      const result = await settlePromise(() =>
        handleNewThread(scopeProjectRef(member.environmentId, member.id)),
      );
      if (result._tag === "Failure") {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Could not create thread"),
            description: error instanceof Error ? error.message : gt("An error occurred."),
          }),
        );
      }
    })();
  };

  const handleCreateThreadClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();

    if (project.memberProjects.length === 1) {
      createThreadForProjectMember(project.memberProjects[0]!);
      return;
    }

    void (async () => {
      const api = readLocalApi();
      if (!api) {
        return;
      }
      const clickedResult = await settlePromise(() =>
        api.contextMenu.show(
          project.memberProjects.map((member) => ({
            id: member.physicalProjectKey,
            label: formatProjectMemberActionLabel(member, project.groupedProjectCount),
          })),
          {
            x: event.clientX,
            y: event.clientY,
          },
        ),
      );
      if (clickedResult._tag === "Failure") {
        const error = squashAtomCommandFailure(clickedResult);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Could not choose environment"),
            description: error instanceof Error ? error.message : gt("An error occurred."),
          }),
        );
        return;
      }
      const clicked = clickedResult.value;
      if (!clicked) {
        return;
      }
      const targetMember = project.memberProjects.find(
        (member) => member.physicalProjectKey === clicked,
      );
      if (!targetMember) {
        return;
      }
      createThreadForProjectMember(targetMember);
    })();
  };

  const attemptArchiveThread = async (threadRef: ScopedThreadRef) => {
    if (!checkTaskPermission(threadRef.environmentId)) return;
    const result = await archiveThread(threadRef);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Failed to archive thread"),
          description: error instanceof Error ? error.message : gt("An error occurred."),
        }),
      );
    }
  };

  const cancelRename = () => {
    setRenamingThreadKey(null);
    renamingInputRef.current = null;
  };

  const startThreadRename = useStableCallback((threadKey: string, title: string) => {
    const threadRef = parseScopedThreadKey(threadKey);
    if (!threadRef || !checkTaskPermission(threadRef.environmentId)) return;
    setRenamingThreadKey(threadKey);
    setRenamingTitle(title);
    renamingOriginalTitleRef.current = title;
    renamingCommittedRef.current = false;
  });

  const commitRename = async (threadRef: ScopedThreadRef, newTitle: string) => {
    const originalTitle = renamingOriginalTitleRef.current;
    const threadKey = scopedThreadKey(threadRef);
    const finishRename = () => {
      setRenamingThreadKey((current) => {
        if (current !== threadKey) return current;
        renamingInputRef.current = null;
        return null;
      });
    };

    const trimmed = newTitle.trim();
    if (trimmed.length === 0) {
      toastManager.add({
        type: "warning",
        title: gt("Thread title cannot be empty"),
      });
      finishRename();
      return;
    }
    if (trimmed === originalTitle) {
      finishRename();
      return;
    }
    const result = await updateThreadMetadata({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        title: trimmed,
      },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Failed to rename thread"),
          description: error instanceof Error ? error.message : gt("An error occurred."),
        }),
      );
    }
    finishRename();
  };

  const closeProjectRenameDialog = () => {
    setProjectRenameTarget(null);
    setProjectRenameTitle("");
  };

  const submitProjectRename = async () => {
    if (!projectRenameTarget) {
      return;
    }

    const trimmed = projectRenameTitle.trim();
    if (trimmed.length === 0) {
      toastManager.add({
        type: "warning",
        title: gt("Project title cannot be empty"),
      });
      return;
    }

    if (trimmed === projectRenameTarget.title) {
      closeProjectRenameDialog();
      return;
    }

    const result = await updateProject({
      environmentId: projectRenameTarget.environmentId,
      input: {
        projectId: projectRenameTarget.id,
        title: trimmed,
      },
    });
    if (result._tag === "Success") {
      closeProjectRenameDialog();
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Failed to rename project"),
          description: error instanceof Error ? error.message : gt("An error occurred."),
        }),
      );
    }
  };

  const closeProjectGroupingDialog = () => {
    setProjectGroupingTarget(null);
    setProjectGroupingSelection("inherit");
  };

  const saveProjectGroupingPreference = () => {
    if (!projectGroupingTarget) {
      return;
    }

    const overrideKey = deriveProjectGroupingOverrideKey(projectGroupingTarget);
    const nextOverrides = {
      ...projectGroupingSettings.sidebarProjectGroupingOverrides,
    };
    if (projectGroupingSelection === "inherit") {
      delete nextOverrides[overrideKey];
    } else {
      nextOverrides[overrideKey] = projectGroupingSelection;
    }
    updateClientSettings({
      sidebarProjectGroupingOverrides: nextOverrides,
    });
    closeProjectGroupingDialog();
  };

  const handleThreadContextMenu = useStableCallback(
    async (threadRef: ScopedThreadRef, position: { x: number; y: number }) => {
      const api = readLocalApi();
      if (!api) return;
      const threadKey = scopedThreadKey(threadRef);
      const thread = sidebarThreadByKey.get(threadKey) ?? null;
      if (!thread) return;
      const threadProject = memberProjectByScopedKey.get(
        scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId)),
      );
      const threadWorkspacePath =
        thread.worktreePath ?? threadProject?.workspaceRoot ?? project.workspaceRoot ?? null;
      const canOperateThread = readEnvironmentScope(
        thread.environmentId,
        AuthOrchestrationOperateScope,
      );
      const clicked = await api.contextMenu.show(
        [
          ...(thread.branch
            ? [
                {
                  id: "new-thread-on-branch",
                  label: gt("New thread on {branch}", { branch: thread.branch }),
                },
              ]
            : []),
          ...(readEnvironmentSupportsForking(thread.environmentId)
            ? [
                {
                  id: "fork",
                  label: gt("Fork thread"),
                  disabled: readForkAtLatestTurn(threadRef).blockReason !== null,
                },
              ]
            : []),
          { id: "rename", label: gt("Rename thread"), disabled: !canOperateThread },
          ...(appAtomRegistry.get(canShareWithGuestAtom(thread.environmentId)) &&
          isGuestShareableThread(thread, threadProject)
            ? [{ id: "share-guest", label: gt("Share with guest") }]
            : []),
          { id: "mark-unread", label: gt("Mark unread") },
          { id: "copy-path", label: gt("Copy Path") },
          { id: "copy-thread", label: gt("Copy Thread") },
          { id: "copy-thread-id", label: gt("Copy Thread ID") },
          { id: "project-settings", label: gt("Project settings") },
          {
            id: "delete",
            label: gt("Delete", { $context: "verb, deletes a thread" }),
            destructive: true,
            icon: "trash",
            disabled: !canOperateThread,
          },
        ],
        position,
      );

      if (clicked === "project-settings") {
        if (isMobile) setOpenMobile(false);
        void router.navigate({
          to: "/projects/$projectKey",
          params: { projectKey: project.settingsProjectKey ?? project.projectKey },
        });
        return;
      }

      if (clicked === "new-thread-on-branch") {
        const result = await settlePromise(() =>
          handleNewThread(scopeProjectRef(thread.environmentId, thread.projectId), {
            branch: thread.branch,
            worktreePath: thread.worktreePath,
            envMode: thread.worktreePath ? "worktree" : "local",
            startFromOrigin: false,
          }),
        );
        if (result._tag === "Failure") {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt("Could not create thread"),
              description: error instanceof Error ? error.message : gt("An error occurred."),
            }),
          );
        }
        return;
      }

      if (clicked === "fork") {
        // Toasts its own block reason / failure; nothing to report here.
        await forkThreadAtLatestTurn(threadRef);
        return;
      }

      if (clicked === "rename") {
        startThreadRename(threadKey, thread.title);
        return;
      }

      if (clicked === "share-guest") {
        openGuestShareDialog(threadRef);
        return;
      }
      if (clicked === "mark-unread") {
        markThreadUnread(threadRef);
        return;
      }
      if (clicked === "copy-path") {
        if (!threadWorkspacePath) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt("Path unavailable"),
              description: gt("This thread does not have a workspace path to copy."),
            }),
          );
          return;
        }
        copyPathToClipboard(threadWorkspacePath, { path: threadWorkspacePath });
        return;
      }
      if (clicked === "copy-thread") {
        void copyThreadReference(threadChipCopyTarget(threadRef, thread.title));
        return;
      }
      if (clicked === "copy-thread-id") {
        copyThreadIdToClipboard(thread.id, { threadId: thread.id });
        return;
      }
      if (clicked !== "delete") return;
      if (!checkTaskPermission(threadRef.environmentId)) return;
      if (appSettingsConfirmThreadDelete) {
        const confirmed = await api.dialogs.confirm(
          [
            gt('Delete thread "{title}"?', { title: thread.title }),
            gt("This permanently clears conversation history for this thread."),
          ].join("\n"),
          { variant: "destructive" },
        );
        if (!confirmed) {
          return;
        }
      }
      if (!checkTaskPermission(threadRef.environmentId)) return;
      const result = await deleteThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Failed to delete thread"),
            description: error instanceof Error ? error.message : gt("An error occurred."),
          }),
        );
      }
    },
  );

  return (
    <>
      <div
        className="lecturn-project-header group/project-header relative"
        data-stave-space={project.stave ? "" : undefined}
      >
        {project.stave?.isSaga ? (
          <div className="flex items-center gap-1 pr-8">
            {isManualProjectSorting && dragHandleProps ? (
              <button
                type="button"
                // Optional chaining keeps the compiler from typing the handle as a ref.
                ref={dragHandleProps?.setActivatorNodeRef}
                {...dragHandleProps?.attributes}
                {...dragHandleProps?.listeners}
                aria-label={gt("Reorder {name}", { name: project.displayName })}
                className="cursor-grab px-1 text-xs text-muted-foreground"
              >
                ⠿
              </button>
            ) : null}
            <button
              type="button"
              data-sidebar-row={`project:${project.projectKey}`}
              data-lecturn-hover
              className="rounded p-1 text-muted-foreground hover:bg-accent"
              aria-label={
                projectExpanded
                  ? gt("Collapse {project}", { project: project.displayName })
                  : gt("Expand {project}", { project: project.displayName })
              }
              aria-expanded={projectExpanded}
              onClick={handleProjectButtonClick}
            >
              <ChevronRightIcon
                className={`size-3.5 lecturn-hierarchy-chevron ${projectExpanded ? "rotate-90" : ""}`}
              />
            </button>
            <button
              type="button"
              data-lecturn-hover
              className="min-w-0 flex-1 truncate py-2 text-left text-sm font-medium text-primary"
              onContextMenu={handleProjectButtonContextMenu}
              onClick={() => {
                if (isMobile) setOpenMobile(false);
                void router.navigate({
                  to: "/sagas/$environmentId/$projectId",
                  params: { environmentId: project.environmentId, projectId: project.id },
                  search: { view: "board" },
                });
              }}
            >
              <span className="lecturn-saga-sheen">{project.displayName}</span>
            </button>
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    data-lecturn-hover
                    className="rounded px-1 text-xs text-muted-foreground hover:bg-accent"
                    aria-label={gt("Settings for {project}", { project: project.displayName })}
                    onClick={() => {
                      void router.navigate({
                        to: "/projects/$projectKey",
                        params: { projectKey: project.settingsProjectKey ?? project.projectKey },
                      });
                    }}
                  >
                    <SettingsIcon aria-hidden className="size-3.5" />
                  </button>
                }
              />
              <TooltipPopup>
                {project.stave?.isSaga
                  ? gt("Saga settings")
                  : project.stave
                    ? gt("Space settings")
                    : gt("Project settings")}
              </TooltipPopup>
            </Tooltip>
          </div>
        ) : (
          <>
            <SidebarMenuButton
              ref={isManualProjectSorting ? dragHandleProps?.setActivatorNodeRef : undefined}
              className={isManualProjectSorting ? "cursor-grab active:cursor-grabbing" : undefined}
              {...(isManualProjectSorting && dragHandleProps ? dragHandleProps.attributes : {})}
              {...(isManualProjectSorting && dragHandleProps ? dragHandleProps.listeners : {})}
              data-sidebar-row={`project:${project.projectKey}`}
              aria-expanded={projectExpanded}
              aria-label={project.displayName}
              onPointerDownCapture={handleProjectButtonPointerDownCapture}
              onClick={handleProjectButtonClick}
              onKeyDown={handleProjectButtonKeyDown}
              onContextMenu={handleProjectButtonContextMenu}
            >
              {!projectExpanded && projectStatus ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span
                        aria-label={resolveMessage(projectStatus.label)}
                        className={`-ml-0.5 relative inline-flex size-3.5 shrink-0 items-center justify-center ${projectStatus.colorClass}`}
                      />
                    }
                  >
                    <span className="absolute inset-0 flex items-center justify-center transition-opacity duration-150 group-hover/project-header:opacity-0">
                      <span
                        className={`size-[9px] rounded-full ${projectStatus.dotClass} ${
                          projectStatus.pulse ? "motion-safe:animate-status-pulse" : ""
                        }`}
                      />
                    </span>
                    <ChevronRightIcon className="absolute inset-0 m-auto size-3.5 text-icon-muted opacity-0 transition-opacity duration-150 group-hover/project-header:opacity-100" />
                  </TooltipTrigger>
                  <TooltipPopup side="top">{resolveMessage(projectStatus.label)}</TooltipPopup>
                </Tooltip>
              ) : (
                <ChevronRightIcon
                  className={`-ml-0.5 size-3.5 shrink-0 text-muted-foreground/70 lecturn-hierarchy-chevron ${
                    projectExpanded ? "rotate-90" : ""
                  }`}
                />
              )}
              <span className="flex shrink-0">
                <ProjectFavicon project={project} />
              </span>
              <span className="flex min-w-0 flex-1 items-center gap-2">
                <span className="truncate text-sm font-medium text-sidebar-foreground/90">
                  {project.displayName}
                </span>
                <StaveLifecycleBadge
                  notices={project.memberProjects.map((member) => member.notice)}
                />
                {project.groupedProjectCount > 1 ? (
                  <span className="shrink-0 text-secondary-label text-3xs">
                    {gt("{count, plural, one {{count} project} other {{count} projects}}", {
                      count: project.groupedProjectCount,
                    })}
                  </span>
                ) : null}
              </span>
              <span aria-hidden className="w-4 shrink-0 max-sm:w-10" />
            </SidebarMenuButton>
          </>
        )}
        {project.environmentPresence === "remote-only" && (
          <Tooltip>
            <TooltipTrigger
              render={
                <span
                  aria-label={
                    project.allRemoteMembersAreDesktopLocal
                      ? gt("Local sandbox project")
                      : gt("Remote project")
                  }
                  className="pointer-events-none absolute top-1/2 right-1.5 inline-flex size-5 -translate-y-1/2 items-center justify-center rounded-md text-icon-muted transition-opacity duration-150 max-sm:right-7 group-hover/project-header:opacity-0 group-focus-within/project-header:opacity-0 max-sm:group-hover/project-header:opacity-100 max-sm:group-focus-within/project-header:opacity-100"
                />
              }
            >
              <EnvironmentMachineIcon kind={environmentMachine} className="size-3" />
            </TooltipTrigger>
            <TooltipPopup side="top">
              {project.allRemoteMembersAreDesktopLocal
                ? gt("Local sandbox: {environments}", {
                    environments: project.remoteEnvironmentLabels.join(", "),
                  })
                : gt("Remote environment: {environments}", {
                    environments: project.remoteEnvironmentLabels.join(", "),
                  })}
            </TooltipPopup>
          </Tooltip>
        )}
        <Tooltip>
          <TooltipTrigger
            render={
              <div className="pointer-events-none absolute top-[calc(50%+1px)] right-0.5 -translate-y-1/2 opacity-0 transition-opacity duration-150 max-sm:pointer-events-auto max-sm:opacity-100 group-hover/project-header:pointer-events-auto group-hover/project-header:opacity-100 group-focus-within/project-header:pointer-events-auto group-focus-within/project-header:opacity-100">
                <button
                  type="button"
                  aria-label={gt("Create new thread in {project}", {
                    project: project.displayName,
                  })}
                  data-sidebar-action-for={`project:${project.projectKey}`}
                  data-testid="new-thread-button"
                  className={SIDEBAR_ICON_ACTION_BUTTON_CLASS}
                  onClick={handleCreateThreadClick}
                >
                  <SquarePenIcon className="size-3.5" />
                </button>
              </div>
            }
          />
          <TooltipPopup side="top">
            {newThreadShortcutLabel
              ? gt("New thread ({shortcut})", { shortcut: newThreadShortcutLabel })
              : gt("New thread")}
          </TooltipPopup>
        </Tooltip>
      </div>

      <div>
        <div className="lecturn-hierarchy-conversations">
          <SidebarProjectThreadList
            projectKey={project.projectKey}
            projectExpanded={projectExpanded}
            hasOverflowingThreads={hasOverflowingThreads}
            hiddenThreadStatus={hiddenThreadStatus}
            orderedProjectThreadKeys={orderedProjectThreadKeys}
            renderedThreads={renderedThreads}
            showEmptyThreadState={showEmptyThreadState}
            shouldShowThreadPanel={shouldShowThreadPanel}
            isThreadListExpanded={isThreadListExpanded}
            activeRouteThreadKey={activeRouteThreadKey}
            openPullRequestsInRightPanel={openPullRequestsInRightPanel}
            threadJumpLabelByKey={threadJumpLabelByKey}
            appSettingsConfirmThreadArchive={appSettingsConfirmThreadArchive}
            renamingThreadKey={renamingThreadKey}
            renamingTitle={renamingTitle}
            setRenamingTitle={setRenamingTitle}
            startThreadRename={startThreadRename}
            renamingInputRef={renamingInputRef}
            renamingCommittedRef={renamingCommittedRef}
            confirmingArchiveThreadKey={confirmingArchiveThreadKey}
            setConfirmingArchiveThreadKey={setConfirmingArchiveThreadKey}
            confirmArchiveButtonRefs={confirmArchiveButtonRefs}
            attachThreadListAutoAnimateRef={attachThreadListAutoAnimateRef}
            handleThreadClick={handleThreadClick}
            navigateToThread={navigateToThread}
            onFileDropThreads={handleThreadFileDrop}
            handleMultiSelectContextMenu={handleMultiSelectContextMenu}
            handleThreadContextMenu={handleThreadContextMenu}
            clearSelection={clearSelection}
            commitRename={commitRename}
            cancelRename={cancelRename}
            attemptArchiveThread={attemptArchiveThread}
            openPrLink={openPrLink}
            expandThreadListForProject={expandThreadListForProject}
            collapseThreadListForProject={collapseThreadListForProject}
          />
        </div>
      </div>

      {sagaConfirmation ? (
        <StaveConfirmDialog
          environmentId={sagaConfirmation.member.environmentId}
          operation={sagaConfirmation.operation}
          title={sagaConfirmation.title}
          onClose={() => setSagaConfirmation(null)}
          onFinished={() => {}}
        />
      ) : null}

      <Dialog
        open={projectRenameTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            closeProjectRenameDialog();
          }
        }}
      >
        <DialogPopup className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              <T>Rename project</T>
            </DialogTitle>
            <DialogDescription>
              {projectRenameTarget
                ? gt("Update the title for {workspaceRoot}.", {
                    workspaceRoot: projectRenameTarget.workspaceRoot,
                  })
                : gt("Update the project title.")}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="grid gap-1.5">
              <span className="text-xs font-medium text-foreground">
                <T>Project title</T>
              </span>
              <Input
                aria-label={gt("Project title")}
                disabled={!canRenameProject}
                value={projectRenameTitle}
                onChange={(event) => setProjectRenameTitle(event.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void submitProjectRename();
                  }
                }}
              />
            </div>
            {projectRenameTarget?.environmentLabel ? (
              <p className="text-xs text-muted-foreground">
                {gt("Environment: {environment}", {
                  environment: projectRenameTarget.environmentLabel,
                })}
              </p>
            ) : null}
            {!canRenameProject ? (
              <p className="text-xs text-muted-foreground">
                <T>This connection cannot change projects.</T>
              </p>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <Button variant="outline" onClick={closeProjectRenameDialog}>
              <T>Cancel</T>
            </Button>
            <Button disabled={!canRenameProject} onClick={() => void submitProjectRename()}>
              <T>Save</T>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      <Dialog
        open={projectGroupingTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            closeProjectGroupingDialog();
          }
        }}
      >
        <DialogPopup className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              <T>Project grouping</T>
            </DialogTitle>
            <DialogDescription>
              {projectGroupingTarget
                ? gt("Choose how {workspaceRoot} should be grouped in the sidebar.", {
                    workspaceRoot: projectGroupingTarget.workspaceRoot,
                  })
                : gt("Choose how this project should be grouped in the sidebar.")}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="grid gap-1.5">
              <span className="text-xs font-medium text-foreground">
                <T>Grouping rule</T>
              </span>
              <Select
                value={projectGroupingSelection}
                onValueChange={(value) => {
                  if (
                    value === "inherit" ||
                    value === "repository" ||
                    value === "repository_path" ||
                    value === "separate"
                  ) {
                    setProjectGroupingSelection(value);
                  }
                }}
              >
                <SelectTrigger className="w-full" aria-label={gt("Project grouping rule")}>
                  <SelectValue>
                    {projectGroupingSelection === "inherit"
                      ? gt("Use global default ({mode})", {
                          mode: resolveMessage(
                            PROJECT_GROUPING_MODE_LABELS[
                              projectGroupingSettings.sidebarProjectGroupingMode
                            ],
                          ),
                        })
                      : resolveMessage(PROJECT_GROUPING_MODE_LABELS[projectGroupingSelection])}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem hideIndicator value="inherit">
                    <T>Use global default</T>
                  </SelectItem>
                  <SelectItem hideIndicator value="repository">
                    {resolveMessage(PROJECT_GROUPING_MODE_LABELS.repository)}
                  </SelectItem>
                  <SelectItem hideIndicator value="repository_path">
                    {resolveMessage(PROJECT_GROUPING_MODE_LABELS.repository_path)}
                  </SelectItem>
                  <SelectItem hideIndicator value="separate">
                    {resolveMessage(PROJECT_GROUPING_MODE_LABELS.separate)}
                  </SelectItem>
                </SelectPopup>
              </Select>
            </div>
            <p className="text-xs text-muted-foreground">
              {resolveMessage(
                PROJECT_GROUPING_MODE_DESCRIPTIONS[
                  projectGroupingSelection === "inherit"
                    ? projectGroupingSettings.sidebarProjectGroupingMode
                    : projectGroupingSelection
                ],
              )}
            </p>
          </DialogPanel>
          <DialogFooter>
            <Button variant="outline" onClick={closeProjectGroupingDialog}>
              <T>Cancel</T>
            </Button>
            <Button onClick={saveProjectGroupingPreference}>
              <T>Save</T>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
});

function LocalSecondaryStatus() {
  const gt = useGT();
  const { environments } = useEnvironments();
  // Poll desktop-local backends because the bridge has no change event.
  const secondaries = useDesktopLocalBootstraps();

  const localEnvByUrl = (() => {
    const map = new Map<string, { phase: string; error: string | null }>();
    for (const environment of environments) {
      if (
        isDesktopLocalConnectionTarget(environment.entry.target) &&
        environment.displayUrl !== null
      ) {
        map.set(environment.displayUrl, {
          phase: environment.connection.phase,
          error: environment.connection.error,
        });
      }
    }
    return map;
  })();

  const connecting: string[] = [];
  const failed: Array<{ label: string; error: string | null }> = [];
  for (const bootstrap of secondaries) {
    const env =
      bootstrap.httpBaseUrl !== null ? localEnvByUrl.get(bootstrap.httpBaseUrl) : undefined;
    if (env?.phase === "connected") {
      continue;
    }
    if (env?.phase === "error") {
      failed.push({ label: bootstrap.label, error: env.error });
      continue;
    }
    connecting.push(bootstrap.label);
  }

  if (connecting.length === 0 && failed.length === 0) {
    return null;
  }

  return (
    <SidebarGroup>
      {connecting.length > 0 ? (
        <Alert variant="sidebar">
          <Spinner />
          <AlertTitle>
            {gt("Connecting {environments}", { environments: connecting.join(", ") })}
          </AlertTitle>
        </Alert>
      ) : null}
      {failed.length > 0 ? (
        <Alert variant="warning">
          <TriangleAlertIcon />
          <AlertTitle>
            {gt("Couldn't connect {environments}", {
              environments: failed.map((entry) => entry.label).join(", "),
            })}
          </AlertTitle>
          <AlertDescription>
            {failed
              .map((entry) => entry.error)
              .filter(Boolean)
              .join("; ") || gt("The backend didn't respond.")}
          </AlertDescription>
        </Alert>
      ) : null}
    </SidebarGroup>
  );
}

type SortableProjectHandleProps = Pick<
  ReturnType<typeof useSortable>,
  "attributes" | "listeners" | "setActivatorNodeRef"
>;

function ProjectSortMenu({
  projectSortOrder,
  threadSortOrder,
  threadPreviewCount,
  onProjectSortOrderChange,
  onThreadSortOrderChange,
  onThreadPreviewCountChange,
}: {
  projectSortOrder: SidebarProjectSortOrder;
  threadSortOrder: SidebarThreadSortOrder;
  threadPreviewCount: SidebarThreadPreviewCount;
  onProjectSortOrderChange: (sortOrder: SidebarProjectSortOrder) => void;
  onThreadSortOrderChange: (sortOrder: SidebarThreadSortOrder) => void;
  onThreadPreviewCountChange: (count: SidebarThreadPreviewCount) => void;
}) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const handleThreadPreviewCountChange = (nextValue: number | null) => {
    if (nextValue === null) {
      return;
    }

    const clampedValue = clampSidebarThreadPreviewCount(nextValue);
    if (clampedValue !== threadPreviewCount) {
      onThreadPreviewCountChange(clampedValue);
    }
  };

  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <Button size="icon-xs" variant="ghost-muted" aria-label={gt("Sidebar options")} />
              }
            />
          }
        >
          <ArrowUpDownIcon className="size-3.5" />
        </TooltipTrigger>
        <TooltipPopup side="right">
          <T>Sidebar options</T>
        </TooltipPopup>
      </Tooltip>
      <MenuPopup align="end" side="bottom">
        <MenuGroup>
          <div className="px-2 py-1 sm:text-xs font-medium text-muted-foreground">
            <T>Sort projects</T>
          </div>
          <MenuRadioGroup
            value={projectSortOrder}
            onValueChange={(value) => {
              onProjectSortOrderChange(value as SidebarProjectSortOrder);
            }}
          >
            {(Object.entries(SIDEBAR_SORT_LABELS) as Array<[SidebarProjectSortOrder, string]>).map(
              ([value, label]) => (
                <MenuRadioItem key={value} value={value}>
                  {resolveMessage(label)}
                </MenuRadioItem>
              ),
            )}
          </MenuRadioGroup>
        </MenuGroup>
        <MenuGroup>
          <div className="px-2 pt-2 pb-1 sm:text-xs font-medium text-muted-foreground">
            <T>Sort threads</T>
          </div>
          <MenuRadioGroup
            value={threadSortOrder}
            onValueChange={(value) => {
              onThreadSortOrderChange(value as SidebarThreadSortOrder);
            }}
          >
            {(
              Object.entries(SIDEBAR_THREAD_SORT_LABELS) as Array<[SidebarThreadSortOrder, string]>
            ).map(([value, label]) => (
              <MenuRadioItem key={value} value={value}>
                {resolveMessage(label)}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
        <MenuGroup>
          <div className="px-2 pt-2 pb-1 text-muted-foreground sm:text-xs font-medium">
            <T>Visible threads</T>
          </div>
          <div className="px-2 py-1">
            <NumberField
              aria-label={gt("Visible thread count")}
              className="w-28"
              max={MAX_SIDEBAR_THREAD_PREVIEW_COUNT}
              min={MIN_SIDEBAR_THREAD_PREVIEW_COUNT}
              onValueChange={handleThreadPreviewCountChange}
              size="sm"
              step={1}
              value={threadPreviewCount}
            >
              <NumberFieldGroup>
                <NumberFieldDecrement
                  aria-label={gt("Decrease visible thread count")}
                  className="[&_svg]:size-3.5"
                />
                <NumberFieldInput
                  aria-label={gt("Visible thread count")}
                  inputMode="numeric"
                  onKeyDownCapture={(event) => {
                    event.stopPropagation();
                  }}
                />
                <NumberFieldIncrement
                  aria-label={gt("Increase visible thread count")}
                  className="[&_svg]:size-3.5"
                />
              </NumberFieldGroup>
            </NumberField>
          </div>
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}

function SortableProjectItem({
  projectId,
  disabled = false,
  children,
}: {
  projectId: string;
  disabled?: boolean;
  children: (handleProps: SortableProjectHandleProps) => React.ReactNode;
}) {
  const {
    attributes,
    listeners,
    setActivatorNodeRef,
    setNodeRef,
    transform,
    transition,
    isDragging,
    isOver,
  } = useSortable({ id: projectId, disabled });
  return (
    <li
      ref={setNodeRef}
      style={{
        transform: CSS.Translate.toString(transform),
        transition,
      }}
      className={`group/menu-item relative rounded-md ${
        isDragging ? "z-20 opacity-80" : ""
      } ${isOver && !isDragging ? "ring-1 ring-inset ring-primary/40" : ""}`}
      data-sidebar="menu-item"
      data-slot="sidebar-menu-item"
    >
      {children({ attributes, listeners, setActivatorNodeRef })}
    </li>
  );
}

interface SidebarProjectsContentProps {
  showArm64IntelBuildWarning: boolean;
  arm64IntelBuildWarningDescription: string | null;
  desktopUpdateButtonAction: "download" | "install" | "none";
  desktopUpdateButtonDisabled: boolean;
  desktopUpdateActionPending: boolean;
  handleDesktopUpdateButtonClick: () => void;
  projectSortOrder: SidebarProjectSortOrder;
  threadSortOrder: SidebarThreadSortOrder;
  threadPreviewCount: SidebarThreadPreviewCount;
  openAddProject: () => void;
  isManualProjectSorting: boolean;
  projectDnDSensors: ReturnType<typeof useSensors>;
  projectCollisionDetection: CollisionDetection;
  handleProjectDragStart: (event: DragStartEvent) => void;
  handleProjectDragEnd: (event: DragEndEvent) => void;
  handleProjectDragCancel: (event: DragCancelEvent) => void;
  handleNewThread: ReturnType<typeof useNewThreadHandler>;
  archiveThread: ReturnType<typeof useThreadActions>["archiveThread"];
  deleteThread: ReturnType<typeof useThreadActions>["deleteThread"];
  markThreadUnread: ReturnType<typeof useThreadActions>["markThreadUnread"];
  sortedProjects: readonly SidebarProjectSnapshot[];
  nestedProjectKeys: ReadonlySet<string>;
  sagaBadgesByProject: ReadonlyMap<string, readonly string[]>;
  sortedProjectKeys: string[];
  expandedThreadListsByProject: ReadonlySet<string>;
  activeRouteProjectKey: string | null;
  routeThreadKey: string | null;
  openPullRequestsInRightPanel: boolean;
  newThreadShortcutLabel: string | null;
  commandPaletteShortcutLabel: string | null;
  threadJumpLabelByKey: ReadonlyMap<string, string>;
  attachThreadListAutoAnimateRef: (node: HTMLElement | null) => void;
  expandThreadListForProject: (projectKey: string) => void;
  collapseThreadListForProject: (projectKey: string) => void;
  dragInProgressRef: React.RefObject<boolean>;
  suppressProjectClickAfterDragRef: React.RefObject<boolean>;
  suppressProjectClickForContextMenuRef: React.RefObject<boolean>;
  attachProjectListAutoAnimateRef: (node: HTMLElement | null) => void | (() => void);
  projectsLength: number;
}

const SidebarProjectsContent = memo(function SidebarProjectsContent(
  props: SidebarProjectsContentProps,
) {
  const gt = useGT();
  const {
    showArm64IntelBuildWarning,
    arm64IntelBuildWarningDescription,
    desktopUpdateButtonAction,
    desktopUpdateButtonDisabled,
    desktopUpdateActionPending,
    handleDesktopUpdateButtonClick,
    projectSortOrder,
    threadSortOrder,
    threadPreviewCount,
    openAddProject,
    isManualProjectSorting,
    projectDnDSensors,
    projectCollisionDetection,
    handleProjectDragStart,
    handleProjectDragEnd,
    handleProjectDragCancel,
    handleNewThread,
    archiveThread,
    deleteThread,
    markThreadUnread,
    sortedProjects,
    nestedProjectKeys,
    sagaBadgesByProject,
    sortedProjectKeys,
    expandedThreadListsByProject,
    activeRouteProjectKey,
    routeThreadKey,
    openPullRequestsInRightPanel,
    newThreadShortcutLabel,
    commandPaletteShortcutLabel,
    threadJumpLabelByKey,
    attachThreadListAutoAnimateRef,
    expandThreadListForProject,
    collapseThreadListForProject,
    dragInProgressRef,
    suppressProjectClickAfterDragRef,
    suppressProjectClickForContextMenuRef,
    attachProjectListAutoAnimateRef,
    projectsLength,
  } = props;

  const attachTreeRef = (node: HTMLUListElement | null) => {
    attachProjectListAutoAnimateRef(node);
    const dispose = attachSidebarTree(node);
    return () => {
      dispose?.();
      attachProjectListAutoAnimateRef(null);
    };
  };
  const handleProjectSortOrderChange = (sortOrder: SidebarProjectSortOrder) => {
    updateClientSettings({ sidebarProjectSortOrder: sortOrder });
  };
  const handleThreadSortOrderChange = (sortOrder: SidebarThreadSortOrder) => {
    updateClientSettings({ sidebarThreadSortOrder: sortOrder });
  };
  const handleThreadPreviewCountChange = (count: SidebarThreadPreviewCount) => {
    updateClientSettings({ sidebarThreadPreviewCount: count });
  };

  const sidebarAccountStyle = useSidebarAccountStyle();
  const renderProject = (
    project: SidebarProjectSnapshot,
    dragHandleProps: SortableProjectHandleProps | null,
  ) => (
    <div
      style={sidebarAccountStyle(project.memberProjects.map((member) => member.environmentId))}
      className={
        nestedProjectKeys.has(project.projectKey) ? "lecturn-hierarchy-branch pl-7" : undefined
      }
    >
      {sagaBadgesByProject.get(project.projectKey) ? (
        <p className="px-2 pt-1 text-3xs text-muted-foreground">
          {sagaBadgesByProject.get(project.projectKey)?.join(" · ")}
        </p>
      ) : null}
      <SidebarProjectItem
        project={project}
        isThreadListExpanded={expandedThreadListsByProject.has(project.projectKey)}
        activeRouteThreadKey={
          activeRouteProjectKey === (project.settingsProjectKey ?? project.projectKey)
            ? routeThreadKey
            : null
        }
        openPullRequestsInRightPanel={openPullRequestsInRightPanel}
        newThreadShortcutLabel={newThreadShortcutLabel}
        handleNewThread={handleNewThread}
        archiveThread={archiveThread}
        deleteThread={deleteThread}
        markThreadUnread={markThreadUnread}
        threadJumpLabelByKey={threadJumpLabelByKey}
        attachThreadListAutoAnimateRef={attachThreadListAutoAnimateRef}
        expandThreadListForProject={expandThreadListForProject}
        collapseThreadListForProject={collapseThreadListForProject}
        dragInProgressRef={dragInProgressRef}
        suppressProjectClickAfterDragRef={suppressProjectClickAfterDragRef}
        suppressProjectClickForContextMenuRef={suppressProjectClickForContextMenuRef}
        isManualProjectSorting={
          isManualProjectSorting && !nestedProjectKeys.has(project.projectKey)
        }
        dragHandleProps={dragHandleProps}
      />
    </div>
  );
  return (
    <SidebarContent
      variant="tree"
      fixedHeader={
        <SidebarGroup className="z-[1]">
          <AppsModeSwitch />
          <SidebarMenu>
            <SidebarMenuItem>
              <CommandDialogTrigger
                render={<SidebarMenuButton data-testid="command-palette-trigger" />}
              >
                <SearchIcon />
                <span className="flex-1 truncate">
                  <T>Search</T>
                </span>
                {commandPaletteShortcutLabel ? <Kbd>{commandPaletteShortcutLabel}</Kbd> : null}
              </CommandDialogTrigger>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>
      }
    >
      {showArm64IntelBuildWarning && arm64IntelBuildWarningDescription ? (
        <SidebarGroup>
          <Alert variant="warning">
            <TriangleAlertIcon />
            <AlertTitle>
              <T>Intel build on Apple Silicon</T>
            </AlertTitle>
            <AlertDescription>{arm64IntelBuildWarningDescription}</AlertDescription>
            {desktopUpdateButtonAction !== "none" ? (
              <AlertAction>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={desktopUpdateButtonDisabled || desktopUpdateActionPending}
                  onClick={handleDesktopUpdateButtonClick}
                >
                  {desktopUpdateButtonAction === "download"
                    ? gt("Download ARM build")
                    : gt("Install ARM build")}
                </Button>
              </AlertAction>
            ) : null}
          </Alert>
        </SidebarGroup>
      ) : null}
      <LocalSecondaryStatus />
      <SidebarGroup>
        <div className="mb-1 flex items-center justify-between pl-2 pr-1.5">
          <span className="text-xs font-medium text-sidebar-muted-foreground/80">
            <T>Projects</T>
          </span>
          <div className="flex items-center gap-1">
            <ProjectSortMenu
              projectSortOrder={projectSortOrder}
              threadSortOrder={threadSortOrder}
              threadPreviewCount={threadPreviewCount}
              onProjectSortOrderChange={handleProjectSortOrderChange}
              onThreadSortOrderChange={handleThreadSortOrderChange}
              onThreadPreviewCountChange={handleThreadPreviewCountChange}
            />
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt("Add project")}
                    data-testid="sidebar-add-project-trigger"
                    onClick={openAddProject}
                  />
                }
              >
                <FolderPlusIcon className="size-3.5" />
              </TooltipTrigger>
              <TooltipPopup side="right">
                <T>Add project</T>
              </TooltipPopup>
            </Tooltip>
          </div>
        </div>

        {isManualProjectSorting ? (
          <DndContext
            sensors={projectDnDSensors}
            collisionDetection={projectCollisionDetection}
            modifiers={PROJECT_DND_MODIFIERS}
            onDragStart={handleProjectDragStart}
            onDragEnd={handleProjectDragEnd}
            onDragCancel={handleProjectDragCancel}
          >
            <SidebarMenu role="presentation" ref={attachTreeRef} variant="enclosure">
              <SortableContext items={sortedProjectKeys} strategy={verticalListSortingStrategy}>
                {sortedProjects.map((project) =>
                  nestedProjectKeys.has(project.projectKey) ? (
                    <SidebarMenuItem key={project.projectKey}>
                      {renderProject(project, null)}
                    </SidebarMenuItem>
                  ) : (
                    <SortableProjectItem key={project.projectKey} projectId={project.projectKey}>
                      {(dragHandleProps) => renderProject(project, dragHandleProps)}
                    </SortableProjectItem>
                  ),
                )}
              </SortableContext>
            </SidebarMenu>
          </DndContext>
        ) : (
          <SidebarMenu role="presentation" ref={attachTreeRef} variant="enclosure">
            {sortedProjects.map((project) => (
              <SidebarMenuItem key={project.projectKey}>
                {renderProject(project, null)}
              </SidebarMenuItem>
            ))}
          </SidebarMenu>
        )}

        {projectsLength === 0 && (
          <div className="px-2 pt-4 text-center text-secondary-label text-xs">
            <T>No projects yet</T>
          </div>
        )}
      </SidebarGroup>
    </SidebarContent>
  );
});

const PROJECT_POINTER_SENSOR_OPTIONS = { activationConstraint: { distance: 6 } };
const PROJECT_DND_MODIFIERS = [restrictToVerticalAxis, restrictToFirstScrollableAncestor];

const projectCollisionDetection: CollisionDetection = (args) => {
  const pointerCollisions = pointerWithin(args);
  if (pointerCollisions.length > 0) {
    return pointerCollisions;
  }

  return closestCorners(args);
};

function openAddProjectCommandPalette() {
  openCommandPalette({ open: "add-project" });
}

// Separate hooks cache real inputs; later sidebar hooks would invalidate every row's props.
function useLegacySidebarProjects() {
  const resolveMessage = useMessages();
  const projects = useProjects();
  const projectOrder = useUiStateStore((store) => store.projectOrder);
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentLabelById = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );
  const desktopLocalEnvironmentIds = new Set(
    environments
      .filter((environment) => isDesktopLocalConnectionTarget(environment.entry.target))
      .map((environment) => environment.environmentId),
  );
  const wslEnvironmentIds = new Set(
    environments
      .filter((environment) => isWslConnectionTarget(environment.entry.target))
      .map((environment) => environment.environmentId),
  );
  const orderedProjects = orderItemsByPreferredIds({
    items: projects,
    preferredIds: projectOrder,
    getId: getProjectOrderKey,
    getPreferenceIds: (project) => [
      getProjectOrderKey(project),
      legacyProjectCwdPreferenceKey(project.workspaceRoot),
    ],
  });
  const segmentation = useSidebarSegmentation();
  const physicalToLogicalKey = projectKeyMapPerAccount(
    segmentation,
    buildPhysicalToLogicalProjectKeyMap,
  )({
    projects: orderedProjects,
    settings: projectGroupingSettings,
    primaryEnvironmentId,
  });
  const projectPhysicalKeyByScopedRef = new Map(
    orderedProjects.map((project) => [
      scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
      derivePhysicalProjectKey(project),
    ]),
  );
  // Archived Stave spaces and app projects (and so their threads) leave the
  // sidebar; archives come back through New project → Stave. The order above
  // keeps them, so a manual reorder does not forget where they sat.
  const listedProjects = projectsForProjectsMode(orderedProjects);
  const sidebarProjects: SidebarProjectSnapshot[] = namedSnapshotsPerAccount(
    segmentation,
    buildSidebarProjectSnapshots,
    resolveMessage,
  )({
    projects: listedProjects,
    settings: projectGroupingSettings,
    primaryEnvironmentId,
    resolveEnvironmentLabel: (environmentId) => environmentLabelById.get(environmentId) ?? null,
    isDesktopLocalEnvironment: (environmentId) => desktopLocalEnvironmentIds.has(environmentId),
    isWslEnvironment: (environmentId) => wslEnvironmentIds.has(environmentId),
  });
  return {
    projectsLength: listedProjects.length,
    orderedProjects,
    physicalToLogicalKey,
    projectPhysicalKeyByScopedRef,
    sidebarProjects,
  };
}

// Re-sort on thread changes without rebuilding project snapshots used as row keys.
function useSortedLegacySidebarProjects(input: {
  sidebarProjects: readonly SidebarProjectSnapshot[];
  physicalToLogicalKey: ReadonlyMap<string, string>;
  projectPhysicalKeyByScopedRef: ReadonlyMap<string, string>;
  sidebarProjectSortOrder: SidebarProjectSortOrder;
}) {
  const {
    sidebarProjects,
    physicalToLogicalKey,
    projectPhysicalKeyByScopedRef,
    sidebarProjectSortOrder,
  } = input;
  const sidebarThreads = useVisibleThreadShells();
  const delegatedUnderParent = useDelegatedUnderParent();
  const sidebarProjectByKey = new Map(
    sidebarProjects.map((project) => [project.projectKey, project] as const),
  );
  const sortableProjects = sidebarProjects.map((project) => ({
    ...project,
    id: project.projectKey,
  }));
  const sortableThreads = filterSidebarV2VisibleThreads(
    sidebarThreads,
    null,
    delegatedUnderParent,
  ).map((thread) => {
    const physicalKey =
      projectPhysicalKeyByScopedRef.get(
        scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId)),
      ) ?? scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId));
    return {
      ...thread,
      projectId: (physicalToLogicalKey.get(physicalKey) ?? physicalKey) as ProjectId,
    };
  });
  const sortedProjects = sortProjectsForSidebar(
    sortableProjects,
    sortableThreads,
    sidebarProjectSortOrder,
  ).flatMap((project) => {
    const resolvedProject = sidebarProjectByKey.get(project.id);
    return resolvedProject ? [resolvedProject] : [];
  });
  return {
    sortedProjects,
    sortedProjectKeys: sortedProjects.map((project) => project.projectKey),
  };
}

// Saga members nest under their saga. A nested row renders in place and is not
// sortable, so only top-level keys reach the sortable context.
function useLegacySidebarSagaProjects(flatSortedProjects: readonly SidebarProjectSnapshot[]) {
  const projectExpandedById = useUiStateStore((store) => store.projectExpandedById);
  const { tree: sagaTree, navigationProjects } = useSagaSidebarTree(flatSortedProjects);
  const navigationProjectByKey = new Map(
    navigationProjects.map((project) => [project.projectKey, project]),
  );
  const nestedProjectKeys = new Set(
    sagaTree.flatMap((node) => node.children.map((child) => child.group.key)),
  );
  const sagaBadgesByProject = new Map(
    sagaTree.flatMap((node) =>
      node.children.flatMap((child) =>
        child.memberStatus
          ? [[child.group.key, staveSagaMemberBadges(child.memberStatus)] as const]
          : [],
      ),
    ),
  );
  const sortedProjects = flattenSagaSidebarTree(sagaTree, (node) => {
    const project = navigationProjectByKey.get(node.group.key);
    return (
      !!project &&
      resolveProjectExpanded(projectExpandedById, projectExpansionPreferenceKeys(project))
    );
  }).flatMap((node) => {
    const project = navigationProjectByKey.get(node.group.key);
    return project ? [project] : [];
  });
  return {
    sortedProjects,
    sortedProjectKeys: sortedProjects
      .filter((project) => !nestedProjectKeys.has(project.projectKey))
      .map((project) => project.projectKey),
    navigationProjects,
    nestedProjectKeys,
    sagaBadgesByProject,
  };
}

function useLegacySidebarThreads(input: {
  sortedProjects: readonly SidebarProjectSnapshot[];
  physicalToLogicalKey: ReadonlyMap<string, string>;
  projectPhysicalKeyByScopedRef: ReadonlyMap<string, string>;
  routeThreadKey: string | null;
  sidebarThreadSortOrder: SidebarThreadSortOrder;
  sidebarThreadPreviewCount: number;
  expandedThreadListsByProject: ReadonlySet<string>;
}) {
  const {
    sortedProjects,
    physicalToLogicalKey,
    projectPhysicalKeyByScopedRef,
    routeThreadKey,
    sidebarThreadSortOrder,
    sidebarThreadPreviewCount,
    expandedThreadListsByProject,
  } = input;
  const sidebarThreads = useVisibleThreadShells();
  const delegatedUnderParent = useDelegatedUnderParent();
  const projectExpandedById = useUiStateStore((store) => store.projectExpandedById);
  const sidebarThreadByKey = new Map(
    sidebarThreads.map(
      (thread) =>
        [scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)), thread] as const,
    ),
  );
  const logicalProjectKeyForThread = (thread: SidebarThreadSummary) => {
    const physicalKey =
      projectPhysicalKeyByScopedRef.get(
        scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId)),
      ) ?? scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId));
    return physicalToLogicalKey.get(physicalKey) ?? physicalKey;
  };
  const activeRouteThread = routeThreadKey ? sidebarThreadByKey.get(routeThreadKey) : undefined;
  const activeRouteProjectKey = activeRouteThread
    ? logicalProjectKeyForThread(activeRouteThread)
    : null;
  const visibleSidebarThreadKeys = sortedProjects.flatMap((project) => {
    const projectThreads = sortThreads(
      filterSidebarV2VisibleThreads(
        threadsForSagaProject(project.memberProjectRefs, sidebarThreads),
        null,
        delegatedUnderParent,
      ),
      sidebarThreadSortOrder,
    );
    const projectExpanded = resolveProjectExpanded(
      projectExpandedById,
      projectExpansionPreferenceKeys(project),
    );
    const activeThreadKey = routeThreadKey ?? undefined;
    const pinnedCollapsedThread =
      !projectExpanded && activeThreadKey
        ? (projectThreads.find(
            (thread) =>
              scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === activeThreadKey,
          ) ?? null)
        : null;
    const shouldShowThreadPanel = projectExpanded || pinnedCollapsedThread !== null;
    if (!shouldShowThreadPanel) {
      return [];
    }
    const isThreadListExpanded = expandedThreadListsByProject.has(project.projectKey);
    const hasOverflowingThreads = projectThreads.length > sidebarThreadPreviewCount;
    const previewThreads =
      isThreadListExpanded || !hasOverflowingThreads
        ? projectThreads
        : projectThreads.slice(0, sidebarThreadPreviewCount);
    if (pinnedCollapsedThread) {
      return [
        scopedThreadKey(
          scopeThreadRef(pinnedCollapsedThread.environmentId, pinnedCollapsedThread.id),
        ),
      ];
    }
    return projectThreads.flatMap((thread, index) => {
      const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
      return index < previewThreads.length || threadKey === activeThreadKey ? [threadKey] : [];
    });
  });
  const threadJumpCommandByKey = new Map<
    string,
    NonNullable<ReturnType<typeof threadJumpCommandForIndex>>
  >();
  for (const [visibleThreadIndex, threadKey] of visibleSidebarThreadKeys.entries()) {
    const jumpCommand = threadJumpCommandForIndex(visibleThreadIndex);
    if (!jumpCommand) {
      break;
    }
    threadJumpCommandByKey.set(threadKey, jumpCommand);
  }
  const prewarmedSidebarThreadRefs = getSidebarThreadIdsToPrewarm(visibleSidebarThreadKeys).flatMap(
    (threadKey) => {
      const ref = parseScopedThreadKey(threadKey);
      return ref ? [ref] : [];
    },
  );
  return {
    sidebarThreadByKey,
    activeRouteProjectKey,
    visibleSidebarThreadKeys,
    threadJumpCommandByKey,
    threadJumpThreadKeys: [...threadJumpCommandByKey.keys()],
    prewarmedSidebarThreadRefs,
  };
}

function clearThreadSelectionOnOutsideMouseDown(event: globalThis.MouseEvent) {
  const selection = useThreadSelectionStore.getState();
  if (!selection.hasSelection()) return;
  const target = event.target instanceof HTMLElement ? event.target : null;
  if (shouldClearThreadSelectionOnMouseDown(target)) selection.clearSelection();
}

export default function LegacySidebar({ routeReveal }: { routeReveal: SidebarRouteReveal }) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const reorderProjects = useUiStateStore((store) => store.reorderProjects);
  const navigate = useNavigate();
  const sidebarThreadSortOrder = useClientSettings((s) => s.sidebarThreadSortOrder);
  const sidebarProjectSortOrder = useClientSettings((s) => s.sidebarProjectSortOrder);
  const sidebarThreadPreviewCount = useClientSettings((s) => s.sidebarThreadPreviewCount);
  const handleNewThread = useNewThreadHandler();
  const { archiveThread, deleteThread, markThreadUnread } = useThreadActions();
  const { isMobile, setOpenMobile } = useSidebar();
  // A Settings or Usage modal keeps the thread behind it current.
  const routeTarget = useShownThreadRouteTarget().shownTarget;
  const routeDraftThread = useComposerDraftStore((store) =>
    routeTarget?.kind === "draft" ? store.getDraftSession(routeTarget.draftId) : null,
  );
  const routeDraftRedirect = useComposerDraftStore((store) =>
    routeTarget?.kind === "draft" ? store.getPromotedDraftRedirect(routeTarget.draftId) : null,
  );
  const routeThreadRef = resolveActiveThreadRouteRef(
    routeTarget,
    routeDraftThread,
    routeDraftRedirect,
  );
  const routeThreadKey = routeThreadRef ? scopedThreadKey(routeThreadRef) : null;
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const [expandedThreadListsByProject, setExpandedThreadListsByProject] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const dragInProgressRef = useRef(false);
  const suppressProjectClickAfterDragRef = useRef(false);
  const suppressProjectClickForContextMenuRef = useRef(false);
  const desktopUpdateState = useDesktopUpdateState();
  const [desktopUpdateActionPending, setDesktopUpdateActionPending] = useState(false);
  const clearSelection = useThreadSelectionStore((s) => s.clearSelection);
  const setSelectionAnchor = useThreadSelectionStore((s) => s.setAnchor);
  const platform = navigator.platform;
  const {
    projectsLength,
    orderedProjects,
    physicalToLogicalKey,
    projectPhysicalKeyByScopedRef,
    sidebarProjects,
  } = useLegacySidebarProjects();
  const { sortedProjects: flatSortedProjects } = useSortedLegacySidebarProjects({
    sidebarProjects,
    physicalToLogicalKey,
    projectPhysicalKeyByScopedRef,
    sidebarProjectSortOrder,
  });
  const {
    sortedProjects,
    sortedProjectKeys,
    navigationProjects,
    nestedProjectKeys,
    sagaBadgesByProject,
  } = useLegacySidebarSagaProjects(flatSortedProjects);
  const {
    sidebarThreadByKey,
    activeRouteProjectKey,
    visibleSidebarThreadKeys,
    threadJumpCommandByKey,
    threadJumpThreadKeys,
    prewarmedSidebarThreadRefs,
  } = useLegacySidebarThreads({
    sortedProjects,
    physicalToLogicalKey,
    projectPhysicalKeyByScopedRef,
    routeThreadKey,
    sidebarThreadSortOrder,
    sidebarThreadPreviewCount,
    expandedThreadListsByProject,
  });
  const revealActiveRow = useActiveRowReveal(routeReveal, routeThreadKey);
  const newThreadShortcutLabelOptions = {
    platform,
    context: {
      terminalFocus: false,
      terminalOpen: false,
    },
  };
  const newThreadShortcutLabel =
    shortcutLabelForCommand(keybindings, "chat.newLocal", newThreadShortcutLabelOptions) ??
    shortcutLabelForCommand(keybindings, "chat.new", newThreadShortcutLabelOptions);

  const navigateToThread = (threadRef: ScopedThreadRef) => {
    if (useThreadSelectionStore.getState().selectedThreadKeys.size > 0) {
      clearSelection();
    }
    setSelectionAnchor(scopedThreadKey(threadRef));
    if (isMobile) {
      setOpenMobile(false);
    }
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
    });
  };

  const projectDnDSensors = useSensors(useSensor(PointerSensor, PROJECT_POINTER_SENSOR_OPTIONS));

  const projectListAnimationsRef = useRef(new Map<HTMLElement, AnimationController>());
  const projectListResumeFrameRef = useRef<number | null>(null);
  const resumeProjectListAnimation = () => {
    if (projectListResumeFrameRef.current !== null) {
      cancelAnimationFrame(projectListResumeFrameRef.current);
    }
    // Let the drop's DOM reorder and MutationObserver run with animation disabled.
    // DnD owns row transforms until the completed drop has committed.
    projectListResumeFrameRef.current = requestAnimationFrame(() => {
      projectListResumeFrameRef.current = null;
      if (
        !dragInProgressRef.current &&
        !window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ) {
        for (const controller of projectListAnimationsRef.current.values()) controller.enable();
      }
    });
  };
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- cancels the pending animation frame that resumes project list motion on unmount
  useEffect(
    () => () => {
      if (projectListResumeFrameRef.current !== null) {
        cancelAnimationFrame(projectListResumeFrameRef.current);
      }
    },
    [],
  );
  const handleProjectDragEnd = useStableCallback((event: DragEndEvent) => {
    resumeProjectListAnimation();
    if (sidebarProjectSortOrder !== "manual") {
      dragInProgressRef.current = false;
      return;
    }
    dragInProgressRef.current = false;
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const activeProject = navigationProjects.find((project) => project.projectKey === active.id);
    const overProject = navigationProjects.find((project) => project.projectKey === over.id);
    if (!activeProject || !overProject) return;
    const activeMemberKeys = activeProject.memberProjects.map(
      (member) => member.physicalProjectKey,
    );
    const overMemberKeys = overProject.memberProjects.map((member) => member.physicalProjectKey);
    reorderProjects(orderedProjects.map(getProjectOrderKey), activeMemberKeys, overMemberKeys);
  });

  const handleProjectDragStart = useStableCallback((_event: DragStartEvent) => {
    if (sidebarProjectSortOrder !== "manual") {
      return;
    }
    dragInProgressRef.current = true;
    // disable() also cancels in-flight autoAnimate transforms before DnD moves rows.
    for (const controller of projectListAnimationsRef.current.values()) controller.disable();
    suppressProjectClickAfterDragRef.current = true;
  });

  const handleProjectDragCancel = (_event: DragCancelEvent) => {
    dragInProgressRef.current = false;
    resumeProjectListAnimation();
  };

  const attachProjectListAutoAnimateRef = (node: HTMLElement | null) => {
    if (!node) return;
    const controllers = projectListAnimationsRef.current;
    const controller = controllers.get(node) ?? autoAnimate(node, SIDEBAR_LIST_ANIMATION_OPTIONS);
    controllers.set(node, controller);
    if (dragInProgressRef.current) controller.disable();
    // Every account owns a list. React 19 runs this cleanup for this node only,
    // so detaching one account cannot destroy another account's animations.
    return () => {
      if (controllers.get(node) !== controller) return;
      controller.destroy?.();
      controllers.delete(node);
    };
  };

  const animatedThreadListsRef = useRef(new WeakSet<HTMLElement>());
  const attachThreadListAutoAnimateRef = (node: HTMLElement | null) => {
    if (!node || animatedThreadListsRef.current.has(node)) {
      return;
    }
    autoAnimate(node, SIDEBAR_LIST_ANIMATION_OPTIONS);
    animatedThreadListsRef.current.add(node);
  };

  const isManualProjectSorting = sidebarProjectSortOrder === "manual";
  const threadJumpLabelByKey = buildThreadJumpLabelMap({
    keybindings,
    platform,
    threadJumpCommandByKey,
  });
  const showThreadJumpHints = useThreadJumpHintsVisible(keybindings, routeThreadRef);
  const visibleThreadJumpLabelByKey = showThreadJumpHints
    ? threadJumpLabelByKey
    : EMPTY_THREAD_JUMP_LABELS;
  const orderedSidebarThreadKeys = visibleSidebarThreadKeys;

  const onWindowKeyDown = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat || isCommandPaletteOpen() || isModelPickerOpen()) {
      return;
    }

    const command = resolveShortcutCommand(event, keybindings, {
      platform,
      context: threadShortcutContext(routeThreadRef),
    });
    const traversalDirection = threadTraversalDirectionFromCommand(command);
    if (traversalDirection !== null) {
      const targetThreadKey = resolveAdjacentThreadId({
        threadIds: orderedSidebarThreadKeys,
        currentThreadId: routeThreadKey,
        direction: traversalDirection,
      });
      if (!targetThreadKey) {
        return;
      }
      const targetThread = sidebarThreadByKey.get(targetThreadKey);
      if (!targetThread) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      navigateToThread(scopeThreadRef(targetThread.environmentId, targetThread.id));
      return;
    }

    const jumpIndex = threadJumpIndexFromCommand(command ?? "");
    if (jumpIndex === null) {
      return;
    }

    const targetThreadKey = threadJumpThreadKeys[jumpIndex];
    if (!targetThreadKey) {
      return;
    }
    const targetThread = sidebarThreadByKey.get(targetThreadKey);
    if (!targetThread) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    navigateToThread(scopeThreadRef(targetThread.environmentId, targetThread.id));
  });
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- subscribes to window keydown for thread navigation shortcuts for the sidebar's lifetime
  useEffect(() => {
    const handleWindowKeyDown = (event: globalThis.KeyboardEvent) => onWindowKeyDown(event);
    window.addEventListener("keydown", handleWindowKeyDown);
    return () => {
      window.removeEventListener("keydown", handleWindowKeyDown);
    };
  }, []);
  // A window listener whose lifetime is the sidebar's: no element owns outside clicks.
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- window mousedown listener that clears thread selection on outside clicks for the sidebar's lifetime
  useEffect(() => {
    window.addEventListener("mousedown", clearThreadSelectionOnOutsideMouseDown);
    return () => window.removeEventListener("mousedown", clearThreadSelectionOnOutsideMouseDown);
  }, []);

  const desktopUpdateButtonDisabled = isDesktopUpdateButtonDisabled(desktopUpdateState);
  const desktopUpdateButtonAction = desktopUpdateState
    ? resolveDesktopUpdateButtonAction(desktopUpdateState)
    : "none";
  const showArm64IntelBuildWarning =
    isElectron && shouldShowArm64IntelBuildWarning(desktopUpdateState);
  const arm64IntelBuildWarningDescription =
    desktopUpdateState && showArm64IntelBuildWarning
      ? getArm64IntelBuildWarningDescription(desktopUpdateState, resolveMessage)
      : null;
  const commandPaletteShortcutLabel = isMobile
    ? null
    : shortcutLabelForCommand(keybindings, "commandPalette.toggle", newThreadShortcutLabelOptions);
  const handleDesktopUpdateButtonClick = async () => {
    const bridge = window.desktopBridge;
    if (!bridge || !desktopUpdateState) return;
    if (
      desktopUpdateButtonDisabled ||
      desktopUpdateButtonAction === "none" ||
      desktopUpdateActionPending
    ) {
      return;
    }

    setDesktopUpdateActionPending(true);

    if (desktopUpdateButtonAction === "download") {
      void bridge
        .downloadUpdate()
        .then((result) => {
          if (result.completed) {
            showDesktopUpdateDownloadedToast(bridge, result.state);
          }
          if (!shouldToastDesktopUpdateActionResult(result)) return;
          const actionError = getDesktopUpdateActionError(result);
          if (!actionError) return;
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt("Could not download update"),
              description: actionError,
            }),
          );
        })
        .catch((error) => {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt("Could not start update download"),
              description:
                error instanceof Error ? error.message : gt("An unexpected error occurred."),
            }),
          );
        })
        .finally(() => setDesktopUpdateActionPending(false));
      return;
    }

    if (desktopUpdateButtonAction === "install") {
      let confirmed = false;
      try {
        confirmed = await ensureLocalApi().dialogs.confirm(
          getDesktopUpdateInstallConfirmationMessage(desktopUpdateState),
        );
      } catch (error) {
        setDesktopUpdateActionPending(false);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Could not confirm update"),
            description: error instanceof Error ? error.message : gt("Update confirmation failed."),
          }),
        );
        return;
      }
      if (!confirmed) {
        setDesktopUpdateActionPending(false);
        return;
      }
      void bridge
        .installUpdate()
        .then((result) => {
          if (!shouldToastDesktopUpdateActionResult(result)) return;
          const actionError = getDesktopUpdateActionError(result);
          if (!actionError) return;
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt("Could not install update"),
              description: actionError,
            }),
          );
        })
        .catch((error) => {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt("Could not install update"),
              description:
                error instanceof Error ? error.message : gt("An unexpected error occurred."),
            }),
          );
        })
        .finally(() => setDesktopUpdateActionPending(false));
    }
  };

  const expandThreadListForProject = (projectKey: string) => {
    setExpandedThreadListsByProject((current) => {
      if (current.has(projectKey)) return current;
      const next = new Set(current);
      next.add(projectKey);
      return next;
    });
  };

  const collapseThreadListForProject = (projectKey: string) => {
    setExpandedThreadListsByProject((current) => {
      if (!current.has(projectKey)) return current;
      const next = new Set(current);
      next.delete(projectKey);
      return next;
    });
  };

  return (
    <RevealActiveRowContext value={revealActiveRow}>
      {prewarmedSidebarThreadRefs.map((threadRef) => (
        <SidebarThreadDetailPrewarmer key={scopedThreadKey(threadRef)} threadRef={threadRef} />
      ))}
      <SidebarFolderDrop>
        <SidebarChromeHeader isElectron={isElectron} />

        <SidebarProjectsContent
          showArm64IntelBuildWarning={showArm64IntelBuildWarning}
          arm64IntelBuildWarningDescription={arm64IntelBuildWarningDescription}
          desktopUpdateButtonAction={desktopUpdateButtonAction}
          desktopUpdateButtonDisabled={desktopUpdateButtonDisabled}
          desktopUpdateActionPending={desktopUpdateActionPending}
          handleDesktopUpdateButtonClick={handleDesktopUpdateButtonClick}
          projectSortOrder={sidebarProjectSortOrder}
          threadSortOrder={sidebarThreadSortOrder}
          threadPreviewCount={sidebarThreadPreviewCount}
          openAddProject={openAddProjectCommandPalette}
          isManualProjectSorting={isManualProjectSorting}
          projectDnDSensors={projectDnDSensors}
          projectCollisionDetection={projectCollisionDetection}
          handleProjectDragStart={handleProjectDragStart}
          handleProjectDragEnd={handleProjectDragEnd}
          handleProjectDragCancel={handleProjectDragCancel}
          handleNewThread={handleNewThread}
          archiveThread={archiveThread}
          deleteThread={deleteThread}
          markThreadUnread={markThreadUnread}
          sortedProjects={sortedProjects}
          nestedProjectKeys={nestedProjectKeys}
          sagaBadgesByProject={sagaBadgesByProject}
          sortedProjectKeys={sortedProjectKeys}
          expandedThreadListsByProject={expandedThreadListsByProject}
          activeRouteProjectKey={activeRouteProjectKey}
          routeThreadKey={routeThreadKey}
          openPullRequestsInRightPanel={routeThreadRef !== null}
          newThreadShortcutLabel={newThreadShortcutLabel}
          commandPaletteShortcutLabel={commandPaletteShortcutLabel}
          threadJumpLabelByKey={visibleThreadJumpLabelByKey}
          attachThreadListAutoAnimateRef={attachThreadListAutoAnimateRef}
          expandThreadListForProject={expandThreadListForProject}
          collapseThreadListForProject={collapseThreadListForProject}
          dragInProgressRef={dragInProgressRef}
          suppressProjectClickAfterDragRef={suppressProjectClickAfterDragRef}
          suppressProjectClickForContextMenuRef={suppressProjectClickForContextMenuRef}
          attachProjectListAutoAnimateRef={attachProjectListAutoAnimateRef}
          projectsLength={projectsLength}
        />
        <SidebarChromeFooter />
      </SidebarFolderDrop>
    </RevealActiveRowContext>
  );
}
