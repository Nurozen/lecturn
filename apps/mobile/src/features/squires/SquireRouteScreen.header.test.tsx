import { createContext, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  supported: true,
  state: null as unknown,
}));

vi.mock("react-native", () => ({
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
  Pressable: (props: { readonly children?: ReactNode }) => <div>{props.children}</div>,
  ScrollView: (props: { readonly children?: ReactNode }) => <div>{props.children}</div>,
  View: (props: { readonly children?: ReactNode }) => <div>{props.children}</div>,
}));
vi.mock("react-native-keyboard-controller", () => ({
  KeyboardAvoidingView: (props: { readonly children?: ReactNode }) => <div>{props.children}</div>,
}));
vi.mock("@react-navigation/native", () => ({
  useIsFocused: () => true,
  useNavigation: () => ({ setOptions: vi.fn() }),
}));
vi.mock("@effect/atom-react", () => ({
  RegistryContext: createContext(null),
  useAtomValue: () => harness.state,
}));
// Records the page's bar title; the bar itself is covered by NativeHeaderPage.test.
vi.mock("../../components/ui/NativeHeaderPage", () => ({
  NativeHeaderPage: (props: { readonly title: string; readonly children: ReactNode }) => (
    <section data-title={props.title}>{props.children}</section>
  ),
}));
vi.mock("../../components/ui/EmptyState", () => ({
  EmptyState: (props: { readonly title: string }) => <h2>{props.title}</h2>,
}));
vi.mock("../../components/ui/AppText", () => ({ AppText: () => null }));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "uuid" }));
vi.mock("../../state/entities", () => ({ useQuietThreadShell: () => null }));
vi.mock("../../state/query", () => ({ useEnvironmentQuery: () => ({ data: null }) }));
vi.mock("../../state/squire", () => ({
  squireEnvironment: { state: () => ({}) },
  useSquireIndicator: () => ({ state: "idle" }),
  useSquireSupported: () => harness.supported,
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../threads/RequestActionButton", () => ({ RequestActionButton: () => null }));
vi.mock("../layout/workspace/useOpenThreadOverPage", () => ({
  useOpenThreadOverPage: () => vi.fn(),
  useReplaceWithThread: () => vi.fn(),
}));
// The ready page sits inside the clock; the test only needs to see where it lands.
vi.mock("./SquireIndicator", () => ({
  SquireIndicator: () => null,
  SquireMotionClock: () => <h2>Ready page</h2>,
}));
vi.mock("./SquireRules", () => ({ SquireRules: () => null }));
vi.mock("./SquireViewport", () => ({
  SquireViewportContext: createContext(null),
  useSquireInView: () => ({}),
  useSquireScrollViewport: () => ({}),
  useSquireViewportScroll: () => {},
}));
vi.mock("./SquireRoomComposer", () => ({ SquireRoomComposer: () => null }));
vi.mock("./SquireRoomHeader", () => ({ SquireRoomHeader: () => null }));
vi.mock("./SquireRoomLog", () => ({ SquireRoomLog: () => null }));
vi.mock("./squireRoomSeen", () => ({ squireRoomSeenAtom: {} }));

import { SquireRoomRouteScreen } from "./SquireRoomRouteScreen";
import { SquireRouteScreen } from "./SquireRouteScreen";

type RouteProps<P> = { readonly route: { readonly params: P } };
const squireRoute = {
  route: { params: { environmentId: "env", squireId: "sq-1" } },
} as unknown as Parameters<typeof SquireRouteScreen>[0] & RouteProps<unknown>;
const roomRoute = {
  route: { params: { environmentId: "env", roomId: "room-1" } },
} as unknown as Parameters<typeof SquireRoomRouteScreen>[0] & RouteProps<unknown>;

/** Every branch, loading and guards included, renders inside the page's one bar. */
function barOf(markup: string) {
  const bar = /^<section data-title="([^"]*)">(.*)<\/section>$/.exec(markup);
  return bar ? { title: bar[1], body: bar[2] } : null;
}

beforeEach(() => {
  harness.supported = true;
  harness.state = null;
});

describe("Squire", () => {
  it.each([
    ["unsupported", false, null, "No Squires here"],
    ["loading", true, null, "Loading…"],
    ["missing", true, { squires: [], rooms: [] }, "Squire not found"],
  ])("draws the bar on the %s branch", (_branch, supported, state, message) => {
    harness.supported = supported;
    harness.state = state;
    const bar = barOf(renderToStaticMarkup(<SquireRouteScreen {...squireRoute} />));
    expect(bar).toEqual({ title: "", body: expect.stringContaining(message) });
  });

  it("titles the bar with the Squire's name once it loads", () => {
    harness.state = {
      squires: [{ squire: { id: "sq-1", name: "Ada", role: "worker" } }],
      rooms: [],
    };
    const bar = barOf(renderToStaticMarkup(<SquireRouteScreen {...squireRoute} />));
    expect(bar).toEqual({ title: "Ada", body: expect.stringContaining("Ready page") });
  });
});

describe("Squire room", () => {
  it.each([
    ["unsupported", false, null, "No Squires here"],
    ["loading", true, null, "Loading…"],
    ["missing", true, { squires: [], rooms: [], lead: null }, "Room not found"],
  ])("draws the bar on the %s branch", (_branch, supported, state, message) => {
    harness.supported = supported;
    harness.state = state;
    const bar = barOf(renderToStaticMarkup(<SquireRoomRouteScreen {...roomRoute} />));
    expect(bar).toEqual({ title: "Room", body: expect.stringContaining(message) });
  });

  it("titles the bar with the room's topic once it loads", () => {
    harness.state = { squires: [], rooms: [{ id: "room-1", topic: "Release plan" }], lead: null };
    const bar = barOf(renderToStaticMarkup(<SquireRoomRouteScreen {...roomRoute} />));
    expect(bar).toEqual({ title: "Release plan", body: expect.stringContaining("Ready page") });
  });
});
