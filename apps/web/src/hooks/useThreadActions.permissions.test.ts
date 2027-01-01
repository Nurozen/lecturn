import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  EnvironmentId,
  GitCommandError,
  ProjectId,
  type TaskFolder,
  ThreadId,
  type ScopedThreadRef,
} from "@lecturn/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { scopedThreadKey } from "@lecturn/client-runtime/environment";
import { useDiffPanelStore } from "../diffPanelStore";
import { browserMiniPlayerSource, usePreviewMiniPlayerStore } from "../previewMiniPlayerStore";
import { useRightPanelStore } from "../rightPanelStore";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

const state = vi.hoisted(() => ({
  serverConfig: { shellThreadFamilies: false },
  familyLookupFails: false,
  worktreeThreadIds: [] as string[],
  worktreeLookupFails: false,
  heldByWorkspace: false,
  taskFolder: null as TaskFolder | null | "unreadable",
  /** Checkouts with uncommitted changes, and those whose Git status cannot be read. */
  uncommitted: [] as string[],
  unreadable: [] as string[],
  scopes: new Map<string, Set<string>>(),
  threads: [] as {
    environmentId: EnvironmentId;
    id: ThreadId;
    projectId: ProjectId;
    title: string;
    worktreePath: string | null;
    lineage: {
      parentThreadId: ThreadId | null;
      relationshipToParent: "fork" | null;
      rootThreadId: ThreadId;
      sideChat?: boolean;
    };
    session: { status: "ready" | "stopped" } | null;
    latestTurn: null;
  }[],
  familyThreads: [] as {
    id: ThreadId;
    lineage: { parentThreadId: ThreadId | null; sideChat?: boolean };
  }[],
  requests: [] as { action: string; environmentId: string; input: { threadId?: string } }[],
  localEffects: [] as string[],
  confirm: vi.fn<(message: string) => Promise<boolean>>(),
  toasts: [] as string[],
  toastDescriptions: [] as unknown[],
  removalError: null as Error | null,
  afterRequest: undefined as ((action: string) => void) | undefined,
  sessionLookupFails: false,
}));

