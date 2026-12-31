import { useEffect, useSyncExternalStore } from "react";
import { Appearance, Keyboard, View } from "react-native";
import {
  CommonActions,
  StackActions,
  type NavigationAction,
  type NavigationState,
} from "@react-navigation/native";
import { runAtomCommand } from "@lecturn/client-runtime/state/runtime";
import { AsyncResult } from "effect/reactivity";
import { requireOptionalNativeModule } from "expo";
import { File, Paths } from "expo-file-system";

import { connectPairingUrl } from "../../connection/onboarding";
import {
  createMobileThemePairPatch,
  resolveMobileThemeIds,
  type MobileThemeId,
} from "../../lib/mobileTheme";
import { rootNavigationRef } from "../../lib/rootNavigation";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { environmentProjects } from "../../state/projects";
import { enqueueThreadOutboxMessage } from "../../state/thread-outbox";
import { environmentThreadShells } from "../../state/threads";
import { holdEditingQueuedMessage } from "../../state/use-thread-outbox";
import { workspaceConnections } from "../../state/workspace";
import { resolveThemeAppearance } from "../settings/appearance/AppearancePreferencesProvider";
import {
  applyNativeShowcaseOrientation,
  getNativeShowcaseOrientation,
  getNativeShowcasePairingUrls,
  getNativeShowcaseScene,
  getNativeShowcaseTheme,
  markNativeShowcaseReady,
  type ShowcaseScene,
} from "./nativeShowcaseScene";
import { startCaptureBeats } from "./captureBeats";
import { buildShowcaseAgentActivity } from "./showcaseAgentActivity";
import {
  isShowcaseThemeApplied,
  SHOWCASE_THREAD_ID,
  showcaseReadinessKey,
  showcaseSceneOnScreen,
  shouldNavigateToShowcaseScene,
  type ShowcaseNavigationTarget,
} from "./showcaseCaptureModel";
import {
  buildShowcasePendingTasks,
  SHOWCASE_PENDING_TASK_DEFINITIONS,
} from "./showcasePendingTasks";
import {
  clearShowcaseRenderSignal,
  getShowcaseRenderSnapshot,
  subscribeToShowcaseRenderSignal,
} from "./showcaseRenderSignal";
import { retryShowcaseOperation } from "./showcaseRetry";
import { stageShowcaseAgentActivity } from "./stageShowcaseAgentActivity";
import { settingsNavigationState } from "../settings/settings-navigation";
import { selectWorkspaceDetail } from "../layout/workspace/workspace-detail-selection";
import { useWorkspaceTabs } from "../layout/workspace/WorkspaceTabsContext";
import { setComposerDraftText } from "../../state/use-composer-drafts";
import * as ThreadUndo from "@lecturn/client-runtime/state/thread-undo";
import { showThreadUndoNotice } from "../home/thread-undo-notice";
import { environmentCatalog } from "../../connection/catalog";
import { knownConnectAccountsAtom } from "../cloud/knownAccounts";
import { threadArrangementOpenAtom } from "../../state/thread-order";
import { requestDpopUpgradeProbe } from "./DpopUpgradeProbe";
import { setReviewCommentTarget } from "../review/reviewCommentSelection";

// Capture-only (not for merge): reset-based capture scenes ported onto the imperative coordinator.
const SHOWCASE_LONG_DRAFT = [
  "Before we ship the remote handoff, tighten the composer and the review flow:",
  "1. Keep the expanding editor above its toolbar while the draft grows.",
  "2. Open review on Changes and keep the section the reader picked.",
  "3. Make the first send leave Starting as soon as the run is accepted.",
  "4. Let queued edits finish when their run starts, wherever the reader is.",
  "Then run the mobile suite and summarize anything that still looks off.",
].join("\n");

// Capture-only (batch-112b85): scenes that own the fixture thread's composer draft.
const SHOWCASE_SCENE_DRAFTS: Partial<Record<string, string>> = {
  "composer-long": SHOWCASE_LONG_DRAFT,
  "composer-open": SHOWCASE_LONG_DRAFT,
  "composer-model": "Ask model:codex/gpt-5.4 to compare the handoff timings, then report back.",
  "composer-at": "",
  "composer-slash": "",
  "composer-chips": "Ask model:claudeAgent/claude-opus-5-5 and model:githubCopilot/gpt-5.4 to check what model:codex/gpt-5.4 wrote.",
};
// Capture-only (batch-e41a7c): useAccountSections assigns environments to accounts with this id prefix.
const CAPTURE_ACCOUNTS = [
  { accountId: "showcase-a", email: "alex@lumen.test", label: "Lumen", preset: "teal", signedIn: true },
  { accountId: "showcase-b", email: "alex@home.test", label: "Home lab", preset: "violet", signedIn: true },
];
function setCaptureEnvironments(environmentIds: ReadonlyArray<string>, enabled: boolean): void {
  for (const environmentId of environmentIds) {
    void runAtomCommand(
      appAtomRegistry,
      environmentCatalog.setEnabled,
      { environmentId: environmentId as never, enabled },
      { reportFailure: false },
    );
  }
}
const SHOWCASE_SEARCH_TABS: Partial<Record<string, string>> = {
  "home-search": "threads",
  "home-search-late": "threads",
  "settings-search": "settings",
  "search-empty": "threads",
};

type ShowcaseTabs = { readonly selectedTab: string; readonly dispatch: (action: never) => void };
let showcaseTabs: ShowcaseTabs | null = null;
const showcaseTabListeners = new Set<() => void>();

/** Capture-only: publishes the workspace tab state, which lives in React context. */
export function ShowcaseTabBridge() {
  const tabs = useWorkspaceTabs();
  const selectedTab = tabs?.state.selectedTab ?? null;
  const dispatch = tabs?.dispatch;
  useEffect(() => {
    if (process.env.EXPO_PUBLIC_SHOWCASE !== "1") return;
    showcaseTabs =
      dispatch && selectedTab ? { selectedTab, dispatch: dispatch as (action: never) => void } : null;
    for (const listener of showcaseTabListeners) listener();
    return () => {
      showcaseTabs = null;
    };
  }, [dispatch, selectedTab]);
  return null;
}

type CaptureFlowContext = {
  readonly environmentId: string;
  readonly projectId: string;
  readonly rootState: NavigationState;
};
const homeAnd =
  (routes: (c: CaptureFlowContext) => ReadonlyArray<{ name: string; params?: object }>) =>
  (c: CaptureFlowContext): NavigationAction =>
    CommonActions.reset({ index: routes(c).length, routes: [{ name: "Home" }, ...routes(c)] as never });
const settingsPage =
  (page?: string) =>
  (c: CaptureFlowContext): NavigationAction =>
    CommonActions.reset(settingsNavigationState(c.rootState, page as never) as never);
// Main has no language page: it shows the settings list instead.
const languagePage = (c: CaptureFlowContext): NavigationAction =>
  settingsPage(c.rootState.routeNames.includes("SettingsLanguage") ? "SettingsLanguage" : undefined)(c);
