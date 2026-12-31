import { RegistryContext } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { AtomRegistry } from "effect/reactivity";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

// The compiler transform inlines `Platform.OS` as iOS here.
const harness = vi.hoisted(() => ({ usesSplitView: false }));

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("@react-navigation/native", () => ({ useNavigation: vi.fn() }));
vi.mock("../../state/preferences", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  return {
    mobilePreferencesAtom: Atom.make(AsyncResult.success({})),
    saveMobilePreferences: { label: "save", run: () => Effect.void },
  };
});
vi.mock("../layout/adaptive-workspace-context", () => ({
  useAdaptiveWorkspaceLayout: () => ({ layout: { usesSplitView: harness.usesSplitView } }),
}));

import { useWorkspaceTabs, WorkspaceTabsProvider } from "../layout/workspace/WorkspaceTabsContext";
import { recordHomeTransitionEnd } from "./home-route-visibility";
import { useClearSearchOnOpen } from "./useClearSearchOnOpen";

it.each([
  { usesSplitView: false, kept: "" },
  { usesSplitView: true, kept: "rocket" },
])(
  "opening a result from the Apps tab leaves the search '$kept' (split: $usesSplitView)",
  async (row) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
    harness.usesSplitView = row.usesSplitView;
    const registry = AtomRegistry.make();
    const container = document.createElement("div");
    function Apps() {
      const workspace = useWorkspaceTabs();
      const clearSearch = useClearSearchOnOpen("apps");
      return (
        <>
          <output>{workspace?.state.tabs.apps.query}</output>
          <button
            type="button"
            onClick={() => workspace?.dispatch({ type: "query", query: "rocket", tab: "apps" })}
          />
          <button type="button" onClick={clearSearch} />
        </>
      );
    }
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    await act(async () =>
      root.render(
        <RegistryContext value={registry}>
          <WorkspaceTabsProvider>
            <Apps />
          </WorkspaceTabsProvider>
        </RegistryContext>,
      ),
    );
    const [search, open] = container.querySelectorAll("button");
    await act(async () => search!.click());
    await act(async () => open!.click());
    expect(container.querySelector("output")!.textContent).toBe("rocket");
    await act(async () => recordHomeTransitionEnd(true, false));
    expect(container.querySelector("output")!.textContent).toBe(row.kept);
  },
);