vi.mock("react", () => ({
  useCallback: (callback: unknown) => callback,
  useMemo: (factory: () => unknown) => factory(),
  useRef: (current: unknown) => ({ current }),
}));
vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({
    state: { location: { href: "/" }, matches: [] },
    history: { subscribe: () => () => {} },
    navigate: async () => {},
  }),
}));
vi.mock("../state/session", () => ({
  environmentSession: { sessionStateAtom: "session" },
  readEnvironmentScope: (environmentId: string, scope: string) =>
    state.scopes.get(environmentId)?.has(scope) === true,
  readEnvironmentScopeDenied: (environmentId: string, scope: string) =>
    state.scopes.get(environmentId)?.has(scope) !== true,
}));
vi.mock("../state/use-atom-command", () => ({
  useAtomCommand:
    (action: string) =>
    async (request: { environmentId: string; input: { threadId?: string; cwd?: string } }) => {
      if (action === "refreshLocalStatusForPicker") {
        const cwd = request.input.cwd!;
        return state.unreadable.includes(cwd)
          ? AsyncResult.failure(Cause.fail(new Error("Git status failed")))
          : AsyncResult.success({
              isRepo: !cwd.endsWith("/not-a-repository"),
              hasWorkingTreeChanges: state.uncommitted.includes(cwd),
            });
      }
      state.requests.push({ action, ...request });
      const scope =
        action === "removeWorktree" ? AuthSourceControlWriteScope : AuthOrchestrationOperateScope;
      if (!state.scopes.get(request.environmentId)?.has(scope)) {
        return AsyncResult.failure(Cause.fail(new Error("Server denied the request")));
      }
      if (action === "removeWorktree" && state.removalError !== null)
        return AsyncResult.failure(Cause.fail(state.removalError));
      state.afterRequest?.(action);
      return AsyncResult.success(undefined);
    },
}));
vi.mock("../state/use-atom-query-runner", () => ({
  useAtomQueryRunner: (family: unknown) => async (environmentId: string) =>
    family === "threadFamily"
      ? state.familyLookupFails
        ? AsyncResult.failure(Cause.fail(new Error("Family lookup failed")))
        : AsyncResult.success({ threads: state.familyThreads })
      : family === "worktreeThreadIds"
        ? state.worktreeLookupFails
          ? AsyncResult.failure(Cause.fail(new Error("Worktree lookup failed")))
          : AsyncResult.success({
              threadIds: state.worktreeThreadIds,
              ...(state.heldByWorkspace ? { heldByWorkspace: true } : {}),
            })
        : family === "taskFolder"
          ? state.taskFolder === "unreadable"
            ? AsyncResult.failure(Cause.fail(new Error("Task folder lookup failed")))
            : AsyncResult.success({ taskFolder: state.taskFolder })
          : state.sessionLookupFails
            ? AsyncResult.failure(Cause.fail(new Error("Session lookup failed")))
            : AsyncResult.success({
                authenticated: true,
                scopes: [...(state.scopes.get(environmentId) ?? [])],
                auth: { serverUpdateScope: "environment:maintain" },
              }),
}));
vi.mock("../state/orchestration", () => ({
  orchestrationEnvironment: {
    threadFamily: "threadFamily",
    worktreeThreadIds: "worktreeThreadIds",
  },
}));
vi.mock("../state/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../state/server")>();
  const { Atom } = await import("effect/reactivity");
  return {
    ...actual,
    environmentServerConfigsAtom: Atom.make(new Map([["secondary", state.serverConfig]])),
  };
});
vi.mock("../state/threads", () => ({
  threadEnvironment: Object.fromEntries(
    [
      "archive",
      "unarchive",
      "delete",
      "settle",
      "unsettle",
      "pin",
      "unpin",
      "reorderPin",
      "snooze",
      "unsnooze",
      "stopSession",
    ].map((action) => [action, action]),
  ),
}));
vi.mock("../state/vcs", () => ({
  vcsEnvironment: {
    removeWorktree: "removeWorktree",
    refreshStatus: "refreshStatus",
    refreshLocalStatusForPicker: "refreshLocalStatusForPicker",
  },
}));
vi.mock("../state/filesystem", () => ({ filesystemEnvironment: { taskFolder: "taskFolder" } }));
vi.mock("../state/entities", () => ({
  readEnvironmentServerConfigLoaded: () => true,
  readThreadShell: (ref: ScopedThreadRef) =>
    state.threads.find(
      (thread) => thread.environmentId === ref.environmentId && thread.id === ref.threadId,
    ) ?? null,
  readThreadShells: () => state.threads,
  readEnvironmentThreadRefs: (environmentId: EnvironmentId) =>
    state.threads
      .filter((thread) => thread.environmentId === environmentId)
      .map((thread) => ({ environmentId, threadId: thread.id })),
  readProject: () => ({ workspaceRoot: "/project" }),
  readDelegatedUnderParent: () => new Set(),
}));
vi.mock("../components/Sidebar.logic", () => ({
  getFallbackThreadIdAfterDelete: () => null,
  pinOrderKeyBetween: () => "a",
}));
vi.mock("../composerDraftStore", () => ({
  useComposerDraftStore: (select: (store: unknown) => unknown) =>
    select({
      clearDraftThread: (ref: ScopedThreadRef) =>
        state.localEffects.push(`clear-draft:${ref.threadId}`),
      clearProjectDraftThreadById: () => state.localEffects.push("clear-project-draft"),
    }),
}));
vi.mock("../terminalUiStateStore", () => ({
  useTerminalUiStateStore: (select: (store: unknown) => unknown) =>
    select({
      clearTerminalUiState: () => state.localEffects.push("clear-terminal-ui"),
    }),
}));
vi.mock("../uiStateStore", () => ({
  useUiStateStore: (select: (store: unknown) => unknown) =>
    select({
      markThreadVisited: () => state.localEffects.push("mark-visited"),
    }),
}));
vi.mock("../lib/archivedThreadsState", () => ({
  refreshArchivedThreadsForEnvironment: () => state.localEffects.push("refresh-archive"),
}));
vi.mock("../lib/composerDraftUploads", () => ({
  releaseComposerDraftUploads: (ref: ScopedThreadRef) =>
    state.localEffects.push(`release-uploads:${ref.threadId}`),
}));
vi.mock("../localApi", () => ({
  readLocalApi: () => ({ dialogs: { confirm: state.confirm } }),
}));
vi.mock("../threadRoutes", () => ({
  resolveThreadRouteRef: () => null,
  buildThreadRouteParams: (ref: ScopedThreadRef) => ref,
}));
vi.mock("../components/ui/toast", () => ({
  stackedThreadToast: (toast: unknown) => toast,
  toastManager: {
    add: (toast: { title?: string; description?: unknown }) => {
      if (toast.title) state.toasts.push(toast.title);
      state.toastDescriptions.push(toast.description);
    },
  },
}));
vi.mock("./useHandleNewThread", () => ({ useNewThreadHandler: () => async () => {} }));
vi.mock("./useSettings", () => ({
  useClientSettings: (select: (settings: unknown) => unknown) =>
    select({
      sidebarThreadSortOrder: "createdAt",
      confirmThreadDelete: true,
      confirmThreadUnpin: true,
    }),
}));

