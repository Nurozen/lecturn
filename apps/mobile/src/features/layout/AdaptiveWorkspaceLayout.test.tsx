import * as Gt from "gt-react-native";
import * as React from "react";
import * as ReactCompilerRuntime from "react/compiler-runtime";
import * as ReactJsxRuntime from "react/jsx-runtime";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import * as Messages from "../../i18n/messages";
import * as Layout from "../../lib/layout";
import { loadCompiledMobileModule } from "../../lib/reactCompilerModule.test-support";
import * as RootStackReset from "../../lib/root-stack-reset";
import * as AdaptiveWorkspaceContextModule from "./adaptive-workspace-context";
import type * as AdaptiveWorkspaceLayoutModule from "./AdaptiveWorkspaceLayout";
import type { InspectorContent } from "./inspector-panes";
import * as DeferredNavigation from "./deferred-navigation";
import * as FloatingWorkspaceTabsModule from "./workspace/floating-workspace-tabs";
import * as WorkspacePresentationContext from "./workspace-presentation-context";
import * as WorkspaceOverlayRoutes from "./workspace-overlay-routes";
import * as WorkspaceTabsState from "./workspace/workspace-tabs-state";

// The inspector loop only exists in compiled code: the React Compiler decides which closures and
// derived objects keep their identity between renders. So this suite runs the layout module
// exactly as Metro ships it to Android and stubs only the native and navigation edges around it.
let layoutRenders = 0;
let screenRenders = 0;
let readerRenders = 0;
let navigationState: unknown = undefined;
const navigation = {
  navigate: vi.fn(),
  dispatch: vi.fn(),
  getParent: () => undefined,
  getState: () => navigationState,
};
const focusedScreenNavigation = { isFocused: () => true, addListener: () => () => undefined };
const workspaceTabNavigationState = vi.fn(() => ({ index: 0, routes: [{ name: "Home" }] }));
const windowSize = { width: 1280, height: 800, scale: 2, fontScale: 1 };
const openThreadPullRequests = vi.fn();
// Stable like the real hook's handler, so it never changes the sidebar's props identity.
const openPendingTaskStub = vi.fn();
const preferences = { value: { threadListFilters: undefined } };
// Stable like the real atom's value, so it never changes the context value's identity.
const noProjects: readonly never[] = [];
const noInsets = { top: 0, right: 0, bottom: 0, left: 0 };
const enabledTabs = ["threads", "settings"] as const;
const controlSizing = { scale: 1, fabSize: 56 };

function Passthrough(props: { readonly children?: React.ReactNode }) {
  return <>{props.children}</>;
}

let animatedViewClassNames: string[] = [];
function AnimatedViewStub(props: {
  readonly className?: string;
  readonly children?: React.ReactNode;
}) {
  if (props.className !== undefined) animatedViewClassNames.push(props.className);
  return <>{props.children}</>;
}

let shownInspector: string | null = null;
function InspectorPaneStub(props: {
  readonly active?: boolean;
  readonly content: InspectorContent | undefined;
}) {
  const content = props.content;
  if (!props.active || !content) return null;
  return content.panes.find((pane) => pane.key === content.active)?.render() ?? null;
}
function PaneContent(props: { readonly name: string }) {
  React.useLayoutEffect(() => {
    shownInspector = props.name;
    return () => {
      if (shownInspector === props.name) shownInspector = null;
    };
  }, [props.name]);
  return null;
}

