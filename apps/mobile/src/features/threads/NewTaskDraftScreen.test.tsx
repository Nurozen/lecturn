import { RegistryContext } from "@effect/atom-react";
import type { EnvironmentProject } from "@lecturn/client-runtime/state/shell";
import type { IncomingShareDraft } from "../sharing/incoming-share-model";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  type VcsListRefsResult,
} from "@lecturn/contracts";
import { act, useEffect, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const native = vi.hoisted(() => ({
  dispatch: vi.fn(),
  goBack: vi.fn(),
  noop: () => null,
  environments: [] as Array<{ environmentId: string; connectionState: string }>,
  route: { key: "draft-route", name: "Thread", params: { draft: { requestId: "request" } } },
  projects: [] as EnvironmentProject[],
  branches: {
    refs: [] as VcsListRefsResult["refs"],
    data: null as VcsListRefsResult | null,
    isPending: false,
    isFetchingNextPage: false,
    error: null,
    refresh: vi.fn(),
    loadNext: vi.fn(),
  },
  shareInbox: {
    getShare: vi.fn<(id: string) => IncomingShareDraft | null>(() => null),
    consumeShare: vi.fn(),
    reserveShare: vi.fn(),
    releaseShareReservation: vi.fn(),
    isLoading: false,
  },
}));
vi.mock("react-native", () => ({
  ActivityIndicator: native.noop,
  View: native.noop,
  Pressable: native.noop,
  ScrollView: native.noop,
  Alert: { alert: vi.fn() },
  Platform: { OS: "android" },
}));
vi.mock("react-native-keyboard-controller", () => ({
  KeyboardController: { dismiss: vi.fn() },
  KeyboardStickyView: native.noop,
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({
    dispatch: native.dispatch,
    goBack: native.goBack,
    getParent: () => null,
    addListener: () => () => {},
  }),
  useFocusEffect: () => {},
  useIsFocused: () => true,
  useRoute: () => native.route,
  usePreventRemove: () => {},
  StackActions: { replace: (name: string) => ({ type: "replace", name }), push: vi.fn() },
  CommonActions: { navigate: vi.fn() },
}));
vi.mock("./use-import-thread", () => ({
  useThreadImportAvailability: () => ({ available: false }),
}));
vi.mock("../sharing/IncomingShareProvider", async () => {
  const { makeIncomingShareImports } = await import("./incomingShareImport");
  const { selectIncomingShareAttachmentsForServer } =
    await import("../sharing/incoming-share-model");
  const { Atom } = await import("effect/reactivity");
  const { appAtomRegistry } = await import("../../state/atom-registry");
  const drafts = await import("../../state/use-composer-drafts");
  return {
    useIncomingShare: () => native.shareInbox,
    handedShareIdAtom: Atom.family(() => Atom.make<string | null>(null)),
    noHandedShareIdAtom: Atom.make<string | null>(null),
    // Share imports run as a service outside the screen; this one reads the fixture inbox.
    incomingShareImports: makeIncomingShareImports({
      registry: appAtomRegistry,
      getShare: (shareId) => native.shareInbox.getShare(shareId),
      reserve: async () => {},
      release: async () => {},
      consume: async () => {},
      readDraft: drafts.getComposerDraftSnapshot,
      undoMerge: drafts.undoComposerDraftMerge,
      mergeIntoDraft: drafts.mergeComposerDraftContent,
      selectAttachments: (share) =>
        selectIncomingShareAttachmentsForServer({
          attachments: share.attachments,
          serverConfig: null,
        }),
      releaseUnusedAttachments: () => {},
      onWarnings: () => {},
      onImportFailure: () => {},
      onCancelFailure: () => {},
      leave: () => {},
    }),
  };
});
vi.mock("../agent-awareness/remoteRegistration", () => ({
  armAgentAwarenessLiveActivityForLocalWork: vi.fn(),
}));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "fixture-uuid" }));
vi.mock("../../lib/composerImages", () => ({
  composerStripAttachments: (attachments: ReadonlyArray<unknown>) => attachments,
  removePersistedComposerAttachmentFile: vi.fn(),
}));
vi.mock("../../lib/attachmentUpload", () => ({ releasePendingAttachmentUploads: vi.fn() }));
vi.mock("../sharing/incoming-share-storage", () => ({ loadIncomingShareDrafts: async () => [] }));
vi.mock("expo-file-system", () => ({
  Paths: { document: { uri: "file:///fixture" } },
  Directory: class {
    create() {}
    list() {
      return [];
    }
  },
  File: class {
    exists = false;
    create() {}
    write() {}
    moveSync() {}
    async text() {
      return "{}";
    }
  },
}));
vi.mock("../../state/thread-outbox-storage", () => ({
  expoThreadOutboxStorage: {
    load: async () => ({ messages: [], errors: [] }),
    write: async () => {},
    remove: async () => {},
  },
  flushThreadOutboxWrites: async () => {},
}));
vi.mock("../../state/entities", () => ({
  useListedProjects: () => native.projects,
  useNewThreadTargetProjects: () => native.projects,
  useListedThreadShells: () => [],
  useThreadShells: () => [],
  useEnvironmentServerConfig: () => null,
  useServerConfigs: () => new Map(),
  useThreadListingCapabilities: () => new Map(),
}));
vi.mock("../../state/preferences", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  return { mobilePreferencesAtom: Atom.make(AsyncResult.success({})) };
});
vi.mock("../../state/use-worktree-repository-choices", () => ({
  useWorktreeRepositoryChoices: () => ({ choices: [], tracksGitRepositories: false }),
}));
vi.mock("../../state/project-has-threads", () => ({ useProjectHasThreads: () => false }));
vi.mock("../triage/usePrepareTriage", () => ({ usePrepareTriage: () => vi.fn() }));
vi.mock("./useRememberThreadProject", () => ({ useRememberThreadProject: () => {} }));
vi.mock("../../state/shell", () => ({
  useEnvironmentShellReadiness: () => ({ cacheRead: true, status: "live", hasError: false }),
}));
vi.mock("../../state/workspace", () => ({
  useConnectionsReady: () => true,
  useWorkspaceEnvironments: () => native.environments,
}));
vi.mock("../../state/project-grouping", () => ({
  useMobileProjectGroupingSettings: () => ({ sidebarProjectGroupingMode: "none" }),
}));
vi.mock("../../state/use-remote-environment-registry", () => ({
  useSavedRemoteConnections: () => ({ savedConnectionsById: {} }),
  setPendingConnectionError: vi.fn(),
  useRemoteConnectionStatus: () => ({ connectedEnvironments: [] }),
  useRemoteConnections: () => ({ onReconnectEnvironment: vi.fn() }),
  useRemoteEnvironmentRuntime: () => null,
}));
// Fixture connections hold every grant; the real session module pulls the
// connection runtime into this screen test.
vi.mock("../../state/session", () => ({
  environmentSession: { sessionStateAtom: () => null },
  readEnvironmentScope: () => true,
  useEnvironmentScope: () => true,
}));
vi.mock("../../state/presentation", () => ({
  useEnvironmentPresentation: () => ({ isReady: true, presentation: null }),
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: null, isPending: false }),
}));
vi.mock("../../state/queries", () => ({
  useDebouncedValue: (value: string) => value,
  usePaginatedBranches: () => native.branches,
  // The unfiltered ref list answers the repository check.
  useBranches: () => ({ data: { isRepo: true }, isPending: false }),
}));
vi.mock("../../state/projects", () => ({
  projectEnvironment: {
    readFile: vi.fn(),
    delete: { label: "project.delete" },
    openScratch: { label: "project.openScratch" },
  },
}));
vi.mock("../../state/vcs", () => ({ vcsEnvironment: { status: vi.fn() } }));
vi.mock("../../state/peerLinks", () => ({ useLinkedEnvironments: () => new Map() }));
vi.mock("../../state/olderSettledShelf", () => ({ useOlderSettledCount: () => 0 }));
vi.mock("../../state/sourceControl", () => ({
  sourceControlEnvironment: {
    cancelProjectClone: { label: "clone.cancel" },
    retryProjectClone: { label: "clone.retry" },
  },
}));
vi.mock("../../state/server", async () => {
  const { Atom } = await import("effect/reactivity");
  const config = Atom.make(null);
  return { serverEnvironment: { configValueAtom: () => config } };
});
vi.mock("../../state/use-thread-outbox", async () => {
  const { useAtomValue } = await import("@effect/atom-react");
  const { threadOutboxManager } = await import("../../state/thread-outbox");
  return {
    holdEditingQueuedMessage: vi.fn(),
    releaseEditingQueuedMessage: vi.fn(),
    useThreadOutboxMessages: () => useAtomValue(threadOutboxManager.queuedMessagesByThreadKeyAtom),
  };
});
vi.mock("../../state/composer-attachment-uploads", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    composerAttachmentUploadsAtom: Atom.make({}),
    composerAttachmentUploadBlockReason: () => null,
    composerAttachmentsStillUploading: () => false,
  };
});
vi.mock("../../components/ArcaneBackdrop", () => ({ ArcaneBackdrop: native.noop }));
vi.mock("../../components/ComposerEditor", () => ({ ComposerEditor: native.noop }));
vi.mock("../../components/ComposerToolbar", () => ({
  ComposerInlineControl: native.noop,
}));
vi.mock("../../components/ui/AppBar", () => ({ AppBar: native.noop }));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: native.noop }));
vi.mock("../../native/NativeScrollViewMarker", () => ({
  NativeScrollEdgeEffectsContext: native.noop,
}));
vi.mock("../../native/native-glass", () => ({ NATIVE_LIQUID_GLASS_SUPPORTED: false }));
vi.mock("../../state/use-composer-attachment-actions", () => ({
  useComposerAttachmentActions: () => ({}),
}));
vi.mock("../layout/workspace/useAndroidWorkspaceNavigation", () => ({
  useWorkspaceBackNavigation: () => vi.fn(),
}));
vi.mock("../connection/connectionTone", () => ({ connectionTone: () => null }));
vi.mock("../connection/ConnectionStatusDot", () => ({ ConnectionStatusDot: native.noop }));
vi.mock("./DraftEnvironmentControl", () => ({ DraftEnvironmentControl: native.noop }));
vi.mock("./DraftThreadHeader", () => ({ DraftThreadHeader: native.noop }));
vi.mock("./ProjectCloneBanner", () => ({ ProjectCloneBanner: native.noop }));
vi.mock("./ThreadScreenHost", () => ({
  ThreadScreenBinding: native.noop,
  ThreadScreenFallback: native.noop,
}));
vi.mock("./draft-thread-shell", () => ({ draftThreadShell: () => ({}) }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: native.noop }));
vi.mock("../../components/ui/AppText", () => ({ AppText: native.noop }));
vi.mock("../contextual/ContextualDraftControl", () => ({ ContextualDraftControl: native.noop }));

