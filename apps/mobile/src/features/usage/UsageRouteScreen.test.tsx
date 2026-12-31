import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, USAGE_CONTRACT_VERSION, type UsageSummary } from "@lecturn/contracts";
import { makeWindow } from "@lecturn/shared/usageFormat";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { act, isValidElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const ui = vi.hoisted(() => ({
  text: [] as string[],
  refresh: undefined as (() => void) | undefined,
  press: new Map<string, () => void>(),
  selectEnvironment: undefined as ((event: { nativeEvent: { event: string } }) => void) | undefined,
}));

vi.mock("react-native", () => ({
  AccessibilityInfo: {
    addEventListener: () => ({ remove() {} }),
    isReduceMotionEnabled: () => Promise.resolve(false),
  },
  ActivityIndicator: () => null,
  Platform: { OS: "android" },
  View: ({ children }: { children: ReactNode }) => children,
  ScrollView: ({
    children,
    refreshControl,
  }: {
    children: ReactNode;
    refreshControl: ReactNode;
  }) => (
    <>
      {refreshControl}
      {children}
    </>
  ),
  Pressable: ({
    children,
    accessibilityLabel,
    onPress,
  }: {
    children: ReactNode;
    accessibilityLabel?: string;
    onPress?: () => void;
  }) => {
    if (accessibilityLabel && onPress) ui.press.set(accessibilityLabel, onPress);
    return children;
  },
  RefreshControl: ({ onRefresh }: { onRefresh: () => void }) => {
    ui.refresh = onRefresh;
    return null;
  },
}));
vi.mock("../../native/NativeScrollViewMarker", async () => ({
  NativeScrollView: (await import("react-native")).ScrollView,
}));
vi.mock("react-native-reanimated", () => {
  const transition = {
    delay: () => transition,
    duration: () => transition,
    reduceMotion: () => transition,
    easing: () => transition,
  };
  return {
    default: { View: ({ children }: { children: ReactNode }) => children },
    FadeIn: transition,
    LinearTransition: transition,
    ReduceMotion: { System: "system" },
    Easing: { cubic: () => 0, out: () => undefined },
    useSharedValue: (value: number) => ({ get: () => value, set: () => {} }),
    useAnimatedStyle: (style: () => object) => style(),
    withDelay: (_delay: number, value: unknown) => value,
    withTiming: (value: unknown) => value,
  };
});
vi.mock("@react-navigation/native", () => ({
  useIsFocused: () => true,
  useNavigation: () => ({ setOptions() {}, goBack() {} }),
  useRoute: () => ({ params: undefined }),
}));
// ScreenScrollView registers its scroll view with react-native-screens on iOS.
vi.mock("react-native-screens", () => ({
  ScrollViewMarker: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../components/GlassCard", () => ({
  GlassCard: ({ children }: { children: ReactNode }) => children,
}));
/** The text of children, through elements such as `<T>` and `<Var>`. */
const textOf = (node: ReactNode): string =>
  Array.isArray(node)
    ? node.map(textOf).join("")
    : isValidElement<{ children?: ReactNode }>(node)
      ? textOf(node.props.children)
      : [node].join("");
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => {
    ui.text.push(textOf(children));
    return null;
  },
}));
vi.mock("../../components/ui/AndroidScreenHeader.android", () => ({
  AndroidScreenHeader: ({ trailing }: { trailing: ReactNode }) => trailing,
}));
vi.mock("../../native/StackHeader", () => ({ NativeStackScreenOptions: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/Menu", () => ({
  Menu: ({
    children,
    onPressAction,
  }: {
    children: ReactNode;
    onPressAction: typeof ui.selectEnvironment;
  }) => {
    ui.selectEnvironment = onPressAction;
    return children;
  },
}));
// Android routes SegmentedControl to the native Material control; keep plain
// pressable segments so tests can switch tabs by label.
vi.mock("../../components/ui/SegmentedControl", () => ({
  SegmentedControl: ({
    options,
    onSelect,
  }: {
    options: readonly { value: string | number; label: string }[];
    onSelect: (value: string | number) => void;
  }) => {
    for (const option of options) ui.press.set(option.label, () => onSelect(option.value));
    return null;
  },
}));
vi.mock("../settings/components/SettingsScreen", () => ({
  // The screen re-renders as a whole; drop text collected by the previous pass.
  SettingsScreen: ({
    children,
    trailing,
    menus,
  }: {
    children: ReactNode;
    trailing?: ReactNode;
    menus?: readonly { items: readonly { id: string; onPress: () => void }[] }[];
  }) => {
    ui.text = [];
    // Android puts the environment filter in the AppBar's menu.
    const items = menus?.[0]?.items;
    if (items) {
      ui.selectEnvironment = ({ nativeEvent }) =>
        items.find((item) => item.id === nativeEvent.event)?.onPress();
    }
    return (
      <>
        {children}
        {trailing}
      </>
    );
  },
}));
vi.mock("../settings/components/SettingsSection", () => ({
  SettingsSection: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("./UsageDailyChart", () => ({ UsageDailyChart: () => null }));
vi.mock("./ChatGptUsageSummary", () => ({ ChatGptUsageSummary: () => null }));
vi.mock("../../components/ProviderIcon", () => ({ ProviderIcon: () => null }));
vi.mock("./UsageLimitsSection", () => ({
  useRefreshLimits: () => ({
    now: 0,
    failedLabels: [],
    refreshing: false,
    refresh: async () => {},
  }),
}));
vi.mock("./UsageLimitsPooled", () => ({ UsageLimitsSection: () => null }));
vi.mock("./usageProviders", () => ({
  PROVIDER_LABEL: { codex: "Codex" },
  useProviderColors: () => ({ codex: "#ffffff" }),
  useUsageMixColors: () => ({
    input: "#000000",
    cacheRead: "#000000",
    cacheWrite: "#000000",
    output: "#000000",
    other: "#000000",
    standard: "#000000",
    fast: "#000000",
    ultrafast: "#000000",
  }),
}));

const backend = vi.hoisted(() => ({
  getRegistry: undefined as (() => AtomRegistry.AtomRegistry) | undefined,
  getPresentations: undefined as (() => unknown) | undefined,
  getPresentation: undefined as ((id: EnvironmentId) => unknown) | undefined,
  getQuery: undefined as ((id: EnvironmentId) => unknown) | undefined,
}));
vi.mock("../../state/atom-registry", () => ({
  get appAtomRegistry() {
    return backend.getRegistry!();
  },
}));
vi.mock("../../state/presentation", () => ({
  environmentPresentations: {
    get presentationsAtom() {
      return backend.getPresentations!();
    },
    presentationAtom: (id: EnvironmentId) => backend.getPresentation!(id),
  },
}));
// Every fixture connection holds the diagnostics grant the usage tab needs.
vi.mock("../../state/session", () => {
  const session = Atom.make(
    AsyncResult.success({ authenticated: true, permissions: ["diagnostics:read"] }),
  );
  return {
    environmentSession: { sessionStateAtom: () => session },
    readEnvironmentScope: () => true,
    useEnvironmentScope: () => true,
  };
});
vi.mock("../../state/server", () => {
  const providers = Atom.make(null);
  const modelFilter = Atom.make(undefined);
  return {
    serverEnvironment: {
      providersValueAtom: () => providers,
      usageModelFilterAtom: () => modelFilter,
      usageSummary: ({ environmentId }: { environmentId: EnvironmentId }) =>
        backend.getQuery!(environmentId),
      refreshUsageRates: { label: "test refresh rates", run: async () => AsyncResult.success({}) },
    },
  };
});

import { UsageRouteScreen } from "./UsageRouteScreen";

let root: Root;
let registry: AtomRegistry.AtomRegistry;
class UsageScanError extends Schema.TaggedError<UsageScanError>()("UsageScanError", {
  message: Schema.String,
}) {}

const outcomes = new Map<EnvironmentId, Effect.Effect<UsageSummary, UsageScanError>>();
const connected = { connection: { phase: "connected" }, entry: { target: { label: "" } } };
const presentations = Atom.make(new Map<EnvironmentId, typeof connected>());
const presentation = Atom.family((id: EnvironmentId) =>
  Atom.make((get) => get(presentations).get(id)),
);
const queries = Atom.family((id: EnvironmentId) =>
  Atom.make(Effect.suspend(() => outcomes.get(id)!)),
);
const healthy = EnvironmentId.make("healthy");
const unavailable = EnvironmentId.make("unavailable");

function summary(contractVersion: number = USAGE_CONTRACT_VERSION): UsageSummary {
  const window = makeWindow(30);
  return {
    ...window,
    contractVersion,
    readAt: "2026-09-16T12:00:00.000Z",
    buckets: [
      {
        day: window.untilDay,
        provider: "codex",
        model: "test-model",
        totals: {
          uncachedInputTokens: 1000,
          cachedInputTokens: 0,
          cacheCreationTokens: 0,
          outputTokens: 100,
          reasoningTokens: 0,
        },
        costUsd: 12.5,
        cacheSavingsUsd: 0,
        costSource: "modelPriced",
        records: 1,
        unpricedRecords: 0,
        sessions: 1,
      },
    ],
    sources: [
      {
        fingerprint: {
          hostId: "fixture",
          provider: "codex",
          resolvedHomePath: "/fixture/codex",
          volumeId: "fixture-volume",
        },
        status: "ok",
        scannedFiles: 1,
        skippedFiles: 0,
        malformedRecords: 0,
        distinctSessions: 1,
        message: null,
      },
    ],
    pricing: { status: "fresh", source: "fixture", fetchedAt: null, knownModels: 1 },
    scanDurationMs: 1,
  };
}

function addEnvironment(
  id: EnvironmentId,
  label: string,
  result: Effect.Effect<UsageSummary, UsageScanError>,
) {
  outcomes.set(id, result);
  registry.set(
    presentations,
    new Map(registry.get(presentations)).set(id, {
      connection: { phase: "connected" },
      entry: { target: { label } },
    }),
  );
}

async function mount() {
  await act(() =>
    root.render(
      <RegistryContext.Provider value={registry}>
        <UsageRouteScreen />
      </RegistryContext.Provider>,
    ),
  );
}
async function render() {
  await mount();
  // The screen opens on Limits; coverage lives on the usage views (Cost, Tokens).
  await act(() => ui.press.get("Cost")!());
}
const visibleText = () => ui.text.join("\n");

beforeEach(() => {
  outcomes.clear();
  registry = AtomRegistry.make();
  backend.getRegistry = () => registry;
  backend.getPresentations = () => presentations;
  backend.getPresentation = presentation;
  backend.getQuery = queries;
  ui.text = [];
  ui.refresh = undefined;
  ui.press.clear();
  ui.selectEnvironment = undefined;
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
  await act(() => root.unmount());
  registry.dispose();
  vi.unstubAllGlobals();
});

describe("mobile usage coverage with the actual useUsage hook", () => {
  it("opens on Limits and shows usage coverage only after switching to the Usage tab", async () => {
    addEnvironment(
      unavailable,
      "Unavailable host",
      Effect.fail(new UsageScanError({ message: "scan failed" })),
    );
    await mount();
    expect(visibleText()).not.toContain("could not report usage");
    await act(() => ui.press.get("Cost")!());
    expect(visibleText()).toContain("Unavailable host could not report usage");
  });

  it("shows an unavailable report instead of normal zero charts when the only environment fails", async () => {
    addEnvironment(
      unavailable,
      "Unavailable host",
      Effect.fail(new UsageScanError({ message: "scan failed" })),
    );
    await render();
    expect(visibleText()).toContain("Unavailable host could not report usage");
    expect(visibleText()).toContain("No usage reports are available");
    expect(visibleText()).not.toContain("Raw token cost");
    expect(visibleText()).not.toContain("No activity in this window");
  });

  it.each([3, USAGE_CONTRACT_VERSION + 1])(
    "explains exclusion instead of showing zero charts for incompatible-only version %s",
    async (version) => {
      addEnvironment(unavailable, "Incompatible host", Effect.succeed(summary(version)));
      await render();
      expect(visibleText()).toContain(
        "Incompatible host runs an incompatible server version and is excluded from totals",
      );
      expect(visibleText()).toContain("No usage reports are available");
      expect(visibleText()).not.toContain("Raw token cost");
    },
  );

  it("keeps healthy totals and visibly explains missing coverage from the failed environment", async () => {
    addEnvironment(healthy, "Healthy host", Effect.succeed(summary()));
    addEnvironment(
      unavailable,
      "Unavailable host",
      Effect.fail(new UsageScanError({ message: "scan failed" })),
    );
    await render();
    expect(visibleText()).toContain("$12.50*");
    expect(visibleText()).toContain("1.10K");
    expect(visibleText()).toContain(
      "Unavailable host could not report usage. Totals are incomplete.",
    );
    expect(visibleText()).not.toContain("No usage reports are available");
    expect(visibleText()).not.toContain("still reporting");
  });

  it("explains stale coverage after a failed refresh with retained data and clears it after recovery", async () => {
    addEnvironment(healthy, "Healthy host", Effect.succeed(summary()));
    await render();
    expect(visibleText()).toContain("$12.50*");
    expect(visibleText()).not.toContain("may be stale");
    outcomes.set(healthy, Effect.fail(new UsageScanError({ message: "refresh failed" })));
    await act(async () => {
      ui.refresh!();
    });
    expect(registry.get(queries(healthy))._tag).toBe("Failure");
    expect(visibleText()).toContain("$12.50*");
    expect(visibleText()).toContain(
      "Healthy host could not refresh usage. Showing saved totals that may be stale.",
    );
    outcomes.set(healthy, Effect.succeed(summary()));
    await act(async () => {
      ui.refresh!();
    });
    expect(registry.get(queries(healthy))._tag).toBe("Success");
    expect(visibleText()).toContain("$12.50*");
    expect(visibleText()).not.toContain("may be stale");
  });

  it("removes failure coverage when the failed environment is deselected", async () => {
    addEnvironment(healthy, "Healthy host", Effect.succeed(summary()));
    addEnvironment(
      unavailable,
      "Unavailable host",
      Effect.fail(new UsageScanError({ message: "scan failed" })),
    );
    await render();
    await act(() => ui.selectEnvironment!({ nativeEvent: { event: unavailable } }));
    expect(visibleText()).toContain("$12.50*");
    expect(visibleText()).not.toContain("could not report usage");
    expect(visibleText()).not.toContain("Totals are incomplete");
  });

  it("still shows genuine zero usage when a compatible report has no activity", async () => {
    addEnvironment(healthy, "Healthy host", Effect.succeed({ ...summary(), buckets: [] }));
    await render();
    expect(visibleText()).toContain("Raw token cost");
    expect(visibleText()).toContain("No activity in this window");
    expect(visibleText()).not.toContain("No usage reports are available");
  });

  it("keeps healthy totals while an incompatible report is excluded", async () => {
    addEnvironment(healthy, "Healthy host", Effect.succeed(summary()));
    addEnvironment(unavailable, "Incompatible host", Effect.succeed(summary(3)));
    await render();
    expect(visibleText()).toContain("$12.50*");
    expect(visibleText()).toContain("Incompatible host runs an incompatible server version");
    expect(visibleText()).toContain("Totals are incomplete");
  });

  it("shows partial coverage while another environment is still reporting", async () => {
    addEnvironment(healthy, "Healthy host", Effect.succeed(summary()));
    addEnvironment(unavailable, "Scanning host", Effect.never);
    await render();
    expect(visibleText()).toContain("$12.50*");
    expect(visibleText()).toContain("Some environments are still reporting. Totals are partial.");
    expect(visibleText()).not.toContain("could not report usage");
  });

  it("explains saved coverage when an environment disconnects", async () => {
    addEnvironment(healthy, "Healthy host", Effect.succeed(summary()));
    await render();
    await act(() =>
      registry.set(
        presentations,
        new Map([
          [
            healthy,
            {
              connection: { phase: "disconnected" },
              entry: { target: { label: "Healthy host" } },
            },
          ],
        ]),
      ),
    );
    expect(visibleText()).toContain("$12.50*");
    expect(visibleText()).toContain(
      "Healthy host is disconnected. Showing saved totals that may be stale.",
    );
  });
});
