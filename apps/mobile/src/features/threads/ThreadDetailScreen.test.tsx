import * as ThreadRequests from "@lecturn/client-runtime/state/thread-requests";
import { AppId, RuntimeRequestId, SquireId } from "@lecturn/contracts";
import * as Gt from "gt-react-native";
import * as React from "react";
import * as ReactCompilerRuntime from "react/compiler-runtime";
import * as ReactJsxRuntime from "react/jsx-runtime";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import * as Messages from "../../i18n/messages";
import * as Layout from "../../lib/layout";
import { loadCompiledMobileModule } from "../../lib/reactCompilerModule.test-support";
import {
  allowsThreadRouteControl,
  resolveThreadRouteControls,
  SQUIRE_THREAD_CONTROLS,
  type ThreadRouteControls,
} from "./threadRouteControls";
import type { ThreadStatusLineModel } from "./thread-context-divider";

interface ComposerProps {
  readonly placeholder: string;
  readonly followUpBehavior: string;
  readonly onSendMessage: () => Promise<unknown>;
  readonly offersSideChat?: boolean;
  readonly onFreshSession?: () => void;
}

interface ApprovalCardProps {
  readonly approval: ThreadRequests.ThreadPendingApproval;
  readonly card?: ThreadRequests.ApprovalCard;
  readonly onFold?: () => void;
}

interface FeedControls {
  readonly mcpSignInEnabled?: boolean;
  readonly feedbackEnabled?: boolean;
  readonly localPreviewEnabled?: boolean;
  readonly onCiteAssistantText?: (citation: unknown) => void;
  readonly statusLines: ReadonlyArray<ThreadStatusLineModel>;
}

/** What the last render handed the composer, the feed, and the floating row. */
const rendered = {
  composer: null as ComposerProps | null,
  feed: null as FeedControls | null,
  approvalCard: null as ApprovalCardProps | null,
  floatingStatus: null as {
    readonly kind: string;
    readonly actions: ReadonlyArray<unknown>;
  } | null,
  statusLines: [] as ReadonlyArray<ThreadStatusLineModel>,
  usageLimitCard: null as { readonly readOnly?: boolean } | null,
  questionCard: null as { readonly onDismiss: unknown } | null,
  /** The question that the shown card was first built for. */
  questionCardBuiltFor: null as string | null,
};

// What the screens read but these tests do not look at: hook results, config, and helpers.
// Callable, chainable, empty when spread, and blank when stringified or compared.
const unused: unknown = new Proxy(function unusedExport() {}, {
  get: (_, key) => {
    if (key === "__esModule") return true;
    if (key === "prototype") return undefined;
    if (key === Symbol.toPrimitive) return () => "";
    if (key === Symbol.iterator) return () => [][Symbol.iterator]();
    return unused;
  },
  apply: () => unused,
});
// Capitalized exports are rendered, read as namespaces (`Animated.View`), or chained as builders
// (`FadeIn.delay(100).duration(200)`). React is the caller that passes a props object.
const passthrough: unknown = new Proxy(function Passthrough() {}, {
  get: (_, key) => {
    if (key === "prototype") return undefined;
    if (key === Symbol.toPrimitive) return () => "";
    return passthrough;
  },
  apply: (_, __, [props]) =>
    typeof props === "object" && props !== null ? <>{props.children}</> : passthrough,
});
const stubbed = (overrides: Record<string, unknown> = {}) =>
  new Proxy(overrides, {
    get: (target, key) => {
      if (key === "__esModule") return true;
      if (typeof key === "string" && key in target) return target[key];
      // `default` is the `Animated` of `react-native-reanimated`.
      return typeof key === "string" && /^([A-Z]|default$)/.test(key) ? passthrough : unused;
    },
  });
const modulesWith = (overrides: Record<string, unknown>) =>
  new Proxy(
    {
      // Static markup rendering rejects a store subscription that has no server snapshot.
      react: {
        ...React,
        useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => unknown) => getSnapshot(),
      },
      "react/jsx-runtime": ReactJsxRuntime,
      "react/compiler-runtime": ReactCompilerRuntime,
      "gt-react-native": Gt,
      "../../i18n/messages": Messages,
      ...overrides,
    } as Record<string, unknown>,
    {
      has: () => true,
      get: (target, key: string) => (key in target ? target[key] : stubbed()),
    },
  );

