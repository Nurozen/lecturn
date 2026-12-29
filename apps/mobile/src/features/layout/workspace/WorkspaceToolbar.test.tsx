import { RegistryContext } from "@effect/atom-react";
import { AtomRegistry } from "effect/reactivity";
import { act, use } from "react";
import { createRoot } from "react-dom/client";
import type { SearchBarCommands, SearchBarProps } from "react-native-screens";
import { expect, it, vi } from "vite-plus/test";

type SearchOptions = SearchBarProps & { readonly ref: { current: SearchBarCommands | null } };

const harness = vi.hoisted(() => ({
  deviceType: "phone",
  sidebarTabs: null as "picker" | null,
  focused: true,
  search: undefined as unknown,
  transitionEnd: () => {},
}));

vi.mock("@react-navigation/native", () => ({
  useIsFocused: () => harness.focused,
  useNavigationState: () => false,
}));
vi.mock("../../../state/preferences", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  return { mobilePreferencesAtom: Atom.make(AsyncResult.success({})) };
});
vi.mock("../../../state/active-new-task", () => ({ useActiveNewTask: () => null }));
vi.mock("../../../components/ui/Toolbar", () => ({
  Toolbar: Object.assign(() => null, {
    Button: () => null,
    Spacer: () => null,
    SearchBarSlot: () => null,
  }),
}));
vi.mock("../../../components/ui/nativeHeaderMenu.ios", () => ({
  createNativeHeaderMenu: () => null,
}));
vi.mock("../../settings/components/SettingsEnvironmentFilterHeader", () => ({
  useSettingsEnvironmentMenu: () => null,
}));
vi.mock("../../../native/native-glass", () => ({ NATIVE_LIQUID_GLASS_SUPPORTED: true }));
vi.mock("../../../native/native-layout-metrics", () => ({
  useDeviceType: () => harness.deviceType,
}));
vi.mock("../../../native/StackHeader", () => ({
  NativeStackScreenOptions: (props: {
    readonly options: { readonly headerSearchBarOptions: unknown };
    readonly listeners: { readonly transitionEnd: () => void };
  }) => {
    harness.search = props.options.headerSearchBarOptions;
    harness.transitionEnd = props.listeners.transitionEnd;
    return null;
  },
}));
vi.mock("../../keyboard/hardwareKeyboardCommands", () => ({
  useHardwareKeyboardCommand: () => {},
}));
vi.mock("../AdaptiveWorkspaceLayout", () => ({
  useAdaptiveWorkspaceLayout: () => ({
    layout: { usesSplitView: false },
    togglePrimarySidebar: () => {},
  }),
  useWorkspacePaneState: () => ({ panes: { primarySidebarVisible: true } }),
}));
vi.mock("./useSystemWorkspaceTabBar", () => ({
  useFloatingWorkspaceTabs: () => false,
  useSidebarWorkspaceTabs: () => harness.sidebarTabs,
}));
vi.mock("./WorkspaceSectionToolbar", () => ({ WorkspaceTabToolbarButtons: () => null }));

import {
  NativePrimaryColumnContext,
  NativeWorkspaceTabActivityContext,
} from "../../../native/v5-workspace-context";
import {
  useWorkspaceTabs,
  WorkspaceTabsContext,
  WorkspaceTabsProvider,
} from "./WorkspaceTabsContext";
import { WorkspaceToolbar } from "./WorkspaceToolbar";

