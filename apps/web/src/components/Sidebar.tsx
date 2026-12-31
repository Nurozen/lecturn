import {
  SidebarDragScope,
  ScopedSortableThreadRow,
  SidebarContextDragList,
  SidebarDragBoundary,
  SidebarMotionList,
} from "./sidebar/SidebarDragScope";
import { useSidebarAccountStyle } from "./sidebar/useSidebarAccountStyle";
import { StaveIcon } from "./StaveIcon";
import {
  listSettledByOwnEnvironment,
  projectOlderSettledScopes,
  projectSettledPage,
  withUnloadedSettled,
  type SettledShelfPart,
} from "./sidebarSettledGroups";
import { StaveLifecycleBadge } from "./stave/StaveLifecycleBadge";
import { StaveConfirmDialog } from "./stave/StaveConfirmDialog";
import {
  readStaveSpaceLifecycleMenuEntry,
  useStaveArchiveLanding,
  type StaveSpaceConfirmation,
} from "./stave/staveSpaceLifecycle";
import { attachSidebarTree } from "../lib/sidebarTree";
import type { EnvironmentServerConfig } from "@lecturn/client-runtime/connection";
import { discardComposerDraft } from "../lib/discardComposerDraft";
import { SidebarPointerSensor } from "./Sidebar.pointer";
import { requestCustomSnooze } from "./CustomSnoozeDialog";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import {
  canSnooze,
  effectiveSnoozed,
  threadWokeAt,
} from "@lecturn/client-runtime/state/thread-settled";
import {
  asLaunchingThread,
  createInboxReturnTracker,
} from "@lecturn/client-runtime/state/thread-inbox";
import { sortSettledThreads } from "@lecturn/client-runtime/state/thread-sort";
import {
  nextShownOrder,
  threadSearchMatchKey,
  threadSearchSubject,
  type ShownOrder,
} from "@lecturn/client-runtime/state/thread-search";
import type { ThreadListingCapabilitiesByEnvironment } from "@lecturn/client-runtime/state/thread-shell";
import { foldSearchQuery, rankMessageMatches } from "@lecturn/shared/paletteSearch";
import { findForMessageMatch, openThreadFindOnQuery } from "./chat/threadFindStore";
import {
  threadRuntimeCanArchive,
  type EnvironmentThreadShell,
} from "@lecturn/client-runtime/state/models";
import {
  parseScopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@lecturn/client-runtime/environment";
import {
  type ContextMenuItem,
  type EnvironmentId,
  AuthOrchestrationOperateScope,
  type ContextMenuSource,
  ProjectId,
  type ScopedProjectRef,
  type ScopedThreadRef,
  type ThreadId,
} from "@lecturn/contracts";
import {
  resolveListedAncestorThreadRef,
  type OlderSettledScope,
} from "@lecturn/client-runtime/state/threads";
import {
  CheckIcon,
  ChevronDownIcon,
  CircleCheckIcon,
  FolderIcon,
  PlusIcon,
  SettingsIcon,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { type AnyRouter, useRouter } from "@tanstack/react-router";

import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@lecturn/client-runtime/state/runtime";
import { isElectron } from "../env";
import {
  resolveShortcutCommand,
  shortcutLabelForCommand,
  threadJumpCommandForIndex,
  threadJumpIndexFromCommand,
  threadTraversalDirectionFromCommand,
} from "../keybindings";
import { isModelPickerOpen } from "../modelPickerVisibility";
import { cn, isMacPlatform } from "~/lib/utils";
import { contextMenuSourceOf } from "../contextMenuSource";
import { readLocalApi } from "../localApi";
import { configuredHostedAppUrl } from "../hostedPairing";
import { useSidebarPendingFileDropStore } from "../sidebarPendingFileDropStore";
import { SidebarFolderDrop } from "./sidebar/SidebarFolderDrop";
import {
  getProjectOrderKey,
  pickableProjectGroups,
  selectProjectGroupingSettings,
} from "@lecturn/client-runtime/state/project-grouping";
import {
  buildSidebarProjectSnapshots,
  projectGroupsSpanEnvironments,
  resolveSidebarProjectScopeKeys,
  getSidebarProjectSettingsKey,
  type SidebarProjectSnapshot,
  buildSidebarProjectPickerEntries,
} from "../sidebarProjectGrouping";
import {
  legacyProjectCwdPreferenceKey,
  resolveProjectExpanded,
  useUiStateStore,
} from "../uiStateStore";
import {
  getThreadKeysToDeselectAfterDelete,
  useThreadSelectionStore,
} from "../threadSelectionStore";
import {
  canTurnThreadIntoProject,
  useAcknowledgeThreadWoke,
  useThreadActions,
} from "../hooks/useThreadActions";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useOrderWhileOpen } from "../hooks/useOrderWhileOpen";
import { useProjectPin } from "../hooks/useProjectGroupUpdate";
import { isCommandPaletteOpen, openCommandPalette } from "../commandPaletteBus";
import { registerSettleAndAdvance } from "../settleAndAdvance";
import { startNewThreadFromContext, resolveThreadActionProjectRef } from "../lib/chatThreadActions";
import { useBoringSidebarEnabled, useClientSettings } from "../hooks/useSettings";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useNowMinute } from "../hooks/useNowMinute";
import {
  useEnvironmentIdentities,
  useConnectedEnvironmentIds,
  useEnvironmentMachines,
  usePrimaryEnvironmentId,
} from "../state/environments";
import {
  readEnvironmentSupportsForking,
  useAllEnvironmentProjectSnapshotsReady,
  readThreadShell,
  useDelegatedUnderParent,
  useServerConfigs,
  useThreadListingCapabilities,
  useQuietThreadShells,
} from "../state/entities";
import { readForkAtLatestTurn, useForkThread } from "../hooks/useForkThread";
import { environmentPresentations } from "../state/presentation";
import { primaryServerKeybindingsAtom } from "../state/server";
import { environmentProjects } from "../state/projects";
import { threadEnvironment } from "../state/threads";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "../state/olderSettledShelf";
import { useThreadSearch } from "../state/queries";
import { threadTriagePermitted, useOrchestrationCommand } from "../state/use-orchestration-command";
import { readEnvironmentScope, useEnvironmentScope } from "../state/session";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { canShareWithGuestAtom, isGuestShareableThread } from "./chat/guestShareAvailability";
import { openGuestShareDialog } from "./chat/guestShareDialogState";
import {
  buildThreadRouteParams,
  resolveActiveThreadRouteRef,
  resolveThreadRouteTarget,
} from "../threadRoutes";
import type { SidebarThreadSummary } from "../types";
import { ProjectEnvironmentBadge } from "./ProjectEnvironmentBadge";
import { ProjectRowActions } from "./ProjectComboboxRow";
import {
  buildDraftActionMenuItems,
  buildThreadActionMenuItems,
  isThreadTriageAction,
  threadActionRequiresOperate,
} from "./threadActionMenu.logic";
import {
  type SidebarSection,
  filterSidebarV2VisibleThreads,
  groupSidebarThreadsByProject,
  sidebarFolderExpansionKeys,
  buildBulkTitleRegenerationContextMenuItem,
  buildBulkUnpinContextMenuItem,
  deleteSelectedThreadEntries,
  filterSidebarProjectScopeItems,
  firstValidTimestampMs,
  isSidebarNestedLinkClick,
  isTrailingDoubleClick,
  orderItemsByPreferredIds,
  reduceSidebarProjectScopeMenuState,
  resolveAdjacentThreadId,
  resolveSidebarSweepKeys,
  resolveSidebarThreadSection,
  searchSidebarThreads,
  shouldCreateNewThreadInCurrentProject,
  shouldNavigateAfterThreadPark,
  sidebarThreadKeyAtY,
  sortInboxThreadsByReturn,
  sortPinnedThreadsForSidebar,
  sortSidebarV2ProjectGroups,
  scopeSidebarProjectTree,
  sortThreadsForSidebar,
  sortWorkingThreadsBySend,
  useSnoozeWakeClock,
  threadShortcutContext,
  useThreadJumpHintsVisible,
  resolveScopedNewThreadProjectRef,
} from "./Sidebar.logic";
import {
  pickSnoozePreset,
  resolveSnoozePresets,
  snoozeWakeLabel,
  type SnoozePreset,
} from "./Sidebar.snooze";
import { ProjectFavicon } from "./ProjectFavicon";
import { deriveProviderEntriesByEnvironment } from "../providerInstances";
import { useStableCallback } from "../hooks/useStableCallback";
import {
  pendingSidebarRouteReveal,
  type SidebarRouteReveal,
  useActiveRowReveal,
} from "./sidebar/routeReveal";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { titleRegenerationToast } from "./threadTitleRegenerationToast";
import { copyThreadReference } from "../lib/copyThreadReference";
import { threadChipCopyTarget } from "@lecturn/client-runtime/thread-reference";
import { Button } from "./ui/button";
import { isProjectPinShortcut, ProjectPinButton } from "./ProjectPinButton";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxSearchInput,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxTrigger,
  useComboboxFilter,
} from "./ui/combobox";
import { useSagaSidebarTree } from "./stave/useSagaSidebarTree";
import {
  partitionThreadsByProjectKeys,
  withoutArchivedStaveProjectThreads,
} from "./stave/listedProjects.logic";
import { useListedProjects } from "./stave/useListedProjects";
import { useAppsNewThreadTarget } from "./apps/useAppsSidebarShortcuts";
import { AppsModeSwitch } from "./apps/AppsModeSwitch";
import { AppsSidebar } from "./apps/AppsSidebar";
import { SquiresSidebarGroup } from "./squire/sidebar/SquiresSidebarGroup";
import {
  readSquireContainerTrackMenu,
  readSquireSelectionTrackMenu,
  readSquireThreadTrackMenu,
  squireContainerTarget,
  type SquireContainerTrackMenu,
} from "./squire/track/readSquireTrack";
import { buildSquireTrackMenuItems } from "./squire/track/squireTrack.logic";
import { useSquireTrack } from "./squire/track/useSquireTrack";
import { sagaSidebarThreadOrder } from "./stave/staveSaga.logic";
import { SidebarContent, SidebarGroup, useSidebar } from "./ui/sidebar";
import { snapshotsPerAccount, useSidebarSegmentation } from "./sidebar/accountProjectGroups";
import { SidebarSegments } from "./sidebar/SidebarSegments";
import {
  flattenSegmentsForNavigation,
  nameGroupsByAccount,
  OWNS_EVERY_ENVIRONMENT,
  segmentIdOfEnvironment,
  type OwnsEnvironment,
} from "./sidebar/sidebarSegments.logic";
import { useSidebarSegments } from "./sidebar/useSidebarSegments";
import { SidebarChromeFooter, SidebarChromeHeader } from "./sidebar/SidebarChrome";
import {
  SidebarProjectFolderHeader,
  sidebarFolderRowId,
} from "./sidebar/SidebarProjectFolderHeader";
import { SidebarHierarchyPanel } from "./sidebar/SidebarHierarchyPanel";
import { SidebarProjectsHeading } from "./sidebar/SidebarProjectsHeading";
import { partitionShelfRows } from "./sidebar/sidebarShelfRows";
import { SidebarScopeTrigger } from "./sidebar/SidebarScopeRow";
import { SidebarThreadHeader } from "./sidebar/SidebarThreadHeader";
import {
  Tooltip,
  TooltipPopup,
  TooltipProvider,
  TooltipTrigger,
  TooltipScrollDismissArea,
} from "./ui/tooltip";
import {
  composerDraftHasUserContent,
  DraftId,
  useComposerDraftStore,
  usePromotingDraftThreadKeys,
} from "../composerDraftStore";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import {
  SidebarSearchResultRow,
  SidebarThreadRow,
  type SidebarProviderEntry,
  type SidebarSweepAction,
} from "./sidebar/SidebarThreadRow";
import {
  SidebarDraftBlock,
  draftTerminalLabel,
  useDraftTerminalLabels,
  useSidebarDrafts,
} from "./sidebar/SidebarDraftBlock";
import { thrownErrorMessage } from "@lecturn/client-runtime/errors";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { m } from "../i18n/messages";

function sameSidebarProviderEntries(
  left: ReadonlyMap<string, SidebarProviderEntry>,
  right: ReadonlyMap<string, SidebarProviderEntry>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [instanceId, entry] of right) {
    const other = left.get(instanceId);
    if (
      other === undefined ||
      other.driverKind !== entry.driverKind ||
      other.enabled !== entry.enabled ||
      other.displayName !== entry.displayName ||
      other.accentColor !== entry.accentColor ||
      other.acpRegistryAgentId !== entry.acpRegistryAgentId ||
      other.acpRegistryIconUrl !== entry.acpRegistryIconUrl ||
      other.models !== entry.models
    ) {
      return false;
    }
  }
  return true;
}

// Resolve providers per environment because default instance ids collide across environments.
const sidebarProviderEntriesAtom = Atom.make((get) => {
  const providersByEnvironment = get(environmentPresentations.providersByEnvironmentAtom);
  const derived = deriveProviderEntriesByEnvironment(
    [...get(environmentPresentations.serverConfigsAtom)].map(
      ([environmentId, config]) =>
        [environmentId, providersByEnvironment.get(environmentId) ?? [], config.settings] as const,
    ),
  );
  const previous = Option.getOrNull(
    get.self<ReadonlyMap<string, ReadonlyMap<string, SidebarProviderEntry>>>(),
  );
  const next = new Map<string, ReadonlyMap<string, SidebarProviderEntry>>();
  let changed = previous === null || previous.size !== derived.size;
  for (const [environmentId, entries] of derived) {
    const prior = previous?.get(environmentId);
    if (prior !== undefined && sameSidebarProviderEntries(prior, entries)) {
      next.set(environmentId, prior);
    } else {
      next.set(environmentId, entries);
      changed = true;
    }
  }
  return !changed && previous !== null ? previous : next;
}).pipe(Atom.withLabel("sidebar-provider-entries"));

const EMPTY_PROVIDER_ENTRIES: ReadonlyMap<string, SidebarProviderEntry> = new Map();

const EMPTY_THREADS: readonly EnvironmentThreadShell[] = [];
const EMPTY_DRAFT_IDS: readonly DraftId[] = [];

const SETTLED_TAIL_INITIAL_COUNT = 10;

const SETTLED_TAIL_PAGE_COUNT = 25;

const SETTLED_SHELF_EXPANDED_KEY = "lecturn:sidebar:settled-expanded";

const SNOOZED_SHELF_EXPANDED_KEY = "lecturn:sidebar:snoozed-expanded";

const WORKING_SHELF_EXPANDED_KEY = "lecturn:sidebar:working-expanded";

const inboxReturns = createInboxReturnTracker();

/** Working beta: the inbox order, newest return first. */
function sortInboxForSidebar<T extends EnvironmentThreadShell>(threads: readonly T[]): T[] {
  return sortInboxThreadsByReturn(threads, inboxReturns.returnedAt);
}

function canOperateThreads(
  threads: ReadonlyArray<Pick<SidebarThreadSummary, "environmentId">>,
  triage = false,
): boolean {
  return threads.every((thread) =>
    triage
      ? threadTriagePermitted(thread.environmentId)
      : readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
  );
}

function checkThreadOperations(
  threads: ReadonlyArray<Pick<SidebarThreadSummary, "environmentId">>,
  triage = false,
): boolean {
  if (canOperateThreads(threads, triage)) return true;
  toastManager.add({
    type: "error",
    title: m(msg("Thread action unavailable")),
    description: m(msg("This connection cannot change one or more selected threads.")),
  });
  return false;
}

function ProjectScopeRowIcon(props: { isSelected: boolean; children: ReactNode }) {
  return (
    <span className="relative flex shrink-0">
      {props.children}
      {props.isSelected ? (
        <span className="pointer-events-none absolute -right-1 -bottom-1 grid size-3 place-items-center rounded-full bg-primary ring-2 ring-popover">
          <CheckIcon className="size-2 text-primary-foreground" strokeWidth={4} aria-hidden />
        </span>
      ) : null}
    </span>
  );
}

// Pointer travel before a press on a row's action button starts a sweep, the
// same distance a row drag needs. Shorter presses stay clicks.
function scrollSidebarToTop(content: HTMLElement | null) {
  content?.closest("[data-slot=scroll-area-viewport]")?.scrollTo({ top: 0 });
}

const SIDEBAR_DRAG_DISTANCE = 6;

const threadSearchResultId = (index: number) => `sidebar-thread-search-result-${index}`;

// Continuations that outlive a render read the open thread from the router.
function readRouteTarget(router: AnyRouter) {
  return resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
}

function readRouteThreadKey(router: AnyRouter): string | null {
  const target = readRouteTarget(router);
  const draft =
    target?.kind === "draft"
      ? useComposerDraftStore.getState().getDraftSession(target.draftId)
      : null;
  const ref = resolveActiveThreadRouteRef(target, draft);
  return ref === null ? null : scopedThreadKey(ref);
}