/** What the thread's snooze state reads as in the next render. */
const lifecycle = { snoozed: false, woke: false };

type Screen = (props: Record<string, unknown>) => React.ReactNode;
let DetailScreen: Screen;
beforeAll(() => {
  DetailScreen = loadCompiledMobileModule({
    file: "src/features/threads/ThreadDetailScreen.tsx",
    modules: modulesWith({
      "@lecturn/client-runtime/state/thread-requests": ThreadRequests,
      "@lecturn/contracts": stubbed({ isProviderNativeSubagentThread: () => false }),
      "@lecturn/client-runtime/state/thread-settled": stubbed({
        effectiveSnoozed: () => lifecycle.snoozed,
        isThreadWokeUnseen: () => lifecycle.woke,
        snoozeWakeLabel: () => "2h",
      }),
      "@lecturn/client-runtime/state/thread-execution": stubbed({
        isBackgroundWorkStopPending: () => false,
        limitRecoveryOwnsSnooze: () => false,
      }),
      "./threadRouteControls": { allowsThreadRouteControl, threadModeLabels: () => [] },
      "./ThreadComposer": {
        ThreadComposer: (props: ComposerProps) => {
          rendered.composer = props;
          return null;
        },
      },
      "./ThreadFeed": {
        ThreadFeed: (props: FeedControls) => {
          rendered.feed = props;
          rendered.statusLines = props.statusLines;
          return null;
        },
      },
      "../../state/entities": stubbed({ useChildThreadInputs: () => [] }),
      "./floating-working-status": stubbed({ connectionFloatingStatus: () => null }),
      "./floating-working-control": stubbed({
        FloatingWorkingControl: (props: { readonly status: typeof rendered.floatingStatus }) => {
          rendered.floatingStatus = props.status;
          return null;
        },
      }),
      "./PendingUserInputCard": {
        PendingUserInputCard: (props: {
          readonly onDismiss: unknown;
          readonly pendingUserInput: { readonly requestId: string };
        }) => {
          rendered.questionCard = props;
          [rendered.questionCardBuiltFor] = React.useState(props.pendingUserInput.requestId);
          return null;
        },
      },
      "./PendingApprovalCard": {
        PendingApprovalCard: (props: ApprovalCardProps) => {
          rendered.approvalCard = props;
          return null;
        },
        FoldedApprovalCard: () => null,
        useApprovalFold: () => [false, unused],
      },
      "./UsageLimitRecoveryCard": {
        UsageLimitRecoveryCard: (props: { readonly readOnly?: boolean }) => {
          rendered.usageLimitCard = props;
          return null;
        },
      },
    }),
    expose: ["ThreadDetailBody"],
  }).exports.ThreadDetailBody as never;
});

/** Props and records these tests name, with every other field stubbed. */
const onlyTheFields = (fields: Record<string, unknown>) =>
  new Proxy(fields, { get: (target, key) => (key in target ? target[key as string] : unused) });
/** Calls the component itself, because React copies a props object and would lose the stub. */
const renderWith = (
  component: (props: Record<string, unknown>) => React.ReactNode,
  fields: Record<string, unknown>,
) => {
  renderToStaticMarkup(<Called component={component} fields={fields} />);
};
function Called(props: {
  readonly component: (props: Record<string, unknown>) => React.ReactNode;
  readonly fields: Record<string, unknown>;
}) {
  return props.component(onlyTheFields(props.fields));
}
/** One screen that stays open, so what it remembers lasts from one render to the next. */
function openScreen() {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement("div"));
  return {
    render: ((component, fields) =>
      React.act(() =>
        root.render(<Called component={component} fields={fields} />),
      )) satisfies typeof renderWith,
    [Symbol.dispose]: () => React.act(() => root.unmount()),
  };
}