// Suspense Station holds the question and the stale Claude thread.
const suspenseThread = (c: CaptureFlowContext, threadId: string) => ({
  name: "Thread",
  params: {
    environmentId: String(
      appAtomRegistry
        .get(environmentThreadShells.threadShellsAtom)
        .find((thread) => String(thread.id) === threadId)?.environmentId ?? c.environmentId,
    ),
    threadId,
  },
});
const longTerminal = (c: CaptureFlowContext) => {
  const params = { environmentId: c.environmentId, threadId: "pocket-command-center" };
  return [{ name: "Thread", params }, { name: "ThreadTerminal", params: { ...params, terminalId: "term-1" } }];
};
const threadRoute = (c: CaptureFlowContext) => ({
  name: "Thread",
  params: { environmentId: c.environmentId, threadId: SHOWCASE_THREAD_ID },
});
const pdfRoute = (c: CaptureFlowContext) => ({
  name: "ThreadFile",
  params: { ...threadRoute(c).params, path: ["docs", "handoff-budget.pdf"] },
});
// Kernel Cabin holds the long file tree, the command rows and the Stave binary.
const cabin = (c: CaptureFlowContext) =>
  String(
    appAtomRegistry
      .get(environmentThreadShells.threadShellsAtom)
      .find((thread) => String(thread.id) === "beautiful-boot")?.environmentId ?? c.environmentId,
  );
const cabinThread = (c: CaptureFlowContext, threadId: string) => ({
  name: "Thread",
  params: { environmentId: cabin(c), threadId },
});
const draftRoute = (c: CaptureFlowContext) => ({
  name: "Thread",
  params: { draft: { environmentId: c.environmentId, projectId: c.projectId, title: "Lecturn" } },
});
const stamp = "2026-01-15T12:00:00.000Z";
// Capture-only (batch-b2da7f): fixture threads that mobile-showcase.ts seeds for these scenes.
const captureThread = (threadId: string, sheet?: string) =>
  homeAnd((c) => {
    const route = suspenseThread(c, threadId);
    return sheet === undefined ? [route] : [route, { name: sheet, params: route.params }];
  });
const pullRequestSheet = (name: string, extra: object = {}) =>
  homeAnd((c) => [...pullRequestRoutes(c), { name, params: { ...pullRequestRoutes(c)[0]!.params, ...extra } }]);
