import {
  EnvironmentId,
  IssueTrackerKind,
  ProjectId,
  ThreadId,
  type ScopedThreadRef,
  type ThreadIssueLink,
  type ThreadPullRequestLink,
} from "@lecturn/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const SCRATCH_ROOT = "/home/user/.lecturn/scratch";

const state = vi.hoisted(() => ({
  workspaceRoot: "",
  folder: "",
  pullRequests: [] as unknown[],
  issues: [] as unknown[],
  configLoaded: true,
  issuesSupported: true,
  appBinding: undefined as object | undefined,
  stave: undefined as object | null | undefined,
}));

// The read of lecturn.json is a cache: a re-read is the only way to see what is on disk now.
const lecturnFile = vi.hoisted(() => ({
  disk: "",
  cached: "",
  listeners: new Set<() => void>(),
}));

vi.mock(import("~/components/files/projectFilesQueryState"), async (importOriginal) => {
  const actual = await importOriginal();
  const { useSyncExternalStore } = await import("react");
  return {
    ...actual,
    useProjectFileQuery: ((_environmentId: unknown, _cwd: string, relativePath: string | null) => {
      const contents = useSyncExternalStore(
        (listener) => {
          lecturnFile.listeners.add(listener);
          return () => lecturnFile.listeners.delete(listener);
        },
        () => lecturnFile.cached,
      );
      const refresh = () => {
        lecturnFile.cached = lecturnFile.disk;
        for (const listener of lecturnFile.listeners) listener();
      };
      const data =
        relativePath === "lecturn.json" && contents !== ""
          ? { relativePath, contents, byteLength: contents.length, truncated: false }
          : null;
      return {
        data,
        error: null,
        isPending: false,
        readError: null,
        isNotFile: false,
        isFile: data !== null,
        refresh,
      };
    }) as never,
  };
});

vi.mock(import("~/state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  useProject: ((ref: unknown) =>
    ref === null
      ? null
      : {
          id: "project",
          environmentId: "environment",
          title: state.workspaceRoot === SCRATCH_ROOT ? "No project" : "plain",
          workspaceRoot: state.workspaceRoot,
          scripts: [],
          ...(state.appBinding ? { appBinding: state.appBinding } : {}),
          ...(state.stave === undefined ? {} : { stave: state.stave }),
        }) as never,
  useProjects: (() => []) as never,
  useQuietThreadShell: ((ref: unknown) =>
    ref === null
      ? null
      : {
          id: "thread",
          environmentId: "environment",
          projectId: "project",
          worktreePath: state.folder,
          branch: null,
          pullRequests: state.pullRequests,
          issues: state.issues,
        }) as never,
  useServerConfigs: (() =>
    new Map(
      state.configLoaded
        ? [
            [
              EnvironmentId.make("environment"),
              {
                scratchWorkspaceRoot: SCRATCH_ROOT,
                environment: {
                  capabilities: { pullRequests: true, issues: state.issuesSupported },
                },
              },
            ],
          ]
        : [],
    )) as never,
}));
// Neither folder is a repository, which is what the server reports for both.
vi.mock(import("~/state/vcs"), async (importOriginal) => {
  const actual = await importOriginal();
  const notARepo = Atom.make(
    AsyncResult.success({
      isRepo: false,
      hasPrimaryRemote: false,
      isDefaultRef: false,
      refName: null,
      hasWorkingTreeChanges: false,
      workingTree: { files: [], insertions: 0, deletions: 0 },
      hasUpstream: false,
      aheadCount: 0,
      behindCount: 0,
      aheadOfDefaultCount: 0,
      pr: null,
    }),
  );
  return {
    ...actual,
    vcsEnvironment: { ...actual.vcsEnvironment, status: (() => notARepo) as never },
  };
});

vi.mock(import("./ThreadRepositorySections"), () => ({
  ThreadRepositorySections: (() => <p>Tracked repositories</p>) as never,
}));

import { render } from "../../../test/render";
import { useRightPanelStore } from "../../rightPanelStore";
import { PopoverCreateHandle } from "../ui/popover";
import { ChatCanvasContext } from "./ChatCanvasContext";
import { resolveChatCanvasLayout } from "./chatCanvasLayout";
import { ThreadDetailsPanel } from "./ThreadDetailsPanel";

const threadRef: ScopedThreadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
};
const container = { width: 1200, height: 800 };
const placement = { x: 908, y: 0, right: 12, width: 280, height: 400 } as const;
const linkedPullRequest: ThreadPullRequestLink = {
  host: "github.com",
  repository: "Nurozen/lecturn",
  number: 27513,
  url: "https://github.com/Nurozen/lecturn/pull/27513",
  source: "manual",
  linkedAt: "2026-10-30T00:00:00.000Z",
  snapshot: null,
  stack: null,
};

