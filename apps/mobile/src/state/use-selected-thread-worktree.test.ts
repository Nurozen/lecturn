import { beforeEach, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({ project: {} as Record<string, unknown> }));

vi.mock("react", () => ({
  useMemo: (factory: () => unknown) => factory(),
}));
vi.mock("./thread-git-selection", () => ({
  useThreadGitSelection: () => ({ selectedRepoKey: null, selectRepository: () => {} }),
}));
vi.mock("./use-thread-detail", () => ({ useSelectedThreadWorktreePath: () => null }));
vi.mock("./use-thread-selection", () => ({
  useThreadSelection: () => ({
    selectedThread: { environmentId: "environment", id: "thread", branch: "main" },
    selectedThreadProject: state.project,
  }),
}));

import { useSelectedThreadWorktree } from "./use-selected-thread-worktree";

const api = { key: "/work/api", cwd: "/work/api", name: "api" };

beforeEach(() => {
  state.project = { workspaceRoot: "/work" };
});

it("points Git at a tracked repository and leaves the thread in its folder", () => {
  const { selectedThreadGitCwd, selectedThreadCwd } = useSelectedThreadWorktree(api);
  expect(selectedThreadGitCwd).toBe("/work/api");
  expect(selectedThreadCwd).toBe("/work");
});

it.each([
  [
    "a Stave space",
    {
      stave: {
        spaceId: "space",
        state: "active",
        repos: [{ name: "api", path: "/work/api", mode: "reference" }],
      },
    },
  ],
  ["an app's project", { appBinding: { appId: "app" } }],
])("gives a tracked repository no checkout in %s", (_case, project) => {
  state.project = { workspaceRoot: "/work", ...project };
  expect(useSelectedThreadWorktree(api).selectedThreadGitCwd).toBeNull();
});
