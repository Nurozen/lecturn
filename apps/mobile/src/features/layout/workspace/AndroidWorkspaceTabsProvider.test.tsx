import { RegistryContext } from "@effect/atom-react";
import type { NavigationState } from "@react-navigation/native";
import { AtomRegistry } from "effect/reactivity";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  thread: null as { environmentId: string; projectId: string } | null,
  saved: [] as unknown[],
}));

vi.mock("react-native", () => ({ Platform: { OS: "android" } }));
vi.mock("./android-workspace-tabs", () => ({ androidWorkspaceSettingsOpen: () => false }));
vi.mock("../../../state/preferences", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  return {
    mobilePreferencesAtom: Atom.make(AsyncResult.success({})),
    saveMobilePreferences: {},
  };
});
vi.mock("../../../state/use-atom-command", () => ({
  useAtomCommand: () => async (patch: unknown) => void harness.saved.push(patch),
}));
vi.mock("../../../state/entities", () => ({
  useThreadShell: () => harness.thread,
  useProject: (ref: unknown) => (ref === null ? null : { appBinding: { appId: "app" } }),
}));

import { AndroidWorkspaceTabsProvider } from "./AndroidWorkspaceTabsProvider";
import { useWorkspaceTabs } from "./WorkspaceTabsContext";

const linkedThread = {
  key: "root",
  index: 0,
  routes: [
    { key: "thread", name: "Thread", params: { environmentId: "env-1", threadId: "thread-1" } },
  ],
} as unknown as NavigationState;

function SelectedTab() {
  const workspace = useWorkspaceTabs();
  return (
    <button
      type="button"
      onClick={() => workspace?.dispatch({ type: "select", tab: "pullRequests" })}
    >
      {workspace?.state.selectedTab}
    </button>
  );
}

it.each([
  { chose: "nothing", choosesTab: false, tab: "apps" },
  { chose: "another tab", choosesTab: true, tab: "pullRequests" },
])(
  "a cold link to an app's chat lands on $tab once it loads, having chosen $chose",
  async (row) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
    harness.thread = null;
    harness.saved = [];
    const registry = AtomRegistry.make();
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    const show = () =>
      act(async () =>
        root.render(
          <RegistryContext value={registry}>
            <AndroidWorkspaceTabsProvider state={linkedThread}>
              <SelectedTab />
            </AndroidWorkspaceTabsProvider>
          </RegistryContext>,
        ),
      );
    await show();
    const button = container.querySelector("button")!;
    expect(button.textContent).toBe("threads");
    if (row.choosesTab) await act(async () => button.click());

    harness.thread = { environmentId: "env-1", projectId: "project-1" };
    await show();
    expect(button.textContent).toBe(row.tab);
    expect(harness.saved).toEqual(row.choosesTab ? [{ sharedSlotTab: "pullRequests" }] : []);
  },
);