const linkedIssue: ThreadIssueLink = {
  projectId: ProjectId.make("project"),
  tracker: IssueTrackerKind.make("github"),
  host: "github.com",
  scope: "acme/rockets",
  key: "7",
  url: "https://github.com/acme/rockets/issues/7",
  source: "manual",
  linkedAt: "2026-10-30T00:00:00.000Z",
  displayKey: "#7",
  title: "Engine stalls",
};

function setup(input: {
  workspaceRoot: string;
  folder: string;
  pullRequests?: ThreadPullRequestLink[];
  issues?: ThreadIssueLink[];
  configLoaded?: boolean;
  issuesSupported?: boolean;
  appBinding?: object;
  stave?: object | null;
}) {
  state.configLoaded = input.configLoaded ?? true;
  state.issuesSupported = input.issuesSupported ?? true;
  state.appBinding = input.appBinding;
  state.stave = input.stave;
  state.workspaceRoot = input.workspaceRoot;
  state.folder = input.folder;
  state.pullRequests = input.pullRequests ?? [];
  state.issues = input.issues ?? [];
  useRightPanelStore.setState({ byThreadKey: {}, threadPanelVisibilityByThreadKey: {} });
  const anchor = document.createElement("div");
  document.body.append(anchor);
  return {
    anchor: { current: anchor },
    handle: PopoverCreateHandle(),
    [Symbol.dispose]: () => anchor.remove(),
  };
}

const machines = (["This Mac", "Server"] as const).map((label, index) => ({
  environmentId: EnvironmentId.make(index === 0 ? "environment" : "other"),
  projectId: ProjectId.make("project"),
  label,
  isPrimary: index === 0,
  machine: "server" as const,
}));

function Panel({
  fixture,
  draftEnvMode,
  onMachines = false,
  withScripts = false,
  tall = false,
}: {
  fixture: ReturnType<typeof setup>;
  /** Renders an unsent draft in this mode instead of a started thread. */
  draftEnvMode?: "local" | "worktree";
  onMachines?: boolean;
  withScripts?: boolean;
  /** Room for every section instead of the essential ones. */
  tall?: boolean;
}) {
  const card = tall ? { ...placement, height: 800 } : placement;
  const noop = () => {};
  const scriptResult = async () => ({ ok: true }) as never;
  return (
    <ChatCanvasContext
      value={{
        container,
        lane: { padding: 48, minChatWidth: 640 },
        layout: resolveChatCanvasLayout({ container, preview: null }),
        previewKey: null,
        registerTimeline: noop,
        measureDetailsCard: noop,
        detailsCardTopInset: 0,
        preferredDetailsCard: card,
        detailsCardPlacement: card,
      }}
    >
      <ThreadDetailsPanel
        anchor={fixture.anchor}
        handle={fixture.handle}
        environmentId={threadRef.environmentId}
        threadId={threadRef.threadId}
        projectId={ProjectId.make("project")}
        composerDraftTarget={threadRef}
        worktreePath={draftEnvMode === undefined ? state.folder : null}
        isServerThread={draftEnvMode === undefined}
        activeProjectName={state.workspaceRoot === SCRATCH_ROOT ? "No project" : "plain"}
        activeProjectScripts={withScripts ? [] : undefined}
        preferredScriptId={null}
        keybindings={[]}
        availableEditors={[]}
        showOpenInPicker={false}
        openInShortcutEnabled={false}
        gitCwd={state.folder}
        workspaceMutationId={null}
        isGitRepo={false}
        offersWorkspaceModes={false}
        envLocked={draftEnvMode === undefined}
        availableEnvironments={onMachines ? machines : []}
        {...(onMachines ? { onEnvironmentChange: noop } : {})}
        onEnvModeChange={noop}
        envMode={draftEnvMode ?? "local"}
        startFromOrigin={false}
        onStartFromOriginChange={noop}
        onComposerFocusRequest={noop}
        onRunProjectScript={noop}
        onAddProjectScript={scriptResult}
        onUpdateProjectScript={scriptResult}
        onDeleteProjectScript={scriptResult}
        usage={{} as never}
      />
    </ChatCanvasContext>
  );
}

it("offers no git controls in a No project thread, but shows its linked pull request", async () => {
  using fixture = setup({
    workspaceRoot: SCRATCH_ROOT,
    folder: `${SCRATCH_ROOT}/thread`,
    pullRequests: [linkedPullRequest],
  });
  await using _screen = await render(<Panel fixture={fixture} />);
  await expect.element(page.getByText("#27513")).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Initialize Git" }))
    .not.toBeInTheDocument();
});

it("shows Current checkout where no worktree can come from, even when New worktree is the default", async () => {
  using fixture = setup({ workspaceRoot: SCRATCH_ROOT, folder: SCRATCH_ROOT });
  await using _screen = await render(<Panel fixture={fixture} draftEnvMode="worktree" />);
  await expect.element(page.getByLabelText("Run context: Current checkout")).toBeVisible();
  await expect.element(page.getByRole("button", { name: /Run context/ })).not.toBeInTheDocument();
});

