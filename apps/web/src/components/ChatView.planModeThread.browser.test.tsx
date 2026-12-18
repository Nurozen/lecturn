import { createMemoryHistory } from "@tanstack/react-router";
import type { OrchestrationV2Command } from "@lecturn/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@lecturn/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  proposedPlanItem,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

// The socket is the only fake layer, as in ChatView.browser.test.tsx.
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

const history = threadWithHistory("thread-planned", 1);
const PLANNED: FakeThread = {
  ...history,
  interactionMode: "plan",
  items: [
    ...history.items,
    proposedPlanItem(
      history.id,
      history.runs[0]!.id,
      "thread-planned-plan",
      2,
      "# Ship the settle fix\n\n- Read the settle timer\n- Add the regression test",
    ),
  ],
};

it("a thread left in plan mode shows its plan, offers no plan toggle and sends in build mode", async () => {
  const commands: Array<OrchestrationV2Command> = [];
  using _environment = installFakeEnvironment([PLANNED], {}, { commandLog: commands });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${PLANNED.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });

  await expect.element(page.getByText("Read the settle timer")).toBeVisible();
  expect(document.querySelector('[aria-label*="plan mode" i]')).toBeNull();
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.type(editor, "Go ahead");
  await userEvent.keyboard("{Enter}");

  // Upstream's order: the thread leaves plan mode, then the message starts a run.
  const sent = () => commands.filter((command) => command.type !== "thread.visit");
  await expect
    .poll(() => sent().map((command) => command.type))
    .toEqual(["thread.interaction-mode.set", "message.dispatch"]);
  expect(sent()[0]).toMatchObject({ threadId: PLANNED.id, interactionMode: "default" });
  expect(sent()[1]).toMatchObject({ threadId: PLANNED.id, text: "Go ahead" });
});