function renderDetailScreen(input: {
  readonly approvals?: ReadonlyArray<ThreadRequests.ThreadPendingApproval>;
  readonly controls?: ThreadRouteControls | undefined;
  readonly fields?: Record<string, unknown>;
  readonly render?: typeof renderWith;
}) {
  const approvals = input.approvals ?? [];
  const onRespondToApproval = vi.fn(async (): Promise<AsyncResult.AsyncResult<undefined, Error>> =>
    AsyncResult.success(undefined),
  );
  const outcomes: unknown[] = [];
  // What the composer state does with a redirect: it runs the decline, then dispatches.
  const onSendMessage = vi.fn(
    async (
      _followUp: unknown,
      beforeDispatch?: (text: string, hasContext: boolean) => Promise<boolean | "responded">,
    ) => {
      outcomes.push(await beforeDispatch?.("Use staging.", false));
      return null;
    },
  );
  rendered.composer = null;
  rendered.approvalCard = null;
  rendered.usageLimitCard = null;
  (input.render ?? renderWith)(DetailScreen, {
    controls: input.controls,
    draftMode: undefined,
    selectedThread: onlyTheFields({ id: "thread-1", importedFrom: null }),
    selectedThreadFeed: [],
    contentPresentation: { kind: "ready" },
    activePendingApproval: approvals.find(({ background }) => background === undefined) ?? null,
    activePendingApprovals: approvals,
    activePendingUserInput: null,
    creationState: null,
    respondingApprovalId: null,
    followUpBehavior: "queue",
    composerPlaceholder: "Ask the agent",
    onRespondToApproval,
    onSendMessage,
    ...input.fields,
  });
  return { composer: rendered.composer!, onRespondToApproval, onSendMessage, outcomes };
}

describe("backdrop", () => {
  it("is drawn once, by the screen around the per-thread body", () => {
    const backdrops: Array<string | undefined> = [];
    const { exports } = loadCompiledMobileModule({
      file: "src/features/threads/ThreadDetailScreen.tsx",
      modules: modulesWith({
        "@lecturn/client-runtime/state/thread-requests": ThreadRequests,
        "@lecturn/contracts": stubbed({ isProviderNativeSubagentThread: () => false }),
        "./threadRouteControls": { allowsThreadRouteControl },
        "../../components/ArcaneBackdrop": {
          ArcaneBackdrop: (props: { readonly transitionKey?: string }) => {
            backdrops.push(props.transitionKey);
            return null;
          },
        },
      }),
      expose: ["ThreadDetailBody"],
    });
    const Screen = exports.ThreadDetailScreen as Screen;
    const Body = exports.ThreadDetailBody as Screen;
    const base = {
      environmentId: "environment-1",
      selectedThread: onlyTheFields({ id: "thread-1", projectId: "project-1" }),
      contentPresentation: { kind: "ready" },
      selectedThreadFeed: [],
      activePendingApprovals: [],
      queuedMessages: [],
      feedbackSubmissions: [],
      creationState: null,
      queuedRunEdit: null,
      statusRequests: {},
      setStatusRequests: () => {},
    };
    for (const draftMode of [undefined, onlyTheFields({ content: () => null })]) {
      backdrops.length = 0;
      // The body remounts per thread, so a sweep drawn inside it would never animate.
      renderToStaticMarkup(<Body {...base} draftMode={draftMode} />);
      expect(backdrops).toEqual([]);
      renderToStaticMarkup(<Screen {...base} draftMode={draftMode} />);
      expect(backdrops).toEqual(["environment-1:project-1"]);
    }
  });
});

const providerApproval: ThreadRequests.ThreadPendingApproval = {
  requestId: RuntimeRequestId.make("provider-approval"),
  requestKind: "command",
  createdAt: "2026-10-25T00:00:00.000Z",
  responseCapability: "live",
};
const appApproval: ThreadRequests.ThreadPendingApproval = {
  ...providerApproval,
  requestId: RuntimeRequestId.make("app-approval"),
  connectedAppTool: {
    appId: AppId.make("dev.rocketwright"),
    appName: "RocketWright",
    toolName: "rw_simulate",
    reason: null,
    source: "static",
  },
};