it("offers only machines where no worktree can come from and several machines exist", async () => {
  using fixture = setup({ workspaceRoot: SCRATCH_ROOT, folder: SCRATCH_ROOT });
  await using _screen = await render(
    <Panel fixture={fixture} draftEnvMode="worktree" onMachines />,
  );
  await page.getByRole("button", { name: "Run context: This Mac, Current checkout" }).click();
  await expect.element(page.getByText("Run on")).toBeVisible();
  await expect.element(page.getByText("New worktree")).not.toBeInTheDocument();
});

it("shows a linked pull request in a folder that is not a git repository", async () => {
  using fixture = setup({
    workspaceRoot: "/work/plain",
    folder: "/work/plain",
    pullRequests: [linkedPullRequest],
  });
  await using _screen = await render(<Panel fixture={fixture} />);
  await expect.element(page.getByRole("region", { name: "Workspace" })).toBeVisible();
  await expect.element(page.getByText("#27513")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Initialize Git" })).toBeVisible();
});

it("shows a linked issue once in a thread without a branch selector", async () => {
  using fixture = setup({
    workspaceRoot: "/work/space",
    folder: "/work/space",
    issues: [linkedIssue],
  });
  await using _screen = await render(<Panel fixture={fixture} />);
  const row = page.getByRole("link", { name: "Issue #7: Engine stalls" });
  await expect.element(row).toBeVisible();
  expect(row.elements()).toHaveLength(1);
  await row.click();
  expect(openSurfaceKinds()).toEqual(["issue"]);
});

const openSurfaceKinds = () =>
  Object.values(useRightPanelStore.getState().byThreadKey).flatMap((panel) =>
    panel.surfaces.map((surface) => surface.kind),
  );

it.each([
  ["a connected app's thread", { appBinding: { appId: "app", workspaceRoot: "/work/space" } }],
  ["an environment without issues", { issuesSupported: false }],
])(
  "leaves a linked issue to its tracker in %s, where the panel could not open it",
  async (_, input) => {
    using fixture = setup({
      workspaceRoot: "/work/space",
      folder: "/work/space",
      pullRequests: [linkedPullRequest],
      issues: [linkedIssue],
      ...input,
    });
    await using _screen = await render(<Panel fixture={fixture} />);
    await expect.element(page.getByText("#27513")).toBeVisible();
    const row = page.getByRole("link", { name: /^Issue #7/ });
    await expect.element(row).toBeVisible();
    // Followed for real, the link would leave the test page.
    const anchor = row.element() as HTMLAnchorElement;
    anchor.removeAttribute("target");
    anchor.href = "#tracker";
    const followed = anchor.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
    expect(followed).toBe(true);
    expect(openSurfaceKinds()).toEqual([]);
  },
);

it("lists tracked repositories except in a Stave space and a connected app's project", async () => {
  const shown = async (project: { stave?: object | null; appBinding?: object }) => {
    using fixture = setup({ workspaceRoot: "/work/plain", folder: "/work/plain", ...project });
    await using _screen = await render(<Panel fixture={fixture} tall />);
    await expect.element(page.getByRole("region", { name: "Version Control" })).toBeVisible();
    return page.getByText("Tracked repositories").elements().length > 0;
  };
  expect(await shown({})).toBe(true);
  expect(await shown({ stave: null })).toBe(true);
  expect(await shown({ stave: { kind: "space", repos: [] } })).toBe(false);
  expect(await shown({ appBinding: { appId: "app", workspaceRoot: "/work/plain" } })).toBe(false);
});

it("offers no Initialize Git before the server config says where No project lives", async () => {
  using fixture = setup({
    workspaceRoot: SCRATCH_ROOT,
    folder: `${SCRATCH_ROOT}/thread`,
    configLoaded: false,
  });
  await using _screen = await render(<Panel fixture={fixture} />);
  await expect.element(page.getByRole("region", { name: "Workspace" })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Initialize Git" }))
    .not.toBeInTheDocument();
});

it("lists the lecturn.json actions on disk when the actions menu opens again after the file changed", async () => {
  using fixture = setup({ workspaceRoot: "/work/plain", folder: "/work/plain" });
  const lecturnJson = (name: string) =>
    JSON.stringify({ scripts: [{ name, command: `npm run dev -- --port ${name.slice(-4)}` }] });
  lecturnFile.disk = lecturnJson("Dev 4100");
  lecturnFile.cached = lecturnFile.disk;
  await using _screen = await render(<Panel fixture={fixture} withScripts />);

  const chooser = page.getByRole("button", { name: "Choose project action" });
  await chooser.click();
  await expect.element(page.getByRole("menuitem", { name: /Dev 4100/ })).toBeVisible();
  await chooser.click();
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();

  // A setup hook rewrites this checkout's lecturn.json outside Lecturn.
  lecturnFile.disk = lecturnJson("Dev 4200");

  await chooser.click();
  await expect.element(page.getByRole("menuitem", { name: /Dev 4200/ })).toBeVisible();
});