const stubModules: Record<string, unknown> = {
  react: React,
  "react/jsx-runtime": ReactJsxRuntime,
  "react/compiler-runtime": ReactCompilerRuntime,
  "gt-react-native": Gt,
  "../../i18n/messages": Messages,
  "../../lib/layout": Layout,
  "./adaptive-workspace-context": AdaptiveWorkspaceContextModule,
  "./deferred-navigation": DeferredNavigation,
  "./workspace-presentation-context": WorkspacePresentationContext,
  "../settings/appearance/AppearancePreferencesProvider": { useAndroidFloatingTabs: () => false },
  "../../state/use-selected-thread-worktree": { useThreadCwd: () => null },
  "../../state/use-thread-pr": { withKnownPullRequestSummary: <T,>(params: T) => params },
  "../../components/ui/useAndroidControlSizing": { useAndroidControlSizing: () => controlSizing },
  "./workspace/navigation-tabs": { useEnabledNavigationTabs: () => enabledTabs },
  "./workspace/floating-workspace-tabs": FloatingWorkspaceTabsModule,
  "../settings/SettingsWorkspaceLayout": { SettingsWorkspaceLayout: Passthrough },
  "../../lib/uuid": { uuidv4: () => "uuid" },
  "../../state/atom-registry": { appAtomRegistry: { get: () => [] } },
  "../../state/entities": { useProjects: () => noProjects },
  "../../state/threads": { environmentThreadShells: { navigationThreadShellsAtom: {} } },
  "../../state/listed-entities": { listedProjects: (projects: unknown) => projects },
  "../../state/use-remote-environment-registry": { savedConnectionsByIdAtom: {} },
  "../../state/workspace": { workspaceConnections: { environmentsAtom: {} } },
  "../home/homeThreadList": {
    buildHomeProjectScopes: () => [],
    resolveHomeProjectFilterScope: () => null,
  },
  "../home/useAccountSections": { currentAccountSections: () => undefined },
  "../threads/new-task-project-selection": {
    newTaskDestination: () => ({ route: "Home" }),
    newTaskFilteredProject: () => undefined,
  },
  "./workspace/WorkspaceTabsContext": { useWorkspaceTabs: () => null },
  "./workspace/workspace-tabs-state": WorkspaceTabsState,
  "@lecturn/contracts": {
    EnvironmentId: { make: (value: string) => value },
    ThreadId: { make: (value: string) => value },
  },
  "@effect/atom-react": { useAtomValue: () => preferences },
  "effect/reactivity": {
    AsyncResult: { isSuccess: () => true, isFailure: () => false },
  },
  "@react-navigation/native": {
    // Like React Navigation's own hook for a focused screen: the effect re-runs whenever
    // the callback's identity changes.
    useFocusEffect: (effect: React.EffectCallback) => React.useEffect(() => effect(), [effect]),
    useNavigation: () => navigation,
    // Every screen here is focused; the inspector hook registers on navigation focus events.
    NavigationContext: React.createContext<unknown>(focusedScreenNavigation),
    NavigationRouteContext: React.createContext<unknown>(undefined),
  },
  "react-native": {
    Platform: { OS: "android", select: (options: { android?: unknown }) => options.android },
    useWindowDimensions: () => windowSize,
    View: Passthrough,
    Pressable: Passthrough,
    Keyboard: { dismiss: () => undefined },
    BackHandler: { addEventListener: () => ({ remove: () => undefined }) },
  },
  "react-native-reanimated": {
    __esModule: true,
    default: { View: AnimatedViewStub },
    runOnJS: (fn: unknown) => fn,
    useAnimatedStyle: () => ({}),
    useDerivedValue: () => React.useRef({ value: 0, get: () => 0 }).current,
    useSharedValue: (value: number) => {
      const shared = React.useRef({
        value,
        get: () => shared.value,
        set(next: number) {
          shared.value = next;
        },
      }).current;
      return shared;
    },
    withTiming: (value: number) => value,
  },
  "../../lib/scopedEntities": {
    scopedThreadKey: (environmentId: string, threadId: string) => `${environmentId}:${threadId}`,
  },
  "../../state/preferences": { mobilePreferencesAtom: {} },
  "../../state/project-grouping": {
    DEFAULT_MOBILE_PROJECT_GROUPING_SETTINGS: { sidebarProjectGroupingMode: "repository" },
    resolveMobileProjectGroupingSettings: () => ({ sidebarProjectGroupingMode: "repository" }),
  },
  "../keyboard/hardwareKeyboardCommands": {
    parseActiveThreadPath: () => null,
    useHardwareKeyboardCommand: () => undefined,
  },
  "../home/AndroidHomeFab": { AndroidHomeFabLayout: Passthrough },
  "./workspace/AndroidWorkspaceSidebar": { AndroidWorkspaceSidebar: Passthrough },
  "./workspace/AndroidWorkspaceNavigation": {
    AndroidWorkspaceNavigation: () => null,
    FloatingWorkspaceTabs: () => null,
    ANDROID_WORKSPACE_RAIL_WIDTH: 72,
  },
  "./workspace/workspace-detail-selection": {
    selectWorkspaceDetail: (detail: unknown) => ({ type: "SELECT_WORKSPACE_DETAIL", detail }),
  },
  "./workspace/useSelectWorkspaceDetail": { startOpeningDetail: () => undefined },
  "../home/home-list-options": { HomeListOptionsProvider: Passthrough },
  "../home/usePendingTaskListActions": {
    usePendingTaskListActions: () => ({ openPendingTask: openPendingTaskStub }),
  },
  "../threads/ThreadNavigationSidebar": { ThreadNavigationSidebar: () => null },
  "../threads/use-open-thread-pull-requests": {
    useOpenThreadPullRequests: () => openThreadPullRequests,
  },
  "../../components/RenderErrorBoundary": {
    RenderErrorBoundary: Passthrough,
    RenderFailureView: () => null,
  },
  "./workspace-pane-animation": { WORKSPACE_PANE_TIMING: { duration: 0 } },
  "./workspace-inspector-pane": { WorkspaceInspectorPane: InspectorPaneStub },
  "./workspace-inspector-sheet": { WorkspaceInspectorSheet: () => null },
  "./workspace/WorkspaceThreadSidebar": { WorkspaceThreadSidebar: () => null },
  "../../components/ui/Pane": { PaneContext: React.createContext(null) },
  "./workspace-content-width": {
    WorkspaceContentWidthContext: React.createContext(null),
    WorkspaceSettledContentWidthContext: React.createContext(null),
  },
  "../../native/v5-workspace-context": {
    NativeWorkspaceModeContext: React.createContext(false),
    NativeWorkspaceInspectorContext: React.createContext(null),
  },
  "../../native/native-layout-metrics": {
    useNativeLayoutMetrics: () => {
      layoutRenders += 1;
      return null;
    },
  },
  "react-native-safe-area-context": {
    SafeAreaInsetsContext: React.createContext(noInsets),
    useSafeAreaInsets: () => noInsets,
  },
  "./workspace/AndroidWorkspaceTabsProvider": { useAndroidWorkspaceRoot: () => null },
  "../settings/settings-navigation": { openSettings: vi.fn() },
  "../../lib/root-stack-reset": RootStackReset,
  "./workspace/workspace-selection-store": {
    currentWorkspaceSelections: () => ({}),
    workspaceSelectionCheck: { thread: () => false, pullRequest: () => false },
    workspaceTabOfPage: () => "threads",
  },
  "./workspace/workspace-tab-navigation": {
    workspaceTabNavigationState,
    workspaceTabColumns: () => false,
  },
  "./workspace-overlay-routes": WorkspaceOverlayRoutes,
  "../../native/AndroidHingeObserver": { AndroidHingeObserver: () => null },
  "../../native/window-hinge-context": { WindowHingeContext: React.createContext(null) },
};