const filterSearch = homeAnd((c) => [
  {
    name: "PullRequestFilterSearch",
    params: {
      kind: "labels", environmentId: null, environmentIds: [c.environmentId],
      suggestions: Array.from({ length: 30 }, (_, i) => `area: label ${String(i + 1).padStart(2, "0")}`),
    },
  },
]);
const threadSettings = homeAnd((c) => [
  threadRoute(c),
  { name: "ThreadSettingsSheet", params: { ...threadRoute(c).params, draftKey: `${c.environmentId}:${SHOWCASE_THREAD_ID}` } },
]);
const reviewComment = homeAnd((c) => [threadRoute(c), { name: "ThreadReviewComment", params: threadRoute(c).params }]);
/** The comment sheet reads its lines from the review selection. */
function selectCaptureReviewLines(): void {
  const lines = ["const PULSE = [];", "export function environmentLabel(connected: number) {", "  return `${connected} ready`;", "}"].map(
    (content, index) => ({
      kind: "line" as const, id: `capture-${index}`, change: "add" as const, oldLineNumber: null, newLineNumber: index + 1,
      content, additionTokenIndex: null, deletionTokenIndex: null, comparison: null,
    }),
  );
  setReviewCommentTarget(
    { key: "capture", content: "capture" },
    {
      sectionId: "capture", sectionTitle: "Changes", filePath: "apps/mobile/src/features/home/environmentPresence.ts",
      lines, startIndex: 0, endIndex: 3,
    },
  );
}
const CAPTURE_FLOWS: Partial<Record<string, (c: CaptureFlowContext) => NavigationAction>> = {
  settings: settingsPage(),
  "settings-end": settingsPage(),
  "settings-general": settingsPage("SettingsOrganization"),
  "settings-labs": settingsPage("SettingsLabs"),
  // Capture-only (batch-001704): microphone routes (#26096), Connections (#16698), ZIP (#19463).
  "settings-microphone": settingsPage("SettingsMicrophone"),
  "settings-environments": settingsPage("SettingsEnvironments"),
  connections: homeAnd(() => [{ name: "Connections" }]),
  // Capture-only (batch-001704 AFTER): Labs with the linked environments beta turned on by real taps.
  "settings-labs-on": settingsPage("SettingsLabs"),
  "connections-end": homeAnd(() => [{ name: "Connections" }]),
  zip: homeAnd((c) => [
    threadRoute(c),
    {
      name: "ThreadAttachment",
      params: {
        environmentId: c.environmentId,
        threadId: SHOWCASE_THREAD_ID,
        attachmentId: "remote-command-center-5a1d0c3e-0b7e-4f2a-9c41-7d2e8b6f1a90-zip",
        name: "handoff-logs.zip",
        mimeType: "application/zip",
        sizeBytes: "888",
      },
    },
  ]),
  "settings-search": settingsPage(),
  "settings-back": settingsPage("SettingsEnvironments"),
  "settings-select": settingsPage("SettingsEnvironments"),
  "settings-appearance": settingsPage("SettingsAppearance"),
  "settings-notifications": settingsPage("SettingsNotifications"),
  "settings-threads": settingsPage("SettingsThreads"),
  "settings-threads-end": settingsPage("SettingsThreads"),
  "settings-providers": settingsPage("SettingsProviderAccounts"),
  "settings-about": settingsPage("SettingsAbout"),
  "settings-navigation": settingsPage("SettingsNavigation"),
  "settings-projects": settingsPage("SettingsProjectOverview"),
  usage: settingsPage("SettingsUsage"),
  apps: homeAnd(() => []),
  pulls: homeAnd(() => []),
  "usage-tab": homeAnd(() => []),
  "thread-open": homeAnd(() => []),
  "thread-back": homeAnd(() => []),
  "composer-open": homeAnd(() => []),
  "composer-long": homeAnd((c) => [threadRoute(c)]),
  draft: homeAnd((c) => [draftRoute(c)]),
  // Capture-only (batch-21224c): the new-thread project picker (#23391 No project, #26154 pins).
  "new-task": homeAnd(() => [{ name: "NewTaskProject" }]),
  "draft-long": homeAnd((c) => [draftRoute(c)]),
  "app-threads": homeAnd(() => [{ name: "AppThreads", params: { appId: "com.showcase.sample" } }]),
  // Capture-only (batch-4331d0): Home with a settle undo toast raised by the coordinator (#29775).
  undo: homeAnd(() => []),
  // Capture-only (batch-4a7fdc): the harness opens a menu or taps the mic after these land.
  "thread-menu": homeAnd(() => []),
  "composer-mic": homeAnd((c) => [threadRoute(c)]),
  "environment-detail": (c) =>
    CommonActions.reset(
      settingsNavigationState(c.rootState, "SettingsEnvironmentDetail" as never, {
        environmentId: c.environmentId,
      }) as never,
    ),
  "git-sheet": homeAnd((c) => [threadRoute(c), { name: "GitOverview", params: threadRoute(c).params }]),
  "pull-request": homeAnd((c) => pullRequestRoutes(c)),
  "pr-actions": homeAnd((c) => pullRequestRoutes(c)),
  // Capture-only (batch-93ac95): bar-refactor scenes; the harness taps the bar menus after landing.
  // Squire ids are not in the fixture, so those pages show their bar over an empty state.
  "home-filter": homeAnd(() => []),
  "thread-git": homeAnd((c) => [threadRoute(c)]),
  "thread-terminal": homeAnd((c) => [threadRoute(c)]),
  "thread-actions": homeAnd((c) => [threadRoute(c)]),
  "review-comment": homeAnd((c) => [threadRoute(c), { name: "ThreadReviewComment", params: threadRoute(c).params }]),
  "git-branches": homeAnd((c) => [threadRoute(c), { name: "GitBranches", params: threadRoute(c).params }]),
  "git-confirm": homeAnd((c) => [
    threadRoute(c),
    {
      name: "GitConfirm",
      params: { ...threadRoute(c).params, confirmAction: "push", branchName: "feature/remote-handoff" },
    },
  ]),
  browser: homeAnd((c) => [threadRoute(c), { name: "ThreadBrowserPreview", params: threadRoute(c).params }]),
  "settings-voice": (c) =>
    CommonActions.reset(
      settingsNavigationState(
        c.rootState,
        (c.rootState.routeNames.includes("SettingsVoice") ? "SettingsVoice" : "SettingsMicrophone") as never,
      ) as never,
    ),
  "settings-voice-models": homeAnd((c) => [
    { name: "Settings" },
    { name: "SettingsVoice" },
    { name: "SettingsVoiceModels", params: { environmentId: c.environmentId } },
  ]),
  "settings-legal": homeAnd(() => [{ name: "SettingsLegal" }]),
  "add-project": homeAnd(() => [{ name: "AddProject" }]),
  "add-folders": homeAnd((c) => [
    { name: "AddProject" },
    { name: "AddProjectImportFolders", params: { environmentId: c.environmentId } },
  ]),
  "add-sessions": homeAnd((c) => [
    { name: "AddProject" },
    { name: "AddProjectImportFolders" },
    { name: "AddProjectImportSessions", params: { environmentId: c.environmentId } },
  ]),
  // Capture-only (batch-93ac95 fix): sheets whose iOS corner radius changed.
  "thread-settings": homeAnd((c) => [
    threadRoute(c),
    {
      name: "ThreadSettingsSheet",
      params: { ...threadRoute(c).params, draftKey: `${c.environmentId}:${SHOWCASE_THREAD_ID}` },
    },
  ]),
  "pr-files": homeAnd((c) => [
    ...pullRequestRoutes(c),
    {
      name: "PullRequestFiles",
      params: { environmentId: c.environmentId, projectId: c.projectId, repository: "nurozen/lecturn", number: 42 },
    },
  ]),
  "add-environment": homeAnd(() => [{ name: "Connections" }, { name: "ConnectionsNew" }]),
  // Capture-only (batch-93ac95 R2): the device hook opens "Show changed files" on Review.
  "review-files": homeAnd((c) => [threadRoute(c), { name: "ThreadReview", params: threadRoute(c).params }]),
  "pr-reviewers": homeAnd((c) => [
    ...pullRequestRoutes(c),
    { name: "PullRequestReviewers", params: pullRequestRoutes(c)[0].params },
  ]),
  // Capture-only (batch-93ac95 fix-b): screens that used web-only text color tokens.
  contextual: homeAnd((c) => [threadRoute(c), { name: "Contextual", params: threadRoute(c).params }]),
  decisions: homeAnd((c) => [
    threadRoute(c),
    { name: "Decisions", params: { ...threadRoute(c).params, projectId: c.projectId } },
  ]),
  // Capture-only (batch-a6f2ac): lexer scenes (Nitro highlights): fenced code in four languages,
  // and the file view of a TSX and a Python source file.
  "code-thread": homeAnd((c) => [
    { name: "Thread", params: { environmentId: c.environmentId, threadId: "lexer-tour" } },
  ]),
  "code-file": homeAnd((c) => [
    threadRoute(c),
    {
      name: "ThreadFile",
      params: { ...threadRoute(c).params, path: ["apps", "mobile", "src", "features", "home", "RemoteHandoffCard.tsx"] },
    },
  ]),
  "code-file-py": homeAnd((c) => [
    threadRoute(c),
    { name: "ThreadFile", params: { ...threadRoute(c).params, path: ["scripts", "handoff_report.py"] } },
  ]),
  // Capture-only (batch-89fa7d): the harness long-presses the image, switches the review section,
  // or opens and closes a filter pill after these land.
  "md-thread": homeAnd((c) => [{ name: "Thread", params: { environmentId: c.environmentId, threadId: "md-tour" } }]),
  "md-media": homeAnd((c) => [{ name: "Thread", params: { environmentId: c.environmentId, threadId: "md-media" } }]),
  "md-image": homeAnd((c) => [{ name: "Thread", params: { environmentId: c.environmentId, threadId: "md-media" } }]),
  "review-switch": homeAnd((c) => [threadRoute(c), { name: "ThreadReview", params: threadRoute(c).params }]),
  "home-pill": homeAnd(() => []),
  "home-pill-closed": homeAnd(() => []),
  "pulls-pill": homeAnd(() => []),
  "pulls-pill-closed": homeAnd(() => []),
  "settings-scheduled-new": settingsPage("SettingsScheduledTaskNew"),
  "plan-thread": homeAnd((c) => {
    const shell = appAtomRegistry.get(environmentThreadShells.threadShellsAtom).find((t) => String(t.id) === "beautiful-boot");
    return [{ name: "Thread", params: { environmentId: shell ? String(shell.environmentId) : c.environmentId, threadId: "beautiful-boot" } }];
  }),
  // Capture-only (batch-112b85): the harness taps, presses, types or swipes after these land (CAPTURE_STEPS).
  catalog: homeAnd(() => [{ name: "ComponentCatalog" }]),
  "catalog-forms": homeAnd(() => [{ name: "ComponentCatalog" }]),
  "catalog-feedback": homeAnd(() => [{ name: "ComponentCatalog" }]),
  "catalog-dialog": homeAnd(() => [{ name: "ComponentCatalog" }]),
  "catalog-prompt": homeAnd(() => [{ name: "ComponentCatalog" }]),
  "catalog-sheet": homeAnd(() => [{ name: "ComponentCatalog" }]),
  "pr-review": homeAnd((c) => [
    ...pullRequestRoutes(c),
    { name: "PullRequestReview", params: { ...pullRequestRoutes(c)[0]!.params, mode: "review" } },
  ]),
  "scheduled-thread": settingsPage("SettingsScheduledTaskNew"),
  "code-file-select": homeAnd((c) => [
    threadRoute(c),
    { name: "ThreadFile", params: { ...threadRoute(c).params, path: ["scripts", "handoff_report.py"] } },
  ]),
  "image-open": homeAnd((c) => [{ name: "Thread", params: { environmentId: c.environmentId, threadId: "md-media" } }]),
  feed: homeAnd((c) => [{ name: "Thread", params: { environmentId: c.environmentId, threadId: "lexer-tour" } }]),
  "feed-up": homeAnd((c) => [{ name: "Thread", params: { environmentId: c.environmentId, threadId: "lexer-tour" } }]),
  "feed-time": homeAnd((c) => [{ name: "Thread", params: { environmentId: c.environmentId, threadId: "lexer-tour" } }]),
  "feed-expand": homeAnd((c) => [{ name: "Thread", params: { environmentId: c.environmentId, threadId: "lexer-tour" } }]),
  "feed-collapse": homeAnd((c) => [{ name: "Thread", params: { environmentId: c.environmentId, threadId: "lexer-tour" } }]),
  "composer-model": homeAnd((c) => [threadRoute(c)]),
  "composer-at": homeAnd((c) => [threadRoute(c)]),
  "composer-chips": homeAnd((c) => [threadRoute(c)]),
  "thread-kb": homeAnd((c) => [threadRoute(c)]),
  "thread-kb-closed": homeAnd((c) => [threadRoute(c)]),
  "message-chips": homeAnd((c) => [
    { name: "Thread", params: { environmentId: c.environmentId, threadId: "handoff-haptics" } },
  ]),
  "terminal-menu": homeAnd((c) => [
    threadRoute(c),
    { name: "ThreadTerminal", params: { ...threadRoute(c).params, terminalId: "term-1" } },
  ]),
  "terminal-select": homeAnd((c) => [
    threadRoute(c),
    { name: "ThreadTerminal", params: { ...threadRoute(c).params, terminalId: "term-1" } },
  ]),
  "home-search": homeAnd(() => []),
  "home-search-late": homeAnd(() => []),
  "dpop-upgrade": homeAnd(() => []),
  "dpop-relaunch": homeAnd(() => []),
  "thread-snooze": homeAnd(() => []),
  "thread-autosettle": homeAnd(() => []),
  "snooze-custom": homeAnd(() => []),
  "nav-flip": homeAnd(() => []),
  "svg-marker": homeAnd((c) => [
    { name: "Thread", params: { environmentId: c.environmentId, threadId: "handoff-haptics" } },
  ]),
  // Capture-only (batch-7c1d58).
  "voice-env": settingsPage("SettingsVoice"),
  "voice-method": settingsPage("SettingsVoice"),
  "usage-large": settingsPage("SettingsUsage"),
  "snooze-duration": homeAnd(() => []),
  "split-button": homeAnd(() => []),
  "split-menu": homeAnd(() => []),
  "rail-sidebar": homeAnd((c) => [threadRoute(c)]),
  "pdf-file": homeAnd((c) => [threadRoute(c), pdfRoute(c)]),
  "pdf-zoom": homeAnd((c) => [threadRoute(c), pdfRoute(c)]),
  "pdf-open": homeAnd((c) => [threadRoute(c), pdfRoute(c)]),
  "files-sheet": homeAnd((c) => [cabinThread(c, "beautiful-boot")]),
  "files-scroll": homeAnd((c) => [cabinThread(c, "beautiful-boot")]),
  "tool-commands": homeAnd((c) => [cabinThread(c, "quieter-oom")]),
  "tool-command-open": homeAnd((c) => [cabinThread(c, "quieter-oom")]),
  "add-project-stave": homeAnd(() => [{ name: "AddProject" }]),
  "stave-space": homeAnd((c) => [{ name: "AddProject" }, { name: "AddProjectStaveSpace", params: { environmentId: cabin(c) } }]),
  "stave-saga": homeAnd((c) => [{ name: "AddProject" }, { name: "AddProjectStaveSaga", params: { environmentId: cabin(c) } }]),
  // Capture-only (batch-e41a7c).
  "lang-de": languagePage,
  "lang-ja": languagePage,
  "lang-page": languagePage,
  "lang-es-page": languagePage,
  "lang-es-settings": settingsPage(),
  "lang-es-fork": settingsPage("SettingsLabs"),
  "lang-en": languagePage,
  "lang-en-wait": languagePage,
  "shelf-snoozed": homeAnd(() => []),
  "settings-source-control": settingsPage("SettingsEnvironmentSourceControl"),
  "compact-notice": homeAnd((c) => [suspenseThread(c, "hydration-haikus")]),
  "compact-kept": homeAnd((c) => [suspenseThread(c, "hydration-haikus")]),
  "question-preview": homeAnd((c) => [suspenseThread(c, "streaming-shell")]),
  "question-preview-end": homeAnd((c) => [suspenseThread(c, "streaming-shell")]),
  "terminal-long": homeAnd(longTerminal),
  "terminal-long-up": homeAnd(longTerminal),
  "search-empty": homeAnd(() => []),
  "no-env": homeAnd(() => []),
  "code-jump": homeAnd((c) => [
    threadRoute(c),
    { name: "ThreadFile", params: { ...threadRoute(c).params, path: ["scripts", "handoff_table.py"], line: "320" } },
  ]),
  "command-palette": homeAnd(() => []),
  "command-palette-end": homeAnd(() => []),
  "command-palette-type": homeAnd(() => []),
  arrange: homeAnd(() => []),
  "arrange-drag": homeAnd(() => []),
  "pr-filter": homeAnd((c) => [
    {
      name: "PullRequestFilterSearch",
      params: {
        kind: "labels", environmentId: null, environmentIds: [c.environmentId],
        suggestions: Array.from({ length: 30 }, (_, i) => `area: label ${String(i + 1).padStart(2, "0")}`),
      },
    },
  ]),
  "pr-labels": homeAnd((c) => [
    ...pullRequestRoutes(c),
    { name: "PullRequestLabels", params: pullRequestRoutes(c)[0]!.params },
  ]),
  "home-accounts": homeAnd(() => []),
  "accounts-working": homeAnd(() => []),
  "thread-swipe": homeAnd(() => []),
  "swipe-large": homeAnd(() => []),
  "pr-review-end": homeAnd((c) => [
    ...pullRequestRoutes(c),
    { name: "PullRequestReview", params: { ...pullRequestRoutes(c)[0]!.params, mode: "review" } },
  ]),
  // Capture-only (batch-b2da7f): sheets at rest, at their end and with the keyboard.
  "git-overview-end": homeAnd((c) => [threadRoute(c), { name: "GitOverview", params: threadRoute(c).params }]),
  "git-commit": captureThread("buttery-suspense", "GitCommit"),
  "git-commit-kb": captureThread("buttery-suspense", "GitCommit"),
  "git-commit-end": captureThread("buttery-suspense", "GitCommit"),
  "git-branches-list": captureThread("buttery-suspense", "GitBranches"),
  "git-branches-kb": captureThread("buttery-suspense", "GitBranches"),
  "git-branches-end": captureThread("buttery-suspense", "GitBranches"),
  "thread-prs": captureThread("sheet-tour", "ThreadPullRequests"),
  "thread-prs-end": captureThread("sheet-tour", "ThreadPullRequests"),
  "thread-prs-link": captureThread("sheet-tour", "ThreadPullRequests"),
  "queue-sheet": captureThread("sheet-tour", "ThreadQueue"),
  "queue-sheet-end": captureThread("sheet-tour", "ThreadQueue"),
  "agents-sheet": captureThread("sheet-tour", "ThreadAgents"),
  "agents-sheet-end": captureThread("sheet-tour", "ThreadAgents"),
  "work-sheet": captureThread("sheet-tour", "ThreadBackgroundWork"),
  "comment-kb": reviewComment,
  "pr-edit": pullRequestSheet("PullRequestEdit", { field: "title" }),
  "pr-edit-kb": pullRequestSheet("PullRequestEdit", { field: "title" }),
  "pr-inline-kb": pullRequestSheet("PullRequestInlineComment", {
    path: "apps/mobile/src/features/home/environmentPresence.ts", position: { kind: "added", newLine: 4 }, headSha: "a".repeat(40),
    code: "export function environmentLabel(connected: number) {",
  }),
  "pr-review-kb": pullRequestSheet("PullRequestReview", { mode: "review" }),
  "pr-reviewers-kb": pullRequestSheet("PullRequestReviewers"),
  "pr-labels-kb": pullRequestSheet("PullRequestLabels"),
  "pr-filter-kb": filterSearch,
  "pr-files-end": pullRequestSheet("PullRequestFiles"),
  "thread-settings-end": threadSettings,
  "thread-settings-kb": threadSettings,
  "add-environment-kb": homeAnd(() => [{ name: "Connections" }, { name: "ConnectionsNew" }]),
  "code-tall": captureThread("tall-code"),
  "code-tall-mid": captureThread("tall-code"),
  "quote-press": captureThread("quote-tour"),
  "quote-after": captureThread("quote-tour"),
  "ref-links": captureThread("ref-tour"),
  "steer-fold": captureThread("steer-tour"),
  "steer-open": captureThread("steer-tour"),
  "mcp-card": captureThread("mcp-tour"),
  "secret-card": captureThread("secret-tour"),
  "secret-typed": captureThread("secret-tour"),
  "secret-shown": captureThread("secret-tour"),
  "question-tall": captureThread("tall-question"),
  "question-tall-end": captureThread("tall-question"),
  "terminal-font": homeAnd((c) => [
    threadRoute(c),
    { name: "ThreadTerminal", params: { ...threadRoute(c).params, terminalId: "term-1" } },
  ]),
  "filter-project": homeAnd(() => []),
  "filter-new": homeAnd(() => []),
  "filter-clear": homeAnd(() => []),
  "review-refresh": homeAnd((c) => [threadRoute(c), { name: "ThreadReview", params: threadRoute(c).params }]),
  "pr-back": homeAnd((c) => [threadRoute(c), ...pullRequestRoutes(c)]),
  "back-pulls": homeAnd(() => []),
  "back-usage": homeAnd(() => []),
  "link-settings": homeAnd((c) => [threadRoute(c)]),
  "cold-start": homeAnd(() => []),
  "device-approval": homeAnd(() => []),
  "apps-search": homeAnd(() => []),
  "apps-open": homeAnd(() => []),
  "apps-back": homeAnd(() => []),
  squire: homeAnd((c) => [{ name: "Squire", params: { environmentId: c.environmentId, squireId: "showcase-squire" } }]),
  "squire-room": homeAnd((c) => [
    { name: "SquireRoom", params: { environmentId: c.environmentId, roomId: "showcase-room" } },
  ]),
};
// Capture-only (batch-d4000a): issues, saved views, provider pages, approval, Squire home.
const issueParams = (c: CaptureFlowContext) => ({
  environmentId: c.environmentId, projectId: c.projectId, tracker: "github", host: "github.com", scope: "nurozen/lecturn", issueKey: "118",
});
const pullRequestDiff = (file: string, extra: object = {}) =>
  homeAnd((c) => [
    ...pullRequestRoutes(c),
    { name: "PullRequestFile", params: { ...pullRequestRoutes(c)[0]!.params, path: `apps/mobile/src/features/home/${file}`, ...extra } },
  ]);
