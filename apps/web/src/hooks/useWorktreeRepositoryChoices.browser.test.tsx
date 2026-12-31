import { AppId, EnvironmentId, ProjectId } from "@lecturn/contracts";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { useWorktreeRepositoryChoices } from "./useWorktreeRepositoryChoices";

const mocks = vi.hoisted(() => ({ listFolders: vi.fn((target: unknown) => target) }));
vi.mock(import("../state/filesystem"), async (original) => ({
  ...(await original()),
  filesystemEnvironment: { listFolders: mocks.listFolders } as never,
}));
vi.mock(import("../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((query: unknown) => ({
    data:
      query === null
        ? null
        : { folders: [{ path: "/work/project/api", name: "api", state: "git" }] },
    error: null,
  })) as never,
}));

type Project = NonNullable<Parameters<typeof useWorktreeRepositoryChoices>[0]>;
const project = {
  environmentId: EnvironmentId.make("env"),
  id: ProjectId.make("project"),
  workspaceRoot: "/work/project",
  trackedFolders: [{ path: "/work/project/api", name: "api" }],
} as Project;

function Choices({ project }: { readonly project: Project }) {
  const { choices, tracksGitRepositories } = useWorktreeRepositoryChoices(project);
  return <output>{JSON.stringify([choices?.length ?? null, tracksGitRepositories])}</output>;
}

async function shown(value: Project) {
  mocks.listFolders.mockClear();
  await using screen = await render(<Choices project={value} />, { router: false });
  return JSON.parse(screen.container.textContent ?? "") as unknown;
}

it("offers no repositories in a Stave space or a connected app's project", async () => {
  const [count, tracks] = (await shown(project)) as [number, boolean];
  expect(count).toBeGreaterThan(0);
  expect(tracks).toBe(true);

  const stave = { spaceId: "space", state: "active", repos: [] } as unknown as NonNullable<
    Project["stave"]
  >;
  expect(await shown({ ...project, stave })).toEqual([0, false]);
  expect(mocks.listFolders).not.toHaveBeenCalled();

  const appBinding = { appId: AppId.make("test.app") } as NonNullable<Project["appBinding"]>;
  expect(await shown({ ...project, appBinding })).toEqual([0, false]);
  expect(mocks.listFolders).not.toHaveBeenCalled();
});