let layout: typeof AdaptiveWorkspaceLayoutModule;
let compilerEvents: readonly string[] = [];

beforeAll(() => {
  const compiled = loadCompiledMobileModule({
    file: "src/features/layout/AdaptiveWorkspaceLayout.tsx",
    modules: stubModules,
  });
  compilerEvents = compiled.compilerEvents;
  layout = compiled.exports as unknown as typeof AdaptiveWorkspaceLayoutModule;
});

const paneA = () => <PaneContent name="pane A" />;
const paneB = () => <PaneContent name="pane B" />;
let setScreenPane: (render: () => React.ReactNode) => void = () => undefined;
let rerenderScreen: () => void = () => undefined;

function InspectorScreen(props: { readonly initialPane: () => React.ReactNode }) {
  if (++screenRenders > 50) throw new Error("the inspector registration entered a render loop");
  const [pane, setPane] = React.useState(() => props.initialPane);
  const [, setTick] = React.useState(0);
  React.useLayoutEffect(() => {
    setScreenPane = (render) => setPane(() => render);
    rerenderScreen = () => setTick((tick) => tick + 1);
  });
  // Metro compiles every screen, so content built from unchanged state keeps its identity.
  const content = React.useMemo<InspectorContent>(
    () => ({ active: "pane", panes: [{ key: "pane", render: pane }] }),
    [pane],
  );
  return <layout.Inspector content={content} />;
}

function ContextReader() {
  readerRenders += 1;
  layout.useAdaptiveWorkspaceLayout();
  layout.useWorkspacePaneState();
  return null;
}

let root: Root;
async function renderWorkspace(children: React.ReactNode) {
  await React.act(() =>
    root.render(
      <layout.AdaptiveWorkspaceLayout
        pathname="/"
        workspaceRouteKey={undefined}
        workspaceRouteName={undefined}
      >
        {children}
      </layout.AdaptiveWorkspaceLayout>,
    ),
  );
}

