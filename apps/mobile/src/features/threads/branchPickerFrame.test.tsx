import type { VcsRef } from "@lecturn/client-runtime/state/vcs";
import type { ReactNode } from "react";
import { act, memo } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

type Box = { children?: ReactNode; className?: string };

const harness = vi.hoisted(() => ({ drawn: [] as string[] }));

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  Pressable: ({ children, className }: Box) => <div className={className}>{children}</div>,
  ScrollView: ({ children }: Box) => <div>{children}</div>,
  View: ({ children, className }: Box) => <div className={className}>{children}</div>,
}));
// Like the real list: a drawn row keeps its picture until its item, index or extraData changes.
vi.mock("@legendapp/list/react-native", () => {
  type RowProps = {
    item: VcsRef;
    index: number;
    extraData: unknown;
    renderItem: (info: { item: VcsRef; index: number }) => ReactNode;
  };
  const Row = memo(
    function Row({ item, index, renderItem }: RowProps) {
      harness.drawn.push(item.name);
      return <li>{renderItem({ item, index })}</li>;
    },
    (previous, next) =>
      previous.item === next.item &&
      previous.index === next.index &&
      previous.extraData === next.extraData,
  );
  return {
    LegendList: (props: {
      data: ReadonlyArray<VcsRef>;
      extraData?: unknown;
      keyExtractor: (item: VcsRef) => string;
      renderItem: RowProps["renderItem"];
    }) => (
      <ul>
        {props.data.map((item, index) => (
          <Row
            key={props.keyExtractor(item)}
            item={item}
            index={index}
            extraData={props.extraData}
            renderItem={props.renderItem}
          />
        ))}
      </ul>
    ),
  };
});
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ goBack: () => {} }) }));
vi.mock("expo-haptics", () => ({ selectionAsync: async () => {} }));
vi.mock("../../components/ui/AppBar", () => ({ AppBar: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: Box) => <span>{children}</span>,
}));
vi.mock("../../components/ui/SelectionRow", () => ({
  SelectionRow: (props: { title: string; isLast?: boolean }) => (
    <div className={props.isLast ? "rounded-b-2xl" : undefined}>{props.title}</div>
  ),
}));
vi.mock("../../components/ui/ScreenContent", () => ({
  ScreenContent: ({ children }: Box) => <div>{children}</div>,
}));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/Button", () => ({ Button: () => null }));
vi.mock("../../components/ui/Dialog", () => ({}));
vi.mock("../../components/ui/useBarInset", () => ({ useSearchToolbarInset: () => 0 }));
vi.mock("../../components/EnvironmentMachineSymbol", () => ({
  EnvironmentMachineSymbol: () => null,
}));
vi.mock("../../native/NativeScrollViewMarker", () => ({ NativeScrollView: () => null }));
vi.mock("../connection/ConnectionStatusDot", () => ({ ConnectionStatusDot: () => null }));
vi.mock("../connection/ConnectionDiagnosisDetails", () => ({}));
vi.mock("../connection/environmentStatusText", () => ({}));
vi.mock("./checkout-new-task-branch", () => ({}));
vi.mock("./use-refresh-branches-on-focus", () => ({ useRefreshBranchesOnFocus: () => {} }));
vi.mock("./new-task-flow-provider", () => ({ branchBadgeLabel: () => null }));
vi.mock("../../state/presentation", () => ({}));
vi.mock("../../state/queries", () => ({}));
vi.mock("../../state/session", () => ({}));
vi.mock("../../state/use-atom-command", () => ({}));
vi.mock("../../state/use-remote-environment-registry", () => ({}));
vi.mock("../../state/vcs", () => ({ vcsEnvironment: {} }));

import { BranchPickerScreen } from "./NewTaskContextPickerScreens";

let container: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  root = createRoot(container);
  harness.drawn = [];
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

/** The rows whose bottom corners are round: only the last may be. */
const closingRows = () =>
  [...container.querySelectorAll("li")].flatMap((row, index) =>
    row.querySelector(".rounded-b-2xl") ? [index] : [],
  );

it("moves the end of the branch group when a page of branches arrives", () => {
  const branches = ["main", "dev", "fix"].map((name): VcsRef => ({
    name,
    current: name === "main",
    isDefault: false,
    worktreePath: null,
  }));
  const renderPicker = (shown: readonly VcsRef[], refreshing = false) =>
    act(() =>
      root.render(
        <BranchPickerScreen
          title="Branch"
          project={null}
          branches={shown}
          selectedBranchName="main"
          query=""
          onQueryChange={() => {}}
          loading={false}
          error={null}
          refreshing={refreshing}
          hasMore
          onRefresh={() => {}}
          onLoadMore={() => {}}
          onSelect={() => {}}
        />,
      ),
    );
  const firstPage = branches.slice(0, 2);
  renderPicker(firstPage);
  expect(closingRows()).toEqual([1]);

  harness.drawn = [];
  renderPicker(firstPage, true);
  expect(harness.drawn).toEqual([]);

  renderPicker(branches);
  expect(closingRows()).toEqual([2]);
});
