import { EnvironmentId, ProjectId, ThreadId, type PullRequestWatch } from "@lecturn/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  operate: true,
  watches: [] as unknown[],
  projects: [] as unknown[],
  threads: [] as unknown[],
}));

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (() => state.operate) as never,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => state.projects) as never,
  useVisibleThreadShells: (() => state.threads) as never,
  useThreadProjection: (() => null) as never,
}));
vi.mock(import("../../state/pullRequestWatch"), async (original) => ({
  ...(await original()),
  usePullRequestWatches: ((environmentIds: readonly unknown[]) => ({
    values: environmentIds.map((id) => [id, { watches: state.watches, defaultMergeMode: "ask" }]),
    errors: [],
    failedEnvironmentIds: [],
  })) as never,
}));

import { render } from "../../../test/render";
import { makeThreadFixture } from "../../test-fixtures";
import { PullRequestWatchButton, PullRequestWatchSection } from "./PullRequestWatchControls";

const environmentId = EnvironmentId.make("local");
const projectId = ProjectId.make("project");
const reference = { projectId, repository: "owner/repo", host: "github.com", number: 1 };
const repositoryIdentity = {
  canonicalKey: "github.com/owner/repo",
  locator: {
    source: "git-remote",
    remoteName: "origin",
    remoteUrl: "https://github.com/owner/repo.git",
  },
  provider: "github",
  owner: "owner",
  name: "repo",
  displayName: "owner/repo",
};
const project = (id: string, fields: object = {}) => ({
  id: ProjectId.make(id),
  environmentId,
  title: id,
  workspaceRoot: `/work/${id}`,
  scripts: [],
  repositoryIdentity,
  ...fields,
});
const thread = (id: string, inProject: string, worktreePath: string | null = null) =>
  makeThreadFixture({
    environmentId,
    id: ThreadId.make(id),
    projectId: ProjectId.make(inProject),
    title: `Thread ${id}`,
    worktreePath,
  });
const watch = (managerThreadId: string | null) =>
  ({
    id: "watch-1",
    reference,
    revision: 1,
    watching: true,
    threadIds: [],
    managerThreadId: managerThreadId === null ? null : ThreadId.make(managerThreadId),
    managerStatus: "idle",
    observation: null,
    authorization: null,
    lastAttemptAt: null,
    error: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  }) as unknown as PullRequestWatch;

function setup() {
  state.operate = true;
  state.projects = [project("project")];
  state.threads = [thread("open", "project")];
  state.watches = [watch(null)];
}

const optionLabels = () =>
  [...document.querySelectorAll("select option")].map((option) => option.textContent);

it("offers no hidden project's thread as the managing thread, except the one already set", async () => {
  setup();
  state.projects = [
    project("project"),
    project("app", { appBinding: { appId: "com.example.app", scope: "work" } }),
  ];
  // An app thread that works in the watched checkout could manage the watch.
  state.threads = [thread("open", "project"), thread("app", "app", "/work/project")];
  {
    await using _screen = await render(
      <PullRequestWatchSection environmentIds={[environmentId]} />,
    );
    expect(optionLabels()).toEqual(["Unassigned", "Thread open"]);
  }
  state.watches = [watch("app")];
  await using _screen = await render(<PullRequestWatchSection environmentIds={[environmentId]} />);
  expect(optionLabels()).toEqual(["Unassigned", "Thread open", "Thread app"]);
});

it("shows a viewer the watch and its thread without the commands", async () => {
  setup();
  state.watches = [watch("open")];
  const commands = () =>
    [...document.querySelectorAll("button, select, input")].map(
      (element) => element.getAttribute("aria-label") ?? element.tagName,
    );
  {
    await using _screen = await render(
      <>
        <PullRequestWatchSection environmentIds={[environmentId]} />
        <PullRequestWatchButton environmentId={environmentId} reference={reference} />
      </>,
    );
    expect(commands()).toEqual(expect.arrayContaining(["Stop watching", "SELECT"]));
  }
  state.operate = false;
  await using _screen = await render(
    <>
      <PullRequestWatchSection environmentIds={[environmentId]} />
      <PullRequestWatchButton environmentId={environmentId} reference={reference} />
    </>,
  );
  await expect.element(page.getByText("owner/repo #1")).toBeVisible();
  await page.getByText("Agent", { exact: true }).click();
  await expect.element(page.getByRole("button", { name: "Open thread" })).toBeVisible();
  expect(document.querySelector("select, input")).toBeNull();
  await expect.element(page.getByRole("button", { name: "Stop watching" })).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: "Merge when ready" }))
    .not.toBeInTheDocument();
});