/** The toolbar beside a stand-in for UIKit's search bar, which owns its text and reports edits. */
async function mountToolbar(deviceType = "phone") {
  Object.assign(harness, { deviceType, sidebarTabs: null, focused: true, search: undefined });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let nextFrame = 1;
  const frames = new Map<number, () => void>();
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => {
    frames.set(nextFrame, callback);
    return nextFrame++;
  });
  vi.stubGlobal("cancelAnimationFrame", (frame: number) => frames.delete(frame));

  const commands: string[] = [];
  const native = { text: "" };
  const bar = {
    setText: (text: string) => {
      native.text = text;
      commands.push(`setText ${JSON.stringify(text)}`);
    },
    setActive: (active: boolean) => commands.push(`setActive ${active}`),
    focus: () => commands.push("focus"),
  } as unknown as SearchBarCommands;
  const search = () => harness.search as SearchOptions | undefined;

  let workspace!: NonNullable<ReturnType<typeof useWorkspaceTabs>>;
  function Capture() {
    const value = use(WorkspaceTabsContext)!;
    return (
      <button
        type="button"
        ref={() => {
          workspace = value;
        }}
      />
    );
  }
  // Unfolded, the list column stays on screen while its detail holds the focus.
  const primaryColumn =
    deviceType === "duo-unfolded"
      ? { presented: true, selectedThreadKey: null, selectedPullRequestKey: null }
      : null;
  const registry = AtomRegistry.make();
  const root = createRoot(document.createElement("div"));
  let tabActive = true;
  const render = () =>
    act(async () =>
      root.render(
        <RegistryContext value={registry}>
          <WorkspaceTabsProvider>
            <NativeWorkspaceTabActivityContext
              value={{ active: tabActive, isActive: () => tabActive }}
            >
              <NativePrimaryColumnContext value={primaryColumn}>
                <WorkspaceToolbar onNewTask={() => {}} />
              </NativePrimaryColumnContext>
              <Capture />
            </NativeWorkspaceTabActivityContext>
          </WorkspaceTabsProvider>
        </RegistryContext>,
      ),
    );
  /** Runs the pending frames and returns what they, and any effect since the last call, sent. */
  const settle = () => {
    if (search()) search()!.ref.current = bar;
    for (const [frame, callback] of frames) {
      frames.delete(frame);
      callback();
    }
    return commands.splice(0);
  };
  const event = (nativeEvent: object = {}) => ({ nativeEvent }) as never;
  await render();
  settle();
  return {
    [Symbol.dispose]: () => {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    },
    native,
    settle,
    query: () => workspace.state.tabs.threads.query,
    dispatch: (action: Parameters<typeof workspace.dispatch>[0]) =>
      act(async () => workspace.dispatch(action)),
    cancelSearch: () => act(async () => workspace.cancelSearch("threads")),
    focusField: () => act(async () => search()!.onFocus?.(event())),
    blurField: () => act(async () => search()!.onBlur?.(event())),
    /** A key reaches the field at once; JavaScript hears of it when `reported` runs. */
    key: (letter: string) => {
      native.text += letter;
      const { text } = native;
      return { reported: () => act(async () => search()!.onChangeText?.(event({ text }))) };
    },
    set: async (next: {
      focused?: boolean;
      tabActive?: boolean;
      sidebarTabs?: "picker" | null;
    }) => {
      if (next.focused !== undefined) harness.focused = next.focused;
      if (next.sidebarTabs !== undefined) harness.sidebarTabs = next.sidebarTabs;
      if (next.tabActive !== undefined) tabActive = next.tabActive;
      await render();
    },
    transitionEnd: () => harness.transitionEnd(),
  };
}

async function searchFor(toolbar: Awaited<ReturnType<typeof mountToolbar>>, query: string) {
  await toolbar.focusField();
  toolbar.settle();
  for (const letter of query) await toolbar.key(letter).reported();
  toolbar.settle();
}

it("leaves the native search field alone while its text is typed", async () => {
  using toolbar = await mountToolbar();
  await toolbar.focusField();
  toolbar.settle();

  await toolbar.key("a").reported();
  expect.soft(toolbar.settle()).toEqual([]);
  await toolbar.key("p").reported();
  expect.soft(toolbar.settle()).toEqual([]);

  // Two letters typed around the frame that follows the first one's render.
  await toolbar.key("p").reported();
  const e = toolbar.key("e");
  toolbar.settle();
  const a = toolbar.key("a");
  await e.reported();
  await a.reported();
  toolbar.settle();
  expect(toolbar.native.text).toBe("appea");
  expect(toolbar.query()).toBe("appea");
});

