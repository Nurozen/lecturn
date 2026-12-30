import { createMemoryHistory } from "@tanstack/react-router";
import { WS_METHODS } from "@lecturn/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@lecturn/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  answerRpc,
  dispatchedCommands,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";

// The socket is the only fake layer, as in Sidebar.projectScope.browser.test.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const THREAD = threadWithHistory("thread-rename", 1);

const threadRouter = () =>
  getRouter(createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${THREAD.id}`] }));

// Route chunks load before the test starts, so a cold runner spends its budget on behavior.
const warmRouter = threadRouter();
await Promise.all([
  import("~/components/AppShell"),
  ...warmRouter
    .matchRoutes(warmRouter.state.location)
    .map((match) => warmRouter.looseRoutesById[match.routeId])
    .filter((route) => route !== undefined)
    .map((route) => warmRouter.loadRouteChunk(route)),
]);

it("renames in the legacy sidebar only once the input method has finished its word", async () => {
  using _environment = installFakeEnvironment([THREAD], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    legacySidebarEnabled: true,
  });
  await page.viewport(1400, 900);
  const router = threadRouter();
  await router.load();
  const container = document.createElement("div");
  container.style.cssText = "height: 900px; width: 1400px;";
  await using _app = await render(<AppRoot router={router} />, { container, router: false });
  const press = (target: Element, key: string, isComposing: boolean) =>
    act(
      async () =>
        void target.dispatchEvent(
          new KeyboardEvent("keydown", { key, isComposing, bubbles: true, cancelable: true }),
        ),
    );

  const projectRenames: unknown[] = [];
  using _projects = answerRpc(WS_METHODS.projectsMutate, (input: { readonly title?: string }) => {
    projectRenames.push(input.title);
    return Effect.never;
  });
  const renames = () =>
    dispatchedCommands().flatMap((command) =>
      "title" in command && command.title !== undefined ? [command.title] : [],
    );

  const row = page.getByTestId(`thread-row-${THREAD.id}`);
  await expect.element(row).toBeVisible();
  await press(row.element(), "F2", false);
  const title = row.getByRole("textbox");
  await title.fill("Half a wo");
  for (const key of ["Enter", "Escape"]) {
    await press(title.element(), key, true);
    await expect.element(title, { message: key }).toHaveValue("Half a wo");
  }
  expect(renames()).toEqual([]);
  await press(title.element(), "Enter", false);
  await vi.waitFor(() => expect(renames()).toEqual(["Half a wo"]));

  await page
    .getByRole("button", { name: /^render/ })
    .first()
    .click({ button: "right" });
  await page.getByText("Rename", { exact: true }).click();
  const projectTitle = page.getByRole("textbox", { name: "Project title" });
  await projectTitle.fill("Half a pro");
  await press(projectTitle.element(), "Enter", true);
  await expect.element(projectTitle).toHaveValue("Half a pro");
  expect(projectRenames).toEqual([]);
  await press(projectTitle.element(), "Enter", false);
  await vi.waitFor(() => expect(projectRenames).toEqual(["Half a pro"]));
});