// Snooze wakes depend on the clock, so the minute tick and the precise wake
// tick arrive as `clockKey`: a new key repartitions under the React Compiler.
function partitionForkSidebarThreads(input: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly archivedProjectKeys: ReadonlySet<string>;
  readonly appProjectKeys: ReadonlySet<string>;
  readonly serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>;
  /** Tasks linked environments run for a listed thread; they show under it. */
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly listing: ThreadListingCapabilitiesByEnvironment;
  readonly workingShelfEnabled: boolean;
  /** Boring mode: folders list active threads by the user's latest message. */
  readonly sortActiveBySend: boolean;
  readonly clockKey: string;
}) {
  const { threads, scopedProjectKeys, archivedProjectKeys, appProjectKeys } = input;
  const { serverConfigs, workingShelfEnabled } = input;
  const preciseNow = new Date().toISOString();
  // Archived Stave spaces keep their threads out of the live list.
  // App threads leave the Projects-mode list but stay findable through search.
  const { outside: visible, inside: appSearchThreads } = partitionThreadsByProjectKeys(
    withoutArchivedStaveProjectThreads(
      filterSidebarV2VisibleThreads(
        threads,
        scopedProjectKeys,
        input.delegatedUnderParent,
        input.listing,
      ),
      archivedProjectKeys,
    ),
    appProjectKeys,
  );
  const inboxObservation = inboxReturns.observe(workingShelfEnabled ? threads : null);
  const pinned: EnvironmentThreadShell[] = [];
  const active: EnvironmentThreadShell[] = [];
  const working: EnvironmentThreadShell[] = [];
  const inbox = (thread: EnvironmentThreadShell) =>
    workingShelfEnabled && inboxObservation.isWorking(thread) ? working : active;
  const snoozed: EnvironmentThreadShell[] = [];
  const settled: EnvironmentThreadShell[] = [];
  for (const thread of visible) {
    const configLoaded = serverConfigs.has(thread.environmentId);
    // Snooze outranks settlement and pinning until the thread wakes.
    const section = resolveSidebarThreadSection({
      snoozed: configLoaded && effectiveSnoozed(thread, { now: preciseNow }),
      settled: configLoaded && thread.settledOverride === "settled",
      pinned: thread.pinnedAt != null,
    });
    (section === "snoozed"
      ? snoozed
      : section === "settled"
        ? settled
        : section === "pinned"
          ? pinned
          : inbox(thread)
    ).push(thread);
  }
  // A loaded config gates dragging only; the sort must not depend on it, so web and mobile agree.
  return {
    pinnedThreads: sortPinnedThreadsForSidebar(pinned),
    activeThreads: input.sortActiveBySend
      ? sortWorkingThreadsBySend(active)
      : workingShelfEnabled
        ? sortInboxThreadsByReturn(active, inboxObservation.returnedAt)
        : sortThreadsForSidebar(active),
    workingThreads: sortWorkingThreadsBySend(working),
    snoozedThreads: snoozed.toSorted(
      (left, right) =>
        firstValidTimestampMs(left.snoozedUntil ?? null) -
        firstValidTimestampMs(right.snoozedUntil ?? null),
    ),
    settledThreads: sortSettledThreads(settled),
    appSearchThreads: sortThreadsForSidebar(appSearchThreads),
    visibleThreads: visible,
    snoozeNow: preciseNow,
  };
}

/** The sidebar's scope per environment: the scoped projects there, or every project. */
function olderSettledScopes(
  environmentIds: ReadonlyArray<EnvironmentId>,
  scopedProjectKeys: ReadonlySet<string> | null,
): ReadonlyArray<OlderSettledScope> {
  if (scopedProjectKeys === null) {
    return environmentIds.map((environmentId) => ({ environmentId, projectIds: null }));
  }
  return environmentIds.flatMap((environmentId) => {
    const prefix = `${environmentId}:`;
    const projectIds = [...scopedProjectKeys].flatMap((key) =>
      key.startsWith(prefix) ? [ProjectId.make(key.slice(prefix.length))] : [],
    );
    return projectIds.length === 0 ? [] : [{ environmentId, projectIds }];
  });
}