// The host leaves the large file out of a commit's file list; the row in its place loads it.
const largeDiff = pullRequestDiff("handoffTable.json", { commit: "a".repeat(40) });
/** A settings page of the new build; the old build shows the Source control page instead. */
const sourceControlDetail =
  (name: string, extra: object) =>
  (c: CaptureFlowContext): NavigationAction =>
    c.rootState.routeNames.includes(name)
      ? CommonActions.reset(settingsNavigationState(c.rootState, name as never, { environmentId: c.environmentId, ...extra }) as never)
      : settingsPage("SettingsEnvironmentSourceControl")(c);
const squireHome = homeAnd((c) => [cabinThread(c, "quieter-oom")]);
Object.assign(CAPTURE_FLOWS, {
  issues: homeAnd(() => []),
  "issues-menu": homeAnd(() => []),
  "issues-views": homeAnd(() => []),
  "issues-leave": homeAnd(() => []),
  "pulls-views": homeAnd(() => []),
  issue: homeAnd((c) => [{ name: "Issue", params: issueParams(c) }]),
  "pr-diff": pullRequestDiff("handoff.ts"),
  "pr-large": largeDiff,
  "pr-large-open": largeDiff,
  "source-control-github": sourceControlDetail("SettingsSourceControlProvider", { kind: "github" }),
  "issue-tracker": sourceControlDetail("SettingsIssueTracker", { tracker: "linear" }),
  approval: homeAnd((c) => [{ name: "Thread", params: { environmentId: c.environmentId, threadId: "pocket-command-center" } }]),
  "status-rows": homeAnd((c) => [cabinThread(c, "patient-penguins")]),
  "squire-home": squireHome,
  "squire-slash": squireHome,
  "composer-slash": homeAnd((c) => [threadRoute(c)]),
} satisfies typeof CAPTURE_FLOWS);
const ACCOUNT_SCENES: ReadonlySet<string> = new Set(["home-accounts", "accounts-working", "device-approval"]);
let captureTextSize: number | null = null;
const readCaptureTextSize = (): number => {
  try {
    const file = new File(Paths.cache, "CaptureTextSize");
    return file.exists ? Number(file.textSync().trim()) || 0 : 0;
  } catch {
    return 0;
  }
};
const pullRequestRoutes = (c: CaptureFlowContext) => [
    {
      name: "PullRequest",
      params: {
        environmentId: c.environmentId,
        projectId: c.projectId,
        repository: "nurozen/lecturn",
        number: 42,
        initialSummary: {
          provider: "github",
          host: "github.com",
          projectId: c.projectId,
          projectTitle: "Lecturn",
          repository: "nurozen/lecturn",
          number: 42,
          title: "Keep the remote handoff in sync",
          url: "https://github.com/nurozen/lecturn/pull/42",
          author: null,
          headBranch: "feature/remote-handoff",
          baseBranch: "main",
          state: "open",
          isDraft: false,
          mergeability: "mergeable",
          additions: 120,
          deletions: 18,
          createdAt: stamp,
          updatedAt: stamp,
          viewerReviewRequested: true,
          labels: [],
        },
      },
    },
  ];