describe("sending with approvals pending", () => {
  it("declines provider approvals and steers the turn", async () => {
    const { composer, onRespondToApproval, onSendMessage } = renderDetailScreen({
      approvals: [providerApproval],
    });
    expect(composer.placeholder).toBe("Send a message to decline and redirect the agent");
    expect(composer.followUpBehavior).toBe("steer");

    await composer.onSendMessage();

    expect(onSendMessage).toHaveBeenCalledWith(
      undefined,
      expect.any(Function),
      expect.any(Function),
    );
    expect(onRespondToApproval).toHaveBeenCalledWith(providerApproval.requestId, "decline");
  });

  it("reports refused feedback as unsent, and declines and sends once the card takes none", async () => {
    const feedback = renderDetailScreen({
      approvals: [{ ...providerApproval, supportsFeedback: true }],
    });
    expect(feedback.composer.placeholder).toBe("Send feedback to decline this request");
    feedback.onRespondToApproval.mockResolvedValueOnce(
      AsyncResult.failure(Cause.fail(new Error("Feedback requires a live approval."))),
    );
    await feedback.composer.onSendMessage();
    expect(feedback.onRespondToApproval.mock.calls).toEqual([
      [providerApproval.requestId, "decline", "Use staging."],
    ]);
    expect(feedback.outcomes).toEqual([false]);

    // The turn failed, so the server stored the request without feedback.
    const ended = renderDetailScreen({
      approvals: [providerApproval],
      fields: { selectedThreadDetailRef: null },
    });
    expect(ended.composer.placeholder).toBe("Send a message to decline and redirect the agent");
    await ended.composer.onSendMessage();
    expect(ended.onRespondToApproval.mock.calls).toEqual([[providerApproval.requestId, "decline"]]);
    expect(ended.outcomes).toEqual([true]);
  });

  it.each([
    ["alone", [appApproval]],
    ["behind a provider approval", [providerApproval, appApproval]],
    ["ahead of a provider approval", [appApproval, providerApproval]],
  ])("declines nothing with an app tool approval %s", async (_name, approvals) => {
    const { composer, onRespondToApproval, onSendMessage } = renderDetailScreen({ approvals });
    expect(composer.placeholder).toBe("Ask the agent");
    expect(composer.followUpBehavior).toBe("queue");

    await composer.onSendMessage();

    expect(onSendMessage).toHaveBeenCalledWith(undefined, undefined, expect.any(Function));
    expect(onRespondToApproval).not.toHaveBeenCalled();
  });
});

describe("approvals of background agents", () => {
  const docsApproval: ThreadRequests.ThreadPendingApproval = {
    ...providerApproval,
    requestId: RuntimeRequestId.make("docs-approval"),
    background: { agentName: "Update the docs" },
  };
  const testsApproval = {
    ...docsApproval,
    requestId: RuntimeRequestId.make("tests-approval"),
    background: {},
  };

  it("stay in the card while the text goes out as the user's setting says", async () => {
    const { composer, onRespondToApproval, onSendMessage } = renderDetailScreen({
      approvals: [docsApproval, testsApproval],
    });
    expect(rendered.approvalCard).toMatchObject({
      approval: docsApproval,
      card: { position: 1, count: 2, next: testsApproval.requestId },
      onFold: expect.any(Function),
    });
    expect(composer.placeholder).toBe("Ask the agent");
    expect(composer.followUpBehavior).toBe("queue");

    await composer.onSendMessage();

    expect(onSendMessage).toHaveBeenCalledWith(undefined, undefined, expect.any(Function));
    expect(onRespondToApproval).not.toHaveBeenCalled();
  });

  it("wait behind the request that holds the turn, which alone takes the text", async () => {
    const { composer, onRespondToApproval, outcomes } = renderDetailScreen({
      approvals: [docsApproval, providerApproval],
      fields: { selectedThreadDetailRef: null },
    });
    expect(rendered.approvalCard).toMatchObject({
      approval: providerApproval,
      card: { count: 2, next: null },
    });
    expect(rendered.approvalCard?.onFold).toBeUndefined();
    expect(composer.placeholder).toBe("Send a message to decline and redirect the agent");
    expect(composer.followUpBehavior).toBe("steer");

    await composer.onSendMessage();

    expect(onRespondToApproval.mock.calls).toEqual([[providerApproval.requestId, "decline"]]);
    expect(outcomes).toEqual([true]);
  });

  it.each([
    ["a pinned approval", docsApproval, true],
    ["the one that the text answers", providerApproval, false],
  ])("lets the text go while an answer is under way to %s: %#", async (_name, answered, sent) => {
    const { composer, outcomes } = renderDetailScreen({
      approvals: [docsApproval, providerApproval],
      fields: { selectedThreadDetailRef: null, respondingApprovalId: answered.requestId },
    });
    await composer.onSendMessage();
    expect(outcomes).toEqual([sent]);
  });

  it("give the card's place to a typed question", () => {
    renderDetailScreen({
      approvals: [docsApproval],
      fields: { activePendingUserInput: onlyTheFields({ requestId: "question-1" }) },
    });
    expect(rendered.approvalCard).toBeNull();
  });

  it("stay on the shown request when that becomes a pinned one behind an older one", () => {
    using screen = openScreen();
    renderDetailScreen({ ...screen, approvals: [docsApproval, providerApproval] });
    expect(rendered.approvalCard).toMatchObject({ approval: providerApproval });

    const marked = { ...providerApproval, background: {} };
    renderDetailScreen({ ...screen, approvals: [docsApproval, marked] });
    expect(rendered.approvalCard).toMatchObject({
      approval: marked,
      card: { position: 2, count: 2, next: docsApproval.requestId },
    });
  });
});

