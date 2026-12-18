import { EnvironmentId, ProjectId, ProviderInstanceId } from "@lecturn/contracts";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  importThread: vi.fn(),
}));

vi.mock("../state/use-atom-command", () => ({ useAtomCommand: () => mocks.importThread }));
vi.mock("../state/threads", () => ({ threadEnvironment: { import: {} } }));
vi.mock("../state/entities", () => ({ readEnvironmentProviders: () => [] }));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ state: { matches: [] } }) }));
vi.mock("@lecturn/client-runtime/state/runtime", async (original) => ({
  ...(await original<typeof import("@lecturn/client-runtime/state/runtime")>()),
  isAtomCommandInterrupted: () => true,
}));
vi.mock("../components/ImportSessionPalette.logic", () => ({
  resolveImportModelSelection: () => ({ instanceId: "codex", model: "gpt-5.4" }),
  threadImportFailureMessage: () => "failed",
}));
// The viewed thread was left in plan mode with approvals on.
vi.mock("./useHandleNewThread", () => ({
  readThreadCarrySources: () => ({
    composer: null,
    shell: { runtimeMode: "approval-required", interactionMode: "plan" },
    draft: null,
  }),
}));

import { useDispatchThreadImport } from "./useImportThread";

beforeEach(() => {
  mocks.importThread.mockReset();
  mocks.importThread.mockResolvedValue({ _tag: "Failure" });
});

it("imports in the default mode, carrying only the viewed thread's runtime mode", async () => {
  const dispatch = useDispatchThreadImport();
  await dispatch({
    session: {
      providerInstanceId: ProviderInstanceId.make("codex"),
      sessionId: "session-1",
    } as Parameters<typeof dispatch>[0]["session"],
    project: {
      environmentId: EnvironmentId.make("environment-1"),
      id: ProjectId.make("project-1"),
      defaultModelSelection: null,
    },
    worktreePath: null,
    branch: null,
  });
  expect(mocks.importThread).toHaveBeenCalledOnce();
  expect(mocks.importThread.mock.calls[0]?.[0].input).toMatchObject({
    runtimeMode: "approval-required",
    interactionMode: "default",
  });
});