it("keeps a letter typed before the frame that follows focusing the field", async () => {
  using toolbar = await mountToolbar();
  await toolbar.focusField();
  const a = toolbar.key("a");
  expect(toolbar.settle()).toEqual(["setActive true", "focus"]);
  await a.reported();
  toolbar.settle();
  expect(toolbar.native.text).toBe("a");
});

it.each([
  { deviceType: "phone", event: "its screen gets the focus back" },
  { deviceType: "phone", event: "its tab is shown again" },
  { deviceType: "phone", event: "a transition ends" },
  { deviceType: "duo-unfolded", event: "its screen gets the focus back" },
  { deviceType: "duo-unfolded", event: "its tab is shown again" },
  { deviceType: "duo-unfolded", event: "it moves to the bottom toolbar" },
])("restores the query when $event ($deviceType)", async ({ deviceType, event }) => {
  using toolbar = await mountToolbar(deviceType);
  if (event === "it moves to the bottom toolbar") await toolbar.set({ sidebarTabs: "picker" });
  await searchFor(toolbar, "ap");
  if (event === "its screen gets the focus back") await toolbar.set({ focused: false });
  if (event === "its tab is shown again") await toolbar.set({ tabActive: false });
  toolbar.settle();
  toolbar.native.text = "";

  if (event === "its screen gets the focus back") await toolbar.set({ focused: true });
  if (event === "its tab is shown again") await toolbar.set({ tabActive: true });
  if (event === "it moves to the bottom toolbar") await toolbar.set({ sidebarTabs: null });
  if (event === "a transition ends") toolbar.transitionEnd();
  // A letter that lands before the frame belongs to the restored text.
  else await toolbar.dispatch({ type: "query", tab: "threads", query: "app" });
  expect(toolbar.settle().slice(-2)).toEqual(["setActive true", "focus"]);
  expect(toolbar.native.text).toBe(event === "a transition ends" ? "ap" : "app");
});

it("reopens the folded Duo's search with its query", async () => {
  using toolbar = await mountToolbar("duo-folded");
  await toolbar.dispatch({ type: "search", tab: "threads" });
  toolbar.settle();
  await searchFor(toolbar, "ap");
  await toolbar.set({ focused: false });
  toolbar.settle();
  toolbar.native.text = "";
  await toolbar.set({ focused: true });
  toolbar.settle();
  expect(toolbar.native.text).toBe("ap");
});

it("keeps a search open when its keyboard closes", async () => {
  using toolbar = await mountToolbar();
  await searchFor(toolbar, "ap");
  await toolbar.blurField();
  // UIKit can empty the field it closes without reporting the change.
  toolbar.native.text = "";
  expect(toolbar.settle()).toContain("setActive true");
  expect(toolbar.native.text).toBe("ap");
});

it("shows a query changed outside the field", async () => {
  using toolbar = await mountToolbar();
  await searchFor(toolbar, "draft:true ap");
  // The pull request filters take over a typed draft: term.
  await toolbar.dispatch({ type: "query", tab: "threads", query: "ap" });
  toolbar.settle();
  expect(toolbar.native.text).toBe("ap");
});

it("clears a search cancelled while its screen was covered", async () => {
  using toolbar = await mountToolbar();
  await searchFor(toolbar, "ap");
  await toolbar.set({ focused: false });
  toolbar.settle();
  await toolbar.cancelSearch();
  toolbar.settle();
  // UIKit can put the covered field's text back; the return clears it again.
  toolbar.native.text = "ap";
  await toolbar.set({ focused: true });
  expect(toolbar.settle()).not.toContain("focus");
  expect(toolbar.native.text).toBe("");
});