it("builds a new card for each question, so its first half second starts anew", () => {
  using screen = openScreen();
  for (const requestId of ["question-1", "question-2"]) {
    renderDetailScreen({
      ...screen,
      fields: { activePendingUserInput: onlyTheFields({ requestId }) },
    });
    expect(rendered.questionCardBuiltFor).toBe(requestId);
  }
});

describe("controls the feed and the goal row read", () => {
  const homeControls = resolveThreadRouteControls({
    squire: { squireId: SquireId.make("release"), role: "home" },
    squireSupported: true,
  });
  const goalThread = onlyTheFields({
    id: "thread-1",
    importedFrom: null,
    goal: { status: "active", objective: "Ship the release" },
    pendingBackgroundTasks: [],
  });

  it("are off on a Squire's home thread and on for every other thread", () => {
    for (const [controls, allowed] of [
      [homeControls, false],
      [undefined, true],
    ] as const) {
      renderDetailScreen({
        controls,
        fields: { composerDraftKey: "draft-1", selectedThread: goalThread },
      });
      expect(rendered.feed).toMatchObject({
        mcpSignInEnabled: allowed,
        feedbackEnabled: allowed,
        localPreviewEnabled: allowed,
      });
      expect(rendered.floatingStatus?.kind).toBe("goal");
      expect((rendered.floatingStatus?.actions.length ?? 0) > 0).toBe(allowed);
    }
  });

  it("offers citing a reply only where the control is allowed", () => {
    const fields = {
      composerDraftKey: "draft-1",
      isSavingQueuedEdit: false,
      creationState: null,
    };
    renderDetailScreen({ controls: homeControls, fields });
    expect(rendered.feed?.onCiteAssistantText).toBeUndefined();
    renderDetailScreen({ fields });
    expect(rendered.feed?.onCiteAssistantText).toBeTypeOf("function");
  });
});

