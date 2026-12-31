import { createMemoryHistory } from "@tanstack/react-router";
import { ProjectId } from "@lecturn/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@lecturn/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// Imported here so that their first transform stays out of the test's timeout.
import "~/components/AppShell";
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// A file of its own: the thread list is read once per page, from the first environment installed.
it("mentions no thread of an archived Stave space", async () => {
  const archivedSpace = ProjectId.make("project-archived-space");
  using _environment = installFakeEnvironment(
    [
      threadWithHistory("mention-current", 1),
      threadWithHistory("mention-open", 1),
      { ...threadWithHistory("mention-archived", 1), projectId: archivedSpace },
    ],
    {
      extraProjects: [
        {
          id: archivedSpace,
          title: "archived-space",
          stave: {
            spaceId: "archived-space",
            isSaga: false,
            repos: [],
            memories: [],
            state: "archived",
          },
        },
      ],
    },
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/mention-current`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("@mention");
  const menu = page.elementLocator(document.body).getByRole("option");
  await expect.element(menu.filter({ hasText: "Thread mention-open" })).toBeVisible();
  expect(menu.filter({ hasText: "Thread mention-archived" }).elements()).toEqual([]);
});
