import { EnvironmentId, ThreadId } from "@lecturn/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({ operate: true, pullRequests: [] as unknown[] }));

vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (() => state.operate) as never,
}));
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => []) as never,
  useThreadShell: (() => ({
    ...makeThreadFixture({ environmentId, id: threadId }),
    pullRequests: state.pullRequests,
  })) as never,
  useServerConfigs: (() =>
    new Map([
      [environmentId, { environment: { capabilities: { threadPullRequestWatch: true } } }],
    ])) as never,
}));

import "~/index.css";
import { render } from "../../../test/render";
import { makeThreadFixture } from "../../test-fixtures";
import { ThreadPullRequestsPanel } from "./ThreadPullRequestsPanel";

const environmentId = EnvironmentId.make("local");
const threadId = ThreadId.make("thread");

async function panel(operate: boolean, pullRequests: unknown[]) {
  state.operate = operate;
  state.pullRequests = pullRequests;
  return render(
    <div style={{ width: 400, height: 500 }}>
      <ThreadPullRequestsPanel threadRef={{ environmentId, threadId }} />
    </div>,
  );
}

const watched = {
  host: "github.com",
  repository: "owner/repo",
  number: 7,
  url: "https://github.com/owner/repo/pull/7",
  source: "manual",
  linkedAt: "2026-12-01T00:00:00.000Z",
  snapshot: null,
  stack: null,
  watch: { startedAt: "2026-12-01T00:00:00.000Z" },
};

it.each([
  { role: "a user", operate: true },
  { role: "a viewer", operate: false },
])("offers $role only the row actions the server takes", async ({ operate }) => {
  await using screen = await panel(operate, [watched]);
  await screen.getByRole("button", { name: "Actions for #7" }).click({ force: true });
  await expect.element(page.getByRole("menuitem", { name: "Copy link" })).toBeVisible();
  const items = [...document.querySelectorAll('[role="menuitem"]')].map((item) =>
    item.textContent?.trim(),
  );
  expect(items).toEqual(
    operate ? ["Copy link", "Open", "Stop watching", "Unlink from thread"] : ["Copy link", "Open"],
  );
  expect(screen.container.textContent?.includes("Link pull request")).toBe(operate);
});

it("offers a viewer no link button on a thread without pull requests", async () => {
  {
    await using screen = await panel(true, []);
    await expect.element(screen.getByRole("button", { name: "Link pull request" })).toBeVisible();
  }
  await using screen = await panel(false, []);
  await expect.element(screen.getByText("No linked pull requests")).toBeVisible();
  expect(screen.container.querySelector("button")).toBeNull();
});
