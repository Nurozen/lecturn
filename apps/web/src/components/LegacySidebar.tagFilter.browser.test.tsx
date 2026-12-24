import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@lecturn/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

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

const VISIBLE = threadWithHistory("thread-visible", 1);
const TAGGED = { ...threadWithHistory("thread-tagged", 1), tags: ["private"] };

const threadRouter = () =>
  getRouter(createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${VISIBLE.id}`] }));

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

it("leaves tag-hidden threads out of the legacy sidebar's project rows", async () => {
  using _environment = installFakeEnvironment([VISIBLE, TAGGED], {
    serverSettings: { hideTaggedThreads: true, hiddenThreadTags: ["private"] },
  });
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

  await expect.element(page.getByText(`Answer 0 for ${VISIBLE.id}.`)).toBeVisible();
  await expect.element(page.getByTestId(`thread-row-${VISIBLE.id}`)).toBeVisible();
  expect(document.querySelector(`[data-testid="thread-row-${TAGGED.id}"]`)).toBeNull();
  expect(document.body.textContent).not.toContain(TAGGED.title);
});