import { NewTaskDraftScreen } from "./NewTaskDraftScreen";
import { NewTaskFlowProvider, useNewTaskFlow } from "./new-task-flow-provider";
import { pruneNewTaskFlowStates } from "./new-task-flow-state";
import { appAtomRegistry } from "../../state/atom-registry";
import { threadOutboxManager } from "../../state/thread-outbox";
import {
  composerDraftsAtom,
  createNewTaskDraft,
  getComposerDraftSnapshot,
  resetComposerDraftsLoadState,
  mergeComposerDraftContent,
  setComposerDraftText,
  updateComposerDraftSettings,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";

const project: EnvironmentProject = {
  environmentId: EnvironmentId.make("host"),
  id: ProjectId.make("project"),
  title: "Lecturn",
  workspaceRoot: "/fixture/lecturn",
  repositoryIdentity: null,
  defaultModelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  scripts: [],
  createdAt: "2026-10-14T00:00:00.000Z",
  updatedAt: "2026-10-14T00:00:00.000Z",
};
const initialProjectRef = {
  environmentId: project.environmentId,
  projectId: project.id,
  branch: "main",
  worktreePath: "/fixture/main-worktree",
};
const metadata = {
  threadId: "task",
  messageId: "message",
  commandId: "command",
  createdAt: "2026-10-14T00:00:00.000Z",
};
const contextual = { enabled: false, sourceIds: ["source"] };
let root: Root;
let flow: ReturnType<typeof useNewTaskFlow>;

function Probe() {
  const state = useNewTaskFlow();
  useEffect(() => {
    flow = state;
  }, [state]);
  return null;
}
async function render(props?: ComponentProps<typeof NewTaskDraftScreen>) {
  await act(async () =>
    root.render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <NewTaskFlowProvider
          flowKey="test-flow"
          {...(props?.draftId ? { routeDraftId: props.draftId } : {})}
        >
          <Probe />
          {props ? <NewTaskDraftScreen {...props} /> : null}
        </NewTaskFlowProvider>
      </RegistryContext.Provider>,
    ),
  );
}
function draftKeys() {
  return Object.keys(appAtomRegistry.get(composerDraftsAtom));
}
function loadBranches(defaultBranch: string, isRemote = false) {
  native.branches.refs = [
    { name: defaultBranch, current: false, isDefault: true, isRemote, worktreePath: null },
    {
      name: "feature",
      current: true,
      isDefault: false,
      isRemote: false,
      worktreePath: "/fixture/feature-worktree",
    },
  ];
  native.branches.data = {
    refs: native.branches.refs,
    isRepo: true,
    hasPrimaryRemote: true,
    nextCursor: null,
    totalCount: native.branches.refs.length,
  };
}

