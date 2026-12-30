import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

type Children = { children?: ReactNode };
type MenuProps = Children & {
  actions?: ReadonlyArray<{ id: string }>;
  onPressAction?: (event: { nativeEvent: { event: string } }) => void;
};

const harness = vi.hoisted(() => ({
  sent: [] as Array<{ command: unknown; input: Record<string, unknown> }>,
  answer: [] as Array<() => void>,
  chooseState: undefined as ((state: string) => void) | undefined,
  postComment: undefined as ((body: string) => Promise<boolean>) | undefined,
}));

vi.mock("react-native", () => ({
  Linking: {},
  Share: {},
  Platform: { OS: "ios" },
  Pressable: ({ children }: Children) => <div>{children}</div>,
  View: ({ children }: Children) => <div>{children}</div>,
}));
vi.mock("react-native-keyboard-controller", () => ({
  KeyboardStickyView: ({ children }: Children) => <div>{children}</div>,
}));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ navigate: () => {} }) }));
vi.mock("../../components/RelativeTime", () => ({ RelativeTime: () => null }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/AppBar", () => ({ AppBar: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: Children) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({ Button: () => null }));
vi.mock("../../components/ui/Chip", () => ({ Chip: () => null }));
vi.mock("../../components/ui/EmptyState", () => ({ EmptyState: () => null }));
vi.mock("../../components/ui/Menu", () => ({
  Menu: ({ children, onPressAction }: MenuProps) => {
    harness.chooseState = (event) => onPressAction?.({ nativeEvent: { event } });
    return <div>{children}</div>;
  },
}));
vi.mock("../../components/ui/RefreshControl", () => ({ RefreshControl: () => null }));
vi.mock("../../lib/copyTextWithHaptic", () => ({ copyTextWithHaptic: () => {} }));
vi.mock("../../components/ComposerSurface", () => ({ useComposerBottomInset: () => 0 }));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenExternalUrl: async () => true }));
vi.mock("../../state/entities", () => ({ useEnvironmentServerConfig: () => null }));
vi.mock("../../state/threads", async () => {
  const { Atom } = await import("effect/reactivity");
  const none = Atom.make(new Set<string>());
  return {
    environmentThreadShells: {
      hiddenThreadKeysAtom: none,
      anyEnvironmentHidingAtom: Atom.make(false),
      environmentThreadRefsAtom: () => none,
    },
  };
});
vi.mock("../../lib/reserved-regions", () => ({
  deriveBottomControlInsets: () => ({ bottom: 0, left: 0, right: 0 }),
}));
vi.mock("../../native/NativeLayoutObserver", () => ({ NativeLayoutObserver: () => null }));
vi.mock("../../native/NativeWorkspaceColumns", () => ({
  useNativeWorkspaceColumnsSupported: () => false,
}));
vi.mock("../../native/native-layout-metrics", () => ({
  useDeviceType: () => "phone",
  useNativeColumnLayoutMetrics: () => null,
}));
vi.mock("../../native/NativeScrollViewMarker", () => ({
  NativeScrollView: ({ children }: Children) => <div>{children}</div>,
}));
vi.mock("../../state/issues", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const detail = Atom.make(AsyncResult.success({ comments: [], commentsCursor: null }));
  return {
    issueEnvironment: { detail: () => detail, comment: "comment", setState: "setState" },
    refreshIssueLists: () => {},
  };
});
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({
    data: {
      displayKey: "#7",
      title: "Engine stalls",
      url: "https://github.com/acme/rockets/issues/7",
      tracker: "github",
      state: { name: "Open", category: "open" },
      capabilities: { comment: true },
      body: "",
      labels: [],
      assignees: [],
      author: null,
      comments: [],
      commentCount: 0,
      commentsCursor: null,
      events: [],
      linkedPullRequests: [],
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
    error: null,
    isPending: false,
  }),
}));
vi.mock("../../state/use-atom-command", async () => {
  const { AsyncResult } = await import("effect/reactivity");
  return {
    useAtomCommand: (command: unknown) => (target: { input: Record<string, unknown> }) =>
      new Promise((resolve) => {
        harness.sent.push({ command, input: target.input });
        harness.answer.push(() => resolve(AsyncResult.success(null)));
      }),
  };
});
vi.mock("../../state/use-pull-to-refresh", () => ({
  usePullToRefresh: () => ({ refreshing: false, onRefresh: () => {} }),
}));
vi.mock("../layout/AdaptiveWorkspaceLayout", () => ({
  useAdaptiveWorkspaceLayout: () => ({ layout: { usesSplitView: false } }),
}));
vi.mock("../layout/workspace/useAndroidWorkspaceNavigation", () => ({
  useAndroidWorkspaceBack: () => () => {},
}));
vi.mock("../pull-requests/PullRequestDescription", () => ({ PullRequestDescription: () => null }));
vi.mock("../pull-requests/PullRequestMarkdown", () => ({
  PullRequestMarkdown: () => null,
  PullRequestMarkdownRepository: ({ children }: Children) => <div>{children}</div>,
}));
vi.mock("../pull-requests/PullRequestPresentation", () => ({ PullRequestAvatar: () => null }));
vi.mock("../pull-requests/PullRequestReactions", () => ({ ReactionPills: () => null }));
vi.mock("../pull-requests/PullRequestSectionHeading", () => ({
  PullRequestSectionHeading: () => null,
}));
vi.mock("../pull-requests/pullRequestStatus", () => ({ pullRequestStatus: () => ({}) }));
vi.mock("../pull-requests/usePullRequestConnected", () => ({
  usePullRequestConnected: () => true,
}));
vi.mock("./IssueCommentComposer", () => ({
  IssueCommentComposer: (props: { onSubmit: (body: string) => Promise<boolean> }) => {
    harness.postComment = props.onSubmit;
    return null;
  },
}));
vi.mock("./issuePresentation", () => ({
  IssueLabelPill: () => null,
  issueCommandError: () => null,
  issueStatus: () => ({ label: "Open", icon: "circle", tint: "", text: "" }),
  useIssueAccess: () => ({
    comment: true,
    states: [{ name: "Closed" }, { name: "Not planned" }],
    blocked: null,
  }),
}));

import { IssueRouteScreen } from "./IssueRouteScreen";

const params = {
  environmentId: "local",
  projectId: "rockets",
  tracker: "github",
  scope: "acme/rockets",
  issueKey: "7",
};

it("sends one change for two taps in the same frame, and the next one after it is answered", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<IssueRouteScreen route={{ params } as never} />));

  // Both taps reach the handlers of one render, before `busy` disables the controls.
  const posted: boolean[] = [];
  await act(async () => {
    harness.chooseState!("Closed");
    harness.chooseState!("Closed");
    void harness.postComment!("Fixed").then((sent) => posted.push(sent));
  });
  expect(posted).toEqual([false]);
  expect(harness.sent.map(({ command }) => command)).toEqual(["setState"]);

  await act(async () => harness.answer.shift()!());
  await act(async () => void harness.postComment!("Fixed"));
  expect(harness.sent.map(({ command, input }) => [command, input.state ?? input.body])).toEqual([
    ["setState", "Closed"],
    ["comment", "Fixed"],
  ]);
  act(() => root.unmount());
});