const CAPTURE_TABS: Partial<Record<string, string>> = {
  apps: "apps",
  pulls: "pullRequests",
  issues: "issues",
  "issues-menu": "issues",
  "issues-views": "issues",
  "issues-leave": "issues",
  "pulls-views": "pullRequests",
  "usage-tab": "usage",
  "back-pulls": "pullRequests",
  "back-usage": "usage",
  "apps-search": "apps",
  "apps-open": "apps",
  "apps-back": "apps",
  "pulls-pill": "pullRequests",
  "pulls-pill-closed": "pullRequests",
};
const SETTINGS_FLOW = (scene: string) =>
  scene === "usage" || scene === "environment-detail" || /^(?:settings|voice-|lang-|usage-large|source-control-|issue-tracker)/.test(scene);

const SHOWCASE_ENABLED = process.env.EXPO_PUBLIC_SHOWCASE === "1";
// Native launch requests (pairing links, scene switches) have no change event.
const NATIVE_POLL_MS = 250;
const READY_SETTLE_MS = 500;

const readySceneListeners = new Set<() => void>();
let readyScene: ShowcaseScene | null = null;

function setReadyScene(scene: ShowcaseScene | null): void {
  if (readyScene === scene) return;
  readyScene = scene;
  for (const listener of readySceneListeners) listener();
}