import { useThreadActions } from "./useThreadActions";

function seedThreadPanelState(ref: ScopedThreadRef) {
  useRightPanelStore.getState().show(ref);
  useDiffPanelStore.getState().selectGitScope(ref, "branch");
  usePreviewMiniPlayerStore.getState().open(ref, browserMiniPlayerSource("tab"));
}

function threadPanelStatePresence(ref: ScopedThreadRef) {
  const key = scopedThreadKey(ref);
  return {
    rightPanel: key in useRightPanelStore.getState().byThreadKey,
    diffPanel: key in useDiffPanelStore.getState().byThreadKey,
    miniPlayer: key in usePreviewMiniPlayerStore.getState().byThreadKey,
  };
}
const panelStateKept = { rightPanel: true, diffPanel: true, miniPlayer: true };
const panelStateCleared = { rightPanel: false, diffPanel: false, miniPlayer: false };

const primary = EnvironmentId.make("primary");
const secondary = EnvironmentId.make("secondary");
const target = { environmentId: secondary, threadId: ThreadId.make("thread") };
type ThreadActions = ReturnType<typeof useThreadActions>;
const operations = [
  {
    name: "archive",
    run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.archiveThread(ref),
  },
  {
    name: "unarchive",
    run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.unarchiveThread(ref),
  },
  {
    name: "settle",
    run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.settleThread(ref),
  },
  {
    name: "unsettle",
    run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.unsettleThread(ref),
  },
  {
    name: "snooze",
    run: (actions: ThreadActions, ref: ScopedThreadRef) =>
      actions.snoozeThread(ref, "2099-01-01T00:00:00Z"),
  },
  {
    name: "unsnooze",
    run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.unsnoozeThread(ref),
  },
  { name: "pin", run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.pinThread(ref) },
  {
    name: "unpin",
    run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.unpinThread(ref),
  },
  {
    name: "reorderPin",
    run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.reorderPinnedThread(ref, "b"),
  },
] as const;

beforeEach(() => {
  state.serverConfig.shellThreadFamilies = false;
  state.familyLookupFails = false;
  state.familyThreads = [];
  state.worktreeThreadIds = [];
  state.worktreeLookupFails = false;
  state.heldByWorkspace = false;
  state.taskFolder = null;
  state.uncommitted = [];
  state.unreadable = [];
  state.scopes = new Map([
    [primary, new Set([AuthOrchestrationOperateScope])],
    [secondary, new Set<string>()],
  ]);
  state.threads = [
    {
      environmentId: secondary,
      id: target.threadId,
      projectId: ProjectId.make("project"),
      title: "Thread",
      worktreePath: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: target.threadId },
      session: null,
      latestTurn: null,
    },
  ];
  state.requests = [];
  state.localEffects = [];
  state.confirm.mockReset().mockResolvedValue(true);
  state.toasts = [];
  state.toastDescriptions = [];
  state.removalError = null;
  state.afterRequest = undefined;
  state.sessionLookupFails = false;
  useRightPanelStore.setState(useRightPanelStore.getInitialState(), true);
  useDiffPanelStore.setState(useDiffPanelStore.getInitialState(), true);
  usePreviewMiniPlayerStore.setState(usePreviewMiniPlayerStore.getInitialState(), true);
});

