import type { ReactNode } from "react";
import { act, memo } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

type Box = { children?: ReactNode; className?: string };
type Row = { key: string; title: string };
interface ListTarget {
  readonly environmentId: string;
  readonly input: { readonly cwd?: string; readonly providerInstanceId: string };
}

const harness = vi.hoisted(() => {
  const providers = () => [{ instanceId: "codex", driver: "codex" }];
  const flowFor = (environmentId: string) => ({
    selectedProject: { id: "project", environmentId, workspaceRoot: "/work" },
  });
  return {
    providers,
    flowFor,
    flow: flowFor("laptop"),
    availability: { available: true, providers: providers() },
    requests: [] as ListTarget[],
    answer: async (): Promise<unknown> => null,
    search: (_query: string): void => {},
    showAllFolders: (_value: boolean): void => {},
  };
});

vi.mock("react-native", () => ({
  ActivityIndicator: () => <progress />,
  Platform: { OS: "ios" },
  Pressable: ({ children }: Box) => <div>{children}</div>,
  ScrollView: ({ children }: Box) => <div>{children}</div>,
  View: ({ children, className }: Box) => <div className={className}>{children}</div>,
}));
// Like the real list: a drawn row keeps its picture until its item, index or extraData changes.
vi.mock("@legendapp/list/react-native", () => {
  type RowProps = {
    item: Row;
    index: number;
    extraData: unknown;
    renderItem: (info: { item: Row; index: number }) => ReactNode;
  };
  const ListRow = memo(
    ({ item, index, renderItem }: RowProps) => <li>{renderItem({ item, index })}</li>,
    (previous, next) =>
      previous.item === next.item &&
      previous.index === next.index &&
      previous.extraData === next.extraData,
  );
  return {
    LegendList: (props: {
      data: ReadonlyArray<Row>;
      extraData?: unknown;
      renderItem: RowProps["renderItem"];
      ListHeaderComponent: ReactNode;
      ListFooterComponent: ReactNode;
    }) => (
      <>
        {props.ListHeaderComponent}
        <ul>
          {props.data.map((item, index) => (
            <ListRow
              key={item.key}
              item={item}
              index={index}
              extraData={props.extraData}
              renderItem={props.renderItem}
            />
          ))}
        </ul>
        {props.ListFooterComponent}
      </>
    ),
  };
});
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ goBack: () => {} }) }));
vi.mock("expo-haptics", () => ({ selectionAsync: async () => {} }));
vi.mock("../../components/ui/AppBar", () => ({
  AppBar: (props: { search: { onChangeText: (query: string) => void } }) => {
    harness.search = props.search.onChangeText;
    return null;
  },
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: Box) => <span>{children}</span>,
}));
vi.mock("../../components/ui/ThemedSwitch", () => ({
  ThemedSwitch: (props: { onValueChange: (value: boolean) => void }) => {
    harness.showAllFolders = props.onValueChange;
    return null;
  },
}));
vi.mock("../../components/ui/useBarInset", () => ({ useSearchToolbarInset: () => 0 }));
vi.mock("../../native/NativeScrollViewMarker", () => ({ NativeScrollView: () => null }));
vi.mock("../projects/replaceNewTaskFlowWithThread", () => ({}));
vi.mock("./new-task-flow-provider", () => ({ useNewTaskFlow: () => harness.flow }));
vi.mock("./use-import-thread", () => ({
  useImportThread: () => async () => null,
  useThreadImportAvailability: () => harness.availability,
}));
vi.mock("../../state/externalSessions", () => ({ externalSessionsEnvironment: {} }));
vi.mock("../../state/use-atom-query-runner", () => {
  const list = (target: ListTarget) => {
    harness.requests.push(target);
    // An endless repeat would otherwise never let the test finish.
    return harness.requests.length > 20 ? new Promise(() => {}) : harness.answer();
  };
  return { useAtomQueryRunner: () => list };
});
vi.mock("../../state/projects", async () => {
  const { Atom } = await import("effect/reactivity");
  const projects = Atom.make([]);
  return { environmentProjects: { environmentProjectsAtom: () => projects } };
});
vi.mock("../../state/threads", async () => {
  const { Atom } = await import("effect/reactivity");
  const threads = Atom.make([]);
  return { environmentThreadShells: { environmentThreadsAtom: () => threads } };
});
vi.mock("../../state/use-composer-drafts", () => ({}));

import { ImportSessionPickerRouteScreen } from "./ImportSessionPickerScreen";

const answerWith = (titles: ReadonlyArray<string>) => async () => ({
  _tag: "Success",
  value: {
    sessions: titles.map((title) => ({
      providerInstanceId: "codex",
      driverKind: "codex",
      sessionId: title,
      title,
      cwd: "/work",
      updatedAt: "2026-09-20T10:00:00.000Z",
    })),
    truncated: false,
  },
});

let container: HTMLElement;
let root: Root;
const render = () => act(async () => root.render(<ImportSessionPickerRouteScreen />));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  root = createRoot(container);
  harness.flow = harness.flowFor("laptop");
  harness.requests = [];
  harness.answer = answerWith(["Fix lexer", "Fix parser", "Write docs"]);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it.each([
  { name: "sessions", answer: answerWith(["Fix parser"]), shown: "Fix parser" },
  { name: "no sessions", answer: answerWith([]), shown: "No sessions found for this project" },
  {
    name: "a failure",
    answer: async () => ({ _tag: "Failure" }),
    shown: "Could not load sessions from",
  },
  {
    name: "a broken connection",
    answer: () => Promise.reject(new Error("gone")),
    shown: "Could not load sessions from",
  },
])("asks once when the answer is $name, however often it renders", async ({ answer, shown }) => {
  harness.answer = answer;
  await render();
  expect(container.textContent).toContain(shown);
  for (let update = 0; update < 3; update++) {
    // Server config updates bring equal providers in new arrays.
    harness.availability = { available: true, providers: harness.providers() };
    harness.flow = harness.flowFor("laptop");
    await render();
  }
  expect(container.textContent).toContain(shown);
  expect(harness.requests).toHaveLength(1);
});

it("asks again for all folders, for another computer and on the next opening", async () => {
  await render();
  await act(async () => harness.showAllFolders(true));
  harness.flow = harness.flowFor("server");
  await render();
  act(() => root.unmount());
  root = createRoot(container);
  await render();
  expect(harness.requests.map(({ environmentId, input }) => [environmentId, input.cwd])).toEqual([
    ["laptop", "/work"],
    ["laptop", undefined],
    ["server", undefined],
    ["server", "/work"],
  ]);
});

it("moves the end of the session group while a search narrows and widens it", async () => {
  await render();
  const closingRows = () =>
    [...container.querySelectorAll("li")].flatMap((row, index) =>
      row.querySelector(".rounded-b-2xl") ? [index] : [],
    );
  expect(closingRows()).toEqual([2]);
  act(() => harness.search("Fix"));
  expect(container.querySelectorAll("li")).toHaveLength(2);
  expect(closingRows()).toEqual([1]);
  act(() => harness.search(""));
  expect(closingRows()).toEqual([2]);
});