describe("feed end inset", () => {
  const overlayHeight = 174;
  const barInset = 116;
  const shared = <T,>(value: T) => ({ value, get: () => value, set: () => {} });
  interface ChatScrollViewProps {
    readonly onContentInsetChange: (inset: { readonly bottom: number }) => void;
    readonly adjustedStartInsetCompensation?: number;
  }
  // Runs the feed through the real Legend List keyboard wrapper; only the native views are stubs.
  function renderFeedList(os: "android" | "ios") {
    const reportedBottoms: Array<number | undefined> = [];
    let chatScrollView: ChatScrollViewProps | undefined;
    const list = {
      reportContentInset: (inset: { readonly bottom?: number }) =>
        reportedBottoms.push(inset.bottom),
    };
    const reactNative = stubbed({
      Platform: { OS: os, select: (options: Record<string, unknown>) => options[os] },
      StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    });
    const legendKeyboard = loadCompiledMobileModule({
      file: "node_modules/@legendapp/list/keyboard.js",
      platform: os,
      modules: modulesWith({
        "react-native": reactNative,
        "react-native-reanimated": stubbed({
          useSharedValue: shared,
          useAnimatedRef: () => () => {},
          useAnimatedReaction: () => {},
          useScrollViewOffset: () => shared(0),
        }),
        "react-native-keyboard-controller": stubbed({
          KeyboardController: { state: () => ({ height: 0 }) },
          useKeyboardHandler: () => {},
          KeyboardChatScrollView: (props: ChatScrollViewProps) => {
            chatScrollView = props;
            return null;
          },
        }),
        "@legendapp/list/react-native": {
          internal: {
            typedForwardRef: React.forwardRef,
            useCombinedRef:
              (...refs: ReadonlyArray<React.Ref<unknown> | undefined>) =>
              (value: unknown) => {
                for (const ref of refs) {
                  if (typeof ref === "function") ref(value);
                  else if (ref) ref.current = value;
                }
              },
          },
        },
        "@legendapp/list/reanimated": {
          // Like the real list, hands props it does not know to the scroll view.
          AnimatedLegendList: ({
            ref,
            renderScrollComponent,
            ...rest
          }: {
            readonly ref: (value: unknown) => void;
            readonly renderScrollComponent: (props: object) => React.ReactNode;
          }) => {
            ref(list);
            return renderScrollComponent(rest);
          },
        },
      }),
    }).exports;
    const Feed = loadCompiledMobileModule({
      file: "src/features/threads/ThreadFeed.tsx",
      platform: os,
      modules: modulesWith({
        "@legendapp/list/keyboard": legendKeyboard,
        "react-native": reactNative,
        "../../lib/layout": Layout,
        "../../components/ui/useBarInset": {
          useBarInset: () => barInset,
          useContentTopInset: () => 0,
        },
      }),
      expose: ["ThreadFeedView"],
    }).exports.ThreadFeedView as never;
    renderWith(Feed, {
      environmentId: "environment-1",
      threadId: "thread-1",
      feed: [],
      queuedMessages: [],
      contentPresentation: { kind: "ready" },
      workRowSizing: { textSizeKey: "default" },
      listRef: { current: null },
      freeze: shared(false),
      contentInsetEndAdjustment: shared(overlayHeight),
      contentBottomInset: overlayHeight,
      usesAutomaticContentInsets: true,
    });
    return { reportedBottoms, chatScrollView: chatScrollView! };
  }

  it.each(["android", "ios"] as const)("reports the whole overlay to the list on %s", (os) => {
    const { reportedBottoms, chatScrollView } = renderFeedList(os);
    // Our keyboard-controller patch reports the padding alone, without the list's own inset.
    chatScrollView.onContentInsetChange({ bottom: overlayHeight });
    expect(reportedBottoms).toEqual([overlayHeight, overlayHeight]);
    expect(chatScrollView.adjustedStartInsetCompensation).toBe(os === "ios" ? barInset : undefined);
  });

  const loadKeyboardController = (file: string, modules: Record<string, unknown>) =>
    loadCompiledMobileModule({
      file: `node_modules/react-native-keyboard-controller/src/components/KeyboardChatScrollView/${file}`,
      platform: "ios",
      modules: modulesWith(modules),
    }).exports;
  const loadKeyboardHelpers = () =>
    loadKeyboardController("useChatKeyboard/helpers.ts", {
      "react-native": { Platform: { OS: "ios" } },
    });

  // The offset keyboard-controller's own code picks when the composer changes height on iOS.
  function offsetAfterComposerResize(input: {
    readonly contentHeight: number;
    readonly from: number;
    readonly to: number;
  }) {
    const viewportHeight = 956;
    const { adjustedStartInsetCompensation = 0 } = renderFeedList("ios").chatScrollView;
    let resize: ((current: number, previous: number) => void) | undefined;
    const { useExtraContentPadding } = loadKeyboardController("useExtraContentPadding/index.ts", {
      react: { useCallback: (callback: unknown) => callback },
      "react-native": { Platform: { OS: "ios" } },
      "react-native-reanimated": { useSharedValue: shared },
      "../../../architecture": { IS_FABRIC: true },
      "../../../reanimated": {
        useAnimatedReaction: (_: unknown, react: typeof resize) => {
          resize = react;
        },
      },
      "../useChatKeyboard/helpers": loadKeyboardHelpers(),
    }) as { useExtraContentPadding: (options: object) => void };
    const contentOffsetY = shared(-barInset);
    useExtraContentPadding({
      extraContentPadding: shared(input.to),
      keyboardPadding: shared(0),
      blankSpace: shared(0),
      adjustedInsetCompensation: 0,
      adjustedStartInsetCompensation,
      scroll: shared(input.contentHeight + input.from - viewportHeight),
      layout: shared({ width: 440, height: viewportHeight }),
      size: shared({ width: 440, height: input.contentHeight }),
      contentOffsetY,
      inverted: false,
      keyboardLiftBehavior: "whenAtEnd",
      freeze: shared(false),
    });
    resize!(input.to, input.from);
    return contentOffsetY.value;
  }

  it("keeps the end of a feed shorter than the screen when the composer changes height", () => {
    const contentHeight = 744;
    expect(offsetAfterComposerResize({ contentHeight, from: 136, to: 131 })).toBe(-81);
    expect(offsetAfterComposerResize({ contentHeight, from: 131, to: 197 })).toBe(-15);
  });

  it("keeps the end of a feed longer than the screen when the composer changes height", () => {
    expect(offsetAfterComposerResize({ contentHeight: 1002, from: 197, to: 131 })).toBe(177);
  });

  // Opening a header menu sends keyboardWillHide even when no keyboard is open.
  it("keeps the end of a feed shorter than the screen on keyboardWillHide", () => {
    const { adjustedStartInsetCompensation = 0 } = renderFeedList("ios").chatScrollView;
    let willHide: ((event: object) => void) | undefined;
    const { useChatKeyboard } = loadKeyboardController("useChatKeyboard/index.ios.ts", {
      "react-native-reanimated": { useSharedValue: shared },
      "../../../hooks": {
        useKeyboardHandler: (handler: { readonly onStart: typeof willHide }) => {
          willHide = handler.onStart;
        },
      },
      "../../hooks/useScrollState": {
        __esModule: true,
        default: () => ({
          offset: shared(-81),
          layout: shared({ width: 440, height: 956 }),
          size: shared({ width: 440, height: 744 }),
        }),
      },
      "./helpers": loadKeyboardHelpers(),
    }) as {
      useChatKeyboard: (
        ref: object,
        options: object,
      ) => { readonly contentOffsetY: { readonly value: number } };
    };
    const { contentOffsetY } = useChatKeyboard(
      {},
      {
        inverted: false,
        keyboardLiftBehavior: "whenAtEnd",
        freeze: shared(false),
        offset: 0,
        blankSpace: shared(0),
        extraContentPadding: shared(131),
        adjustedInsetCompensation: 0,
        adjustedStartInsetCompensation,
        initialContentOffsetY: -barInset,
      },
    );
    willHide!({ height: 0, progress: 0, duration: 0 });
    expect(contentOffsetY.value).toBe(-81);
  });
});