function subscribeToReadyScene(listener: () => void): () => void {
  readySceneListeners.add(listener);
  return () => readySceneListeners.delete(listener);
}

function getReadyScene(): ShowcaseScene | null {
  return readyScene;
}

// Lecturn: one request per scene the harness asks for; readiness consumes it, so user
// navigation after the capture can leave the scene without being sent back.
type ShowcaseSceneRequest = Readonly<{ scene: ShowcaseScene }>;

interface Run {
  cancelled: boolean;
  done: boolean;
}

function cancelRun(run: Run | null): null {
  if (run) run.cancelled = true;
  return null;
}

function showcaseNavigationAction(
  scene: ShowcaseScene,
  environmentId: string,
  rootState: NavigationState,
): NavigationAction {
  const params = { environmentId, threadId: SHOWCASE_THREAD_ID };
  switch (scene) {
    case "threads":
      return StackActions.popToTop();
    case "agent-activity":
      return CommonActions.reset({ index: 0, routes: [{ name: "Home" }] });
    case "environments":
      return CommonActions.reset(settingsNavigationState(rootState, "SettingsEnvironments"));
    case "terminal":
      return CommonActions.navigate("ThreadTerminal", { ...params, terminalId: "term-1" });
    case "review":
      return CommonActions.navigate("ThreadReview", params);
    case "thread":
      return selectWorkspaceDetail({ name: "Thread", params });
    case "pr-watch":
      return CommonActions.navigate("PullRequestWatch", {
        environmentId,
        watchId: "showcase-remote-handoff",
      });
  }
}

/**
 * Drives a showcase capture: pairs servers, seeds the fixture, applies theme and
 * orientation, and navigates to each scene the native harness requests. Inputs
 * are read from their stores on each step, so nothing depends on render timing.
 */