beforeEach(async () => {
  vi.clearAllMocks();
  native.shareInbox.getShare.mockReturnValue(null);
  native.projects = [project];
  native.environments = [];
  pruneNewTaskFlowStates({ routes: [] });
  native.branches.refs = [];
  native.branches.data = null;
  appAtomRegistry.set(composerDraftsAtom, {});
  appAtomRegistry.set(threadOutboxManager.queuedMessagesByThreadKeyAtom, {});
  resetComposerDraftsLoadState();
  await waitForComposerDraftsLoaded();
  const document = { nodeType: 9, addEventListener() {}, removeEventListener() {} };
  const container = {
    nodeType: 1,
    tagName: "DIV",
    namespaceURI: "http://www.w3.org/1999/xhtml",
    ownerDocument: document,
    addEventListener() {},
    removeEventListener() {},
  };
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", { document, HTMLIFrameElement: EventTarget });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(container as unknown as HTMLElement);
});
afterEach(async () => {
  await act(() => root.unmount());
  vi.unstubAllGlobals();
});

describe("native direct new-task entry", () => {
  it.each([
    ["main", "host"],
    ["develop", "host"],
    ["main", "remote-account"],
    ["develop", "remote-account"],
  ])(
    "preserves the prepared local main checkout over available default %s on %s",
    async (defaultBranch, environment) => {
      const target = {
        ...project,
        environmentId: EnvironmentId.make(environment),
        defaultThreadEnvMode: "worktree" as const,
      };
      native.projects = [target];
      loadBranches(defaultBranch);
      await render();
      expect(flow.draftKey).toBeNull();
      const request = { ...initialProjectRef, environmentId: target.environmentId };
      await render({ initialProjectRef: request });
      const key = flow.draftKey!;
      const preparedSelection = {
        mode: "local",
        branch: "main",
        worktreePath: "/fixture/main-worktree",
        startFromOrigin: false,
      };
      expect(getComposerDraftSnapshot(key).workspaceSelection).toEqual(preparedSelection);
      expect(flow.workspaceMode).toBe("local");
      expect(flow.selectedBranchName).toBe("main");
      expect(flow.selectedWorktreePath).toBe(request.worktreePath);
      expect(flow.startFromOrigin).toBe(false);
      await act(() => flow.setPrompt("Use the prepared checkout"));
      expect(flow.buildPendingTaskMessage(metadata)).toMatchObject({
        environmentId: target.environmentId,
        text: "Use the prepared checkout",
        creation: {
          workspaceMode: "local",
          branch: "main",
          worktreePath: request.worktreePath,
        },
      });
      if (environment === "remote-account") {
        // Another account can expose the same project id without owning this draft.
        native.projects = [project, target];
      }
      loadBranches("replacement-default");
      await render({ initialProjectRef: request });
      expect(flow.selectedProject).toBe(target);
      expect(flow.draftKey).toBe(key);
      expect(draftKeys()).toEqual([key]);
      expect(getComposerDraftSnapshot(key).workspaceSelection).toEqual(preparedSelection);
    },
  );

  it.each([false, true])(
    "still initializes an ordinary worktree draft from a default ref (remote: %s)",
    async (isRemote) => {
      native.projects = [{ ...project, defaultThreadEnvMode: "worktree" }];
      const branch = isRemote ? "origin/develop" : "develop";
      loadBranches(branch, isRemote);
      await render({ initialProjectRef: { ...initialProjectRef, branch: null } });
      await act(() => flow.setPrompt("Create a worktree"));
      // The branch default is derived from refs, not written back to the draft.
      expect({
        mode: flow.workspaceMode,
        branch: flow.selectedBranchName,
        worktreePath: flow.selectedWorktreePath,
      }).toEqual({ mode: "worktree", branch, worktreePath: null });
      expect(flow.buildPendingTaskMessage(metadata)).toMatchObject({
        text: "Create a worktree",
        creation: { workspaceMode: "worktree", branch, worktreePath: null },
      });
    },
  );

  it("keeps the inferred project draft-free until entering its composer, then accepts a sendable prompt on the prepared branch", async () => {
    await render();
    expect(flow.selectedProject).toBe(project);
    expect(flow.draftKey).toBeNull();
    expect(draftKeys()).toEqual([]);
    await render({ initialProjectRef });
    const key = flow.draftKey;
    expect(key).not.toBeNull();
    expect(key).toMatch(/^new-task:[^:]+$/);
    expect(draftKeys()).toEqual([key]);
    await act(() => {
      flow.setPrompt("Task recovery fixture");
      updateComposerDraftSettings(key!, { contextual });
    });
    expect(flow.prompt).toBe("Task recovery fixture");
    expect(getComposerDraftSnapshot(key!).project).toMatchObject({
      environmentId: project.environmentId,
      projectId: project.id,
    });
    expect(flow.buildPendingTaskMessage(metadata)).toMatchObject({
      text: "Task recovery fixture",
      modelSelection: project.defaultModelSelection,
      creation: {
        projectId: project.id,
        workspaceMode: "local",
        branch: "main",
        worktreePath: initialProjectRef.worktreePath,
        contextual,
      },
    });
    await render({ initialProjectRef });
    expect(flow.draftKey).toBe(key);
    expect(draftKeys()).toEqual([key]);
  });

  it("also binds ordinary direct entry without a branch preset", async () => {
    await render({ initialProjectRef: { ...initialProjectRef, branch: null } });
    expect(flow.draftKey).not.toBeNull();
    await act(() => flow.setPrompt("Fresh task"));
    expect(flow.buildPendingTaskMessage(metadata)?.text).toBe("Fresh task");
  });

  it("keeps an active real draft's identity and content, and applies a branch preset only once", async () => {
    native.projects = [{ ...project, defaultThreadEnvMode: "worktree" }];
    loadBranches("develop");
    await render();
    await act(() => flow.setProject(project));
    const key = flow.draftKey!;
    await act(async () => {
      flow.setPrompt("Existing work");
      updateComposerDraftSettings(key, { contextual });
      await mergeComposerDraftContent(key, { text: "", attachments: [], sourceShareId: "share" });
    });
    await render({ initialProjectRef });
    expect(flow.draftKey).toBe(key);
    expect(draftKeys()).toEqual([key]);
    expect(getComposerDraftSnapshot(key)).toMatchObject({
      text: "Existing work",
      contextual,
      importedShareIds: ["share"],
      workspaceSelection: { branch: "main" },
    });
    await act(() =>
      flow.selectBranch({ name: "feature", current: false, isDefault: false, worktreePath: null }),
    );
    await render({ initialProjectRef });
    expect(flow.selectedBranchName).toBe("feature");
    expect(flow.buildPendingTaskMessage(metadata)?.creation?.contextual).toEqual(contextual);
    const otherProject = { ...project, id: ProjectId.make("other") };
    native.projects = [project, otherProject];
    await act(() => flow.setProject(otherProject));
    await render({ initialProjectRef });
    expect(flow.selectedProject).toBe(otherProject);
    expect(flow.draftKey).toBe(key);
    expect(flow.prompt).toBe("Existing work");
    expect(draftKeys()).toEqual([key]);
  });

  it("imports shared text into the newly bound branch draft once", async () => {
    native.projects = [{ ...project, defaultThreadEnvMode: "worktree" }];
    loadBranches("develop");
    const share: IncomingShareDraft = {
      schemaVersion: 1,
      id: "incoming-share",
      createdAt: metadata.createdAt,
      text: "Shared work",
      attachments: [],
      warnings: [],
    };
    native.shareInbox.getShare.mockReturnValue(share);
    await render({ initialProjectRef, incomingShareId: share.id });
    const key = flow.draftKey!;
    expect(getComposerDraftSnapshot(key)).toMatchObject({
      text: "Shared work",
      importedShareIds: [share.id],
    });
    expect(flow.buildPendingTaskMessage(metadata)).toMatchObject({
      text: "Shared work",
      creation: { branch: "main" },
    });
    await render({ initialProjectRef, incomingShareId: share.id });
    expect(flow.draftKey).toBe(key);
    expect(flow.prompt).toBe("Shared work");
    expect(draftKeys()).toEqual([key]);
  });

  it("waits for a resumed draft's project without creating a fallback draft", async () => {
    const key = createNewTaskDraft({ environmentId: project.environmentId, projectId: project.id });
    setComposerDraftText(key, "Resume after reconnect");
    native.projects = [{ ...project, environmentId: EnvironmentId.make("other-host") }];
    // The draft's own machine is known but offline while another account's loads.
    native.environments = [{ environmentId: project.environmentId, connectionState: "offline" }];
    await render({ initialProjectRef, draftId: key });
    expect(flow.draftKey).toBeNull();
    expect(draftKeys()).toEqual([key]);
    native.projects = [project];
    await render({ initialProjectRef, draftId: key });
    expect(flow.draftKey).toBe(key);
    expect(flow.prompt).toBe("Resume after reconnect");
    expect(draftKeys()).toEqual([key]);
  });

  it("resumes the named recovered draft without applying the direct-entry project or branch", async () => {
    native.projects = [{ ...project, defaultThreadEnvMode: "worktree" }];
    loadBranches("develop");
    const key = createNewTaskDraft({ environmentId: project.environmentId, projectId: project.id });
    setComposerDraftText(key, "Recovered work");
    updateComposerDraftSettings(key, {
      contextual,
      workspaceSelection: {
        mode: "local",
        branch: "recovery",
        worktreePath: "/fixture/recovery-worktree",
        startFromOrigin: false,
      },
    });
    await render({ initialProjectRef, draftId: key });
    expect(flow.draftKey).toBe(key);
    expect(draftKeys()).toEqual([key]);
    expect(flow.buildPendingTaskMessage(metadata)).toMatchObject({
      text: "Recovered work",
      creation: {
        workspaceMode: "local",
        branch: "recovery",
        worktreePath: "/fixture/recovery-worktree",
        contextual,
      },
    });
  });
});