describe("side chats and fresh sessions", () => {
  const homeControls = resolveThreadRouteControls({
    squire: { squireId: SquireId.make("release"), role: "home" },
    squireSupported: true,
  });
  const fields = {
    canOperateThread: true,
    queuedRunEdit: null,
    offersSideChat: true,
    selectedThread: onlyTheFields({ id: "thread-1", importedFrom: null, latestRun: {} }),
    serverConfig: onlyTheFields({ environment: { capabilities: { freshContext: true } } }),
  };

  it("offers /side and /clear on an ordinary thread", () => {
    const { composer } = renderDetailScreen({ fields });
    expect(composer.offersSideChat).toBe(true);
    expect(composer.onFreshSession).toBeTypeOf("function");
  });

  it("offers neither on a Squire's home thread", () => {
    expect(SQUIRE_THREAD_CONTROLS.has("agents")).toBe(false);
    expect(SQUIRE_THREAD_CONTROLS.has("compact")).toBe(false);
    const { composer } = renderDetailScreen({ controls: homeControls, fields });
    expect(composer.offersSideChat).toBe(false);
    expect(composer.onFreshSession).toBeUndefined();
  });
});

// Lecturn (D71): the shared thread atom drops usage-limit rows, so the card must still say why.
describe("usage-limit card", () => {
  const homeControls = resolveThreadRouteControls({
    squire: { squireId: SquireId.make("release"), role: "home" },
    squireSupported: true,
  });

  it("shows read-only on a Squire's home thread and with actions elsewhere", () => {
    expect(SQUIRE_THREAD_CONTROLS.has("usage-limits")).toBe(false);
    renderDetailScreen({ controls: homeControls });
    expect(rendered.usageLimitCard?.readOnly).toBe(true);
    renderDetailScreen({ fields: { canOperateThread: true } });
    expect(rendered.usageLimitCard?.readOnly).toBe(false);
  });

  it("shows read-only to a viewer who may not change the thread", () => {
    renderDetailScreen({ fields: { canOperateThread: false } });
    expect(rendered.usageLimitCard?.readOnly).toBe(true);
  });

  it("lets a question be dismissed anywhere but on a Squire's home thread", () => {
    const fields = {
      activePendingUserInput: onlyTheFields({ requestId: "request" }),
      onDismissUserInput: async () => {},
    };
    renderDetailScreen({ fields });
    expect(rendered.questionCard?.onDismiss).toBe(fields.onDismissUserInput);
    renderDetailScreen({ controls: homeControls, fields });
    expect(rendered.questionCard?.onDismiss).toBeNull();
  });
});