export function installShowcaseCapture(
  pathnameFromState: (state: NavigationState) => string,
): () => void {
  if (!SHOWCASE_ENABLED) return () => {};
  startCaptureBeats();

  let disposed = false;
  let launchRequestRead = false;
  let requestedTheme: MobileThemeId | null = null;
  let orientationSettled = false;
  let sceneRequest: ShowcaseSceneRequest | null = null;
  let consumedSceneRequest: ShowcaseSceneRequest | null = null;
  let pendingTasks: Run | null = null;
  let agentActivity: Run | null = null;
  let lastNavigation: ShowcaseNavigationTarget | null = null;
  let readiness: { key: string; cancel: () => void } | null = null;
  let flowDispatched: ShowcaseSceneRequest | null = null;
  let longDraftKey: string | null = null;
  let draftScene: string | null = null;
  let openSearch: string | null = null;
  let appearanceFlipped = false;
  let captureAccounts = false;
  let environmentsOff: ReadonlyArray<string> = [];
  let fixtureSeen = false;
  let spanish = false;
  let chosenLanguage: string | undefined;
  let terminalFont = false;
  const isCancelled = (run?: Run) => () => disposed || run?.cancelled === true;

  const devMenu = requireOptionalNativeModule<{
    closeMenu(): void;
    setToolsButtonVisible(visible: boolean): void;
  }>("ExpoDevMenu");
  // The dev menu can open after bundle loading and block orientation requests.
  const devMenuTimer = setInterval(() => {
    devMenu?.closeMenu();
    devMenu?.setToolsButtonVisible(false);
  }, 1_000);

  // Capture-only (batch-4a7fdc): log whether the dictation module linked and what it reports.
  const voice = requireOptionalNativeModule<{ checkAvailability?(): Promise<boolean> }>(
    "LecturnVoiceTranscription",
  );
  console.warn(`[showcase] voice module linked=${voice !== null}`);
  void voice?.checkAvailability?.().then(
    (available) => console.warn(`[showcase] voice available=${available}`),
    (error: unknown) => console.warn(`[showcase] voice check failed: ${String(error)}`),
  );

  const orientation = getNativeShowcaseOrientation();
  if (orientation === null) {
    orientationSettled = true;
  } else {
    void retryShowcaseOperation(async () => applyNativeShowcaseOrientation(orientation), {
      isCancelled: isCancelled(),
    }).then((applied) => {
      if (!applied) return;
      orientationSettled = true;
      evaluate();
    });
  }

  const pair = (pairingUrls: ReadonlyArray<string>) => {
    for (const pairingUrl of pairingUrls) {
      void retryShowcaseOperation(
        async () =>
          AsyncResult.isSuccess(
            await runAtomCommand(
              appAtomRegistry,
              connectPairingUrl,
              { pairingUrl },
              { reportFailure: false },
            ),
          ),
        { isCancelled: isCancelled() },
      );
    }
  };

  const readNativeRequests = () => {
    if (!launchRequestRead) {
      const pairingUrls = getNativeShowcasePairingUrls();
      if (pairingUrls.length > 0) {
        launchRequestRead = true;
        requestedTheme = getNativeShowcaseTheme();
        pair(pairingUrls);
      }
    }
    const scene = getNativeShowcaseScene();
    if (scene && scene !== sceneRequest?.scene) {
      sceneRequest = { scene };
      // Draws belong to their scene request; revisiting review must wait for its new surface.
      clearShowcaseRenderSignal();
      agentActivity = cancelRun(agentActivity);
    }
  };

  const seedPendingTasks = () => {
    const pendingTaskList = buildShowcasePendingTasks(
      appAtomRegistry.get(environmentProjects.projectsAtom),
      Date.now(),
    );
    if (pendingTaskList.length !== SHOWCASE_PENDING_TASK_DEFINITIONS.length) return;
    const run: Run = { cancelled: false, done: false };
    pendingTasks = run;
    for (const task of pendingTaskList) holdEditingQueuedMessage(task.messageId);
    void Promise.all(
      pendingTaskList.map((task) =>
        retryShowcaseOperation(
          async () => {
            await enqueueThreadOutboxMessage(task);
            return true;
          },
          { isCancelled: isCancelled(run) },
        ),
      ),
    ).then((results) => {
      if (run.cancelled || !results.every(Boolean)) return;
      run.done = true;
      evaluate();
    });
  };

  const stageAgentActivity = () => {
    const run: Run = { cancelled: false, done: false };
    agentActivity = run;
    let lastOutcome: string | null = null;
    void retryShowcaseOperation(
      async () => {
        const now = Date.now();
        const activity = buildShowcaseAgentActivity(
          appAtomRegistry.get(environmentThreadShells.threadShellsAtom),
          appAtomRegistry.get(environmentProjects.projectsAtom),
          now,
        );
        const outcome =
          activity === null
            ? "fixture threads not loaded"
            : await stageShowcaseAgentActivity(activity, now);
        if (outcome === true) return true;
        if (outcome !== lastOutcome) {
          console.warn(`[showcase] agent activity not staged: ${outcome}`);
        }
        lastOutcome = outcome;
        return false;
      },
      { isCancelled: isCancelled(run), attemptTimeoutMs: 60_000 },
    ).then((staged) => {
      if (run.cancelled || !staged) return;
      run.done = true;
      evaluate();
    });
  };

  const updateReadiness = (
    key: string | null,
    scene: ShowcaseScene | null,
    request: ShowcaseSceneRequest | null,
  ) => {
    if (readiness?.key === key) return;
    readiness?.cancel();
    readiness = null;
    if (key === null || scene === null) {
      setReadyScene(null);
      return;
    }
    if (scene === "terminal") Keyboard.dismiss();
    let frame: number | null = null;
    // Two frames after the settle delay so the scene has been drawn, not just committed.
    const settleTimer = setTimeout(() => {
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          frame = null;
          if (sceneRequest !== request) return;
          markNativeShowcaseReady(scene);
          consumedSceneRequest = request;
          setReadyScene(scene);
        });
      });
    }, READY_SETTLE_MS);
    readiness = {
      key,
      cancel: () => {
        clearTimeout(settleTimer);
        if (frame !== null) cancelAnimationFrame(frame);
      },
    };
  };

  const step = () => {
    readNativeRequests();
    const request = sceneRequest;
    const requestedScene = request?.scene ?? null;

    const preferences = appAtomRegistry.get(mobilePreferencesAtom);
    const storedPreferences = AsyncResult.isSuccess(preferences) ? preferences.value : null;
    const themeIds = resolveMobileThemeIds(storedPreferences ?? {});
    const themeApplied = isShowcaseThemeApplied({ launchRequestRead, requestedTheme, themeIds });
    // The write patches preferences optimistically, so the step it triggers
    // already sees the theme applied. A failed save rolls the patch back, and
    // the next step writes again.
    if (requestedTheme !== null && !themeApplied && storedPreferences) {
      void runAtomCommand(
        appAtomRegistry,
        saveMobilePreferences,
        createMobileThemePairPatch(requestedTheme),
      );
    }
    const themeId = themeIds[resolveThemeAppearance(storedPreferences)];

    // Capture-only (batch-112b85): nav-flip shows the app theme opposite to the system's (#27576).
    if (storedPreferences && requestedScene !== null && (requestedScene === "nav-flip") !== appearanceFlipped) {
      appearanceFlipped = requestedScene === "nav-flip";
      const themeMode = appearanceFlipped ? (Appearance.getColorScheme() === "dark" ? "light" : "dark") : "system";
      void runAtomCommand(appAtomRegistry, saveMobilePreferences, { themeMode });
    }
    // Capture-only (final round): the app's own text size, for the swipes on low and high rows.
    if (captureTextSize === null && storedPreferences && requestedScene !== null) {
      captureTextSize = readCaptureTextSize();
      console.warn(`[showcase] text size ${captureTextSize}`);
      if (captureTextSize > 0) void runAtomCommand(appAtomRegistry, saveMobilePreferences, { baseFontSize: captureTextSize });
    }
    // Capture-only (batch-e41a7c): two synthetic accounts for the grouped Home list.
    if (requestedScene !== null && ACCOUNT_SCENES.has(requestedScene) !== captureAccounts) {
      captureAccounts = ACCOUNT_SCENES.has(requestedScene);
      appAtomRegistry.set(knownConnectAccountsAtom, captureAccounts ? CAPTURE_ACCOUNTS : []);
    }
    const arranging = requestedScene?.startsWith("arrange") === true && flowDispatched === request;
    if (requestedScene !== null && appAtomRegistry.get(threadArrangementOpenAtom) !== arranging) {
      appAtomRegistry.set(threadArrangementOpenAtom, arranging);
    }
    // Capture-only (batch-b2da7f): the font grows while the terminal is open, as from Appearance.
    if (requestedScene !== null && storedPreferences && (requestedScene === "terminal-font") !== terminalFont) {
      terminalFont = requestedScene === "terminal-font";
      const size = terminalFont ? 16 : null;
      setTimeout(() => void runAtomCommand(appAtomRegistry, saveMobilePreferences, { terminalFontSize: size } as never), terminalFont ? 4_000 : 0);
    }
    // Capture-only (batch-d4000a): these two scenes set the language for the rest of the run, without taps.
    const language = /^lang-(de|ja)$/.exec(requestedScene ?? "")?.[1];
    if (language && storedPreferences && chosenLanguage !== language) {
      chosenLanguage = language;
      void runAtomCommand(appAtomRegistry, saveMobilePreferences, { language } as never);
    }
    // The taps choose the language; leaving the language scenes always ends in English.
    if (requestedScene?.startsWith("lang-es")) spanish = true;
    else if (requestedScene !== null && spanish && !requestedScene.startsWith("lang-") && storedPreferences) {
      spanish = false;
      if ((storedPreferences as { language?: string }).language === "es") {
        console.warn("[showcase] language was still es after lang-en");
        void runAtomCommand(appAtomRegistry, saveMobilePreferences, { language: "en" } as never);
      }
    }
    // The empty sidebar turns every environment off; any later scene turns them on again.
    if (environmentsOff.length > 0 && requestedScene !== "no-env") {
      setCaptureEnvironments(environmentsOff, true);
      environmentsOff = [];
    }
    // Capture-only (batch-112b85): a search scene must not leave its query in the list.
    if (openSearch !== null && requestedScene !== openSearch) {
      showcaseTabs?.dispatch({ type: "cancel", tab: SHOWCASE_SEARCH_TABS[openSearch] } as never);
      openSearch = null;
    }
    if (requestedScene !== null && SHOWCASE_SEARCH_TABS[requestedScene] !== undefined) openSearch = requestedScene;

    const projects = appAtomRegistry.get(environmentProjects.projectsAtom);
    const threads = appAtomRegistry.get(environmentThreadShells.threadShellsAtom);
    const showcaseThread = threads.find((thread) => String(thread.id) === SHOWCASE_THREAD_ID);
    const hasServerFixture =
      appAtomRegistry.get(workspaceConnections.stateAtom).hasReadyEnvironment &&
      appAtomRegistry.get(workspaceConnections.environmentsAtom).length >= 3 &&
      projects.length >= 3 &&
      showcaseThread !== undefined;
    if (hasServerFixture && pendingTasks === null) seedPendingTasks();
    if (hasServerFixture && pendingTasks?.done === true) fixtureSeen = true;
    const hasFixture =
      requestedScene === "no-env" && environmentsOff.length > 0
        ? fixtureSeen
        : hasServerFixture && pendingTasks?.done === true;

    const navigationReady = rootNavigationRef.isReady();
    const rootState = navigationReady ? rootNavigationRef.getRootState() : undefined;
    // Capture-only (batch-a6f2ac): a sheet or page over the thread (/threads/e/t/git) is not the
    // thread scene; sceneFromPathname maps every /threads/* path to "thread", so it never navigated.
    const routePath = rootState ? (pathnameFromState(rootState).split(/[?#]/u, 1)[0] ?? "") : "";
    const onThreadSubpage = /^\/threads\/[^/]+\/[^/]+\/./u.test(routePath);
    const onScreen = rootState ? showcaseSceneOnScreen(requestedScene, routePath) : null;
    const routeScene = onScreen === "thread" && onThreadSubpage ? null : onScreen;
    const captureFlow = requestedScene === null ? undefined : CAPTURE_FLOWS[requestedScene];
    const probeScene = requestedScene === "dpop-upgrade" || requestedScene === "dpop-relaunch" ? requestedScene : null;
    const probeDone = requestDpopUpgradeProbe(hasFixture ? probeScene : null);
    const scene =
      probeScene !== null && !probeDone
        ? null
        : captureFlow !== undefined && flowDispatched === request && request !== null
        ? requestedScene
        : routeScene;

    if (showcaseThread) {
      const sceneDraft = requestedScene === null ? undefined : SHOWCASE_SCENE_DRAFTS[requestedScene];
      const draftKey = `${String(showcaseThread.environmentId)}:${SHOWCASE_THREAD_ID}`;
      if (sceneDraft !== undefined && (longDraftKey !== draftKey || draftScene !== requestedScene)) {
        setComposerDraftText(draftKey, sceneDraft);
        longDraftKey = draftKey;
        draftScene = requestedScene;
      } else if (sceneDraft === undefined && longDraftKey !== null) {
        setComposerDraftText(longDraftKey, "");
        longDraftKey = null;
        draftScene = null;
      }
    }

    if (
      requestedScene !== null &&
      consumedSceneRequest !== request &&
      hasFixture &&
      showcaseThread &&
      rootState
    ) {
      if (captureFlow !== undefined) {
        if (flowDispatched !== request) {
          flowDispatched = request;
          rootNavigationRef.dispatch(
            captureFlow({
              environmentId: String(showcaseThread.environmentId),
              projectId: String(showcaseThread.projectId),
              rootState,
            }),
          );
          const tabs = showcaseTabs;
          const tab = CAPTURE_TABS[requestedScene];
          if (tab !== undefined) tabs?.dispatch({ type: "select", tab } as never);
          else if (!SETTINGS_FLOW(requestedScene)) {
            tabs?.dispatch({ type: "select", tab: "threads" } as never);
          }
          if (requestedScene === "no-env") {
            environmentsOff = [...new Set(threads.map((thread) => String(thread.environmentId)))];
            setCaptureEnvironments(environmentsOff, false);
          }
          if (requestedScene === "comment-kb") selectCaptureReviewLines();
          if (requestedScene === "undo") {
            showThreadUndoNotice({
              action: "Settled",
              claim: ThreadUndo.begin("settle", "showcase-undo"),
              undo: async () => {},
            });
          }
          if (requestedScene === "settings-search") {
            tabs?.dispatch({ type: "search", tab: "settings" } as never);
            tabs?.dispatch({ type: "query", query: "appear", tab: "settings" } as never);
            tabs?.dispatch({ type: "expand", tab: "settings" } as never);
          }
        }
      }
      const navigation = { requestedScene, scene, thread: showcaseThread };
      // Arriving forgets the target, so leaving the scene before it is ready navigates back.
      if (captureFlow !== undefined) {
        lastNavigation = null;
      } else if (scene === requestedScene) {
        lastNavigation = null;
      } else if (shouldNavigateToShowcaseScene(lastNavigation, navigation)) {
        lastNavigation = navigation;
        rootNavigationRef.dispatch({
          ...showcaseNavigationAction(
            requestedScene,
            String(showcaseThread.environmentId),
            rootState,
          ),
          target: rootState.key,
        });
      }
    }

    if (scene === "agent-activity" && hasFixture) {
      if (agentActivity === null) stageAgentActivity();
    } else if (agentActivity?.done === false) {
      agentActivity = cancelRun(agentActivity);
    }

    const render = getShowcaseRenderSnapshot();
    updateReadiness(
      showcaseReadinessKey({
        scene,
        requestedScene,
        hasFixture,
        orientationSettled,
        themeApplied,
        agentActivityStaged: agentActivity?.done === true,
        themeId,
        renderSignal: render.signal,
        renderReports: render.reports,
      }),
      scene,
      request,
    );
  };

  // Steps write atoms they also observe; a nested change reruns the step once
  // the current one finishes instead of interleaving with it.
  let stepping = false;
  let stepAgain = false;
  function evaluate() {
    if (disposed) return;
    if (stepping) {
      stepAgain = true;
      return;
    }
    stepping = true;
    try {
      do {
        stepAgain = false;
        step();
      } while (stepAgain);
    } finally {
      stepping = false;
    }
  }

  const unsubscribers = [
    appAtomRegistry.subscribe(mobilePreferencesAtom, evaluate),
    appAtomRegistry.subscribe(environmentProjects.projectsAtom, evaluate),
    appAtomRegistry.subscribe(environmentThreadShells.threadShellsAtom, evaluate),
    appAtomRegistry.subscribe(workspaceConnections.stateAtom, evaluate),
    appAtomRegistry.subscribe(workspaceConnections.environmentsAtom, evaluate),
    subscribeToShowcaseRenderSignal(evaluate),
    rootNavigationRef.addListener("state", evaluate),
    (() => {
      showcaseTabListeners.add(evaluate);
      return () => showcaseTabListeners.delete(evaluate);
    })(),
  ];
  const appearanceSubscription = Appearance.addChangeListener(evaluate);
  const pollTimer = setInterval(evaluate, NATIVE_POLL_MS);
  evaluate();

  return () => {
    disposed = true;
    clearInterval(devMenuTimer);
    clearInterval(pollTimer);
    appearanceSubscription.remove();
    for (const unsubscribe of unsubscribers) unsubscribe();
    pendingTasks = cancelRun(pendingTasks);
    agentActivity = cancelRun(agentActivity);
    readiness?.cancel();
    readiness = null;
    setReadyScene(null);
  };
}

/** The capture harness waits for this marker before taking a screenshot. */
export function ShowcaseReadyMarker() {
  const scene = useSyncExternalStore(subscribeToReadyScene, getReadyScene, getReadyScene);
  if (scene === null) return null;
  return (
    <View
      pointerEvents="none"
      testID={`showcase-ready-${scene}`}
      style={{ position: "absolute", width: 1, height: 1, opacity: 0.01 }}
    />
  );
}
