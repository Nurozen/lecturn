import { createMemoryHistory } from "@tanstack/react-router";
import { AuthFilesystemReadScope, WS_METHODS } from "@lecturn/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@lecturn/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

// The dialog sits above its backdrop only with the app's styles.
import "~/index.css";

import { AppRoot } from "~/AppRoot";
// The routes load these lazily; their first transform would eat the test's timeout.
import "~/components/AppShell";
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { readEnvironmentScope } from "~/state/session";
import { ensureWorktreeLayoutApproved } from "~/worktreeLayoutApproval";
import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  PROJECT_ID,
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

// Without the host in the shell nobody is asked, and every such thread start is cancelled.
it("asks once before a project's worktree commands run, and starts after the approval", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("open", 1);
  using _environment = installFakeEnvironment([thread]);
  const approvals: unknown[] = [];
  const answer = (approved: boolean) =>
    Effect.succeed({ commands: [{ kind: "create", command: "make worktree", approved }] });
  using _read = answerRpc(WS_METHODS.workspaceLayoutCommands, () => answer(false));
  using _approve = answerRpc(WS_METHODS.workspaceApproveLayoutCommands, (input) => {
    approvals.push(input);
    return answer(true);
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  // AppRoot brings its own router.
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect
    .element(page.getByRole("textbox", { name: `Message ${thread.title}` }))
    .toBeVisible();

  await vi.waitFor(() =>
    expect(readEnvironmentScope(ENVIRONMENT_ID, AuthFilesystemReadScope)).toBe(true),
  );
  const outcome = ensureWorktreeLayoutApproved({
    environmentId: ENVIRONMENT_ID,
    projectId: PROJECT_ID,
    projectTitle: "Shop",
  });
  const dialog = page.getByRole("alertdialog", {
    name: "Let this project run its worktree commands?",
  });
  await expect.element(dialog).toMatchTextContent(/make worktree/);
  expect(dialog.elements()).toHaveLength(1);
  await dialog.getByRole("button", { name: "Approve and continue" }).click();
  await expect(outcome).resolves.toEqual({ status: "proceed" });
  expect(approvals).toHaveLength(1);
});