beforeEach(() => {
  layoutRenders = 0;
  screenRenders = 0;
  readerRenders = 0;
  shownInspector = null;
  const document = { nodeType: 9, addEventListener() {}, removeEventListener() {} };
  const container = {
    nodeType: 1,
    tagName: "DIV",
    namespaceURI: "http://www.w3.org/1999/xhtml",
    ownerDocument: document,
    addEventListener() {},
    removeEventListener() {},
  };
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", { document, HTMLIFrameElement: EventTarget });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(container as unknown as HTMLElement);
});

afterEach(async () => {
  await React.act(() => root.unmount());
  vi.unstubAllGlobals();
});

describe("adaptive workspace inspector registration", () => {
  it("runs the React Compiler output Metro ships", () => {
    expect(compilerEvents).toContain("CompileSuccess");
    expect(compilerEvents.filter((kind) => kind !== "CompileSuccess")).toEqual([]);
  });

  it("settles once a focused screen registers its inspector pane", async () => {
    await renderWorkspace(<InspectorScreen initialPane={paneA} />);

    expect(shownInspector).toBe("pane A");
    expect(screenRenders).toBeLessThanOrEqual(3);
    expect(layoutRenders).toBeLessThanOrEqual(6);
  });

  it("keeps the registration while the screen re-renders for its own reasons", async () => {
    await renderWorkspace(<InspectorScreen initialPane={paneA} />);
    const settledLayoutRenders = layoutRenders;

    for (let index = 0; index < 3; index += 1) {
      await React.act(() => rerenderScreen());
    }

    expect(layoutRenders).toBe(settledLayoutRenders);
    expect(shownInspector).toBe("pane A");
  });

  it("hands over a new pane without re-rendering the rest of the workspace", async () => {
    await renderWorkspace(
      <>
        <ContextReader />
        <InspectorScreen initialPane={paneA} />
      </>,
    );
    const settledReaderRenders = readerRenders;

    await React.act(() => setScreenPane(paneB));

    expect(shownInspector).toBe("pane B");
    expect(readerRenders).toBe(settledReaderRenders);
  });

  it("lets only the current owner deactivate the inspector", async () => {
    await renderWorkspace(
      <>
        <InspectorScreen key="outgoing" initialPane={paneA} />
        <InspectorScreen key="incoming" initialPane={paneB} />
      </>,
    );
    expect(shownInspector).toBe("pane B");

    await renderWorkspace(<InspectorScreen key="incoming" initialPane={paneB} />);
    expect(shownInspector).toBe("pane B");

    await renderWorkspace(null);
    expect(shownInspector).toBeNull();
  });
});

describe("adaptive workspace tabs", () => {
  afterEach(() => {
    navigationState = undefined;
    navigation.dispatch.mockClear();
    workspaceTabNavigationState.mockClear();
  });

  it("opens a tab under open sheets unless the sheet's own link asks to close them", async () => {
    let openWorkspaceTab: ReturnType<typeof layout.useAdaptiveWorkspaceLayout>["openWorkspaceTab"];
    function TabReader() {
      ({ openWorkspaceTab } = layout.useAdaptiveWorkspaceLayout());
      return null;
    }
    await renderWorkspace(<TabReader />);
    const sheet = { key: "connections", name: "Connections" };
    navigationState = {
      key: "root",
      index: 1,
      routes: [{ key: "home", name: "Home" }, sheet],
    };
    const overlaysOfCall = (call: number) =>
      (
        workspaceTabNavigationState.mock.calls[call] as unknown as [
          unknown,
          unknown,
          unknown,
          { readonly overlays: readonly unknown[] },
        ]
      )[3].overlays;

    await React.act(async () => openWorkspaceTab!("settings"));
    expect(overlaysOfCall(0)).toEqual([sheet]);

    await React.act(async () => openWorkspaceTab!("settings", { closeSheets: true }));
    expect(overlaysOfCall(1)).toEqual([]);
    expect(navigation.dispatch).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: "RESET", target: "root" }),
    );
  });
});

describe("adaptive workspace content slot", () => {
  beforeEach(() => {
    animatedViewClassNames = [];
  });

  // Its animated width reaches layout a frame after React commits a workspace page, so the slot
  // has to take the room the page frees by itself or the page first lays out at the old width.
  it("lets the Android content slot grow into the room a workspace page frees", async () => {
    await renderWorkspace(null);

    const slot = animatedViewClassNames.findLast(
      (className) => className.includes("overflow-hidden") && className.includes("bg-header"),
    );
    expect(slot?.split(" ")).toEqual(expect.arrayContaining(["max-w-full", "shrink-0", "grow"]));
  });
});
