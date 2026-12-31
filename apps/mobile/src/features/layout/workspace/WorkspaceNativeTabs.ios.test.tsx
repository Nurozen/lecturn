import * as React from "react";
import * as ReactCompilerRuntime from "react/compiler-runtime";
import * as ReactJsxRuntime from "react/jsx-runtime";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { loadCompiledMobileModule } from "../../../lib/reactCompilerModule.test-support";
import * as WorkspaceContext from "../../../native/v5-workspace-context";
import * as WorkspaceTabsState from "./workspace-tabs-state";

type Workspace = {
  readonly state: { readonly selectedTab: string };
  readonly settingsOpen: boolean;
};
const TabsContext = React.createContext<Workspace | null>(null);
const contentReady = new Map<string, boolean>();
const ALL_TABS = ["threads", "pullRequests", "issues", "apps", "usage"];
let enabledTabs = ALL_TABS;

const { exports, compilerEvents } = loadCompiledMobileModule({
  file: "src/features/layout/workspace/WorkspaceNativeTabs.ios.tsx",
  platform: "ios",
  modules: {
    react: React,
    "react/jsx-runtime": ReactJsxRuntime,
    "react/compiler-runtime": ReactCompilerRuntime,
    "react-native": { View: (props: React.PropsWithChildren) => props.children },
    "react-native-screens": {
      Tabs: {
        Host: (props: React.PropsWithChildren) => props.children,
        Screen: (
          props: React.PropsWithChildren<{
            readonly screenKey: string;
            readonly ios: { readonly contentReady: boolean };
          }>,
        ) => {
          contentReady.set(props.screenKey, props.ios.contentReady);
          return props.children;
        },
      },
    },
    "gt-react-native": {
      useGT: () => (text: string) => text,
      useMessages: () => (text: string) => text,
    },
    "./navigation-tabs": {
      NAVIGATION_TAB_ICONS: {},
      WORKSPACE_TAB_LABELS: {},
      useEnabledNavigationTabs: () => enabledTabs,
    },
    "./WorkspaceTabsContext": {
      WorkspaceTabsContext: TabsContext,
      useWorkspaceTabs: () => React.use(TabsContext),
    },
    "./workspace-tabs-state": WorkspaceTabsState,
    "../../../native/v5-workspace-context": WorkspaceContext,
    "./useSystemWorkspaceTabBar": {
      useCompactWorkspaceTabs: () => false,
      useSystemWorkspaceTabBar: () => true,
    },
    "../../../components/ui/useControlTheme": { useControlTheme: () => ({ colors: {} }) },
    "../../../native/native-layout-metrics": { useDeviceType: () => "phone" },
    "./WorkspaceTabDock": { WorkspaceTabDock: () => null },
    "../AdaptiveWorkspaceLayout": {
      useAdaptiveWorkspaceLayout: () => ({ layout: { variant: "compact", usesSplitView: false } }),
      useWorkspacePaneState: () => ({ panes: { primarySidebarVisible: false } }),
    },
    "./useSelectWorkspaceTab": { useSelectWorkspaceTab: () => () => {} },
    "../../../../assets/icons/pull-request.png": 1,
    "../../../../assets/icons/issue.png": 2,
  },
});
const WorkspaceNativeTabs = exports.WorkspaceNativeTabs as React.ComponentType<{
  readonly children: () => React.ReactNode;
  readonly hidden: boolean;
}>;

/** Draws of each tab's tree, in the order the tabs were first drawn. */
const draws = new Map<string, number>();
function useSlotTab() {
  const workspace = React.use(TabsContext)!;
  return workspace.settingsOpen ? "settings" : workspace.state.selectedTab;
}
function Page() {
  const tab = useSlotTab();
  draws.set(tab, (draws.get(tab) ?? 0) + 1);
  return <p>{tab}</p>;
}
/** Writes its header after it mounts, as the workspace screens do. */
function Header() {
  const tab = useSlotTab();
  const setOptions = React.use(WorkspaceContext.WorkspaceSlotOptionsContext)!.set;
  React.useEffect(() => setOptions("home", { title: tab }), [setOptions, tab]);
  return null;
}
const renderTab = () => (
  <>
    <Header />
    <Page />
  </>
);

function renderTabs() {
  draws.clear();
  contentReady.clear();
  enabledTabs = ALL_TABS;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  // jsdom has no idle callbacks; early building would start in one.
  vi.stubGlobal("requestIdleCallback", (run: () => void) => setTimeout(run, 1));
  vi.stubGlobal("cancelIdleCallback", (id: number) => clearTimeout(id));
  const container = document.createElement("div");
  const root = createRoot(container);
  return {
    show: (selectedTab: string, settingsOpen = false) =>
      React.act(() =>
        root.render(
          <TabsContext value={{ state: { selectedTab }, settingsOpen }}>
            <WorkspaceNativeTabs hidden={false}>{renderTab}</WorkspaceNativeTabs>
          </TabsContext>,
        ),
      ),
    settle: () => React.act(() => vi.advanceTimersByTime(5_000)),
    ready: () => [...contentReady].flatMap(([slot, isReady]) => (isReady ? [slot] : [])),
    text: () => container.textContent,
    [Symbol.dispose]: () => {
      React.act(() => root.unmount());
      vi.useRealTimers();
      vi.unstubAllGlobals();
    },
  };
}

it("builds a tab only once it is opened, and reports it ready after its header is in place", () => {
  using tabs = renderTabs();
  expect(compilerEvents).not.toContain("CompileError");
  tabs.show("threads");
  tabs.settle();
  tabs.show("threads");
  tabs.settle();
  expect([...draws.keys()]).toEqual(["threads"]);
  expect(tabs.ready()).toEqual(["first"]);

  tabs.show("pullRequests");
  expect([...draws.keys()]).toEqual(["threads", "pullRequests"]);
  // UIKit keeps the old tab's picture up until this turns true.
  expect(contentReady.get("second")).toBe(false);
  tabs.settle();
  expect(tabs.ready()).toEqual(["first", "second"]);

  tabs.show("pullRequests", true);
  tabs.settle();
  expect(tabs.ready()).toEqual(["first", "second", "settings"]);
  expect([...draws.keys()]).toEqual(["threads", "pullRequests", "settings"]);
  // The opened tabs stay built.
  expect(tabs.text()).toBe("threadspullRequestssettings");
});

it("builds a tab anew once it is opened after being switched off and on, and reports it ready again", () => {
  using tabs = renderTabs();
  tabs.show("apps");
  tabs.settle();
  expect(tabs.ready()).toEqual(["fourth"]);

  enabledTabs = ["threads", "pullRequests", "issues"];
  tabs.show("threads");
  tabs.settle();
  expect(tabs.text()).toBe("threads");

  enabledTabs = ALL_TABS;
  tabs.show("threads");
  tabs.settle();
  expect(tabs.text()).toBe("threads");
  expect(contentReady.get("fourth")).toBe(false);

  tabs.show("apps");
  expect(contentReady.get("fourth")).toBe(false);
  tabs.settle();
  expect(contentReady.get("fourth")).toBe(true);
});

it("draws a tab's tree once, not again for its header write or when another tab is opened", () => {
  using tabs = renderTabs();
  tabs.show("threads");
  tabs.settle();
  tabs.show("pullRequests");
  tabs.settle();
  expect(Object.fromEntries(draws)).toEqual({ threads: 1, pullRequests: 1 });
});