describe("feed status rows", () => {
  const homeControls = resolveThreadRouteControls({
    squire: { squireId: SquireId.make("release"), role: "home" },
    squireSupported: true,
  });
  beforeEach(() => {
    lifecycle.snoozed = false;
    lifecycle.woke = false;
  });
  const rows = (controls?: ThreadRouteControls, fields: Record<string, unknown> = {}) => {
    renderDetailScreen({
      controls,
      fields: {
        canOperateThread: true,
        selectedThread: onlyTheFields({
          id: "thread-1",
          importedFrom: null,
          settledOverride: null,
          ...fields,
        }),
      },
    });
    return rendered.statusLines.map((line) => [line.key, line.action?.label ?? null]);
  };

  it("offers Stop and Wake now on an ordinary thread", () => {
    lifecycle.snoozed = true;
    expect(rows()).toEqual([
      ["background", "Stop"],
      ["lifecycle", "Wake now"],
    ]);
    lifecycle.snoozed = false;
    lifecycle.woke = true;
    expect(rows()).toEqual([
      ["background", "Stop"],
      ["lifecycle", "Dismiss"],
    ]);
  });

  it("follows the thread's controls, so a Squire's home thread has no snooze row", () => {
    expect(SQUIRE_THREAD_CONTROLS.has("thread-actions")).toBe(false);
    lifecycle.snoozed = true;
    expect(rows(homeControls)).toEqual([["background", "Stop"]]);
    expect(rows(new Set(["send"]))).toEqual([["background", null]]);
  });

  it("leaves a settled thread to the card above the composer", () => {
    expect(rows(undefined, { settledOverride: "settled" })).toEqual([["background", "Stop"]]);
  });

  it("draws a row without an action as its label alone", () => {
    const pressables: Array<string | undefined> = [];
    const { ThreadStatusLine } = loadCompiledMobileModule({
      file: "src/features/threads/thread-context-divider.tsx",
      modules: modulesWith({
        "react-native": stubbed({
          Pressable: (props: { readonly accessibilityLabel?: string }) => {
            pressables.push(props.accessibilityLabel);
            return null;
          },
        }),
      }),
    }).exports as { ThreadStatusLine: React.ComponentType<Record<string, unknown>> };
    const action = { label: "Stop", accessibilityLabel: "Stop background work", disabled: false };
    const line = { key: "background", icon: "terminal", label: "Dev server" };
    const withAction = renderToStaticMarkup(<ThreadStatusLine line={{ ...line, action }} />);
    expect(withAction).toContain("·");
    expect(pressables).toEqual(["Stop background work"]);
    const withoutAction = renderToStaticMarkup(
      <ThreadStatusLine line={{ ...line, action: null }} />,
    );
    expect(withoutAction).toBe("Dev server");
    expect(pressables).toHaveLength(1);
  });
});