describe("thread action permissions", () => {
  it.each(operations)("$name requires the target environment's grant", async ({ run }) => {
    const result = await run(useThreadActions(), target);
    expect(result._tag).toBe("Failure");
    expect(state.requests).toEqual([]);
    expect(state.localEffects).toEqual([]);
  });

  it.each(operations)("$name rechecks a retained callback after revocation", async ({ run }) => {
    state.scopes.get(secondary)!.add(AuthOrchestrationOperateScope);
    const actions = useThreadActions();
    state.scopes.get(secondary)!.clear();
    await run(actions, target);
    expect(state.requests).toEqual([]);
  });

  it.each(operations)(
    "$name works after the target gains only task permission",
    async ({ name, run }) => {
      const actions = useThreadActions();
      state.scopes.get(primary)!.clear();
      state.scopes.get(secondary)!.add(AuthOrchestrationOperateScope);
      expect((await run(actions, target))._tag).toBe("Success");
      expect(state.requests).toEqual([
        expect.objectContaining({ action: name, environmentId: secondary }),
      ]);
    },
  );

  it.each(["confirmAndDeleteThread", "confirmAndUnpinThread"] as const)(
    "%s blocks a forbidden confirmation",
    async (action) => {
      await useThreadActions()[action](target);
      expect(state.confirm).not.toHaveBeenCalled();
      expect(state.requests).toEqual([]);
    },
  );

  it.each(["confirmAndDeleteThread", "confirmAndUnpinThread"] as const)(
    "%s rechecks after the confirmation",
    async (action) => {
      state.scopes.get(secondary)!.add(AuthOrchestrationOperateScope);
      const confirmation = deferred<boolean>();
      state.confirm.mockReturnValue(confirmation.promise);
      const result = useThreadActions()[action](target);
      expect(state.confirm).toHaveBeenCalledOnce();
      state.scopes.get(secondary)!.clear();
      confirmation.resolve(true);
      await result;
      expect(state.requests).toEqual([]);
      expect(state.localEffects).toEqual([]);
    },
  );

  it("names an archived thread in its delete confirmation and preserves it on cancel", async () => {
    state.threads = [];
    state.scopes.get(secondary)!.add(AuthOrchestrationOperateScope);
    state.confirm.mockResolvedValue(false);
    await useThreadActions().confirmAndDeleteThread(target, "Archived release notes");
    expect(state.confirm).toHaveBeenCalledWith(
      expect.stringContaining('Delete thread "Archived release notes"?'),
      { variant: "destructive" },
    );
    expect(state.requests).toEqual([]);
  });

  it("deletes an archived thread only with its own environment's grant", async () => {
    state.serverConfig.shellThreadFamilies = true;
    state.familyThreads = [
      {
        id: ThreadId.make("side-chat"),
        lineage: { parentThreadId: target.threadId, sideChat: true },
      },
      { id: ThreadId.make("fork"), lineage: { parentThreadId: target.threadId } },
      {
        id: ThreadId.make("other-side-chat"),
        lineage: { parentThreadId: ThreadId.make("other-parent"), sideChat: true },
      },
    ];
    state.threads = [];
    seedThreadPanelState(target);
    const actions = useThreadActions();
    await actions.deleteThread(target);
    expect(state.requests).toEqual([]);
    expect(threadPanelStatePresence(target)).toEqual(panelStateKept);
    state.scopes.get(secondary)!.add(AuthOrchestrationOperateScope);
    expect((await actions.deleteThread(target))._tag).toBe("Success");
    expect(state.requests).toEqual([
      expect.objectContaining({ action: "delete", environmentId: secondary }),
    ]);
    expect(threadPanelStatePresence(target)).toEqual(panelStateCleared);
    expect(state.localEffects).toEqual([
      "release-uploads:thread",
      "clear-draft:thread",
      "release-uploads:side-chat",
      "clear-draft:side-chat",
      "refresh-archive",
      "clear-terminal-ui",
    ]);
    expect(state.localEffects).not.toContain("clear-draft:fork");
    expect(state.localEffects).not.toContain("clear-draft:other-side-chat");

    // The family read only finds drafts to clear; it never blocks the delete.
    state.familyLookupFails = true;
    state.requests = [];
    state.localEffects = [];
    expect((await actions.deleteThread(target))._tag).toBe("Success");
    expect(state.requests).toEqual([
      expect.objectContaining({ action: "delete", environmentId: secondary }),
    ]);
    expect(state.localEffects).toContain("clear-draft:thread");
  });

  it("stops before delete and local cleanup when permission is revoked during session stop", async () => {
    state.scopes.get(secondary)!.add(AuthOrchestrationOperateScope);
    state.threads[0]!.session = { status: "ready" };
    state.afterRequest = () => state.scopes.get(secondary)!.clear();
    seedThreadPanelState(target);
    expect((await useThreadActions().deleteThread(target))._tag).toBe("Failure");
    expect(state.requests.map((request) => request.action)).toEqual(["stopSession"]);
    expect(state.localEffects).toEqual([]);
    expect(threadPanelStatePresence(target)).toEqual(panelStateKept);
  });

  it.each([
    { reason: "without source-control permission", sessionLookupFails: false },
    { reason: "when the permission lookup fails", sessionLookupFails: true },
  ])("deletes a worktree thread and keeps its worktree $reason", async ({ sessionLookupFails }) => {
    state.scopes.get(secondary)!.add(AuthOrchestrationOperateScope);
    state.threads[0]!.worktreePath = "/worktrees/thread";
    state.sessionLookupFails = sessionLookupFails;
    seedThreadPanelState(target);
    expect((await useThreadActions().deleteThread(target))._tag).toBe("Success");
    expect(state.confirm).not.toHaveBeenCalled();
    expect(state.requests.map((request) => request.action)).toEqual(["stopSession", "delete"]);
    expect(state.localEffects).toContain("clear-terminal-ui");
    expect(threadPanelStatePresence(target)).toEqual(panelStateCleared);
  });

  it("offers to delete the worktree that only its side chats share", async () => {
    state.scopes
      .get(secondary)!
      .add(AuthOrchestrationOperateScope)
      .add(AuthSourceControlWriteScope);
    state.threads[0]!.worktreePath = "/worktrees/thread";
    state.threads.push({
      ...state.threads[0]!,
      id: ThreadId.make("side-chat"),
      lineage: {
        parentThreadId: target.threadId,
        relationshipToParent: "fork",
        rootThreadId: target.threadId,
        sideChat: true,
      },
    });
    expect((await useThreadActions().deleteThread(target))._tag).toBe("Success");
    expect(state.confirm).toHaveBeenCalledOnce();
    // The removal is forced, so the question names what only exists there.
    expect(state.confirm.mock.calls[0]![0]).toContain("Files in it that are not committed");
    expect(state.requests.map((request) => request.action)).toEqual([
      "stopSession",
      "delete",
      "removeWorktree",
      "refreshStatus",
    ]);
  });

  const taskFolder: TaskFolder = {
    root: "/worktrees/thread",
    projectId: ProjectId.make("project"),
    projectRoot: "/work/shop",
    anchor: "/work",
    projectPath: "/worktrees/thread/shop",
    projectIsWorktree: true,
    repositories: ["api", "docs", "web"].map((name) => ({
      name,
      repositoryPath: `/work/${name}`,
      worktreePath: `/worktrees/thread/${name}`,
    })),
  };
  const single = ["This thread is the only one linked to this worktree:"];
  const ending = (question: string) => [
    "",
    "Files in it that are not committed are deleted with it.",
    question,
  ];
  it.each([
    {
      name: "a clean single worktree by its folder",
      worktreePath: "/worktrees/thread",
      lines: [...single, "thread", ...ending("Delete the worktree too?")],
    },
    {
      name: "uncommitted changes in a single worktree",
      worktreePath: "/worktrees/thread",
      uncommitted: ["/worktrees/thread"],
      lines: [
        ...single,
        "thread",
        "",
        "It has uncommitted changes.",
        ...ending("Delete the worktree too?"),
      ],
    },
    {
      name: "a single worktree whose status fails",
      worktreePath: "/worktrees/thread",
      unreadable: ["/worktrees/thread"],
      lines: [
        ...single,
        "thread",
        "",
        "Lecturn could not check it for uncommitted changes.",
        ...ending("Delete the worktree too?"),
      ],
    },
    {
      name: "a folder that is no longer a repository",
      worktreePath: "/worktrees/not-a-repository",
      lines: [
        ...single,
        "not-a-repository",
        "",
        "Lecturn could not check it for uncommitted changes.",
        ...ending("Delete the worktree too?"),
      ],
    },
    {
      name: "every repository of a task folder with its state, those at risk first",
      worktreePath: "/worktrees/thread/shop/",
      taskFolder,
      uncommitted: ["/worktrees/thread/api"],
      unreadable: ["/worktrees/thread/docs"],
      lines: [
        ...single,
        "shop",
        "",
        "It holds worktrees of these 4 repositories:",
        "• api (uncommitted changes)",
        "• docs (could not check for uncommitted changes)",
        "• shop",
        "• web",
        ...ending("Delete all 4 worktrees too?"),
      ],
    },
    {
      name: "the only repository of a project folder that has no Git",
      worktreePath: "/worktrees/thread/shop",
      taskFolder: {
        ...taskFolder,
        projectIsWorktree: false,
        repositories: taskFolder.repositories.slice(0, 1),
      },
      lines: [
        ...single,
        "shop",
        "",
        "It holds a worktree of this repository:",
        "• api",
        ...ending("Delete the worktree too?"),
      ],
    },
    {
      name: "one repository inside a task folder, whose removal leaves the others",
      worktreePath: "/worktrees/thread/api",
      taskFolder,
      lines: [...single, "api", ...ending("Delete the worktree too?")],
    },
    {
      name: "that the repositories could not be read",
      worktreePath: "/worktrees/thread",
      taskFolder: "unreadable" as const,
      lines: [
        ...single,
        "thread",
        "",
        "Lecturn could not check whether it holds more repositories.",
        ...ending("Delete the worktree too?"),
      ],
    },
  ])("the worktree question names $name", async (scenario) => {
    state.scopes
      .get(secondary)!
      .add(AuthOrchestrationOperateScope)
      .add(AuthSourceControlWriteScope);
    state.threads[0]!.worktreePath = scenario.worktreePath;
    state.taskFolder = scenario.taskFolder ?? null;
    state.uncommitted = scenario.uncommitted ?? [];
    state.unreadable = scenario.unreadable ?? [];
    state.confirm.mockResolvedValue(false);
    expect((await useThreadActions().deleteThread(target))._tag).toBe("Success");
    expect(state.confirm).toHaveBeenCalledExactlyOnceWith(scenario.lines.join("\n"), {
      variant: "destructive",
    });
    expect(state.requests.map((request) => request.action)).toEqual(["stopSession", "delete"]);
  });

  it("clears the drafts of the side chats deleted with it", async () => {
    state.scopes.get(secondary)!.add(AuthOrchestrationOperateScope);
    const parent = state.threads[0]!;
    state.threads.push(
      {
        ...parent,
        id: ThreadId.make("side-chat"),
        lineage: { ...parent.lineage, parentThreadId: parent.id, sideChat: true },
      },
      {
        ...parent,
        id: ThreadId.make("fork"),
        lineage: { ...parent.lineage, parentThreadId: parent.id },
      },
    );
    expect((await useThreadActions().deleteThread(target))._tag).toBe("Success");
    expect(state.localEffects).toEqual(
      expect.arrayContaining(["release-uploads:side-chat", "clear-draft:side-chat"]),
    );
    expect(state.localEffects).not.toContain("clear-draft:fork");
  });

  it.each([
    { change: "nobody joins", families: true, removes: true },
    { change: "the server lists a thread that joined", families: true, removes: false },
    { change: "the second server read fails", families: true, removes: false },
    { change: "a thread the client already knows joined", families: false, removes: false },
  ])("after the worktree question, $change: removes it $removes", async (scenario) => {
    state.scopes
      .get(secondary)!
      .add(AuthOrchestrationOperateScope)
      .add(AuthSourceControlWriteScope);
    state.serverConfig.shellThreadFamilies = scenario.families;
    const thread = state.threads[0]!;
    thread.worktreePath = "/worktrees/thread";
    state.worktreeThreadIds = [target.threadId];
    state.confirm.mockImplementation(async () => {
      if (scenario.change === "the server lists a thread that joined")
        state.worktreeThreadIds = [target.threadId, "joined"];
      if (scenario.change === "the second server read fails") state.worktreeLookupFails = true;
      if (!scenario.families) state.threads.push({ ...thread, id: ThreadId.make("joined") });
      return true;
    });
    expect((await useThreadActions().deleteThread(target))._tag).toBe("Success");
    expect(state.confirm).toHaveBeenCalledOnce();
    const actions = state.requests.map((request) => request.action);
    expect(actions).toContain("delete");
    expect(actions.includes("removeWorktree")).toBe(scenario.removes);
    expect(state.toasts).toEqual([]);
  });

  it("does not offer to remove a worktree that a project or Stave space holds", async () => {
    state.scopes
      .get(secondary)!
      .add(AuthOrchestrationOperateScope)
      .add(AuthSourceControlWriteScope);
    state.serverConfig.shellThreadFamilies = true;
    state.threads[0]!.worktreePath = "/worktrees/thread";
    state.worktreeThreadIds = [target.threadId];
    state.heldByWorkspace = true;
    expect((await useThreadActions().deleteThread(target))._tag).toBe("Success");
    expect(state.confirm).not.toHaveBeenCalled();
    const actions = state.requests.map((request) => request.action);
    expect(actions).toContain("delete");
    expect(actions).not.toContain("removeWorktree");
  });

  it.each([
    { reason: "holds_server_files", sentence: "It holds Lecturn's own files." },
    {
      reason: "holds_server_files_partly_removed",
      sentence: "It holds Lecturn's own files. Part of it was already removed.",
    },
  ] as const)("deletes the thread and says why its worktree stays: $reason", async (kept) => {
    state.scopes
      .get(secondary)!
      .add(AuthOrchestrationOperateScope)
      .add(AuthSourceControlWriteScope);
    state.threads[0]!.worktreePath = "/worktrees/thread";
    state.removalError = new GitCommandError({
      operation: "GitVcsDriver.removeWorktree",
      command: "git worktree remove",
      cwd: "/repo",
      reason: kept.reason,
      detail: "the server's own words",
    });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await useThreadActions().deleteThread(target))._tag).toBe("Success");
      expect(state.requests.map((request) => request.action)).toEqual([
        "stopSession",
        "delete",
        "removeWorktree",
      ]);
      expect(state.toasts).toEqual(["Failed to delete worktree"]);
      expect(state.toastDescriptions).toEqual([`Could not remove thread. ${kept.sentence}`]);
      expect(state.localEffects).toContain("clear-terminal-ui");
    } finally {
      consoleError.mockRestore();
    }
  });

  it("does not request worktree removal after its grant is revoked during delete", async () => {
    state.scopes
      .get(secondary)!
      .add(AuthOrchestrationOperateScope)
      .add(AuthSourceControlWriteScope);
    state.threads[0]!.worktreePath = "/worktrees/thread";
    state.afterRequest = () => state.scopes.get(secondary)!.delete(AuthSourceControlWriteScope);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await useThreadActions().deleteThread(target);
      expect(result._tag).toBe("Success");
      expect(state.requests.map((request) => request.action)).toEqual(["stopSession", "delete"]);
      expect(state.toasts).toContain("Failed to delete worktree");
      expect(state.localEffects).toContain("clear-terminal-ui");
    } finally {
      consoleError.mockRestore();
    }
  });
});
