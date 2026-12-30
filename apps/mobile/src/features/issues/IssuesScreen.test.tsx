import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

type Children = { children?: ReactNode };

const harness = vi.hoisted(() => ({
  answers: [] as unknown[],
  listRenders: 0,
  reachEnd: undefined as (() => void) | undefined,
  loadPage: vi.fn(),
}));

vi.mock("react-native", () => ({
  Keyboard: { dismiss: () => {} },
  Platform: { OS: "ios" },
  ScrollView: ({ children }: Children) => <div>{children}</div>,
  View: ({ children }: Children) => <div>{children}</div>,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ navigate: () => {} }) }));
vi.mock("@legendapp/list/react-native", () => ({
  LegendList: (props: { onEndReached: () => void; ListFooterComponent?: ReactNode }) => {
    harness.listRenders += 1;
    harness.reachEnd = props.onEndReached;
    return <div>{props.ListFooterComponent}</div>;
  },
}));
vi.mock("../../components/ArcaneBackdrop", () => ({ ArcaneBackdrop: () => null }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({
  AppActivityIndicator: () => <progress />,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: Children) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({ Button: () => null }));
vi.mock("../../components/ui/Chip", () => ({ Chip: () => null }));
vi.mock("../../components/ui/EmptyState", () => ({ EmptyState: () => null }));
vi.mock("../../components/ui/Pane", () => ({ usePaneRole: () => null }));
vi.mock("../../components/ui/RefreshControl", () => ({ RefreshControl: () => null }));
vi.mock("../../components/ui/useBarInset", () => ({ useContentTopInset: () => 0 }));
vi.mock("../../native/NativeScrollViewMarker", () => ({ NativeScrollView: () => null }));
vi.mock("../../native/native-layout-metrics", () => ({
  useNativeColumnLayoutMetrics: () => null,
}));
vi.mock("../../state/entities", () => ({ useListedProjects: () => [], useProjects: () => [] }));
vi.mock("../../state/issues", () => ({
  issueEnvironment: {},
  useIssueList: () => ({
    answers: harness.answers,
    error: null,
    isPending: false,
    refresh: () => {},
  }),
}));
vi.mock("../../state/queries", () => ({ useDebouncedValue: (value: unknown) => value }));
vi.mock("../../state/server", async () => {
  const { Atom } = await import("effect/reactivity");
  return { environmentServerConfigsAtom: Atom.make(new Map()) };
});
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => harness.loadPage }));
vi.mock("../../state/workspace", () => ({ useWorkspaceState: () => ({ environments: [] }) }));
vi.mock("../layout/workspace/ListFilterMenu", () => ({ ListFilterMenu: () => null }));
vi.mock("../layout/workspace/SavedViewsMenu", () => ({ SavedViewsMenu: () => null }));
vi.mock("../layout/workspace/useSearchScrollRestoration", () => ({
  useSearchScrollRestoration: () => {},
}));
vi.mock("../layout/workspace/useSelectWorkspaceDetail", () => ({
  useSelectWorkspaceDetail: () => () => {},
}));
vi.mock("../layout/workspace/WorkspaceTabsContext", () => ({
  useWorkspaceTabs: () => ({
    state: { tabs: { issues: { query: "", searchMode: "resting", scrollOffset: 0 } } },
    getScrollOffset: () => 0,
    bottomClearance: 0,
  }),
}));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeAppearance: "light" }),
}));
vi.mock("./IssueListRow", () => ({ IssueListRow: () => null }));
vi.mock("./issueSavedViews", () => ({ issueViewMatches: () => false }));

import { IssuesScreen } from "./IssuesScreen";

const firstPage = (nextCursors: Record<string, string>) => [
  ["local", { trackers: [], entries: [], errors: [], nextCursors }],
];

it("asks for the next page at the end of the list only while there is one", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  harness.loadPage.mockReturnValue(new Promise(() => {}));
  const container = document.createElement("div");
  const root = createRoot(container);
  harness.answers = firstPage({});
  act(() => root.render(<IssuesScreen />));

  // Another render would report the end again, and so on forever.
  const { listRenders } = harness;
  await act(async () => harness.reachEnd!());
  expect(harness.listRenders).toBe(listRenders);

  harness.answers = firstPage({ "github.com acme/rockets": "2" });
  act(() => root.render(<IssuesScreen selectedIssueKey="other" />));
  await act(async () => harness.reachEnd!());
  expect(harness.loadPage).toHaveBeenCalledOnce();
  expect(container.querySelector("progress")).not.toBeNull();

  act(() => root.unmount());
  vi.unstubAllGlobals();
});
