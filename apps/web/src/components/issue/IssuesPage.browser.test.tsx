import type {
  EnvironmentId,
  IssueListResult,
  IssueTrackerKind,
  ProjectId,
} from "@lecturn/contracts";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { useProjects } from "../../state/entities";
import { useEnvironments, useIssuesSupported } from "../../state/environments";
import { useIssueList } from "../../state/issues";
import { SidebarProvider } from "../ui/sidebar";
import { IssuesPage } from "./IssuesPage";
import type { IssueFiltersMenu } from "./IssueListFilterPickers";

const filters = vi.hoisted(() => ({
  menu: vi.fn<(props: Parameters<typeof IssueFiltersMenu>[0]) => null>(() => null),
}));

vi.mock(import("./IssueListFilterPickers"), () => ({ IssueFiltersMenu: filters.menu as never }));
vi.mock("../../state/entities", { spy: true });
vi.mock("../../state/environments", { spy: true });
vi.mock("../../state/issues", { spy: true });
vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: (() => vi.fn()) as never,
  useSearch: (() => ({ who: "all", status: "open" })) as never,
}));

const environmentId = "env-1" as EnvironmentId;
const tracker = "github" as IssueTrackerKind;

const project = (id: string, extra: object = {}) => ({
  environmentId,
  id: id as ProjectId,
  title: id,
  workspaceRoot: `/work/${id}`,
  repositoryIdentity: {
    canonicalKey: `github.com/acme/${id}`,
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: `https://github.com/acme/${id}.git`,
    },
    provider: "github",
    owner: "acme",
    name: id,
  },
  ...extra,
});

it("offers no filters from a connected app's project or an archived Stave space", async () => {
  vi.mocked(useProjects).mockReturnValue([
    project("listed"),
    project("app", { appBinding: { appId: "app-1", workspaceRoot: "/work/app" } }),
    project("archived", { stave: { state: "archived", repos: [] } }),
  ] as never);
  vi.mocked(useEnvironments).mockReturnValue({
    environments: [
      {
        environmentId,
        label: "Mac",
        serverConfig: { environment: { capabilities: { issues: true } } },
      },
    ],
  } as never);
  vi.mocked(useIssuesSupported).mockReturnValue(true);
  const answer = {
    viewers: {},
    trackers: [
      {
        tracker,
        host: "github.com",
        projectCount: 1,
        capabilities: { labels: true, assignees: true },
        configured: true,
        detail: null,
      },
    ],
    entries: [],
    errors: [],
    nextCursors: {},
    scopes: [],
  } as unknown as IssueListResult;
  vi.mocked(useIssueList).mockReturnValue({
    answers: [[environmentId, answer]],
    isPending: false,
    error: null,
    refresh: () => {},
  } as never);
  await using _screen = await render(
    <SidebarProvider>
      <IssuesPage />
    </SidebarProvider>,
  );
  expect(filters.menu.mock.lastCall?.[0].scopes.map((target) => target.input.scope)).toEqual([
    "acme/listed",
  ]);
});
