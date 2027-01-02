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

import * as PendingUserInputState from "@lecturn/client-runtime/state/pending-user-input";
import * as Messages from "../../i18n/messages";
import * as Layout from "../../lib/layout";
import { loadCompiledMobileModule } from "../../lib/reactCompilerModule.test-support";
import {
  allowsThreadRouteControl,
  resolveThreadRouteControls,
  SQUIRE_THREAD_CONTROLS,
  type ThreadRouteControls,
} from "./threadRouteControls";
import * as PendingApprovalCardText from "./pendingApprovalCardText";
import * as PendingUserInputLayout from "./pendingUserInputLayout";
import * as NewRequestGuard from "./useNewRequestGuard";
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

describe.each(["ios", "android"] as const)(
  "a pinned approval beside the other cards on %s",
  (os) => {
    type Props = Record<string, any>;
    const keyboard = { visible: false, progress: 0, dismiss: vi.fn(async () => {}) };
    const blurComposer = vi.fn();
    const onRespondToApproval = vi.fn(async () => AsyncResult.success(undefined));
    const answer = {
      onSelectUserInputOption: vi.fn(),
      onSubmitUserInput: vi.fn(async () => {}),
      onDismissUserInput: vi.fn(async () => {}),
    };
    const LINE_HEIGHT = 46;
    const respondToChild = vi.fn(async () => AsyncResult.success(undefined));
    let now = 0;
    let children: ReadonlyArray<ThreadRequests.ChildThreadApproval> = [];
    let questionHeight: { readonly value: number };
    let lineRoom: { readonly value: number };
    let RealCardsScreen: Screen;

    // The cards are the real ones; only the native views and hooks under them are stubs.
    beforeAll(() => {
      const box = (props: Props) => (
        <div aria-hidden={props.accessibilityElementsHidden}>{props.children}</div>
      );
      const button = (props: Props) => (
        <button
          type="button"
          role={props.accessibilityRole}
          aria-label={props.accessibilityLabel ?? props.label}
          aria-description={props.accessibilityHint}
          aria-checked={props.accessibilityState?.checked}
          disabled={props.disabled}
          onClick={props.onPress}
        >
          {props.children}
        </button>
      );
      const text = (props: Props) => <span>{props.children}</span>;
      const AnimatedBox = (props: Props) => {
        const { className = "", onLayout } = props;
        // Every view is as high as the line, and its own bottom padding counts as its height.
        const space = (kind: string) =>
          4 * Number(className.match(`(?:^| )${kind}-(\\d+)`)?.[1] ?? 0);
        const height = LINE_HEIGHT + space("pb");
        React.useLayoutEffect(() => {
          onLayout?.({ nativeEvent: { layout: { y: 0, height, width: 343 } } });
        });
        const lift = props.style?.transform?.[0]?.translateY;
        return (
          <div
            aria-hidden={props.accessibilityElementsHidden}
            data-lift={lift}
            data-height={height}
            data-room={height - space("-mb")}
          >
            {props.children}
          </div>
        );
      };
      const useSharedValue = (initial: unknown) =>
        React.useState(() => {
          const shared = { value: initial, set: (value: unknown) => void (shared.value = value) };
          return shared;
        })[0];
      const shared = {
        "react-native": stubbed({
          Platform: { OS: os },
          View: box,
          ScrollView: box,
          Pressable: button,
          useWindowDimensions: () => ({ width: 375, height: 667 }),
        }),
        "react-native-reanimated": stubbed({
          default: { View: AnimatedBox, ScrollView: AnimatedBox },
          useSharedValue,
          useDerivedValue: (derive: () => unknown) => ({
            get value() {
              return derive();
            },
          }),
          useAnimatedStyle: (style: () => unknown) => style(),
          withTiming: (value: number) => value,
        }),
        "react-native-keyboard-controller": stubbed({
          KeyboardController: { dismiss: keyboard.dismiss, isVisible: () => keyboard.visible },
          useKeyboardState: (select: (state: object) => unknown) =>
            select({ isVisible: keyboard.visible, height: keyboard.visible ? 260 : 0 }),
          useReanimatedKeyboardAnimation: () => ({
            height: { value: -260 * keyboard.progress },
            progress: { value: keyboard.progress },
          }),
        }),
        "@effect/atom-react": stubbed({
          useAtomValue: (atom: unknown) =>
            atom === "child approvals" ? children : atom === "nothing" ? [] : unused,
        }),
        "@lecturn/client-runtime/state/thread-requests": ThreadRequests,
        "@lecturn/client-runtime/state/pending-user-input": PendingUserInputState,
        "@lecturn/contracts": stubbed({ isProviderNativeSubagentThread: () => false }),
        "../../components/GlassCard": { GlassCard: box },
        "../../components/ui/AppText": { AppText: text },
        "../../components/ui/Button": { Button: button },
        "../../components/ui/ControlPill": { ControlPill: button },
        "../../state/use-atom-command": { useAtomCommand: () => respondToChild },
        "../../state/session": stubbed({
          useEnvironmentScope: () => true,
          useEnvironmentScopeDenied: () => false,
        }),
        "./pendingApprovalCardText": PendingApprovalCardText,
        "./pendingUserInputLayout": PendingUserInputLayout,
        "./useNewRequestGuard": NewRequestGuard,
      };
      const load = (file: string, modules: Record<string, unknown> = {}, expose: string[] = []) =>
        loadCompiledMobileModule({
          file: `src/features/threads/${file}.tsx`,
          platform: os,
          modules: modulesWith({ ...shared, ...modules }),
          expose,
        }).exports;
      const approvalCards = load("PendingApprovalCard");
      const { PendingUserInputCard } = load("PendingUserInputCard", {
        "./QuestionAttachments": {
          QuestionAttachments: () => <input aria-label="Own answer" defaultValue="" />,
        },
      }) as { PendingUserInputCard: React.ComponentType<Props> };
      RealCardsScreen = load(
        "ThreadDetailScreen",
        {
          "./PendingApprovalCard": approvalCards,
          "./ChildThreadApprovals": load("ChildThreadApprovals", {
            "./PendingApprovalCard": approvalCards,
          }),
          "./PendingUserInputCard": {
            PendingUserInputCard: (props: Props) => {
              questionHeight = props.maxHeight;
              lineRoom = props.lineRoom;
              return <PendingUserInputCard {...props} />;
            },
          },
          "./ThreadComposer": {
            ThreadComposer: (props: Props) => {
              React.useLayoutEffect(() => {
                props.editorRef.current = { blur: blurComposer };
              });
              return null;
            },
          },
          "./ThreadFeed": { ThreadFeed: () => null },
          "./floating-working-control": stubbed({ FloatingWorkingControl: () => null }),
          "./floating-working-status": stubbed({ connectionFloatingStatus: () => null }),
          "./threadRouteControls": { allowsThreadRouteControl, threadModeLabels: () => [] },
          "../../components/ComposerSurface": { useComposerBottomInset: () => 12 },
          "../../components/ui/useBarInset": { useBarOverlap: () => 74 },
          "../../state/entities": stubbed({ useChildThreadInputs: () => [] }),
          "../../state/threads": stubbed({
            childThreadApprovalsAtom: (ref: unknown) =>
              ref === null ? "nothing" : "child approvals",
          }),
        },
        ["ThreadDetailBody"],
      ).ThreadDetailBody as Screen;
    });

    const request = (
      id: string,
      extra: Partial<ThreadRequests.ThreadPendingApproval> = {},
    ): ThreadRequests.ThreadPendingApproval => ({
      ...providerApproval,
      requestId: RuntimeRequestId.make(id),
      detail: `echo ${id}`,
      ...extra,
    });
    const [a, b, c] = ["a", "b", "c"].map((id) => request(id, { background: { agentName: id } }));
    const question = (id: string) => ({
      requestId: RuntimeRequestId.make(id),
      createdAt: providerApproval.createdAt,
      responseCapability: "live",
      dismissible: true,
      questions: [
        {
          id: "q",
          header: "Target",
          question: "",
          options: [{ label: "main", description: "main" }],
          multiSelect: false,
        },
      ],
    });
    const childAsks = (id: string) =>
      ({
        thread: { environmentId: "environment-1", threadId: "child" },
        title: "Child",
        approval: request(id),
      }) as unknown as ThreadRequests.ChildThreadApproval;

    /** The open screen. Each render and press comes later than the first half second unless told. */
    function open(start: Parameters<typeof renderDetailScreen>[0]) {
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
      const container = document.createElement("div");
      const root = createRoot(container);
      const reachable = (selector: string) =>
        [...container.querySelectorAll<HTMLElement>(selector)].filter(
          (element) => element.closest('[aria-hidden="true"]') === null,
        );
      const button = (name: string | RegExp) =>
        reachable("button").find((candidate) => {
          const label = candidate.getAttribute("aria-label") ?? candidate.textContent ?? "";
          return typeof name === "string" ? label === name : name.test(label);
        });
      const line = () => button(/^Approval needed "/);
      let fields = start.fields;
      const show = (next: Parameters<typeof renderDetailScreen>[0]) => {
        fields = { ...fields, ...next.fields };
        renderDetailScreen({
          ...start,
          ...next,
          fields: {
            canOperateThread: true,
            activePendingUserInputDrafts: { q: { selectedOptionValues: ["main"] } },
            activePendingUserInputAnswers: { q: "main" },
            onRespondToApproval,
            ...answer,
            ...fields,
          },
          render: (_screen, shown) =>
            React.act(() => root.render(<Called component={RealCardsScreen} fields={shown} />)),
        });
        start = { ...start, ...next };
      };
      const pressAtOnce = (name: string | RegExp) => {
        const target = button(name);
        if (!target) throw new Error(`No reachable button ${name}`);
        React.act(() => target.click());
      };
      show(start);
      now += 500;
      return {
        show,
        button,
        line,
        pressAtOnce,
        press: (name: string | RegExp) => {
          now += 500;
          pressAtOnce(name);
        },
        /** What asks: each card or line that can be reached, from the top. */
        asks: () =>
          reachable("button").flatMap((candidate) => {
            const label = candidate.getAttribute("aria-label") ?? "";
            if (candidate === line()) return [`line ${label.match(/echo (.*)/)![1]}`];
            if (label === "Allow once") return ["card"];
            if (label === "Submit answers") return ["question"];
            return label.startsWith("Expand user input") ? ["folded question"] : [];
          }),
        ownAnswer: () => container.querySelector<HTMLInputElement>('[aria-label="Own answer"]'),
        option: () => container.querySelector('[role="radio"]'),
        text: () => container.textContent,
        [Symbol.dispose]: () => React.act(() => root.unmount()),
      };
    }
    const LINE = /^Approval needed "/;
    const withQuestion = { activePendingUserInput: question("question-1") };

    beforeEach(() => {
      now = 10_000;
      vi.clearAllMocks();
      vi.spyOn(performance, "now").mockImplementation(() => now);
      Object.assign(keyboard, { visible: false, progress: 0 });
      children = [];
      return () => void vi.restoreAllMocks();
    });

    it("stays one line above an open question, and each opens in the other's place", () => {
      using screen = open({ approvals: [a!, b!, c!], fields: withQuestion });
      expect(screen.asks()).toEqual(["line a, 3 requests", "question"]);
      expect(screen.line()?.getAttribute("aria-description")).toBe("Show request");
      const typed = screen.ownAnswer()!;
      typed.value = "Another branch";

      screen.press(LINE);
      expect(screen.asks()).toEqual(["card", "folded question"]);
      expect(screen.text()).toContain("echo a");
      screen.press("Hide request");
      expect(screen.asks()).toEqual(["line a, 3 requests", "question"]);

      screen.press(LINE);
      screen.press("Next request");
      expect(screen.asks()).toEqual(["card", "folded question"]);
      screen.press(/^Expand user input/);
      expect(screen.asks()).toEqual(["line b, 3 requests", "question"]);

      // Answered here, then the next one on another client.
      screen.press(LINE);
      screen.press("Allow once");
      expect(onRespondToApproval.mock.calls).toEqual([["b", "accept"]]);
      screen.show({ approvals: [a!, c!] });
      expect(screen.asks()).toEqual(["line a, 2 requests", "question"]);
      screen.press(LINE);
      screen.show({ approvals: [c!] });
      expect(screen.asks()).toEqual(["line c", "question"]);

      expect(screen.ownAnswer()).toBe(typed);
      expect(typed.value).toBe("Another branch");
      expect(screen.option()?.getAttribute("aria-checked")).toBe("true");
    });

    it("leaves a question folded that the user had folded", () => {
      using screen = open({ approvals: [a!, b!], fields: withQuestion });
      screen.press("Collapse user input");
      expect(screen.asks()).toEqual(["line a, 2 requests", "folded question"]);
      screen.press(LINE);
      expect(screen.asks()).toEqual(["card", "folded question"]);
      screen.press("Hide request");
      expect(screen.asks()).toEqual(["line a, 2 requests", "folded question"]);
      screen.press(LINE);
      screen.show({ approvals: [b!] });
      expect(screen.asks()).toEqual(["card", "folded question"]);
    });

    it("becomes the line when a question comes, and the card again after it", () => {
      using screen = open({ approvals: [a!] });
      expect(screen.asks()).toEqual(["card"]);
      screen.show({ fields: withQuestion });
      expect(screen.asks()).toEqual(["line a", "question"]);
      screen.press(LINE);
      screen.show({ fields: { activePendingUserInput: question("question-2") } });
      expect(screen.asks()).toEqual(["line a", "question"]);
      screen.show({ fields: { activePendingUserInput: null } });
      expect(screen.asks()).toEqual(["card"]);
    });

    it.each([
      ["the turn's own request", request("own"), "echo own"],
      ["an app's", appApproval, "Approve rw_simulate"],
    ])("waits behind %s beside a question", (_name, first, title) => {
      using screen = open({ approvals: [a!, first], fields: withQuestion });
      expect(screen.line()).toBeUndefined();
      expect(screen.text()).toContain(title);
      expect(screen.button("Submit answers")).toBeDefined();
      screen.show({ approvals: [a!] });
      expect(screen.asks()).toEqual(["line a", "question"]);
    });

    it("leaves its place to the keyboard of an open question", () => {
      using screen = open({ approvals: [], fields: withQuestion });
      Object.assign(keyboard, { visible: true, progress: 1 });
      screen.show({ approvals: [a!] });
      expect(screen.asks()).toEqual(["question"]);
      Object.assign(keyboard, { visible: false, progress: 0 });
      screen.show({});
      expect(screen.asks()).toEqual(["line a", "question"]);
      // The line that came back ignores a press in its first half second too.
      screen.pressAtOnce(LINE);
      expect(screen.asks()).toEqual(["line a", "question"]);
      // That keyboard has not folded the card for the time after the question.
      screen.show({ fields: { activePendingUserInput: null } });
      expect(screen.asks()).toEqual(["card"]);
      screen.show({ fields: withQuestion });

      Object.assign(keyboard, { visible: true, progress: 1 });
      screen.show({});
      expect(screen.asks()).toEqual(["question"]);
      // The keyboard is still up while it goes down.
      screen.press("Collapse user input");
      expect(screen.asks()).toEqual(["line a", "folded question"]);
    });

    it("gives up the line's measured height, and takes it back as the keyboard comes", () => {
      using screen = open({ approvals: [a!], fields: withQuestion });
      const room = 667 - 74 - 12 - 12;
      screen.show({});
      expect(questionHeight.value).toBe(room - LINE_HEIGHT - 12);
      const lift = Number(screen.line()!.closest("[data-lift]")!.getAttribute("data-lift"));
      expect(lift).toBe(os === "ios" ? -LINE_HEIGHT : 0);
      Object.assign(keyboard, { visible: true, progress: 0.5 });
      screen.show({});
      expect(questionHeight.value).toBe(room - 130 - (LINE_HEIGHT + 12) / 2);
      keyboard.progress = 1;
      screen.show({});
      expect(questionHeight.value).toBe(room - 260);
    });

    it("keeps the line's room while its card is open, so a long question does not grow first", () => {
      using screen = open({ approvals: [a!], fields: withQuestion });
      screen.show({});
      const rooms = () => [questionHeight.value, lineRoom.value];
      const besideLine = [667 - 74 - 12 - 12 - 58, 58];
      expect(rooms()).toEqual(besideLine);
      screen.press(LINE);
      expect(screen.asks()).toEqual(["card", "folded question"]);
      expect(rooms()).toEqual(besideLine);
      screen.press("Hide request");
      expect(rooms()).toEqual(besideLine);
      screen.press("Collapse user input");
      expect(screen.asks()).toEqual(["line a", "folded question"]);
      expect(rooms()).toEqual(besideLine);

      // A card of the turn's own stands beside the question without a line.
      screen.show({ approvals: [request("own")] });
      expect(rooms()).toEqual([560, 0]);
    });

    it("reaches down to the open question, so nothing between them takes a press", () => {
      using screen = open({ approvals: [a!], fields: withQuestion });
      screen.show({});
      const line = screen.line()!.closest<HTMLElement>("[data-lift]")!;
      expect(Number(line.dataset.height)).toBe(lineRoom.value);
      // The cards stand where they stood.
      expect(Number(line.dataset.room)).toBe(LINE_HEIGHT);
    });

    it("closes the keyboard of the composer and of the question's field, and stays open", () => {
      const keyboardCloses = () => {
        expect(keyboard.dismiss).toHaveBeenCalledOnce();
        expect(blurComposer).toHaveBeenCalledOnce();
        vi.mocked(keyboard.dismiss).mockClear();
        blurComposer.mockClear();
      };
      using screen = open({ approvals: [a!] });
      keyboard.visible = true;
      screen.show({});
      expect(screen.asks()).toEqual(["line a"]);
      screen.press(LINE);
      keyboardCloses();
      expect(screen.asks()).toEqual(["card"]);
      screen.show({});
      expect(screen.asks()).toEqual(["card"]);
      keyboard.visible = false;
      screen.show({});
      expect(screen.asks()).toEqual(["card"]);

      keyboard.visible = true;
      screen.show({ fields: withQuestion });
      screen.press("Collapse user input");
      keyboardCloses();
      screen.press(LINE);
      keyboardCloses();
      expect(screen.asks()).toEqual(["card", "folded question"]);
      keyboard.visible = false;
      screen.show({});
      expect(screen.asks()).toEqual(["card", "folded question"]);
    });

    it("ignores a press in the first half second after one card takes another's place", () => {
      using screen = open({ approvals: [a!], fields: withQuestion });
      const answers = () => {
        for (const name of ["Submit answers", "Dismiss without answering"])
          screen.pressAtOnce(name);
        React.act(() => (screen.option() as HTMLElement).click());
        return Object.values(answer).map((spy) => spy.mock.calls.length);
      };
      screen.press(LINE);
      screen.pressAtOnce("Allow once");
      expect(onRespondToApproval).not.toHaveBeenCalled();
      screen.press("Hide request");
      expect(answers()).toEqual([0, 0, 0]);
      now += 500;
      expect(answers()).toEqual([1, 1, 1]);

      // The turn's own request moves as the question beside it goes.
      screen.show({ approvals: [request("own")] });
      now += 500;
      screen.show({ fields: { activePendingUserInput: null } });
      screen.pressAtOnce("Allow once");
      expect(onRespondToApproval).not.toHaveBeenCalled();
      screen.press("Allow once");
      expect(onRespondToApproval).toHaveBeenCalledOnce();
    });

    it("folds as a child thread's request comes above it, until a tap", () => {
      using screen = open({ approvals: [a!] });
      expect(screen.asks()).toEqual(["card"]);
      children = [childAsks("child-1")];
      screen.show({});
      expect(screen.text()).toContain("Approval from Child");
      expect(screen.asks()).toEqual(["card", "line a"]);
      screen.press(LINE);
      expect(screen.asks()).toEqual(["card", "card"]);
      children = [childAsks("child-1"), childAsks("child-2")];
      screen.show({});
      expect(screen.asks()).toEqual(["card", "card", "line a"]);
      // One is answered as another comes.
      screen.press(LINE);
      children = [childAsks("child-2"), childAsks("child-3")];
      screen.show({});
      expect(screen.asks()).toEqual(["card", "card", "line a"]);
      children = [];
      screen.show({});
      expect(screen.asks()).toEqual(["line a"]);

      children = [childAsks("child-4")];
      screen.show({ approvals: [request("own")] });
      expect(screen.asks()).toEqual(["card", "card"]);
      screen.show({ approvals: [a!], fields: withQuestion });
      expect(screen.asks()).toEqual(["card", "line a", "question"]);
    });

    it("does not fold for child requests that a Squire's home thread leaves out", () => {
      children = [childAsks("child-1")];
      const controls = resolveThreadRouteControls({
        squire: { squireId: SquireId.make("release"), role: "home" },
        squireSupported: true,
      });
      using screen = open({ approvals: [a!], controls });
      expect(screen.asks()).toEqual(["card"]);
      expect(screen.text()).not.toContain("Approval from Child");
    });

    it("keeps a child's buttons from a press that was meant for the card below", () => {
      children = [childAsks("child-1")];
      using screen = open({ approvals: [a!] });
      const allowChild = () => {
        screen.pressAtOnce("Allow once");
        return respondToChild.mock.calls.length;
      };
      screen.press(LINE);
      expect(allowChild()).toBe(0);
      now += 500;
      screen.press("Hide request");
      expect(allowChild()).toBe(0);
      now += 500;
      expect(allowChild()).toBe(1);
    });

    it("keeps a child's buttons from a press as the line comes back after the keyboard", () => {
      children = [childAsks("child-1")];
      using screen = open({ approvals: [a!], fields: withQuestion });
      Object.assign(keyboard, { visible: true, progress: 1 });
      screen.show({});
      now += 500;
      Object.assign(keyboard, { visible: false, progress: 0 });
      screen.show({});
      expect(screen.asks()).toEqual(["card", "line a", "question"]);
      screen.pressAtOnce("Allow once");
      expect(respondToChild).not.toHaveBeenCalled();
      screen.press("Allow once");
      expect(respondToChild).toHaveBeenCalledOnce();
    });

    it("keeps a child's buttons from a press as its card takes the place of an answered one", () => {
      children = [childAsks("child-1"), childAsks("child-2")];
      using screen = open({ approvals: [] });
      children = [childAsks("child-2"), childAsks("child-3")];
      screen.show({});
      screen.pressAtOnce("Allow once");
      expect(respondToChild).not.toHaveBeenCalled();
      screen.press("Allow once");
      expect(respondToChild).toHaveBeenCalledOnce();
    });
  },
);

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
