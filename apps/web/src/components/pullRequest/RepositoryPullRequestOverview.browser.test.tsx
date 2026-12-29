import type { RepositoryScopeTarget } from "@lecturn/client-runtime/state/repositoryScope";
import { EnvironmentId, ProjectId, ThreadId } from "@lecturn/contracts";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({ data: null as { pr: null } | null }));

vi.mock("@lecturn/client-runtime/state/repositoryScope", () => ({
  resolveRepositoryScope: () => [
    {
      key: "app",
      environmentId: "environment" as EnvironmentId,
      cwd: "/work/app",
      repoName: "app",
      mode: "edit",
      projectIds: [],
      repositoryIdentity: null,
    } as unknown as RepositoryScopeTarget,
  ],
}));
vi.mock("../../state/entities", () => ({ useProjects: () => [], useThreadShell: () => null }));
vi.mock("../../state/stave", () => ({ useSagaRepositoryIndex: () => null }));
vi.mock("../../state/vcs", () => ({ vcsEnvironment: { status: () => null } }));
vi.mock("./PullRequestWatchControls", () => ({ PullRequestWatchButton: () => null }));
// Git status is a live stream, so it stays pending after it answers.
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: state.data, error: null, isPending: true }),
}));

import { render } from "../../../test/render";
import { RepositoryPullRequestOverview } from "./RepositoryPullRequestOverview";

it.each([
  { data: null, label: "Loading…" },
  { data: { pr: null }, label: "No pull request" },
])("a repository row reads $label", async ({ data, label }) => {
  state.data = data;
  const environmentId = EnvironmentId.make("environment");
  await using screen = await render(
    <RepositoryPullRequestOverview
      projectRef={{ environmentId, projectId: ProjectId.make("project") }}
      threadRef={{ environmentId, threadId: ThreadId.make("thread") }}
    />,
  );
  await screen.getByText("Pull requests across 1 repositories").click();
  await expect.element(screen.getByText(label, { exact: true })).toBeInTheDocument();
});
