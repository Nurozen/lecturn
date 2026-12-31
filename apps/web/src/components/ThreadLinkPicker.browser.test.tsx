import { EnvironmentId, ProjectId, ThreadId } from "@lecturn/contracts";
import { expect, it, vi } from "vite-plus/test";

import { makeThreadFixture } from "../test-fixtures";

const ENVIRONMENT_ID = EnvironmentId.make("environment-local");
const thread = (id: string, projectId: string) =>
  makeThreadFixture({
    environmentId: ENVIRONMENT_ID,
    id: ThreadId.make(id),
    projectId: ProjectId.make(projectId),
    title: `Thread in ${projectId}`,
  });
const project = (id: string, extra: object = {}) => ({
  id: ProjectId.make(id),
  environmentId: ENVIRONMENT_ID,
  title: id,
  ...extra,
});

vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useVisibleThreadShells: (() => [
    thread("thread-1", "open-space"),
    thread("thread-2", "archived-space"),
  ]) as never,
  useProjects: (() => [
    project("open-space", { stave: { state: "active" } }),
    project("archived-space", { stave: { state: "archived" } }),
  ]) as never,
}));
vi.mock(import("~/state/queries"), async (original) => ({
  ...(await original()),
  useThreadSearch: (() => ({})) as never,
}));

import { render } from "../../test/render";
import { ThreadLinkPicker } from "./ThreadLinkPicker";

it("offers no thread of an archived Stave space", async () => {
  await using screen = await render(
    <ThreadLinkPicker
      environmentId={ENVIRONMENT_ID}
      pending={false}
      isLinked={() => false}
      onSelect={() => {}}
    />,
  );
  await expect.element(screen.getByText("Thread in open-space")).toBeVisible();
  expect(screen.getByText("Thread in archived-space").elements()).toEqual([]);
});