export default function Sidebar({ routeReveal }: { routeReveal: SidebarRouteReveal }) {
  const gt = useGT();
  const messages = useMessages();
  const sidebarAccountStyle = useSidebarAccountStyle();
  // Archived Stave spaces (and their threads) leave the sidebar; they come
  // back through New project → Stave.
  const { projects, archivedProjectKeys, appProjectKeys } = useListedProjects();
  const projectOrder = useUiStateStore((store) => store.projectOrder);
  const sidebarMode = useUiStateStore((store) => store.sidebarMode);
  const appsNewThreadTarget = useAppsNewThreadTarget((state) => state.target);
  // Rows read their own live shell; the list holds still while a thread streams.
  const threads = useQuietThreadShells();
  const promotingDraftThreadKeys = usePromotingDraftThreadKeys();
  const listedThreads =
    promotingDraftThreadKeys.length === 0
      ? threads
      : threads.map((thread) =>
          promotingDraftThreadKeys.includes(
            scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
          )
            ? asLaunchingThread(thread)
            : thread,
        );
  const threadListing = useThreadListingCapabilities();
  const reservedThreadOrderKeys = {
    pinned: new Map(
      threads.map((thread) => [
        scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
        thread.pinOrderKey ?? null,
      ]),
    ),
    active: new Map(
      threads.map((thread) => [
        scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
        thread.activeOrderKey ?? null,
      ]),
    ),
  };
  const delegatedUnderParent = useDelegatedUnderParent();
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebar();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const confirmThreadDelete = useClientSettings((s) => s.confirmThreadDelete);
  const confirmThreadArchive = useClientSettings((s) => s.confirmThreadArchive);
  const sidebarProjectSortOrder = useClientSettings((s) => s.sidebarProjectSortOrder);
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
  const boringSidebarEnabled = useBoringSidebarEnabled();
  const legacySidebarEnabled = useClientSettings((settings) => settings.legacySidebarEnabled);
  const folderRowsMultiline = useClientSettings((settings) => settings.boringSidebarMultilineRows);
  const projectFolderExpandedById = useUiStateStore((store) => store.projectExpandedById);
  const setProjectFolderExpanded = useUiStateStore((store) => store.setProjectExpanded);
  const sidebarWorkingShelfEnabled = useClientSettings((s) => s.sidebarWorkingShelfEnabled);
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const threadActions = useThreadActions();
  const {
    settleThread,
    unsettleThread,
    snoozeThread,
    unsnoozeThread,
    pinThread,
    confirmAndUnpinThread,
    setThreadAutoSettle,
    turnThreadIntoProject,
    markThreadUnread,
    archiveThread,
    deleteThread,
  } = threadActions;
  const { forkThreadAtLatestTurn } = useForkThread();
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const regenerateThreadTitle = useOrchestrationCommand(threadEnvironment.regenerateTitle, {
    reportFailure: false,
  });
  const { copyToClipboard: copyPathToClipboard } = useCopyToClipboard<{ path: string }>({
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Failed to copy path"),
          description: thrownErrorMessage(error, m) ?? gt("An error occurred."),
        }),
      );
    },
  });
  const { copyToClipboard: copyBranchToClipboard } = useCopyToClipboard<{ branch: string }>({
    target: {
      target: "branch name",
      unavailableMessage: msg("Clipboard API is unavailable while copying branch name."),
      failureMessage: msg("Failed to copy branch name to the clipboard."),
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Failed to copy branch"),
          description: thrownErrorMessage(error, m) ?? gt("An error occurred."),
        }),
      );
    },
  });
  const { copyToClipboard: copyThreadIdToClipboard } = useCopyToClipboard<{ threadId: ThreadId }>({
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Failed to copy thread ID"),
          description: thrownErrorMessage(error, m) ?? gt("An error occurred."),
        }),
      );
    },
  });
  const newThreadContext = useHandleNewThread();
  // Row callbacks capture only the handler; the rest of the context changes with the route.
  const { handleNewThread } = newThreadContext;
  const openAddProjectCommandPalette = () => openCommandPalette({ open: "add-project" });
  const environments = useEnvironmentIdentities();
  const serverConfigs = useServerConfigs();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const clearSelection = useThreadSelectionStore((s) => s.clearSelection);
  const setSelectionAnchor = useThreadSelectionStore((s) => s.setAnchor);
  const toggleThreadSelection = useThreadSelectionStore((s) => s.toggleThread);
  const rangeSelectTo = useThreadSelectionStore((s) => s.rangeSelectTo);
  const acknowledgeWoke = useAcknowledgeThreadWoke();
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
  // An open subagent highlights the ancestor row that stands in for it.
  const routeRowThreadKey =
    routeThreadRef === null
      ? null
      : scopedThreadKey(resolveListedAncestorThreadRef(routeThreadRef, threads));
  // The open draft's first send names its thread in place; a finalized draft reached by
  // navigation resolves through its redirect instead, and still reveals.
  const routeKeyInPlace = routeDraftThread?.promotedTo != null;

  const environmentLabelById = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );
  const environmentMachineById = useEnvironmentMachines();
  const orderedProjects = orderItemsByPreferredIds({
    items: projects,
    preferredIds: projectOrder,
    getId: getProjectOrderKey,
    getPreferenceIds: (project) => [
      getProjectOrderKey(project),
      legacyProjectCwdPreferenceKey(project.workspaceRoot),
    ],
  });
  const sidebarSegmentation = useSidebarSegmentation();
  const unsortedProjectGroups = snapshotsPerAccount(
    sidebarSegmentation,
    buildSidebarProjectSnapshots,
  )({
    projects: sidebarProjectSortOrder === "manual" ? orderedProjects : projects,
    groupScratchProjects: true,
    settings: projectGroupingSettings,
    primaryEnvironmentId,
    resolveEnvironmentLabel: (environmentId) => environmentLabelById.get(environmentId) ?? null,
  });
  const projectGroups = sortSidebarV2ProjectGroups(
    unsortedProjectGroups,
    threads,
    sidebarProjectSortOrder,
    delegatedUnderParent,
    threadListing,
  );
  const {
    tree: sagaTree,
    navigationProjects,
    nest: nestSagaProjects,
  } = useSagaSidebarTree(projectGroups);
  const [collapsedProjectKeys, setCollapsedProjectKeys] = useState<ReadonlySet<string>>(new Set());
  const navigationProjectByKey = new Map(
    navigationProjects.map((project) => [project.projectKey, project]),
  );
  const toggleProject = (key: string) =>
    setCollapsedProjectKeys((old) => {
      const next = new Set(old);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const projectGroupsRef = useRef(projectGroups);
  const providerEntriesByEnvironment = useAtomValue(sidebarProviderEntriesAtom);
  const projectByKey = new Map(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project]),
  );
  const projectDisplayNameByKey = new Map(
    projectGroups.flatMap((group) =>
      group.memberProjects.map(
        (project) => [`${project.environmentId}:${project.id}`, group.displayName] as const,
      ),
    ),
  );

  const nowMinute = useNowMinute();
  // The Working shelf's exit grace expires on the tracker's timer, which repartitions.
  const inboxReturnsVersion = useSyncExternalStore(
    inboxReturns.subscribe,
    inboxReturns.getSnapshot,
  );
  // Snooze wake times are second-precise, so classifying with the quantized
  // minute would hold a woken thread on the shelf for up to a minute.
  const snoozeWakeClock = useSnoozeWakeClock(threads);

  const persistedProjectScopeKeys = useUiStateStore((store) => store.sidebarProjectScopeKeys);
  const setPersistedProjectScopeKeys = useUiStateStore((store) => store.setSidebarProjectScopeKeys);
  const sidebarContentRef = useRef<HTMLDivElement | null>(null);
  // A selection made under one scope can hold threads the next scope hides.
  // The viewport outlives the scope and does not anchor, so a new list starts at the top.
  const setProjectScopeKeys = (keys: readonly string[]) => {
    clearSelection();
    setPersistedProjectScopeKeys(keys);
    scrollSidebarToTop(sidebarContentRef.current);
  };
  const threadSearchInputRef = useRef<HTMLInputElement>(null);
  const [threadSearchQuery, setThreadSearchQuery] = useState("");
  const [searchHighlightKey, setSearchHighlightKey] = useState<string | null>(null);
  const isSearchingThreads = threadSearchQuery.trim().length > 0;
  const allProjectSnapshotsReady = useAllEnvironmentProjectSnapshotsReady();
  const allProjectConfigsReady = useAtomValue(environmentProjects.projectConfigsReadyAtom);
  // A scope whose project is gone reads as all projects once every snapshot has
  // loaded. The stored keys are left alone, so the scope returns with its project.
  // An archived project's scope reads as all projects, matching the menu.
  const scopeGroups = pickableProjectGroups(projectGroups);
  const archivedScopeKeys = new Set(
    projectGroups.filter((project) => project.archived).map((project) => project.projectKey),
  );
  const chosenProjectScopeKeys = resolveSidebarProjectScopeKeys({
    groups: projectGroups,
    keys: persistedProjectScopeKeys,
    settings: projectGroupingSettings,
    canClearMissingScope: allProjectSnapshotsReady && allProjectConfigsReady,
  }).filter((key) => !archivedScopeKeys.has(key));
  const chosenProjectGroups = scopeGroups.filter((project) =>
    chosenProjectScopeKeys.includes(project.projectKey),
  );
  const chosenScopeProjectKeys =
    chosenProjectGroups.length === 0
      ? null
      : new Set(
          chosenProjectGroups.flatMap((project) =>
            project.memberProjectRefs.map(
              (projectRef) => `${projectRef.environmentId}:${projectRef.projectId}`,
            ),
          ),
        );
  // History, the palette and links can open a thread the scope hides. Render
  // decides the widening, so the new route's first frame already lists the row.
  // Search results replace the list, so the reveal waits for it to return.
  const revealPendingKey = pendingSidebarRouteReveal(
    routeReveal,
    routeRowThreadKey,
    routeKeyInPlace,
  );
  const revealThread =
    revealPendingKey === null || isSearchingThreads
      ? undefined
      : threads.find(
          (candidate) =>
            scopedThreadKey(scopeThreadRef(candidate.environmentId, candidate.id)) ===
            revealPendingKey,
        );
  const revealWidensScope =
    revealThread !== undefined &&
    chosenScopeProjectKeys !== null &&
    filterSidebarV2VisibleThreads(
      [revealThread],
      chosenScopeProjectKeys,
      delegatedUnderParent,
      threadListing,
    ).length === 0 &&
    filterSidebarV2VisibleThreads([revealThread], null, delegatedUnderParent, threadListing)
      .length === 1 &&
    // App threads and archived Stave spaces stay off this list in every scope.
    !appProjectKeys.has(`${revealThread.environmentId}:${revealThread.projectId}`) &&
    !archivedProjectKeys.has(`${revealThread.environmentId}:${revealThread.projectId}`);
  const projectScopeKeys = revealWidensScope ? [] : chosenProjectScopeKeys;
  // A string key, so per-scope state resets by value rather than array identity.
  const projectScopeKey = projectScopeKeys.length === 0 ? null : projectScopeKeys.join("\n");
  const toggleProjectScopeKey = (key: string) =>
    setProjectScopeKeys(
      projectScopeKeys.includes(key)
        ? projectScopeKeys.filter((candidate) => candidate !== key)
        : [...projectScopeKeys, key],
    );
  // The widened scope outlives the reveal, so it is written back to the persisted
  // scope; only this component holds the groups that decide a widening.
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- writes a route reveal's widened project scope back to the persisted sidebar scope and clears selection
  useEffect(() => {
    if (!revealWidensScope) return;
    clearSelection();
    setPersistedProjectScopeKeys([]);
  }, [clearSelection, revealWidensScope, setPersistedProjectScopeKeys]);
  // Each route change and each mount scroll the open thread's row into view once.
  const revealActiveRow = useActiveRowReveal(routeReveal, routeRowThreadKey, routeKeyInPlace);
  const [projectScopeMenuState, dispatchProjectScopeMenu] = useReducer(
    reduceSidebarProjectScopeMenuState,
    { open: false, query: "" },
  );
  // Pinning from a row keeps rows in place while the menu is open.
  const projectScopeItems = useOrderWhileOpen(
    [
      { value: "all", label: gt("All projects") },
      ...nameGroupsByAccount(sidebarSegmentation, scopeGroups, messages).map((project) => ({
        value: project.projectKey,
        label: project.displayName,
      })),
    ],
    (item) => item.value,
    projectScopeMenuState.open,
  );
  const [departingThreadKey, setDepartingThreadKey] = useState<string | null>(null);
  if (departingThreadKey !== null && departingThreadKey !== routeThreadKey) {
    setDepartingThreadKey(null);
  }
  const departRouteThread = (threadKey: string) => setDepartingThreadKey(threadKey);
  const stayOnRouteThread = (threadKey: string) =>
    setDepartingThreadKey((current) => (current === threadKey ? null : current));
  const showProjectEnvironments = projectGroupsSpanEnvironments(projectGroups);
  const projectGroupByScopeKey = new Map(
    projectGroups.map((project) => [project.projectKey, project] as const),
  );
  const selectedProjectScopeItem =
    projectScopeKeys.length > 1
      ? null
      : (projectScopeItems.find((item) => item.value === (projectScopeKeys[0] ?? "all")) ??
        projectScopeItems[0]!);
  const projectScopeFilter = useComboboxFilter();
  const filteredProjectScopeItems = filterSidebarProjectScopeItems({
    items: projectScopeItems,
    query: projectScopeMenuState.query,
    matches: (item, query) =>
      projectScopeFilter.contains(item, query, (candidate) => candidate.label),
  });
  const scopedProjectGroups = revealWidensScope ? [] : chosenProjectGroups;
  const scopedProjectRefs = scopedProjectGroups.flatMap((project) => project.memberProjectRefs);
  const scopedProjectKeys = revealWidensScope ? null : chosenScopeProjectKeys;
  const routeDraftIdForRows = routeTarget?.kind === "draft" ? routeTarget.draftId : null;
  const draftTerminalLabels = useDraftTerminalLabels();
  const visibleDraftSessionCount = useComposerDraftStore((store) => {
    let count = 0;
    for (const [draftKey, session] of Object.entries(store.draftThreadsByThreadKey)) {
      if (session.promotedTo != null) {
        continue;
      }
      if (
        draftTerminalLabel(session, draftTerminalLabels) === null &&
        !composerDraftHasUserContent(store.draftsByThreadKey[draftKey])
      ) {
        continue;
      }
      if (
        scopedProjectKeys !== null &&
        !scopedProjectKeys.has(`${session.environmentId}:${session.projectId}`)
      ) {
        continue;
      }
      count += 1;
    }
    return count;
  });

  const openProjectSettings = useStableCallback(
    (projectGroup: SidebarProjectSnapshot, projectRef?: ScopedProjectRef) => {
      if (isMobile) {
        setOpenMobile(false);
      }
      void router.navigate({
        to: "/projects/$projectKey",
        params: {
          projectKey:
            projectGroup.settingsProjectKey ??
            getSidebarProjectSettingsKey(
              projectGroup,
              projectGroupingSettings,
              projects,
              projectRef,
            ),
        },
      });
    },
  );
  const startThreadInProjectFolder = useStableCallback((group: SidebarProjectSnapshot) => {
    if (isMobile) setOpenMobile(false);
    const [entry] = buildSidebarProjectPickerEntries({
      groups: [group],
      preferredProjectRef: resolveThreadActionProjectRef({
        ...newThreadContext,
        activeThread: newThreadContext.activeThread ?? undefined,
      }),
    });
    const target = entry?.targetProject ?? group;
    void handleNewThread(scopeProjectRef(target.environmentId, target.id));
  });
  const {
    canPinProjectGroup: canPinProject,
    setProjectGroupPinned,
    toggleProjectGroupPin,
  } = useProjectPin();
  const handleProjectFolderContextMenu = useStableCallback(
    (
      group: SidebarProjectSnapshot,
      position: { x: number; y: number },
      source: ContextMenuSource,
    ) => {
      const api = readLocalApi();
      if (!api) return;
      void (async () => {
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            [
              { id: "new-thread", label: gt("New thread") },
              { id: "copy-path", label: gt("Copy path") },
              ...(canPinProject(group)
                ? [
                    group.pinned
                      ? { id: "unpin", label: gt("Unpin project"), icon: "pin-off" }
                      : { id: "pin", label: gt("Pin project"), icon: "pin" },
                  ]
                : []),
              { id: "project-settings", label: gt("Project settings"), icon: "settings" },
            ],
            position,
            source,
          ),
        );
        if (clicked._tag === "Failure") return;
        switch (clicked.value) {
          case "new-thread":
            startThreadInProjectFolder(group);
            return;
          case "copy-path":
            copyPathToClipboard(group.workspaceRoot, { path: group.workspaceRoot });
            return;
          case "pin":
          case "unpin":
            setProjectGroupPinned(group, clicked.value === "pin");
            return;
          case "project-settings":
            openProjectSettings(group);
            return;
        }
      })();
    },
  );
  // Safari can send a click after Ctrl+click opens settings. Ignore that one
  // selection, then clear the guard when the picker opens again.
  const suppressNextScopeChangeRef = useRef(false);
  const highlightedProjectScopeKeyRef = useRef<string | null>(null);
  const handleProjectSettings = useStableCallback(
    (
      event: ReactMouseEvent<HTMLElement> | ReactKeyboardEvent<HTMLInputElement>,
      projectGroup: SidebarProjectSnapshot,
    ) => {
      event.preventDefault();
      event.stopPropagation();
      suppressNextScopeChangeRef.current = true;
      dispatchProjectScopeMenu({ type: "project-settings-opened" });
      openProjectSettings(projectGroup);
    },
  );

  // Boring sidebar (Labs) folds active threads into project folders. Saga nesting
  // already groups by project, and folders already separate the work, so neither
  // nesting nor the Working shelf runs beside them.
  const boringFoldersEnabled = boringSidebarEnabled && !nestSagaProjects;
  const workingShelfEnabled = sidebarWorkingShelfEnabled && !boringFoldersEnabled;
  // Settled threads stay in the live shell stream (settled ≠ archived), so
  // the partition works directly off live shells: no archived-snapshot
  // merging. Drag holds belong to the rendered account/project list. Archived threads remain hidden here —
  // archive keeps its original "remove from sidebar" meaning.
  const {
    pinnedThreads,
    activeThreads,
    workingThreads,
    snoozedThreads,
    settledThreads,
    appSearchThreads,
    visibleThreads,
    snoozeNow,
  } = partitionForkSidebarThreads({
    threads: listedThreads,
    scopedProjectKeys,
    archivedProjectKeys,
    appProjectKeys,
    serverConfigs,
    delegatedUnderParent,
    listing: threadListing,
    workingShelfEnabled,
    sortActiveBySend: boringFoldersEnabled,
    clockKey: `${nowMinute}:${snoozeWakeClock}:${inboxReturnsVersion}`,
  });
  // A thread being settled or snoozed leaves its shelf row at once; the next thread opens after.
  const shelfRouteThreadKey =
    departingThreadKey !== null &&
    routeRowThreadKey === departingThreadKey &&
    !workingThreads.some(
      (thread) =>
        scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === departingThreadKey,
    )
      ? null
      : routeRowThreadKey;

  const projectFolders = !boringFoldersEnabled
    ? null
    : groupSidebarThreadsByProject(
        scopedProjectGroups.length === 0
          ? // An archived project keeps a folder for its active threads, below the rest.
            [...scopeGroups, ...projectGroups.filter((project) => project.archived)]
          : scopedProjectGroups,
        activeThreads,
        // A pinned open project or one the user filtered to keeps its folder, so it can start a thread.
        (group) => scopedProjectGroups.length > 0 || (group.pinned && !group.archived),
      ).map((folder) => {
        const collapsed = !resolveProjectExpanded(
          projectFolderExpandedById,
          sidebarFolderExpansionKeys(folder.group),
        );
        const isRouteThread = (thread: EnvironmentThreadShell) =>
          scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === routeRowThreadKey;
        return {
          group: folder.group,
          collapsed,
          // A closed folder still shows the open thread, and hints at the rest.
          threads: collapsed ? folder.threads.filter(isRouteThread) : folder.threads,
          hiddenThreads: collapsed
            ? folder.threads.filter((thread) => !isRouteThread(thread))
            : EMPTY_THREADS,
        };
      });
  const hasProjectFolders = projectFolders !== null && projectFolders.length > 0;
  // Rows the list draws in the active section: in folder order, without closed folders.
  const listedActiveThreads =
    projectFolders === null ? activeThreads : projectFolders.flatMap((folder) => folder.threads);
  const toggleProjectFolder = (group: SidebarProjectSnapshot) => {
    const keys = sidebarFolderExpansionKeys(group);
    setProjectFolderExpanded(keys, !resolveProjectExpanded(projectFolderExpandedById, keys));
  };

  const searchableThreads = [
    ...pinnedThreads,
    ...activeThreads,
    ...workingThreads,
    ...snoozedThreads,
    ...settledThreads,
    ...appSearchThreads,
  ];
  const searchEnvironmentIds = useConnectedEnvironmentIds();
  const threadSearch = useThreadSearch(
    searchEnvironmentIds,
    threadSearchQuery,
    scopedProjectGroups.length === 0
      ? {}
      : { projectIds: scopedProjectRefs.map((projectRef) => projectRef.projectId) },
  );

  // Ranked across environments as the palette ranks them, so one
  // environment's list does not sit above another's better matches; rows
  // already shown keep their places while slower environments answer.
  const threadByMatchKey =
    threadSearch.matches.length === 0
      ? null
      : new Map(
          searchableThreads.map((thread) => [
            threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
            thread,
          ]),
        );
  const rankedServerMatches =
    threadByMatchKey === null
      ? []
      : rankMessageMatches(
          threadSearch.matches,
          (match) => {
            const thread = threadByMatchKey.get(threadSearchMatchKey(match));
            return thread ? threadSearchSubject(thread, null) : undefined;
          },
          foldSearchQuery(threadSearchQuery),
          // oxlint-disable-next-line react/purity -- Recency ranking samples the clock when the search matches change; the compiler recomputes it only then.
          Date.now(),
          // A list filter, as on mobile: a pick would move rows unexplained.
          { picks: false },
        );
  const serverMatchByKey = new Map(
    rankedServerMatches.map((match) => [threadSearchMatchKey(match), match] as const),
  );
  const [shownMessageOrder, setShownMessageOrder] = useState<ShownOrder | null>(null);
  const messageOrder = nextShownOrder(
    shownMessageOrder,
    threadSearch.query,
    [...serverMatchByKey.keys()],
    Number.POSITIVE_INFINITY,
  );
  if (messageOrder !== shownMessageOrder) setShownMessageOrder(messageOrder);
  const { titleMatches: threadTitleResults, contentMatches: threadContentResults } =
    searchSidebarThreads(searchableThreads, threadSearchQuery, new Set(messageOrder.keys));
  const threadSearchResults = [...threadTitleResults, ...threadContentResults];
  // Only rows listed for their messages show one, and open find on it.
  const threadSearchMatchByKey = new Map(
    threadContentResults.flatMap((thread) => {
      const key = threadSearchMatchKey({
        environmentId: thread.environmentId,
        threadId: thread.id,
      });
      const match = serverMatchByKey.get(key);
      return match ? [[key, match] as const] : [];
    }),
  );
  const threadSearchResultKeys = threadSearchResults.map((thread) =>
    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
  );

  // The highlight follows its thread, so rows that arrive late do not move
  // it under Enter; a new query starts at the top.
  const activeSearchResultIndex = Math.max(
    0,
    searchHighlightKey === null ? 0 : threadSearchResultKeys.indexOf(searchHighlightKey),
  );
  const setActiveSearchResultIndex = (index: number | ((index: number) => number)) =>
    setSearchHighlightKey(
      threadSearchResultKeys[
        typeof index === "function" ? index(activeSearchResultIndex) : index
      ] ?? null,
    );
  const moveSearchHighlight = (step: 1 | -1) => {
    const count = threadSearchResults.length;
    setActiveSearchResultIndex((activeSearchResultIndex + step + count) % count);
  };
  const threadSearchResultOrderKey = threadSearchResultKeys.join("\0");

  // Keyed on the result list too, so a new list scrolls its highlighted (top)
  // result back into view even when that row is unchanged.
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- scrolls the highlighted search result's DOM row into view
  useEffect(() => {
    if (!isSearchingThreads) return;
    const activeKey = threadSearchResultOrderKey.split("\0")[activeSearchResultIndex];
    if (!activeKey) return;
    document
      .querySelector(`[data-search-result-key="${globalThis.CSS.escape(activeKey)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeSearchResultIndex, isSearchingThreads, threadSearchResultOrderKey]);

  const [settledTail, setSettledTail] = useState({
    scopeKey: projectScopeKey,
    count: SETTLED_TAIL_INITIAL_COUNT,
  });
  if (settledTail.scopeKey !== projectScopeKey) {
    setSettledTail({ scopeKey: projectScopeKey, count: SETTLED_TAIL_INITIAL_COUNT });
  }
  const settledVisibleCount =
    settledTail.scopeKey === projectScopeKey ? settledTail.count : SETTLED_TAIL_INITIAL_COUNT;
  const setSettledVisibleCount = (update: (count: number) => number) =>
    setSettledTail((current) => ({ scopeKey: current.scopeKey, count: update(current.count) }));
  const [settledShelfExpanded, setSettledShelfExpanded] = useLocalStorage(
    SETTLED_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  // Older settled threads load in pages; the shelf lists them only as far as they are loaded.
  // Account segments and nested projects page their own shelves (see `settledShelfParts`).
  const partSettledShelves = sidebarSegmentation !== null || nestSagaProjects;
  const shelfEnvironmentIds = [...serverConfigs.keys()];
  const olderSettledShelf = useOlderSettledShelf({
    scopes: olderSettledScopes(shelfEnvironmentIds, scopedProjectKeys),
    expanded: settledShelfExpanded && !partSettledShelves,
    visibleCount: settledVisibleCount,
    partShelves: partSettledShelves,
  });
  const listedSettledThreads = settledThreads.filter(olderSettledShelf.isListed);
  const segmentOlderSettledScopes = (owns: (environmentId: EnvironmentId) => boolean) =>
    olderSettledScopes(shelfEnvironmentIds.filter(owns), scopedProjectKeys);
  // A nested project's members in scope (and in one segment), as older-settled scopes.
  const nodeOlderSettledScopes = (
    refs: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly projectId: ProjectId }>,
    owns: OwnsEnvironment = OWNS_EVERY_ENVIRONMENT,
  ) =>
    projectOlderSettledScopes(
      refs.filter(
        (ref) =>
          owns(ref.environmentId) &&
          (scopedProjectKeys === null ||
            scopedProjectKeys.has(`${ref.environmentId}:${ref.projectId}`)),
      ),
    );
  const settledCount = settledThreads.length + olderSettledShelf.unloadedCount(visibleThreads);
  const visibleSettledThreads = (() => {
    const visible = listedSettledThreads.slice(0, settledVisibleCount);
    if (
      shelfRouteThreadKey !== null &&
      !visible.some(
        (thread) =>
          scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === shelfRouteThreadKey,
      )
    ) {
      const routeThread = settledThreads.find(
        (thread) =>
          scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === shelfRouteThreadKey,
      );
      if (routeThread !== undefined) visible.push(routeThread);
    }
    return visible.length === settledThreads.length ? settledThreads : visible;
  })();
  const hiddenSettledCount = Math.max(0, settledCount - visibleSettledThreads.length);
  const showMoreSettled = () => setSettledVisibleCount((count) => count + SETTLED_TAIL_PAGE_COUNT);
  const toggleSettledShelf = () => setSettledShelfExpanded((value) => !value);
  const renderedSettledThreads = (() => {
    if (settledShelfExpanded) return visibleSettledThreads;
    if (shelfRouteThreadKey === null) return EMPTY_THREADS;
    const routeThread = visibleSettledThreads.find(
      (thread) =>
        scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === shelfRouteThreadKey,
    );
    return routeThread === undefined ? EMPTY_THREADS : [routeThread];
  })();

  const [snoozedShelfExpanded, setSnoozedShelfExpanded] = useLocalStorage(
    SNOOZED_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const toggleSnoozedShelf = () => setSnoozedShelfExpanded((value) => !value);
  const visibleSnoozedThreads = (() => {
    if (snoozedShelfExpanded) return snoozedThreads;
    if (shelfRouteThreadKey === null) return EMPTY_THREADS;
    const routeThread = snoozedThreads.find(
      (thread) =>
        scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === shelfRouteThreadKey,
    );
    return routeThread === undefined ? EMPTY_THREADS : [routeThread];
  })();

  const [workingShelfExpanded, setWorkingShelfExpanded] = useLocalStorage(
    WORKING_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const toggleWorkingShelf = () => setWorkingShelfExpanded((value) => !value);
  const visibleWorkingThreads = (() => {
    if (workingShelfExpanded) return workingThreads;
    if (routeRowThreadKey === null) return EMPTY_THREADS;
    const routeThread = workingThreads.find(
      (thread) =>
        scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === routeRowThreadKey,
    );
    return routeThread === undefined ? EMPTY_THREADS : [routeThread];
  })();

  // Pinned folders lead; an archived one stays, last, only while it has a non-settled row.
  const scopedSagaTree = scopeSidebarProjectTree(sagaTree, {
    pinnedThreads,
    activeThreads,
    workingThreads,
    snoozedThreads,
    settledThreads,
    scopedProjectKeys,
  });
  // A segment or nested project lists each settled row against its own environment's frontier.
  const segmentOf = (environmentId: EnvironmentId) =>
    sidebarSegmentation === null
      ? null
      : segmentIdOfEnvironment(sidebarSegmentation, environmentId);
  const sagaNodes = scopedSagaTree.flatMap((root) => [root, ...root.children]);
  const partListedSettledThreads = partSettledShelves
    ? listSettledByOwnEnvironment(settledThreads, olderSettledShelf.environments)
    : listedSettledThreads;
  const [projectSettledShelves, setProjectSettledShelves] = useState<
    Readonly<Record<string, { expanded: boolean; limit: number }>>
  >({});
  const settledByProject = (() => {
    const entries = new Map<
      string,
      ReturnType<typeof projectSettledPage<EnvironmentThreadShell>>
    >();
    for (const node of sagaNodes) {
      const rows = partListedSettledThreads.filter((thread) =>
        node.group.memberProjectRefs.some(
          (ref) => ref.environmentId === thread.environmentId && ref.projectId === thread.projectId,
        ),
      );
      entries.set(
        node.group.key,
        projectSettledPage(
          rows,
          projectSettledShelves[node.group.key],
          shelfRouteThreadKey,
          SETTLED_TAIL_INITIAL_COUNT,
        ),
      );
    }
    return entries;
  })();
  const nestedSettledThreads = [...settledByProject.values()].flatMap((page) => page.visible);
  const sidebarSegments = useSidebarSegments({
    segmentation: sidebarSegmentation,
    projectScopeKey,
    projects,
    pinnedThreads,
    activeThreads: listedActiveThreads,
    workingThreads,
    visibleWorkingThreads,
    snoozedThreads,
    visibleSnoozedThreads,
    settledThreads: partListedSettledThreads,
    renderedSettledThreads,
    nestedSettledThreads,
    scopedSagaTree,
    scopedProjectKeys,
    nestSagaProjects,
    collapsedProjectKeys,
    settledVisibleCount,
    settledPageCount: SETTLED_TAIL_PAGE_COUNT,
    workingShelfExpanded,
    snoozedShelfExpanded,
    settledShelfExpanded,
    toggleWorkingShelf,
    toggleSnoozedShelf,
    toggleSettledShelf,
    showMoreSettled,
    routeThreadKey: shelfRouteThreadKey,
    draftTerminalLabels,
    unloadedSettledCountOf: (owns) =>
      olderSettledShelf.unloadedCountIn(segmentOlderSettledScopes(owns), visibleThreads),
  });
  // A segment or nested project shelf that shows more rows than it lists reads older pages of its
  // own environments that still hold unread threads for it. A nested project spanning segments
  // pages once per segment. Listing and reading use the same project-filtered scopes.
  const unloadedByEnvironment = (scopes: ReadonlyArray<OlderSettledScope>) =>
    scopes.map((scope) => ({
      environmentId: scope.environmentId,
      count: olderSettledShelf.unloadedCountIn([scope], visibleThreads),
    }));
  const settledShelfParts: ReadonlyArray<SettledShelfPart> | null = !partSettledShelves
    ? null
    : nestSagaProjects
      ? sagaNodes.flatMap((node) => {
          const page = settledByProject.get(node.group.key);
          if (page === undefined) return [];
          const segments = [
            ...new Set(node.group.memberProjectRefs.map((ref) => segmentOf(ref.environmentId))),
          ];
          return segments.map((segment) => {
            const refs = node.group.memberProjectRefs.filter(
              (ref) => segmentOf(ref.environmentId) === segment,
            );
            return {
              expanded: page.expanded,
              listed: partListedSettledThreads.filter((thread) =>
                refs.some(
                  (ref) =>
                    ref.environmentId === thread.environmentId &&
                    ref.projectId === thread.projectId,
                ),
              ).length,
              limit: page.limit,
              unloaded: unloadedByEnvironment(nodeOlderSettledScopes(refs)),
            };
          });
        })
      : (sidebarSegments.segments ?? []).map((segment) => ({
          expanded: segment.settledShelfExpanded,
          listed: segment.settledThreads.length,
          limit: segment.settledVisibleCount,
          unloaded: unloadedByEnvironment(segmentOlderSettledScopes(segment.ownsEnvironment)),
        }));
  useOlderSettledShelfGrowth(olderSettledShelf, listedSettledThreads, settledShelfParts);
  const orderedThreads = (() => {
    if (sidebarSegments.segments !== null) {
      return flattenSegmentsForNavigation(sidebarSegments.segments);
    }
    const rows = [
      ...pinnedThreads,
      ...listedActiveThreads,
      ...visibleWorkingThreads,
      ...visibleSnoozedThreads,
      ...(nestSagaProjects ? nestedSettledThreads : renderedSettledThreads),
    ];
    if (!nestSagaProjects) return rows;
    return sagaSidebarThreadOrder(scopedSagaTree, collapsedProjectKeys, rows);
  })();
  const orderedThreadKeys = orderedThreads.map((thread) =>
    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
  );
  const orderedThreadKeysRef = useRef(orderedThreadKeys);
  const threadByKey = new Map(
    orderedThreads.map(
      (thread) =>
        [scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)), thread] as const,
    ),
  );
  // Read changing maps/sets through refs so streamed events preserve row callbacks.
  const threadByKeyRef = useRef(threadByKey);
  const settledThreadKeys = new Set(
    settledThreads.map((thread) =>
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
    ),
  );
  const settledThreadKeysRef = useRef(settledThreadKeys);
  const snoozedThreadKeys = new Set(
    snoozedThreads.map((thread) =>
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
    ),
  );
  const snoozedThreadKeysRef = useRef(snoozedThreadKeys);

  const { draftIds, draftEnvironmentIds, routeDraftComposer } = useSidebarDrafts(
    scopedProjectKeys,
    routeDraftIdForRows,
    draftTerminalLabels,
  );
  // Draft rows sit above the threads, so jumps and traversal reach them first.
  // Search hides them, so they drop out while it is open.
  const listedDraftIds = isSearchingThreads ? EMPTY_DRAFT_IDS : draftIds;
  const draftIdByRowKey = new Map<string, DraftId>(listedDraftIds.map((id) => [`draft:${id}`, id]));
  // With account segments, each segment lists its own drafts above its own threads.
  const orderedRowKeys =
    sidebarSegments.segments === null
      ? [...draftIdByRowKey.keys(), ...orderedThreadKeys]
      : flattenSegmentsForNavigation(
          sidebarSegments.segments.map((segment) => ({
            collapsed: segment.collapsed,
            orderedThreads: [
              ...listedDraftIds.flatMap((id, index) =>
                segment.ownsEnvironment(draftEnvironmentIds[index]!) ? [`draft:${id}`] : [],
              ),
              ...segment.orderedThreads.map((thread) =>
                scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
              ),
            ],
          })),
        );
  const routeDraftRowKey = `draft:${routeDraftIdForRows}`;
  const routeRowKey = draftIdByRowKey.has(routeDraftRowKey) ? routeDraftRowKey : routeRowThreadKey;

  const jumpLabelByKey = (() => {
    const mapping = new Map<string, string>();
    for (const [index, rowKey] of orderedRowKeys.entries()) {
      const jumpCommand = threadJumpCommandForIndex(index);
      if (!jumpCommand) break;
      const label = shortcutLabelForCommand(keybindings, jumpCommand);
      if (label) mapping.set(rowKey, label);
    }
    return mapping;
  })();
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

  const queuePendingFileDrop = useSidebarPendingFileDropStore((s) => s.queuePendingFileDrop);
  const clearPendingFileDrop = useSidebarPendingFileDropStore((s) => s.clearPendingFileDrop);
  const handleThreadFileDrop = async (threadRef: ScopedThreadRef, files: File[]) => {
    const dropId = queuePendingFileDrop({ threadRef, files });
    const landedBefore =
      router.buildLocation({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(threadRef),
      }).pathname === router.state.location.pathname;
    if (landedBefore) return;

    try {
      await navigateToThread(threadRef);
      const landed =
        router.buildLocation({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(threadRef),
        }).pathname === router.state.location.pathname;
      if (!landed) clearPendingFileDrop(dropId);
    } catch {
      clearPendingFileDrop(dropId);
    }
  };

  const navigateToDraft = (draftId: DraftId) => {
    clearSelection();
    if (isMobile) {
      setOpenMobile(false);
    }
    void router.navigate({ to: "/draft/$draftId", params: { draftId } });
  };

  const clearThreadSearch = () => {
    setThreadSearchQuery("");
    setSearchHighlightKey(null);
  };
  const selectThreadSearchResult = (thread: EnvironmentThreadShell) => {
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    // A row listed for a message match opens find on it, as the palette does.
    const match = threadSearchMatchByKey.get(
      threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
    );
    const query = threadSearch.query;
    clearThreadSearch();
    navigateToThread(ref);
    if (match) openThreadFindOnQuery(scopedThreadKey(ref), findForMessageMatch(match, query));
  };
  const handleThreadSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" && isSearchingThreads) {
      event.preventDefault();
      event.stopPropagation();
      clearThreadSearch();
      return;
    }
    if (threadSearchResults.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveSearchHighlight(1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      moveSearchHighlight(-1);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const result = threadSearchResults[activeSearchResultIndex];
      if (result) selectThreadSearchResult(result);
    }
  };

  const renamingOriginalTitleRef = useRef("");
  const [renamingThreadRef, setRenamingThreadRef] = useState<ScopedThreadRef | null>(null);
  const canOperateRenamingThread = useEnvironmentScope(
    renamingThreadRef?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  // Losing operate access cancels the rename without committing the title, so
  // the editor does not return and take focus when access comes back.
  if (renamingThreadRef !== null && !canOperateRenamingThread) setRenamingThreadRef(null);
  const renamingThreadKey =
    renamingThreadRef !== null && canOperateRenamingThread
      ? scopedThreadKey(renamingThreadRef)
      : null;
  const [renamingTitle, setRenamingTitle] = useState("");
  const startThreadRename = useStableCallback((threadRef: ScopedThreadRef, title: string) => {
    if (!readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)) return;
    setRenamingThreadRef(threadRef);
    setRenamingTitle(title);
    renamingOriginalTitleRef.current = title;
  });
  const cancelThreadRename = () => setRenamingThreadRef(null);
  const commitThreadRename = (threadRef: ScopedThreadRef, title: string) => {
    const originalTitle = renamingOriginalTitleRef.current;
    void (async () => {
      if (!readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)) return;
      const trimmed = title.trim();
      setRenamingThreadRef(null);
      if (trimmed.length === 0) {
        toastManager.add({ type: "warning", title: gt("Thread title cannot be empty") });
        return;
      }
      if (trimmed === originalTitle) return;
      const result = await updateThreadMetadata({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId, title: trimmed },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Failed to rename thread"),
            description: thrownErrorMessage(error, m) ?? gt("An error occurred."),
          }),
        );
      }
    })();
  };

  const readOpensPullRequestsInRightPanel = useStableCallback(() => routeThreadRef !== null);
  const handleThreadClick = useStableCallback(
    (event: ReactMouseEvent, threadRef: ScopedThreadRef) => {
      if (isSidebarNestedLinkClick(event.target)) return;
      const isMac = isMacPlatform(navigator.platform);
      const isModClick = isMac ? event.metaKey : event.ctrlKey;
      const threadKey = scopedThreadKey(threadRef);
      if (isModClick) {
        event.preventDefault();
        toggleThreadSelection(threadKey);
        return;
      }
      if (event.shiftKey) {
        event.preventDefault();
        rangeSelectTo(threadKey, orderedThreadKeysRef.current);
        return;
      }
      // macOS keeps counting quick clicks across rows, so only the open row's trailing click is a double-click.
      if (isTrailingDoubleClick(event.detail) && routeThreadKey === threadKey) {
        return;
      }
      navigateToThread(threadRef);
    },
  );

  const settlingThreadKeysRef = useRef(new Set<string>());
  // Snapshot navigation before partition mutation; background parks use a null plan.
  const planForwardNavigation = (
    threadKey: string,
    coParkingKeys?: ReadonlySet<string>,
  ): (() => void) | null => {
    if (readRouteThreadKey(router) !== threadKey) return null;
    const shell = threadByKeyRef.current.get(threadKey);
    const orderedKeys = orderedThreadKeysRef.current;
    const settledKeys = settledThreadKeysRef.current;
    const snoozedKeys = snoozedThreadKeysRef.current;
    const currentIndex = orderedKeys.indexOf(threadKey);
    const nextCardKey =
      currentIndex === -1
        ? null
        : ([...orderedKeys.slice(currentIndex + 1), ...orderedKeys.slice(0, currentIndex)].find(
            (key) => !settledKeys.has(key) && !snoozedKeys.has(key) && !coParkingKeys?.has(key),
          ) ?? null);
    const nextThread = nextCardKey ? threadByKeyRef.current.get(nextCardKey) : null;
    return nextThread
      ? () => navigateToThread(scopeThreadRef(nextThread.environmentId, nextThread.id))
      : shell
        ? () => void handleNewThread(scopeProjectRef(shell.environmentId, shell.projectId))
        : () => void router.navigate({ to: "/" });
  };

  const settleFromDrag = async (threadRef: ScopedThreadRef) => {
    const key = scopedThreadKey(threadRef);
    if (settlingThreadKeysRef.current.has(key)) return null;
    settlingThreadKeysRef.current.add(key);
    const navigate = planForwardNavigation(key);
    if (navigate) departRouteThread(key);
    const settle = async () => {
      const result = await settleThread(threadRef);
      if (
        result._tag === "Success" &&
        shouldNavigateAfterThreadPark({
          threadKey: key,
          currentThreadKey: readRouteThreadKey(router),
          action: "settle",
          now: new Date().toISOString(),
          thread: readThreadShell(threadRef),
        })
      )
        navigate?.();
      else stayOnRouteThread(key);
      return result;
    };
    return await settle().finally(() => {
      settlingThreadKeysRef.current.delete(key);
    });
  };
  const attemptSettle = useStableCallback(
    (threadRef: ScopedThreadRef, opts: { coSettlingKeys?: ReadonlySet<string> } = {}) => {
      void (async () => {
        const threadKey = scopedThreadKey(threadRef);
        if (settlingThreadKeysRef.current.has(threadKey)) return;
        settlingThreadKeysRef.current.add(threadKey);
        const settleAndAdvance = async () => {
          const navigateAfterSettle = planForwardNavigation(threadKey, opts.coSettlingKeys);
          if (navigateAfterSettle) departRouteThread(threadKey);
          const result = await settleThread(threadRef);
          if (result._tag === "Failure") {
            stayOnRouteThread(threadKey);
            if (!isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt("Failed to settle thread"),
                  description: thrownErrorMessage(error, m) ?? gt("An error occurred."),
                }),
              );
            }
            return;
          }
          if (
            shouldNavigateAfterThreadPark({
              threadKey,
              currentThreadKey: readRouteThreadKey(router),
              action: "settle",
              now: new Date().toISOString(),
              thread: readThreadShell(threadRef),
            })
          ) {
            navigateAfterSettle?.();
          } else {
            stayOnRouteThread(threadKey);
          }
        };
        return await settleAndAdvance().finally(() => {
          settlingThreadKeysRef.current.delete(threadKey);
        });
      })();
    },
  );
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- registers this sidebar's settle handler in the module-level settleAndAdvance registry
  useEffect(() => registerSettleAndAdvance(attemptSettle), [attemptSettle]);
  const settleThreads = (threadKeys: readonly string[]) => {
    const coSettlingKeys = new Set(threadKeys);
    for (const threadKey of threadKeys) {
      const thread = threadByKeyRef.current.get(threadKey);
      if (!thread || thread.settledOverride === "settled") continue;
      attemptSettle(scopeThreadRef(thread.environmentId, thread.id), { coSettlingKeys });
    }
  };
  const attemptUnsettle = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await unsettleThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Failed to un-settle thread"),
            description: thrownErrorMessage(error, m) ?? gt("An error occurred."),
          }),
        );
      }
    })();
  };
  const attemptUnsnooze = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await unsnoozeThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Failed to wake thread"),
            description: thrownErrorMessage(error, m) ?? gt("An error occurred."),
          }),
        );
      }
    })();
  };
  const orderedPinnedThreads = pinnedThreads;
  const sectionByThreadKey = (() => {
    const map = new Map<string, SidebarSection>();
    const add = (list: readonly EnvironmentThreadShell[], section: SidebarSection) => {
      for (const thread of list) {
        map.set(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)), section);
      }
    };
    add(pinnedThreads, "pinned");
    add(activeThreads, "active");
    add(workingThreads, "working");
    add(snoozedThreads, "snoozed");
    add(settledThreads, "settled");
    return map;
  })();
  const sectionByThreadKeyRef = useRef(sectionByThreadKey);
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- publishes committed list data to refs read by stable sweep and context-menu callbacks
  useLayoutEffect(() => {
    projectGroupsRef.current = projectGroups;
    orderedThreadKeysRef.current = orderedThreadKeys;
    threadByKeyRef.current = threadByKey;
    settledThreadKeysRef.current = settledThreadKeys;
    snoozedThreadKeysRef.current = snoozedThreadKeys;
    sectionByThreadKeyRef.current = sectionByThreadKey;
  });
  const sweepSensorRef = useRef<SidebarPointerSensor | null>(null);
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- cancels an in-flight action sweep's pointer sensor on unmount
  useEffect(() => () => sweepSensorRef.current?.cancel(), []);
  const [actionSweep, setActionSweep] = useState<{
    action: SidebarSweepAction;
    keys: ReadonlySet<string>;
  } | null>(null);
  const startActionSweep = useStableCallback(
    (threadRef: ScopedThreadRef, action: SidebarSweepAction, event: PointerEvent) => {
      const originKey = scopedThreadKey(threadRef);
      const originSection = sectionByThreadKeyRef.current.get(originKey);
      // Every thread row, across sections and account segments, sits in the
      // sidebar's scroll viewport in display order.
      const list =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')
          : null;
      const canApply = (key: string) => {
        const thread = threadByKeyRef.current.get(key);
        return (
          thread !== undefined &&
          sectionByThreadKeyRef.current.get(key) === originSection &&
          serverConfigs.has(thread.environmentId)
        );
      };
      let targetKey: string | null = null;
      let sweptKeys: string[] = [];
      const sweepTo = (key: string | null) => {
        if (key === null || key === targetKey) return;
        targetKey = key;
        sweptKeys = resolveSidebarSweepKeys(orderedThreadKeysRef.current, originKey, key, canApply);
        setActionSweep({ action, keys: new Set(sweptKeys) });
      };
      sweepSensorRef.current?.cancel();
      sweepSensorRef.current = new SidebarPointerSensor({
        active: originKey,
        event,
        options: {
          distance: SIDEBAR_DRAG_DISTANCE,
          onAttach: () => {},
          onFinish: () => {
            sweepSensorRef.current = null;
            setActionSweep(null);
          },
        },
        onPending: () => {},
        onStart: () => sweepTo(originKey),
        onMove: ({ y }) => sweepTo(list && sidebarThreadKeyAtY(list, y)),
        onEnd: () => {
          const keys = sweptKeys.filter(canApply);
          if (action === "settle") {
            settleThreads(keys);
            return;
          }
          for (const key of keys) {
            const ref = parseScopedThreadKey(key);
            if (ref === null) continue;
            if (action === "unsettle") attemptUnsettle(ref);
            else attemptUnsnooze(ref);
          }
        },
        onCancel: () => {},
        onAbort: () => {},
      });
    },
  );
  const attemptPin = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await pinThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Failed to pin thread"),
            description: thrownErrorMessage(error, m) ?? gt("An error occurred."),
          }),
        );
      }
    })();
  };
  const attemptUnpin = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await confirmAndUnpinThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Failed to unpin thread"),
            description: thrownErrorMessage(error, m) ?? gt("An error occurred."),
          }),
        );
      }
    })();
  };

  const snoozingThreadKeysRef = useRef(new Set<string>());
  const performSnooze = async (
    threadRef: ScopedThreadRef,
    preset: Pick<SnoozePreset, "snoozedUntil">,
    opts: { coSnoozingKeys?: ReadonlySet<string> } = {},
  ) => {
    const threadKey = scopedThreadKey(threadRef);
    if (snoozingThreadKeysRef.current.has(threadKey)) {
      return { status: "skipped" } as const;
    }
    snoozingThreadKeysRef.current.add(threadKey);
    const snooze = async () => {
      const navigateAfterSnooze = planForwardNavigation(threadKey, opts.coSnoozingKeys);
      if (navigateAfterSnooze) departRouteThread(threadKey);
      const result = await snoozeThread(threadRef, preset.snoozedUntil);
      if (result._tag === "Failure") {
        stayOnRouteThread(threadKey);
        return isAtomCommandInterrupted(result)
          ? ({ status: "interrupted" } as const)
          : ({ status: "failure", error: squashAtomCommandFailure(result) } as const);
      }
      if (
        shouldNavigateAfterThreadPark({
          threadKey,
          currentThreadKey: readRouteThreadKey(router),
          action: "snooze",
          now: new Date().toISOString(),
          thread: readThreadShell(threadRef),
        })
      ) {
        navigateAfterSnooze?.();
      } else {
        stayOnRouteThread(threadKey);
      }
      return { status: "success" } as const;
    };
    return await snooze().finally(() => {
      snoozingThreadKeysRef.current.delete(threadKey);
    });
  };
  const attemptSnooze = useStableCallback(
    (
      threadRef: ScopedThreadRef,
      preset: Pick<SnoozePreset, "snoozedUntil">,
      opts: { coSnoozingKeys?: ReadonlySet<string> } = {},
    ) => {
      void (async () => {
        const outcome = await performSnooze(threadRef, preset, opts);
        if (outcome.status === "failure") {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt("Failed to snooze thread"),
              description: thrownErrorMessage(outcome.error, m) ?? gt("An error occurred."),
            }),
          );
          return;
        }
      })();
    },
  );

  const removeFromSelection = useThreadSelectionStore((s) => s.removeFromSelection);
  const squireTrack = useSquireTrack();
  const handleMultiSelectContextMenu = useStableCallback(
    async (position: { x: number; y: number }, source: ContextMenuSource) => {
      const api = readLocalApi();
      if (!api) return;
      const selectedThreadKeys = [...useThreadSelectionStore.getState().selectedThreadKeys];
      const threadKeys = selectedThreadKeys.filter((threadKey) =>
        threadByKeyRef.current.has(threadKey),
      );
      if (threadKeys.length === 0) return;
      const count = threadKeys.length;
      const selectionNow = new Date();
      const selectedThreads = threadKeys.flatMap((threadKey) => {
        const thread = threadByKeyRef.current.get(threadKey);
        return thread ? [thread] : [];
      });
      const settlingThreads = selectedThreads.filter(
        (thread) => thread.settledOverride !== "settled",
      );
      const canSnoozeSelection = selectedThreads.every(
        (thread) =>
          serverConfigs.has(thread.environmentId) &&
          canSnooze(thread, { now: selectionNow.toISOString() }),
      );
      const titleRegenerationThreads = selectedThreads.filter((thread) =>
        serverConfigs.has(thread.environmentId),
      );
      const regeneratableTitleThreads = titleRegenerationThreads.filter(
        (thread) => thread.titleRegeneration == null,
      );
      const titleRegenerationMenuItem = buildBulkTitleRegenerationContextMenuItem({
        supportedCount: titleRegenerationThreads.length,
        actionableCount: regeneratableTitleThreads.length,
      });
      const pinnedSelectedThreads = selectedThreads.filter(
        (thread) => serverConfigs.has(thread.environmentId) && thread.pinnedAt != null,
      );
      const unpinMenuItem = buildBulkUnpinContextMenuItem({
        pinnedCount: pinnedSelectedThreads.length,
      });
      // Presets sync across environments, so the first selected thread's stand for all.
      const menuOpenedAt = new Date();
      const snoozePresets = resolveSnoozePresets(
        menuOpenedAt,
        timestampFormat,
        selectedThreads[0]!.environmentId,
      );
      const squireTrackMenu = readSquireSelectionTrackMenu(selectedThreads);
      const clicked = await settlePromise(() =>
        api.contextMenu.show(
          [
            ...(unpinMenuItem
              ? [{ ...unpinMenuItem, disabled: !canOperateThreads(pinnedSelectedThreads) }]
              : []),
            {
              id: "settle",
              label: gt("Settle ({count})", { count }),
              disabled: settlingThreads.length === 0 || !canOperateThreads(settlingThreads, true),
            },
            ...(canSnoozeSelection
              ? [
                  {
                    id: "snooze",
                    label: gt("Snooze ({count})", { count }),
                    disabled: !canOperateThreads(selectedThreads, true),
                    children: [
                      ...snoozePresets.map((preset) => ({
                        id: `snooze:${preset.id}`,
                        label: preset.label,
                        detail: preset.whenLabel,
                        disabled: !canOperateThreads(selectedThreads, true),
                      })),
                      {
                        id: "snooze:custom",
                        label: gt("Custom…"),
                        separatorBefore: snoozePresets.length > 0,
                        disabled: !canOperateThreads(selectedThreads, true),
                      },
                    ],
                  },
                ]
              : []),
            ...(titleRegenerationMenuItem
              ? [
                  {
                    ...titleRegenerationMenuItem,
                    disabled:
                      titleRegenerationMenuItem.disabled ||
                      !canOperateThreads(regeneratableTitleThreads),
                  },
                ]
              : []),
            ...(squireTrackMenu ? buildSquireTrackMenuItems(squireTrackMenu.state, m) : []),
            { id: "mark-unread", label: gt("Mark unread ({count})", { count }) },
            {
              id: "delete",
              label: gt("Delete ({count})", { count }),
              destructive: true,
              disabled: !canOperateThreads(selectedThreads),
            },
          ],
          position,
          source,
        ),
      );
      if (clicked._tag === "Failure" || clicked.value === null) return;
      const actionTargets =
        clicked.value === "unpin"
          ? pinnedSelectedThreads
          : clicked.value === "regenerate-title"
            ? regeneratableTitleThreads
            : clicked.value === "settle"
              ? settlingThreads.flatMap((thread) => {
                  const current = threadByKeyRef.current.get(
                    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
                  );
                  return current && current.settledOverride !== "settled" ? [current] : [];
                })
              : selectedThreads;
      if (clicked.value === "settle" && actionTargets.length === 0) return;
      if (
        clicked.value !== "mark-unread" &&
        !checkThreadOperations(actionTargets, isThreadTriageAction(clicked.value))
      )
        return;
      if (squireTrack.handleThreadMenu(squireTrackMenu, clicked.value)) {
        clearSelection();
        return;
      }
      if (clicked.value?.startsWith("snooze:")) {
        const preset =
          clicked.value === "snooze:custom"
            ? await requestCustomSnooze()
            : pickSnoozePreset(
                snoozePresets,
                clicked.value.slice("snooze:".length),
                timestampFormat,
                selectedThreads[0]!.environmentId,
              );
        if (preset) {
          const coSnoozingKeys = new Set(threadKeys);
          clearSelection();
          const outcomes = await Promise.all(
            selectedThreads.map(async (thread) => {
              const threadRef = scopeThreadRef(thread.environmentId, thread.id);
              const outcome = await performSnooze(threadRef, preset, { coSnoozingKeys });
              return { outcome, threadRef };
            }),
          );
          const snoozedThreadRefs = outcomes.flatMap(({ outcome, threadRef }) =>
            outcome.status === "success" ? [threadRef] : [],
          );
          const failures = outcomes.flatMap(({ outcome }) =>
            outcome.status === "failure" ? [outcome.error] : [],
          );

          if (failures.length > 0) {
            const firstError = failures[0];
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title:
                  snoozedThreadRefs.length > 0
                    ? gt(
                        "{count, plural, one {Failed to snooze {count} thread} other {Failed to snooze {count} threads}}",
                        { count: failures.length },
                      )
                    : gt("Failed to snooze threads"),
                description: thrownErrorMessage(firstError, m) ?? gt("An error occurred."),
              }),
            );
          }
        }
        return;
      }
      if (clicked.value === "unpin") {
        for (const thread of pinnedSelectedThreads) {
          attemptUnpin(scopeThreadRef(thread.environmentId, thread.id));
        }
        clearSelection();
        return;
      }
      if (clicked.value === "regenerate-title") {
        clearSelection();
        const toast = titleRegenerationToast(
          await Promise.all(
            regeneratableTitleThreads.map((thread) =>
              regenerateThreadTitle({
                environmentId: thread.environmentId,
                input: { threadId: thread.id },
              }),
            ),
          ),
        );
        if (toast) toastManager.add(toast);
        return;
      }
      if (clicked.value === "settle") {
        settleThreads(
          actionTargets.map((thread) =>
            scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
          ),
        );
        clearSelection();
        return;
      }
      if (clicked.value === "mark-unread") {
        for (const threadKey of threadKeys) {
          const thread = threadByKeyRef.current.get(threadKey);
          if (thread) markThreadUnread(scopeThreadRef(thread.environmentId, thread.id));
        }
        clearSelection();
        return;
      }
      if (clicked.value !== "delete") return;
      if (confirmThreadDelete) {
        const confirmed = await settlePromise(() =>
          api.dialogs.confirm(
            [
              gt("{count, plural, one {Delete {count} thread?} other {Delete {count} threads?}}", {
                count,
              }),
              gt("This permanently clears conversation history for these threads."),
            ].join("\n"),
            { variant: "destructive" },
          ),
        );
        if (confirmed._tag === "Failure" || !confirmed.value) return;
      }
      if (
        !checkThreadOperations(
          threadKeys.flatMap((threadKey) => {
            const thread = threadByKeyRef.current.get(threadKey);
            return thread ? [thread] : [];
          }),
        )
      )
        return;
      const { deletedThreadKeys, firstFailure } = await deleteSelectedThreadEntries({
        entries: threadKeys.map((threadKey) => ({ threadKey })),
        delete: async ({ threadKey }, deletedThreadKeys) => {
          const thread = threadByKeyRef.current.get(threadKey);
          if (!thread) return null;
          return deleteThread(scopeThreadRef(thread.environmentId, thread.id), {
            deletedThreadKeys,
          });
        },
      });
      if (firstFailure !== null) {
        const firstError = squashAtomCommandFailure(firstFailure);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Failed to delete threads"),
            description: thrownErrorMessage(firstError, m) ?? gt("An error occurred."),
          }),
        );
      }
      removeFromSelection(
        getThreadKeysToDeselectAfterDelete(selectedThreadKeys, deletedThreadKeys, (threadKey) => {
          const threadRef = parseScopedThreadKey(threadKey);
          return threadRef !== null && readThreadShell(threadRef) !== null;
        }),
      );
    },
  );

  const handleDraftContextMenu = useStableCallback(
    (draftId: DraftId, position: { x: number; y: number }, source: ContextMenuSource) => {
      void (async () => {
        const api = readLocalApi();
        const session = useComposerDraftStore.getState().getDraftSession(draftId);
        if (!api || !session || session.promotedTo) return;
        const projectGroup = projectGroupsRef.current.find((group) =>
          group.memberProjectRefs.some(
            (ref) =>
              ref.environmentId === session.environmentId && ref.projectId === session.projectId,
          ),
        );
        const workspacePath =
          session.worktreePath ??
          projectByKey.get(`${session.environmentId}:${session.projectId}`)?.workspaceRoot;
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            buildDraftActionMenuItems({
              hasPath: Boolean(workspacePath),
              hasBranch: Boolean(session.branch),
              hasProject: projectGroup != null,
            }),
            position,
            source,
          ),
        );
        if (clicked._tag === "Failure") return;
        switch (clicked.value) {
          case "project-settings":
            if (projectGroup)
              openProjectSettings(projectGroup, {
                environmentId: session.environmentId,
                projectId: session.projectId,
              });
            return;
          case "copy-path":
            if (workspacePath) copyPathToClipboard(workspacePath, { path: workspacePath });
            return;
          case "copy-branch":
            if (session.branch) copyBranchToClipboard(session.branch, { branch: session.branch });
            return;
          case "discard": {
            // The menu may outlive draft promotion; discarding then would strand the send.
            const current = useComposerDraftStore.getState().getDraftSession(draftId);
            if (current && !current.promotedTo) discardComposerDraft(draftId);
            return;
          }
        }
      })();
    },
  );

  const handleThreadContextMenu = useStableCallback(
    (
      threadRef: ScopedThreadRef,
      position: { x: number; y: number },
      source: ContextMenuSource,
      fromSearch = false,
    ) => {
      void (async () => {
        const api = readLocalApi();
        if (!api) return;
        const threadKey = scopedThreadKey(threadRef);
        const selectionState = useThreadSelectionStore.getState();
        // Search results are not selectable rows, so they always act on their own thread.
        if (
          !fromSearch &&
          selectionState.hasSelection() &&
          selectionState.selectedThreadKeys.has(threadKey)
        ) {
          await handleMultiSelectContextMenu(position, source);
          return;
        }
        // Search results also reach threads in collapsed shelves, which are not rendered rows.
        const thread =
          threadByKeyRef.current.get(threadKey) ??
          searchableThreads.find(
            (candidate) =>
              scopedThreadKey(scopeThreadRef(candidate.environmentId, candidate.id)) === threadKey,
          );
        if (!thread) return;
        const threadWorkspacePath =
          thread.worktreePath ??
          projectByKey.get(`${thread.environmentId}:${thread.projectId}`)?.workspaceRoot ??
          null;
        const configLoaded = serverConfigs.has(thread.environmentId);
        const supportsAutoSettleOptOut =
          serverConfigs.get(thread.environmentId)?.environment.capabilities
            .threadAutoSettleOptOut === true;
        const isRegeneratingTitle = thread.titleRegeneration != null;
        const isSettled = settledThreadKeysRef.current.has(threadKey);
        const isSnoozed = snoozedThreadKeysRef.current.has(threadKey);
        const isPinned = thread.pinnedAt != null;
        const snoozePresets = resolveSnoozePresets(
          new Date(),
          timestampFormat,
          thread.environmentId,
        );
        const threadProjectGroup =
          projectGroupsRef.current.find((project) =>
            project.memberProjectRefs.some(
              (projectRef) =>
                projectRef.environmentId === thread.environmentId &&
                projectRef.projectId === thread.projectId,
            ),
          ) ?? null;
        const squireTrackMenu = readSquireThreadTrackMenu(thread);
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            buildThreadActionMenuItems({
              canOperate: readEnvironmentScope(
                threadRef.environmentId,
                AuthOrchestrationOperateScope,
              ),
              canTriage: threadTriagePermitted(threadRef.environmentId),
              branch: thread.branch ?? null,
              // An archived project is not a filter choice.
              projectFilter:
                threadProjectGroup && !threadProjectGroup.archived
                  ? {
                      label: threadProjectGroup.displayName,
                      isActive: projectScopeKeys.includes(threadProjectGroup.projectKey),
                    }
                  : null,
              isPinned,
              isSettled,
              autoSettleEnabled: thread.autoSettleDisabledAt == null,
              isSnoozed,
              canSnoozeNow: canSnooze(thread, { now: new Date().toISOString() }),
              isRegeneratingTitle,
              isRunning: !threadRuntimeCanArchive(thread.runtime),
              canForkNow: readForkAtLatestTurn(threadRef).blockReason === null,
              hasCompletedRun: thread.latestRun?.completedAt != null,
              canTurnIntoProject: canTurnThreadIntoProject(threadRef),
              canShareWithGuest:
                appAtomRegistry.get(canShareWithGuestAtom(threadRef.environmentId)) &&
                isGuestShareableThread(
                  thread,
                  projectByKey.get(`${thread.environmentId}:${thread.projectId}`),
                ),
              canRename: !fromSearch,
              supports: {
                settlement: configLoaded,
                autoSettleOptOut: supportsAutoSettleOptOut,
                snooze: configLoaded,
                pinning: configLoaded,
                titleRegeneration: configLoaded,
                fork: readEnvironmentSupportsForking(thread.environmentId),
              },
              snoozePresets,
              squireTrack: squireTrackMenu
                ? { isSquireThread: thread.squire != null, menu: squireTrackMenu.state }
                : null,
            }),
            position,
            source,
          ),
        );
        if (clicked._tag === "Failure" || clicked.value === null) return;
        if (
          threadActionRequiresOperate(clicked.value) &&
          !checkThreadOperations([thread], isThreadTriageAction(clicked.value))
        )
          return;
        if (squireTrack.handleThreadMenu(squireTrackMenu, clicked.value)) return;
        if (clicked.value?.startsWith("snooze:")) {
          const preset =
            clicked.value === "snooze:custom"
              ? await requestCustomSnooze()
              : pickSnoozePreset(
                  snoozePresets,
                  clicked.value.slice("snooze:".length),
                  timestampFormat,
                  thread.environmentId,
                );
          if (preset) attemptSnooze(threadRef, preset);
          return;
        }
        switch (clicked.value) {
          case "filter-by-project":
            if (threadProjectGroup) {
              setProjectScopeKeys(
                projectScopeKeys.includes(threadProjectGroup.projectKey)
                  ? []
                  : [threadProjectGroup.projectKey],
              );
            }
            return;
          case "project-settings":
            if (threadProjectGroup)
              openProjectSettings(threadProjectGroup, {
                environmentId: threadRef.environmentId,
                projectId: thread.projectId,
              });
            return;
          case "new-thread-on-branch": {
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
                  description: thrownErrorMessage(error, m) ?? gt("An error occurred."),
                }),
              );
            }
            return;
          }
          case "fork":
            // Toasts its own block reason / failure; nothing to report here.
            await forkThreadAtLatestTurn(threadRef);
            return;
          case "settle":
            attemptSettle(threadRef);
            return;
          case "unsettle":
            attemptUnsettle(threadRef);
            return;
          case "unsnooze":
            attemptUnsnooze(threadRef);
            return;
          case "pin":
            attemptPin(threadRef);
            return;
          case "unpin":
            attemptUnpin(threadRef);
            return;
          case "turn-into-project": {
            const result = await turnThreadIntoProject(threadRef);
            if (result._tag === "Success") {
              toastManager.add({
                type: "success",
                title: gt("Project created"),
                description: thread.title,
              });
            } else if (!isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt("Could not turn thread into a project"),
                  description: thrownErrorMessage(error, m) ?? gt("An error occurred."),
                }),
              );
            }
            return;
          }
          case "auto-settle:enabled":
          case "auto-settle:disabled": {
            const result = await setThreadAutoSettle(
              threadRef,
              clicked.value === "auto-settle:enabled",
            );
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt("Failed to update auto-settle"),
                  description: thrownErrorMessage(error, m) ?? gt("An error occurred."),
                }),
              );
            }
            return;
          }
          case "rename":
            startThreadRename(threadRef, thread.title);
            return;
          case "share-guest":
            openGuestShareDialog(threadRef);
            return;
          case "regenerate-title": {
            if (isRegeneratingTitle) return;
            const toast = titleRegenerationToast([
              await regenerateThreadTitle({
                environmentId: threadRef.environmentId,
                input: { threadId: threadRef.threadId },
              }),
            ]);
            if (toast) toastManager.add(toast);
            return;
          }
          case "mark-unread":
            markThreadUnread(threadRef);
            return;
          case "copy-path":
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
          case "copy-branch":
            if (thread.branch) {
              copyBranchToClipboard(thread.branch, { branch: thread.branch });
            }
            return;
          case "copy-thread":
            void copyThreadReference(
              threadChipCopyTarget(threadRef, thread.title, configuredHostedAppUrl(), m),
            );
            return;
          case "copy-thread-id":
            copyThreadIdToClipboard(thread.id, { threadId: thread.id });
            return;
          case "archive": {
            if (confirmThreadArchive) {
              const confirmed = await settlePromise(() =>
                api.dialogs.confirm(gt('Archive thread "{title}"?', { title: thread.title })),
              );
              if (confirmed._tag === "Failure" || !confirmed.value) return;
            }
            let didArchive = false;
            const result = await archiveThread(threadRef, {
              onArchived: () => {
                didArchive = true;
              },
            });
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: didArchive
                    ? gt("Thread archived, but navigation failed")
                    : gt("Failed to archive thread"),
                  description: thrownErrorMessage(error, m) ?? gt("An error occurred."),
                }),
              );
              return;
            }
            return;
          }
          case "delete": {
            if (confirmThreadDelete) {
              const confirmed = await settlePromise(() =>
                api.dialogs.confirm(
                  [
                    gt('Delete thread "{title}"?', { title: thread.title }),
                    gt("This permanently clears conversation history for this thread."),
                  ].join("\n"),
                  { variant: "destructive" },
                ),
              );
              if (confirmed._tag === "Failure" || !confirmed.value) return;
            }
            const result = await deleteThread(threadRef);
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt("Failed to delete thread"),
                  description: thrownErrorMessage(error, m) ?? gt("An error occurred."),
                }),
              );
              return;
            }
            return;
          }
          default:
            return;
        }
      })();
    },
  );
  const handleSearchResultContextMenu = useStableCallback(
    (threadRef: ScopedThreadRef, position: { x: number; y: number }, source: ContextMenuSource) =>
      handleThreadContextMenu(threadRef, position, source, true),
  );

  // Stave space rows offer Archive straight from the sidebar, through the
  // same single confirmation space settings opens.
  const [spaceConfirmation, setSpaceConfirmation] = useState<
    | (StaveSpaceConfirmation & {
        environmentId: EnvironmentId;
        projectId: string;
      })
    | null
  >(null);
  const landAfterStaveArchive = useStaveArchiveLanding();
  const handleProjectHeaderContextMenu = (
    event: ReactMouseEvent,
    project: SidebarProjectSnapshot,
  ) => {
    const entries = project.memberProjects.flatMap((member) => {
      const entry = readStaveSpaceLifecycleMenuEntry(member);
      return entry ? [{ member, entry }] : [];
    });
    // A plain project's header has no other menu, so Track alone opens one.
    const squireMenus = project.memberProjects.flatMap((member) => {
      const menu = readSquireContainerTrackMenu(
        member.environmentId,
        squireContainerTarget(member),
      );
      const items = menu ? buildSquireTrackMenuItems(menu.state, m) : [];
      return menu && items.length > 0 ? [{ member, menu, items }] : [];
    });
    if (entries.length === 0 && squireMenus.length === 0) return;
    event.preventDefault();
    const position = { x: event.clientX, y: event.clientY };
    const source = contextMenuSourceOf(event);
    void (async () => {
      const api = readLocalApi();
      if (!api) return;
      // Several checkouts each track separately, in their own environment's Squires.
      const squireItems: ContextMenuItem[] =
        squireMenus.length === 1
          ? squireMenus[0]!.items.map((item) => ({ ...item, id: `squire:0|${item.id}` }))
          : squireMenus.map(({ member, items }, index) => ({
              id: `squire:${index}`,
              label: member.environmentLabel ?? member.workspaceRoot,
              icon: "eye",
              children: items.map((item) => ({
                ...item,
                id: `squire:${index}|${item.id}`,
                ...(item.children
                  ? {
                      children: item.children.map((child) => ({
                        ...child,
                        id: `squire:${index}|${child.id}`,
                      })),
                    }
                  : {}),
              })),
            }));
      const items: ContextMenuItem[] = [
        ...(entries.length > 0
          ? [{ id: "settings", label: gt("Space settings"), icon: "settings" }]
          : []),
        ...entries.map(({ member, entry }, index) => ({
          id: `lifecycle:${index}`,
          label:
            entries.length > 1
              ? `${entry.title} (${member.environmentLabel ?? member.workspaceRoot})`
              : entry.title,
          icon: "archive",
          disabled: entry.disabled,
          ...(index === 0 ? { separatorBefore: true } : {}),
        })),
        ...squireItems.map((item, index) =>
          index === 0 && entries.length > 0 ? { ...item, separatorBefore: true } : item,
        ),
      ];
      const clicked = await settlePromise(() => api.contextMenu.show(items, position, source));
      if (clicked._tag === "Failure" || !clicked.value) return;
      const squireClick = /^squire:(\d+)\|(.+)$/.exec(clicked.value);
      if (squireClick) {
        const chosen: SquireContainerTrackMenu | null =
          squireMenus[Number(squireClick[1])]?.menu ?? null;
        squireTrack.handleContainerMenu(chosen, squireClick[2]!);
        return;
      }
      if (clicked.value === "settings") {
        openProjectSettings(project);
        return;
      }
      const chosen = entries[Number(clicked.value.slice("lifecycle:".length))];
      if (!chosen || chosen.entry.disabled) return;
      setSpaceConfirmation({
        title: chosen.entry.title,
        operation: chosen.entry.operation,
        sagaId: chosen.entry.sagaId,
        environmentId: chosen.member.environmentId,
        projectId: chosen.member.id,
      });
    })();
  };
  // An archived space leaves the sidebar, so leave a route inside it for the
  // saga it left, or home (as settings does). Runs on the operation's
  // success; the dialog then closes itself. The route's thread is read from
  // the store: the sidebar's own list no longer holds an archived space's threads.
  const handleSpaceConfirmationFinished = () => {
    if (spaceConfirmation?.operation.kind !== "archiveSpace") return;
    const route = readRouteTarget(router);
    const location =
      route?.kind === "server"
        ? readThreadShell(route.threadRef)
        : route?.kind === "draft"
          ? useComposerDraftStore.getState().getDraftSession(route.draftId)
          : null;
    if (
      location?.environmentId !== spaceConfirmation.environmentId ||
      location.projectId !== spaceConfirmation.projectId
    )
      return;
    landAfterStaveArchive(spaceConfirmation);
  };

  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- subscribes to window keydown for thread navigation shortcuts using the current thread list
  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (sidebarMode === "apps") return; // AppsSidebar walks its own rows.
      if (event.defaultPrevented || event.repeat || isCommandPaletteOpen() || isModelPickerOpen()) {
        return;
      }
      const command = resolveShortcutCommand(event, keybindings, {
        platform: navigator.platform,
        context: threadShortcutContext(routeThreadRef),
      });
      const navigateToRowKey = (targetRowKey: string | null) => {
        if (!targetRowKey) return false;
        const targetDraftId = draftIdByRowKey.get(targetRowKey);
        const targetThread = threadByKey.get(targetRowKey);
        if (targetDraftId === undefined && !targetThread) return false;
        event.preventDefault();
        event.stopPropagation();
        if (targetDraftId !== undefined) navigateToDraft(targetDraftId);
        else if (targetThread)
          navigateToThread(scopeThreadRef(targetThread.environmentId, targetThread.id));
        return true;
      };
      const traversalDirection = threadTraversalDirectionFromCommand(command);
      if (traversalDirection !== null) {
        navigateToRowKey(
          resolveAdjacentThreadId({
            threadIds: orderedRowKeys,
            currentThreadId: routeRowKey,
            direction: traversalDirection,
          }),
        );
        return;
      }
      const jumpIndex = threadJumpIndexFromCommand(command ?? "");
      if (jumpIndex === null) return;
      navigateToRowKey(orderedRowKeys[jumpIndex] ?? null);
    };
    window.addEventListener("keydown", onWindowKeyDown);
    return () => window.removeEventListener("keydown", onWindowKeyDown);
  }, [
    draftIdByRowKey,
    keybindings,
    navigateToDraft,
    navigateToThread,
    orderedRowKeys,
    routeRowKey,
    routeThreadRef,
    sidebarMode,
    threadByKey,
  ]);

  const showJumpHints = useThreadJumpHintsVisible(keybindings, routeThreadRef);
  const draftJumpLabelById = showJumpHints
    ? new Map(
        listedDraftIds.flatMap((id) => {
          const label = jumpLabelByKey.get(`draft:${id}`);
          return label ? [[id, label] as const] : [];
        }),
      )
    : null;

  const handleNewThreadClick = (event?: ReactMouseEvent) => {
    if (sidebarMode === "apps") {
      if (isMobile) setOpenMobile(false);
      if (appsNewThreadTarget !== null) void handleNewThread(appsNewThreadTarget);
      return;
    }
    const scopedProjectRef = resolveScopedNewThreadProjectRef({
      shiftKey: event?.shiftKey ?? false,
      // The folder sidebar's header button always opens the picker.
      scopedProjectGroups: boringFoldersEnabled ? [] : scopedProjectGroups,
      viewed: newThreadContext.activeThread ?? newThreadContext.activeDraftThread,
    });
    if (scopedProjectRef) {
      if (isMobile) setOpenMobile(false);
      void handleNewThread(scopedProjectRef);
      return;
    }
    if (
      legacySidebarEnabled ||
      shouldCreateNewThreadInCurrentProject(
        event?.shiftKey ?? false,
        scopeGroups.length,
        projectGroups.length,
      )
    ) {
      if (isMobile) setOpenMobile(false);
      // With no current or open project, such as when every project is archived, pick one.
      void startNewThreadFromContext({
        activeDraftThread: newThreadContext.activeDraftThread,
        activeThread: newThreadContext.activeThread ?? undefined,
        defaultProjectRef: newThreadContext.defaultProjectRef,
        handleNewThread,
      }).then((started) => {
        if (!started) openCommandPalette({ open: "new-thread-in" });
      });
      return;
    }
    if (isMobile) setOpenMobile(false);
    openCommandPalette({ open: "new-thread-in" });
  };

  const newThreadShortcutLabel =
    shortcutLabelForCommand(keybindings, "chat.new") ??
    (shouldCreateNewThreadInCurrentProject(false, scopeGroups.length, projectGroups.length)
      ? shortcutLabelForCommand(keybindings, "chat.newLocal")
      : undefined);
  const newThreadInProjectShortcutLabel = shortcutLabelForCommand(keybindings, "chat.newLocal");
  return (
    <SidebarFolderDrop>
      <SidebarChromeHeader isElectron={isElectron} />
      <SidebarContent
        ref={sidebarContentRef}
        className="min-h-full"
        fixedHeader={
          <SidebarGroup className="z-[1]">
            <SidebarThreadHeader
              modeSwitch={<AppsModeSwitch />}
              showScopeRow={sidebarMode === "projects" && projectGroups.length > 0}
              scopePicker={
                <Combobox
                  items={projectScopeItems}
                  filteredItems={filteredProjectScopeItems}
                  autoHighlight
                  itemToStringLabel={(item) => item.label}
                  isItemEqualToValue={(a, b) => a.value === b.value}
                  open={projectScopeMenuState.open}
                  onOpenChange={(open, eventDetails) => {
                    if (eventDetails.isCanceled) return;
                    if (open) suppressNextScopeChangeRef.current = false;
                    dispatchProjectScopeMenu({ type: "open-changed", open });
                  }}
                  onItemHighlighted={(item) => {
                    highlightedProjectScopeKeyRef.current = item?.value ?? null;
                  }}
                  value={selectedProjectScopeItem}
                  onValueChange={(item, eventDetails) => {
                    if (suppressNextScopeChangeRef.current) {
                      suppressNextScopeChangeRef.current = false;
                      return;
                    }
                    if (!item) return;
                    if (item.value === "all") {
                      setProjectScopeKeys([]);
                    } else if (
                      eventDetails.event instanceof MouseEvent &&
                      eventDetails.event.shiftKey
                    ) {
                      // Canceling skips Base UI's commit, which would freeze the search query, and its close.
                      eventDetails.cancel();
                      toggleProjectScopeKey(item.value);
                    } else {
                      setProjectScopeKeys([item.value]);
                    }
                  }}
                >
                  <ComboboxTrigger
                    render={
                      <SidebarScopeTrigger
                        kind="projects"
                        selectedLabel={
                          scopedProjectGroups.length > 0
                            ? scopedProjectGroups.map((project) => project.displayName).join(", ")
                            : null
                        }
                        icon={
                          scopedProjectGroups.length > 1 ? (
                            <span className="flex shrink-0">
                              {scopedProjectGroups.slice(0, 2).map((project, index) => (
                                <span
                                  key={project.projectKey}
                                  className={
                                    index === 0
                                      ? "flex"
                                      : "-ml-1 flex rounded-[25%] bg-sidebar ring-2 ring-sidebar"
                                  }
                                >
                                  <ProjectFavicon project={project} className="size-3.5" />
                                </span>
                              ))}
                            </span>
                          ) : scopedProjectGroups[0] ? (
                            <ProjectFavicon
                              project={scopedProjectGroups[0]}
                              className="size-4 shrink-0"
                            />
                          ) : undefined
                        }
                      />
                    }
                  />
                  {/* Refocusing the trigger after a pointer close shows its focus ring and opens its tooltip. */}
                  <ComboboxPopup
                    align="start"
                    collisionAvoidance={{ side: "flip", align: "shift" }}
                    className="w-[min(18rem,var(--available-width))] overflow-hidden"
                    finalFocus={(closeType) => closeType === "keyboard"}
                    render={<TooltipScrollDismissArea holdPositionOnExit />}
                  >
                    <ComboboxSearchInput
                      aria-label={gt("Search projects")}
                      placeholder={gt("Search projects...")}
                      value={projectScopeMenuState.query}
                      onKeyDown={(event) => {
                        if (
                          event.defaultPrevented ||
                          event.nativeEvent.isComposing ||
                          event.keyCode === 229
                        ) {
                          return;
                        }
                        const scopeKey = highlightedProjectScopeKeyRef.current;
                        const project = scopeKey ? projectGroupByScopeKey.get(scopeKey) : null;
                        // The thread pin shortcut pins the highlighted project here.
                        if (
                          project &&
                          canPinProject(project) &&
                          isProjectPinShortcut(event, keybindings)
                        ) {
                          event.preventDefault();
                          event.stopPropagation();
                          toggleProjectGroupPin(project);
                          return;
                        }
                        if (event.ctrlKey || event.altKey || event.metaKey) return;
                        if (event.shiftKey && event.key === "Enter") {
                          if (!project) return;
                          event.preventDefault();
                          toggleProjectScopeKey(project.projectKey);
                          return;
                        }
                        if (
                          event.key !== "ContextMenu" &&
                          !(event.shiftKey && event.key === "F10")
                        ) {
                          return;
                        }
                        if (project) handleProjectSettings(event, project);
                      }}
                      onChange={(event) =>
                        dispatchProjectScopeMenu({
                          type: "query-changed",
                          query: event.target.value,
                        })
                      }
                    />
                    <ComboboxEmpty>
                      <T>No matching projects.</T>
                    </ComboboxEmpty>
                    <ComboboxList aria-multiselectable>
                      {(item: (typeof projectScopeItems)[number]) => {
                        const project = projectGroupByScopeKey.get(item.value) ?? null;
                        const isSelected = project
                          ? projectScopeKeys.includes(item.value)
                          : projectScopeKeys.length === 0;
                        return (
                          <ComboboxItem
                            key={item.value}
                            hideIndicator
                            value={item}
                            aria-selected={isSelected}
                            // The icon badge marks selection; Base UI's single value would shade one row.
                            data-selected={undefined}
                            onContextMenu={(event) => {
                              if (project) handleProjectSettings(event, project);
                            }}
                          >
                            <ProjectScopeRowIcon isSelected={isSelected}>
                              {project ? (
                                <ProjectFavicon project={project} className="size-4 shrink-0" />
                              ) : (
                                <FolderIcon className="size-4 shrink-0" />
                              )}
                            </ProjectScopeRowIcon>
                            <span className="min-w-0 truncate text-sm">{item.label}</span>
                            {project ? (
                              <StaveLifecycleBadge
                                notices={project.memberProjects.map((member) => member.notice)}
                              />
                            ) : null}
                            {project && showProjectEnvironments ? (
                              <ProjectEnvironmentBadge
                                group={project}
                                primaryEnvironmentId={primaryEnvironmentId}
                                machineByEnvironmentId={environmentMachineById}
                              />
                            ) : null}
                            {project ? (
                              <ProjectRowActions
                                pin={
                                  canPinProject(project) ? (
                                    <ProjectPinButton
                                      name={project.displayName}
                                      pinned={project.pinned}
                                      shortcutLabel={shortcutLabelForCommand(
                                        keybindings,
                                        "thread.pin",
                                      )}
                                      onToggle={() => toggleProjectGroupPin(project)}
                                    />
                                  ) : null
                                }
                                settings={
                                  <Button
                                    size="icon-xs"
                                    variant="ghost-muted"
                                    tabIndex={-1}
                                    aria-hidden="true"
                                    title={gt("Project settings for {project}", {
                                      project: project.displayName,
                                    })}
                                    onPointerDown={(event) => event.stopPropagation()}
                                    onClick={(event) => {
                                      void handleProjectSettings(event, project);
                                    }}
                                  >
                                    <SettingsIcon className="size-3.5" />
                                  </Button>
                                }
                              />
                            ) : (
                              // Keeps "All projects" as tall as the project rows.
                              <span className="ml-auto size-7 shrink-0 sm:size-6" />
                            )}
                          </ComboboxItem>
                        );
                      }}
                    </ComboboxList>
                  </ComboboxPopup>
                </Combobox>
              }
              onScopeAdd={openAddProjectCommandPalette}
              onNewThread={handleNewThreadClick}
              newThreadDisabled={
                sidebarMode === "apps" ? appsNewThreadTarget === null : projects.length === 0
              }
              newThreadShortcutLabel={newThreadShortcutLabel}
              newThreadInProjectShortcutLabel={newThreadInProjectShortcutLabel}
              showNewThreadInProjectHint={
                sidebarMode === "projects" &&
                !legacySidebarEnabled &&
                !shouldCreateNewThreadInCurrentProject(
                  false,
                  scopeGroups.length,
                  projectGroups.length,
                )
              }
              searchInputRef={threadSearchInputRef}
              searchQuery={threadSearchQuery}
              onSearchQueryChange={(value) => {
                setThreadSearchQuery(value);
                setSearchHighlightKey(null);
              }}
              onSearchKeyDown={handleThreadSearchKeyDown}
              isSearching={isSearchingThreads}
              searchResultCount={threadSearchResults.length}
              activeSearchResultIndex={activeSearchResultIndex}
              onClearSearch={clearThreadSearch}
            />
          </SidebarGroup>
        }
      >
        <SidebarGroup className="flex-1" role="presentation">
          {isSearchingThreads ? (
            threadSearchResults.length > 0 ? (
              <TooltipProvider
                key="sidebar-thread-search-tooltips-150"
                delay={150}
                closeDelay={0}
                timeout={400}
              >
                <SidebarContextDragList
                  titleOf={(key) =>
                    threadSearchResults
                      .find(
                        (thread) =>
                          scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === key,
                      )
                      ?.title.trim() || gt("Thread")
                  }
                  id="sidebar-thread-search-results"
                  role="listbox"
                  aria-label={gt("Thread search results")}
                  className="flex flex-col gap-px"
                >
                  {threadSearchResults.map((thread, index) => {
                    const threadKey = scopedThreadKey(
                      scopeThreadRef(thread.environmentId, thread.id),
                    );
                    return (
                      <SidebarSearchResultRow
                        isSettled={settledThreadKeys.has(threadKey)}
                        key={threadKey}
                        thread={thread}
                        project={
                          projectByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null
                        }
                        projectDisplayName={
                          projectDisplayNameByKey.get(
                            `${thread.environmentId}:${thread.projectId}`,
                          ) ?? null
                        }
                        environmentLabel={environmentLabelById.get(thread.environmentId) ?? null}
                        environmentMachine={
                          environmentMachineById.get(thread.environmentId) ?? "server"
                        }
                        providerEntryByInstanceId={
                          providerEntriesByEnvironment.get(thread.environmentId) ??
                          EMPTY_PROVIDER_ENTRIES
                        }
                        isHighlighted={activeSearchResultIndex === index}
                        isRouteActive={routeRowThreadKey === threadKey}
                        resultId={threadSearchResultId(index)}
                        searchMatch={
                          threadSearchMatchByKey.get(
                            threadSearchMatchKey({
                              environmentId: thread.environmentId,
                              threadId: thread.id,
                            }),
                          ) ?? null
                        }
                        searchQuery={threadSearchQuery}
                        searchMatchQuery={threadSearch.query}
                        onHighlight={() => setActiveSearchResultIndex(index)}
                        onSelect={() => selectThreadSearchResult(thread)}
                        onContextMenu={handleSearchResultContextMenu}
                        onFileDropThreads={handleThreadFileDrop}
                      />
                    );
                  })}
                </SidebarContextDragList>
              </TooltipProvider>
            ) : (
              <p
                role="status"
                className="px-2 py-6 text-center text-xs text-sidebar-muted-foreground"
              >
                {threadSearch.isPending
                  ? gt("Searching thread messages…")
                  : threadSearch.failed
                    ? gt("Couldn't search thread messages")
                    : gt("No threads found")}
              </p>
            )
          ) : null}
          <SquiresSidebarGroup isSearching={isSearchingThreads} />
          {!isSearchingThreads && sidebarMode === "apps" ? <AppsSidebar /> : null}
          {/* A scope can hide every active thread; say so even when its project still has settled ones. */}
          {!isSearchingThreads &&
          sidebarMode === "projects" &&
          !hasProjectFolders &&
          visibleDraftSessionCount === 0 &&
          pinnedThreads.length +
            activeThreads.length +
            workingThreads.length +
            snoozedThreads.length ===
            0 &&
          (settledCount === 0 || scopedProjectGroups.length > 0) ? (
            <div className="flex flex-col items-center gap-2 px-2 py-6 text-center text-xs text-muted-foreground/60">
              {projects.length === 0 ? (
                <>
                  <span>
                    <T>No projects yet</T>
                  </span>
                  <button
                    type="button"
                    onClick={openAddProjectCommandPalette}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    <PlusIcon className="-mx-0.5 size-3" />
                    <T>Add project</T>
                  </button>
                </>
              ) : scopedProjectGroups.length > 0 ? (
                <>
                  <span>
                    {settledCount > 0
                      ? scopedProjectGroups.length > 1
                        ? gt("No active threads in these projects")
                        : gt("No active threads in {project}", {
                            project: scopedProjectGroups[0]!.displayName,
                          })
                      : scopedProjectGroups.length > 1
                        ? gt("No threads in these projects yet")
                        : gt("No threads in {project} yet", {
                            project: scopedProjectGroups[0]!.displayName,
                          })}
                  </span>
                  <button
                    type="button"
                    onClick={() => setProjectScopeKeys([])}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    <T>Show all projects</T>
                  </button>
                </>
              ) : (
                <T>No threads yet</T>
              )}
            </div>
          ) : null}
          {!isSearchingThreads && sidebarMode === "projects" ? (
            <TooltipProvider
              key="sidebar-thread-tooltips-150"
              delay={150}
              closeDelay={0}
              timeout={400}
            >
              <SidebarSegments
                view={sidebarSegments}
                orderedThreads={orderedThreads}
                orderedPinnedThreads={orderedPinnedThreads}
                // Arrows move between rows and Tab reaches every row. Presentation flattens
                // VoiceOver's list boundary; account lists keep their bar as the label.
                ref={attachSidebarTree}
                role="presentation"
                className={cn(
                  "flex flex-col gap-px",
                  actionSweep !== null && "**:pointer-events-none",
                  // One flat list grows to the sidebar's height so its shelves
                  // can sit at the bottom when the inbox is sparse.
                  sidebarSegments.segments === null &&
                    !nestSagaProjects &&
                    pinnedThreads.length +
                      activeThreads.length +
                      workingThreads.length +
                      snoozedThreads.length +
                      settledCount >
                      0 &&
                    "flex-1",
                )}
              >
                {(segment) => {
                  const { pinnedThreads, orderedPinnedThreads, activeThreads } = segment;
                  const { workingThreads, snoozedThreads, settledThreads } = segment;
                  const { scopedSagaTree } = segment;
                  const { snoozedShelfExpanded, settledShelfExpanded } = segment;
                  const { workingShelfExpanded, toggleWorkingShelf } = segment;
                  const { toggleSnoozedShelf, toggleSettledShelf } = segment;
                  const renderThreadRow = (
                    thread: EnvironmentThreadShell,
                    section: SidebarSection,
                    // The tree row of the project folder this row sits in.
                    folderRow?: string,
                  ) => {
                    const threadKey = scopedThreadKey(
                      scopeThreadRef(thread.environmentId, thread.id),
                    );
                    const isCard =
                      section === "active" || section === "pinned" || section === "working";
                    const rowVariant = folderRow
                      ? folderRowsMultiline
                        ? "folder-multiline"
                        : "folder"
                      : isCard
                        ? "card"
                        : "slim";
                    return (
                      <ScopedSortableThreadRow
                        key={threadKey}
                        thread={thread}
                        // The Working shelf (beta) follows live status: never a drag source.
                        // Operate scope is enforced per row inside ScopedSortableThreadRow.
                        dragDisabled={renamingThreadKey === threadKey || section === "working"}
                      >
                        {(sortable, dropVerb, dragOverPinned) => (
                          <SidebarThreadRow
                            // Keyed per variant so a settling thread cross-fades in
                            // place instead of FLIP-sliding through translucent rows,
                            // where a crossing row reads as text painted over text.
                            key={`${threadKey}:${rowVariant}`}
                            thread={thread}
                            variant={rowVariant}
                            nested={nestSagaProjects}
                            navigationParent={
                              folderRow ??
                              (!nestSagaProjects &&
                              (section === "working" ||
                                section === "snoozed" ||
                                section === "settled")
                                ? `shelf:${section}`
                                : undefined)
                            }
                            variantAction={
                              section === "snoozed"
                                ? "unsnooze"
                                : section === "settled"
                                  ? "unsettle"
                                  : "settle"
                            }
                            settlementSupported={serverConfigs.has(thread.environmentId)}
                            snoozeSupported={serverConfigs.has(thread.environmentId)}
                            pinningSupported={serverConfigs.has(thread.environmentId)}
                            isPinned={thread.pinnedAt != null}
                            sortable={sortable}
                            dropVerb={dropVerb}
                            dragOverPinned={dragOverPinned}
                            sweepAction={
                              actionSweep?.keys.has(threadKey) ? actionSweep.action : null
                            }
                            snoozeWakeLabelText={
                              section === "snoozed" && thread.snoozedUntil != null
                                ? snoozeWakeLabel(thread.snoozedUntil, { now: snoozeNow }, messages)
                                : null
                            }
                            wokeAt={threadWokeAt(thread, { now: snoozeNow })}
                            isActive={routeRowThreadKey === threadKey}
                            revealRef={
                              routeRowThreadKey === threadKey ? revealActiveRow : undefined
                            }
                            isRouteThread={routeThreadKey === threadKey}
                            readOpensPullRequestsInRightPanel={readOpensPullRequestsInRightPanel}
                            jumpLabel={
                              showJumpHints ? (jumpLabelByKey.get(threadKey) ?? null) : null
                            }
                            severalEnvironments={environments.length > 1}
                            environmentLabel={
                              environmentLabelById.get(thread.environmentId) ?? null
                            }
                            environmentMachine={
                              environmentMachineById.get(thread.environmentId) ?? "server"
                            }
                            project={
                              projectByKey.get(`${thread.environmentId}:${thread.projectId}`) ??
                              null
                            }
                            projectDisplayName={
                              projectDisplayNameByKey.get(
                                `${thread.environmentId}:${thread.projectId}`,
                              ) ?? null
                            }
                            providerEntryByInstanceId={
                              providerEntriesByEnvironment.get(thread.environmentId) ??
                              EMPTY_PROVIDER_ENTRIES
                            }
                            timestampFormat={timestampFormat}
                            onThreadClick={handleThreadClick}
                            onThreadActivate={navigateToThread}
                            onStartRename={startThreadRename}
                            onRenameTitleChange={setRenamingTitle}
                            onCommitRename={commitThreadRename}
                            onCancelRename={cancelThreadRename}
                            isRenaming={renamingThreadKey === threadKey}
                            renamingTitle={renamingThreadKey === threadKey ? renamingTitle : ""}
                            onContextMenu={handleThreadContextMenu}
                            canFork={
                              readForkAtLatestTurn(scopeThreadRef(thread.environmentId, thread.id))
                                .blockReason === null
                            }
                            onFork={forkThreadAtLatestTurn}
                            onSettle={attemptSettle}
                            onActionSweepStart={startActionSweep}
                            onUnsettle={attemptUnsettle}
                            onSnooze={attemptSnooze}
                            onUnsnooze={attemptUnsnooze}
                            onUnpin={attemptUnpin}
                            onAcknowledgeWoke={acknowledgeWoke}
                            onFileDropThreads={handleThreadFileDrop}
                          />
                        )}
                      </ScopedSortableThreadRow>
                    );
                  };
                  const renderShelfRows = (
                    rows: readonly EnvironmentThreadShell[],
                    section: "working" | "snoozed" | "settled",
                    expanded: boolean,
                  ) => {
                    const partition = partitionShelfRows(
                      rows,
                      (thread) =>
                        scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) ===
                        shelfRouteThreadKey,
                    );
                    const renderGroup = (group: readonly EnvironmentThreadShell[], key: string) =>
                      group.length ? (
                        <li
                          key={`${section}:${key}`}
                          data-sidebar-motion-skip
                          className="list-none [&:has(>[data-slot=collapsible]:empty)]:hidden"
                        >
                          <SidebarHierarchyPanel open={expanded}>
                            <SidebarMotionList>
                              {group.map((thread) => renderThreadRow(thread, section))}
                            </SidebarMotionList>
                          </SidebarHierarchyPanel>
                        </li>
                      ) : null;
                    // Keep the selected row in its original position and mounted while
                    // the portions on either side fold away.
                    return [
                      renderGroup(partition.before, "before"),
                      partition.current ? renderThreadRow(partition.current, section) : null,
                      renderGroup(partition.after, "after"),
                    ];
                  };
                  if (nestSagaProjects) {
                    const renderNode = (
                      node: (typeof sagaTree)[number],
                      parent: SidebarProjectSnapshot | null = null,
                      ancestorsExpanded = true,
                    ): ReactNode => {
                      const nested = parent !== null;
                      const project = navigationProjectByKey.get(node.group.key);
                      if (!project) return null;
                      const closed = collapsedProjectKeys.has(node.group.key);
                      const matches = (thread: EnvironmentThreadShell) =>
                        node.group.memberProjectRefs.some(
                          (ref) =>
                            ref.environmentId === thread.environmentId &&
                            ref.projectId === thread.projectId,
                        );
                      const settledExpanded =
                        settledByProject.get(node.group.key)?.expanded ?? false;
                      const settledPage = projectSettledPage(
                        settledThreads.filter(matches),
                        {
                          expanded: true,
                          limit:
                            projectSettledShelves[node.group.key]?.limit ??
                            SETTLED_TAIL_INITIAL_COUNT,
                        },
                        shelfRouteThreadKey,
                        SETTLED_TAIL_INITIAL_COUNT,
                      );
                      return (
                        <li
                          key={node.group.key}
                          data-stave-space={project.stave ? "" : undefined}
                          style={sidebarAccountStyle(
                            project.memberProjects.map((member) => member.environmentId),
                          )}
                          className={nested ? "lecturn-hierarchy-branch list-none" : "list-none"}
                        >
                          <div
                            data-thread-selection-safe
                            className="lecturn-project-header flex items-center gap-1 pt-2"
                            onContextMenu={(event) =>
                              handleProjectHeaderContextMenu(event, project)
                            }
                          >
                            <button
                              type="button"
                              data-lecturn-hover
                              className="rounded p-1 text-muted-foreground hover:bg-sidebar-row-hover"
                              aria-label={
                                closed
                                  ? gt("Expand {project}", { project: project.displayName })
                                  : gt("Collapse {project}", { project: project.displayName })
                              }
                              aria-expanded={!closed}
                              onClick={() => toggleProject(node.group.key)}
                            >
                              <ChevronDownIcon
                                className={cn(
                                  "lecturn-hierarchy-chevron size-3.5",
                                  closed && "-rotate-90",
                                )}
                              />
                            </button>
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  <button
                                    type="button"
                                    data-lecturn-hover
                                    className={cn(
                                      "flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-left text-xs font-medium",
                                      project.stave?.isSaga
                                        ? "text-primary"
                                        : "text-sidebar-foreground",
                                    )}
                                    onClick={() => {
                                      if (project.stave?.isSaga) {
                                        if (isMobile) setOpenMobile(false);
                                        void router.navigate({
                                          to: "/sagas/$environmentId/$projectId",
                                          params: {
                                            environmentId: project.environmentId,
                                            projectId: project.id,
                                          },
                                          search: { view: "board" },
                                        });
                                      } else toggleProject(node.group.key);
                                    }}
                                  >
                                    {project.stave ? (
                                      <StaveIcon
                                        role="img"
                                        aria-label={
                                          project.stave.isSaga
                                            ? gt("Stave saga")
                                            : gt("Stave space")
                                        }
                                        className="size-4 shrink-0 text-primary"
                                      />
                                    ) : null}
                                    {!project.stave ||
                                    project.projectIcon ||
                                    project.faviconPath ? (
                                      <ProjectFavicon
                                        project={project}
                                        className="size-4 shrink-0"
                                      />
                                    ) : null}
                                    <span className="min-w-0 truncate">
                                      <span
                                        className={
                                          project.stave?.isSaga ? "lecturn-saga-sheen" : undefined
                                        }
                                      >
                                        {project.displayName}
                                      </span>
                                      {project.stave ? (
                                        <span className="ml-1 text-3xs font-normal text-muted-foreground">
                                          ·{" "}
                                          {environmentLabelById.get(project.environmentId) ??
                                            project.environmentId}
                                        </span>
                                      ) : null}
                                    </span>
                                  </button>
                                }
                              />
                              <TooltipPopup side="right">
                                {project.stave ? (
                                  <p>
                                    {project.stave.isSaga ? gt("Stave saga") : gt("Stave space")}
                                  </p>
                                ) : null}
                                <p>
                                  {environmentLabelById.get(project.environmentId) ??
                                    project.environmentId}
                                </p>
                                <p className="max-w-80 break-all text-xs">
                                  {project.workspaceRoot}
                                </p>
                              </TooltipPopup>
                            </Tooltip>
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  <button
                                    type="button"
                                    data-lecturn-hover
                                    className="rounded px-1 text-xs text-muted-foreground hover:bg-sidebar-row-hover"
                                    aria-label={gt("New thread in {project}", {
                                      project: project.displayName,
                                    })}
                                    onClick={() => startThreadInProjectFolder(project)}
                                  >
                                    <PlusIcon className="size-3.5" />
                                  </button>
                                }
                              />
                              <TooltipPopup>
                                <T>
                                  New conversation in <Var>{project.displayName}</Var>. Starts when
                                  you send a message.
                                </T>
                              </TooltipPopup>
                            </Tooltip>
                            {serverConfigs.get(project.environmentId)?.environment.capabilities
                              .threadDecisions === true ? (
                              <Tooltip>
                                <TooltipTrigger
                                  render={
                                    <button
                                      type="button"
                                      data-lecturn-hover
                                      className="rounded px-1 text-xs text-muted-foreground hover:bg-sidebar-row-hover"
                                      aria-label={gt("Decisions for {project}", {
                                        project: project.displayName,
                                      })}
                                      onClick={() =>
                                        void router.navigate({
                                          to: "/decisions/$environmentId/$projectId",
                                          params: {
                                            environmentId: project.environmentId,
                                            projectId: project.id,
                                          },
                                        })
                                      }
                                    >
                                      D
                                    </button>
                                  }
                                />
                                <TooltipPopup>
                                  <T>Project decisions</T>
                                </TooltipPopup>
                              </Tooltip>
                            ) : null}
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  <button
                                    type="button"
                                    data-lecturn-hover
                                    className="rounded px-1 text-xs text-muted-foreground hover:bg-sidebar-row-hover"
                                    aria-label={gt("Settings for {project}", {
                                      project: project.displayName,
                                    })}
                                    onClick={() => openProjectSettings(project)}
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
                          <SidebarHierarchyPanel open={!closed}>
                            <ul className="flex flex-col">
                              <SidebarDragScope
                                reservedKeys={reservedThreadOrderKeys}
                                actions={threadActions}
                                lists={{
                                  pinned: orderedPinnedThreads.filter(matches),
                                  active: activeThreads.filter(matches),
                                  working: workingThreads.filter(matches),
                                  snoozed: snoozedThreads.filter(matches),
                                  settled: settledThreads.filter(matches),
                                }}
                                enabled={
                                  ancestorsExpanded &&
                                  !closed &&
                                  !("collapsed" in segment && segment.collapsed)
                                }
                                retainCurrentSettled={false}
                                workingExpanded={workingShelfExpanded}
                                {...(workingShelfEnabled ? { sortInbox: sortInboxForSidebar } : {})}
                                snoozedExpanded={snoozedShelfExpanded}
                                settledExpanded={settledExpanded}
                                settledLimit={settledPage.limit}
                                routeThreadKey={shelfRouteThreadKey}
                                onSettle={settleFromDrag}
                              >
                                {({ pinned, active, working = [], snoozed, settled }) => {
                                  const olderCount = olderSettledShelf.unloadedCountIn(
                                    nodeOlderSettledScopes(
                                      node.group.memberProjectRefs,
                                      segment.ownsEnvironment,
                                    ),
                                    visibleThreads,
                                  );
                                  if (
                                    !pinned.length &&
                                    !active.length &&
                                    !working.length &&
                                    !snoozed.length &&
                                    !settled.length &&
                                    olderCount === 0
                                  )
                                    return null;
                                  const settledPage = withUnloadedSettled(
                                    projectSettledPage(
                                      settled,
                                      {
                                        expanded: true,
                                        limit:
                                          projectSettledShelves[node.group.key]?.limit ??
                                          SETTLED_TAIL_INITIAL_COUNT,
                                      },
                                      shelfRouteThreadKey,
                                      SETTLED_TAIL_INITIAL_COUNT,
                                    ),
                                    olderCount,
                                  );
                                  return (
                                    <>
                                      <li className="lecturn-hierarchy-conversations list-none">
                                        <SidebarMotionList>
                                          <SidebarDragBoundary
                                            marker="pinned-header"
                                            label={gt("Pinned", { $context: "sidebar section" })}
                                          />
                                          {pinned.map((thread) =>
                                            renderThreadRow(thread, "pinned"),
                                          )}
                                          <SidebarDragBoundary
                                            marker="pinned-divider"
                                            label={gt("Active", { $context: "sidebar section" })}
                                          />
                                          <SidebarDragBoundary
                                            marker="active-placeholder"
                                            label={gt("Active", { $context: "sidebar section" })}
                                          />
                                          {active.map((thread) =>
                                            renderThreadRow(thread, "active"),
                                          )}
                                          {working.length ? (
                                            <SidebarDragBoundary
                                              marker="working-header"
                                              label={gt("Working", { $context: "sidebar section" })}
                                            />
                                          ) : null}
                                          {working.map((thread) => {
                                            const key = scopedThreadKey(
                                              scopeThreadRef(thread.environmentId, thread.id),
                                            );
                                            return (
                                              <li
                                                key={key}
                                                data-sidebar-motion-skip
                                                className="list-none [&:has(>[data-slot=collapsible]:empty)]:hidden"
                                              >
                                                <SidebarHierarchyPanel
                                                  open={
                                                    workingShelfExpanded ||
                                                    key === shelfRouteThreadKey
                                                  }
                                                >
                                                  <SidebarMotionList>
                                                    {renderThreadRow(thread, "working")}
                                                  </SidebarMotionList>
                                                </SidebarHierarchyPanel>
                                              </li>
                                            );
                                          })}
                                          {snoozed.length ? (
                                            <SidebarDragBoundary
                                              marker="snoozed-header"
                                              label={gt("Snoozed", { $context: "sidebar section" })}
                                            />
                                          ) : null}
                                          {snoozed.map((thread) => {
                                            const key = scopedThreadKey(
                                              scopeThreadRef(thread.environmentId, thread.id),
                                            );
                                            return (
                                              <li
                                                key={key}
                                                data-sidebar-motion-skip
                                                className="list-none [&:has(>[data-slot=collapsible]:empty)]:hidden"
                                              >
                                                <SidebarHierarchyPanel
                                                  open={
                                                    snoozedShelfExpanded ||
                                                    key === shelfRouteThreadKey
                                                  }
                                                >
                                                  <SidebarMotionList>
                                                    {renderThreadRow(thread, "snoozed")}
                                                  </SidebarMotionList>
                                                </SidebarHierarchyPanel>
                                              </li>
                                            );
                                          })}
                                        </SidebarMotionList>
                                      </li>
                                      <SidebarDragBoundary
                                        marker="settled-header"
                                        label={gt("Settled", { $context: "sidebar section" })}
                                        className="lecturn-hierarchy-branch lecturn-hierarchy-settled"
                                      >
                                        <button
                                          type="button"
                                          data-thread-selection-safe
                                          data-lecturn-hover
                                          className="lecturn-settled-label flex w-full items-center gap-1.5 rounded px-1 py-2 text-left text-xs font-medium"
                                          aria-expanded={settledExpanded}
                                          aria-label={gt("Settled threads in {project} ({count})", {
                                            project: project.displayName,
                                            count: settledPage.total,
                                          })}
                                          onClick={() =>
                                            setProjectSettledShelves((old) => ({
                                              ...old,
                                              [node.group.key]: {
                                                expanded: !settledExpanded,
                                                limit: settledPage.limit,
                                              },
                                            }))
                                          }
                                        >
                                          <ChevronDownIcon
                                            aria-hidden
                                            className={cn(
                                              "lecturn-hierarchy-chevron size-3.5",
                                              !settledExpanded && "-rotate-90",
                                            )}
                                          />
                                          <CircleCheckIcon aria-hidden className="size-3.5" />
                                          <T context="sidebar section, count of settled threads">
                                            Settled{" "}
                                            <span className="tabular-nums">
                                              (<Var>{settledPage.total}</Var>)
                                            </span>
                                          </T>
                                        </button>
                                      </SidebarDragBoundary>
                                      <li
                                        data-sidebar-motion-skip
                                        className="lecturn-hierarchy-branch lecturn-hierarchy-settled list-none"
                                      >
                                        <ul>
                                          <SidebarDragBoundary
                                            marker="settled-placeholder"
                                            label={gt("Settled", { $context: "sidebar section" })}
                                          />
                                        </ul>
                                        <SidebarHierarchyPanel open={settledExpanded}>
                                          <ul className="flex flex-col">
                                            <li className="lecturn-hierarchy-conversations list-none">
                                              <SidebarMotionList>
                                                {settledPage.visible.map((thread) =>
                                                  renderThreadRow(thread, "settled"),
                                                )}
                                              </SidebarMotionList>
                                            </li>
                                            {settledPage.hidden > 0 ? (
                                              <li className="list-none pl-7">
                                                <button
                                                  type="button"
                                                  data-thread-selection-safe
                                                  data-lecturn-hover
                                                  className="lecturn-settled-label rounded px-2 py-1 text-xs"
                                                  onClick={() =>
                                                    setProjectSettledShelves((old) => ({
                                                      ...old,
                                                      [node.group.key]: {
                                                        expanded: true,
                                                        limit:
                                                          settledPage.limit +
                                                          SETTLED_TAIL_PAGE_COUNT,
                                                      },
                                                    }))
                                                  }
                                                >
                                                  {gt(
                                                    "{count, plural, one {Show {count} more} other {Show {count} more}}",
                                                    {
                                                      count: Math.min(
                                                        settledPage.hidden,
                                                        SETTLED_TAIL_PAGE_COUNT,
                                                      ),
                                                    },
                                                  )}
                                                </button>
                                              </li>
                                            ) : null}
                                          </ul>
                                        </SidebarHierarchyPanel>
                                      </li>
                                    </>
                                  );
                                }}
                              </SidebarDragScope>
                              {node.children.map((child) =>
                                renderNode(child, project, ancestorsExpanded && !closed),
                              )}
                            </ul>
                          </SidebarHierarchyPanel>
                        </li>
                      );
                    };
                    return (
                      <>
                        <SidebarDraftBlock
                          draftIds={draftIds}
                          routeDraftComposer={routeDraftComposer}
                          terminalLabels={draftTerminalLabels}
                          jumpLabelByDraftId={draftJumpLabelById}
                          projectByKey={projectByKey}
                          projectDisplayNameByKey={projectDisplayNameByKey}
                          routeDraftId={routeDraftIdForRows}
                          onNavigateToDraft={navigateToDraft}
                          onDraftContextMenu={handleDraftContextMenu}
                        />
                        <SidebarProjectsHeading
                          working={{
                            count: workingThreads.length,
                            expanded: workingShelfExpanded,
                            onToggle: toggleWorkingShelf,
                          }}
                          snoozed={{
                            count: snoozedThreads.length,
                            expanded: snoozedShelfExpanded,
                            onToggle: toggleSnoozedShelf,
                          }}
                        />
                        <li className="list-none">
                          <ul>{scopedSagaTree.map((node) => renderNode(node))}</ul>
                        </li>
                      </>
                    );
                  }
                  return (
                    <SidebarDragScope
                      reservedKeys={reservedThreadOrderKeys}
                      actions={threadActions}
                      lists={{
                        pinned: pinnedThreads,
                        active: activeThreads,
                        working: workingThreads,
                        snoozed: snoozedThreads,
                        settled: settledThreads,
                      }}
                      enabled={!("collapsed" in segment && segment.collapsed)}
                      contextOnly={projectFolders !== null}
                      workingExpanded={workingShelfExpanded}
                      {...(workingShelfEnabled ? { sortInbox: sortInboxForSidebar } : {})}
                      snoozedExpanded={snoozedShelfExpanded}
                      settledExpanded={settledShelfExpanded}
                      settledLimit={
                        sidebarSegments.segments?.find(
                          (candidate) => candidate.settledThreads === settledThreads,
                        )?.settledVisibleCount ?? settledVisibleCount
                      }
                      routeThreadKey={shelfRouteThreadKey}
                      onSettle={settleFromDrag}
                    >
                      {({
                        pinned: orderedPinnedThreads,
                        active: activeThreads,
                        working: workingThreads = [],
                        snoozed: snoozedThreads,
                        settled: settledThreads,
                      }) => {
                        const items: ReactNode[] = [
                          <SidebarDraftBlock
                            key="draft-sessions"
                            projectByKey={projectByKey}
                            projectDisplayNameByKey={projectDisplayNameByKey}
                            draftIds={draftIds}
                            routeDraftComposer={routeDraftComposer}
                            terminalLabels={draftTerminalLabels}
                            jumpLabelByDraftId={draftJumpLabelById}
                            routeDraftId={routeDraftIdForRows}
                            onNavigateToDraft={navigateToDraft}
                            onDraftContextMenu={handleDraftContextMenu}
                          />,
                          <SidebarDragBoundary
                            key="pins"
                            marker="pinned-header"
                            label={gt("Pinned", { $context: "sidebar section" })}
                          />,
                          ...orderedPinnedThreads.map((thread) =>
                            renderThreadRow(thread, "pinned"),
                          ),
                        ];
                        const ownsEnvironment = segment.ownsEnvironment ?? OWNS_EVERY_ENVIRONMENT;
                        const segmentFolders = projectFolders?.filter((folder) =>
                          folder.group.memberProjectRefs.some((ref) =>
                            ownsEnvironment(ref.environmentId),
                          ),
                        );
                        if (
                          !orderedPinnedThreads.length &&
                          !activeThreads.length &&
                          !segmentFolders?.length &&
                          !workingThreads.length &&
                          !snoozedThreads.length &&
                          !settledThreads.length
                        )
                          return items[0];
                        items.push(
                          <SidebarDragBoundary
                            key="active"
                            marker="pinned-divider"
                            label={gt("Active", { $context: "sidebar section" })}
                          />,
                        );
                        items.push(
                          <SidebarDragBoundary
                            key="empty-active"
                            marker="active-placeholder"
                            label={gt("Active", { $context: "sidebar section" })}
                          />,
                        );
                        if (segmentFolders === undefined) {
                          for (const thread of activeThreads) {
                            items.push(renderThreadRow(thread, "active"));
                          }
                        }
                        for (const folder of segmentFolders ?? []) {
                          const folderRow = sidebarFolderRowId(folder.group.projectKey);
                          items.push(
                            <SidebarProjectFolderHeader
                              key={`project-folder:${folder.group.projectKey}`}
                              group={folder.group}
                              collapsed={folder.collapsed}
                              hiddenThreads={folder.hiddenThreads}
                              onToggle={toggleProjectFolder}
                              onNewThread={startThreadInProjectFolder}
                              onContextMenu={handleProjectFolderContextMenu}
                            />,
                          );
                          for (const thread of activeThreads) {
                            if (
                              folder.group.memberProjectRefs.some(
                                (ref) =>
                                  ref.environmentId === thread.environmentId &&
                                  ref.projectId === thread.projectId,
                              )
                            ) {
                              items.push(renderThreadRow(thread, "active", folderRow));
                            }
                          }
                        }
                        // Working shelf (beta): busy threads that do not need the
                        // user fold away below the inbox. Live status keeps them
                        // cards; the header carries the count while collapsed.
                        if (workingThreads.length > 0) {
                          items.push(
                            <SidebarDragBoundary
                              marker="working-header"
                              label={gt("Working", { $context: "sidebar section" })}
                              key="working-shelf-header"
                              className="mt-auto list-none"
                            >
                              <button
                                type="button"
                                data-sidebar-row="shelf:working"
                                onClick={toggleWorkingShelf}
                                aria-expanded={workingShelfExpanded}
                                data-testid="sidebar-working-shelf-toggle"
                                className="mb-1 mt-3 flex w-full cursor-pointer items-center gap-2 px-2.5 text-left"
                              >
                                <span className="text-xs font-medium text-sidebar-muted-foreground/60">
                                  {workingShelfExpanded
                                    ? gt("Working", { $context: "sidebar section" })
                                    : gt("Working ({count})", {
                                        count: workingThreads.length,
                                        $context: "sidebar section",
                                      })}
                                </span>
                                <span className="h-px flex-1 bg-sidebar-border/60" />
                                <ChevronDownIcon
                                  aria-hidden
                                  className={cn(
                                    "lecturn-hierarchy-chevron size-3 text-muted-foreground/50",
                                    workingShelfExpanded && "rotate-180",
                                  )}
                                />
                              </button>
                            </SidebarDragBoundary>,
                          );
                          items.push(
                            ...renderShelfRows(workingThreads, "working", workingShelfExpanded),
                          );
                        }
                        // Snoozed shelf: out of the way, never gone. The header (with
                        // its count) renders while anything is snoozed; rows only when
                        // expanded.
                        if (snoozedThreads.length > 0) {
                          items.push(
                            <SidebarDragBoundary
                              marker="snoozed-header"
                              label={gt("Snoozed", { $context: "sidebar section" })}
                              key="snoozed-shelf-header"
                              className={cn("list-none", workingThreads.length === 0 && "mt-auto")}
                            >
                              <button
                                type="button"
                                data-sidebar-row="shelf:snoozed"
                                onClick={toggleSnoozedShelf}
                                aria-expanded={snoozedShelfExpanded}
                                data-testid="sidebar-snoozed-shelf-toggle"
                                className="mb-1 mt-3 flex w-full cursor-pointer items-center gap-2 px-2.5 text-left"
                              >
                                <span className="text-xs font-medium text-sidebar-muted-foreground/60">
                                  {snoozedShelfExpanded
                                    ? gt("Snoozed", { $context: "sidebar section" })
                                    : gt("Snoozed ({count})", {
                                        count: snoozedThreads.length,
                                        $context: "sidebar section",
                                      })}
                                </span>
                                <span className="h-px flex-1 bg-info/20" />
                                <ChevronDownIcon
                                  aria-hidden
                                  className={cn(
                                    "lecturn-hierarchy-chevron size-3 text-info-foreground",
                                    snoozedShelfExpanded && "rotate-180",
                                  )}
                                />
                              </button>
                            </SidebarDragBoundary>,
                          );
                          items.push(
                            ...renderShelfRows(snoozedThreads, "snoozed", snoozedShelfExpanded),
                          );
                        }
                        {
                          items.push(
                            <SidebarDragBoundary
                              marker="settled-header"
                              label={gt("Settled", { $context: "sidebar section" })}
                              key="settled-shelf-header"
                              className={cn(
                                "list-none",
                                workingThreads.length + snoozedThreads.length === 0 && "mt-auto",
                              )}
                            >
                              <button
                                type="button"
                                data-sidebar-row="shelf:settled"
                                onClick={toggleSettledShelf}
                                aria-expanded={settledShelfExpanded}
                                data-testid="sidebar-settled-shelf-toggle"
                                className="mb-1 mt-3 flex w-full cursor-pointer items-center gap-2 px-2.5 text-left"
                              >
                                <span className="text-xs font-medium text-muted-foreground/50">
                                  {settledShelfExpanded
                                    ? gt("Settled", { $context: "sidebar section" })
                                    : gt("Settled ({count})", {
                                        count:
                                          "id" in segment
                                            ? settledThreads.length +
                                              (segment.unloadedSettledCount ?? 0)
                                            : settledCount,
                                        $context: "sidebar section",
                                      })}
                                </span>
                                <span className="h-px flex-1 bg-sidebar-border/60" />
                                <ChevronDownIcon
                                  aria-hidden
                                  className={cn(
                                    "lecturn-hierarchy-chevron size-3 text-muted-foreground/50",
                                    settledShelfExpanded && "rotate-180",
                                  )}
                                />
                              </button>
                            </SidebarDragBoundary>,
                          );
                        }
                        const expandedSettledRows = projectSettledPage(
                          settledThreads,
                          {
                            expanded: true,
                            limit:
                              sidebarSegments.segments?.find(
                                (candidate) =>
                                  candidate.id === ("id" in segment ? segment.id : null),
                              )?.settledVisibleCount ?? settledVisibleCount,
                          },
                          shelfRouteThreadKey,
                          SETTLED_TAIL_INITIAL_COUNT,
                        ).visible;
                        items.push(
                          ...renderShelfRows(expandedSettledRows, "settled", settledShelfExpanded),
                        );
                        items.push(
                          <SidebarDragBoundary
                            key="empty-settled"
                            marker="settled-placeholder"
                            label={gt("Settled", { $context: "sidebar section" })}
                          />,
                        );
                        return (
                          <li className="flex flex-1 list-none flex-col">
                            <SidebarMotionList className="flex-1">{items}</SidebarMotionList>
                          </li>
                        );
                      }}
                    </SidebarDragScope>
                  );
                }}
                {!nestSagaProjects && settledShelfExpanded && hiddenSettledCount > 0 ? (
                  <li className="list-none">
                    <button
                      type="button"
                      data-sidebar-row="settled:more"
                      data-sidebar-parent="shelf:settled"
                      aria-disabled={olderSettledShelf.loading}
                      onClick={() => {
                        if (olderSettledShelf.loading) return;
                        olderSettledShelf.retry();
                        showMoreSettled();
                      }}
                      className="flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left text-sm text-sidebar-muted-foreground/55 hover:bg-sidebar-row-hover hover:text-sidebar-foreground aria-disabled:cursor-default redesign:text-sidebar-muted-foreground"
                    >
                      {/* The New design keeps plus for "add" and uses a chevron to reveal more. */}
                      <PlusIcon aria-hidden className="size-4 shrink-0 redesign:hidden" />
                      <ChevronDownIcon
                        aria-hidden
                        className="hidden size-4 shrink-0 redesign:block"
                      />
                      {olderSettledShelf.loading
                        ? gt("Loading")
                        : olderSettledShelf.failed
                          ? gt("Could not load older threads. Retry")
                          : gt(
                              "{count, plural, one {Show {count} more} other {Show {count} more}}",
                              { count: Math.min(hiddenSettledCount, SETTLED_TAIL_PAGE_COUNT) },
                            )}
                    </button>
                  </li>
                ) : null}
              </SidebarSegments>
            </TooltipProvider>
          ) : null}
        </SidebarGroup>
      </SidebarContent>
      {spaceConfirmation ? (
        <StaveConfirmDialog
          environmentId={spaceConfirmation.environmentId}
          title={spaceConfirmation.title}
          operation={spaceConfirmation.operation}
          onClose={() => setSpaceConfirmation(null)}
          onFinished={handleSpaceConfirmationFinished}
          closeOnFinish
        />
      ) : null}
      <SidebarChromeFooter />
    </SidebarFolderDrop>
  );
}
