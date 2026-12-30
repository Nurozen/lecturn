import { EnvironmentId, ProjectId } from "@lecturn/contracts";
import { expect, it, vi } from "vite-plus/test";

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: (() => ({ environments: [] })) as never,
}));
vi.mock(import("../../state/filesystem"), async (original) => ({
  ...(await original()),
  useFilesystemReadAccess: (() => ({ canReadFiles: true })) as never,
}));
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: { commands: [{ kind: "create", command: "make worktree", approved: false }] },
    error: null,
    isPending: false,
    refresh: () => {},
  })) as never,
}));

import { render } from "../../../test/render";
import type { SidebarProjectGroupMember } from "../../sidebarProjectGrouping";
import { ProjectWorktreeLayoutSettings } from "./ProjectWorktreeLayoutSettings";

const member = (id: string, extra: object = {}) =>
  ({
    id: ProjectId.make(id),
    physicalProjectKey: id,
    environmentId: EnvironmentId.make("environment-local"),
    environmentLabel: "Local",
    workspaceRoot: `/work/${id}`,
    ...extra,
  }) as unknown as SidebarProjectGroupMember;

it("shows layout commands only for projects whose worktrees Lecturn makes", async () => {
  await using screen = await render(
    <ProjectWorktreeLayoutSettings
      members={[
        member("plain"),
        member("space", { stave: { state: "active" } }),
        member("app", { appBinding: { appId: "dev.rocketwright", key: "a" } }),
      ]}
    />,
  );
  await expect.element(screen.getByText("make worktree")).toBeVisible();
  expect(screen.getByText("make worktree").elements()).toHaveLength(1);
});
