import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  ComposerContextId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2TurnItem,
} from "@lecturn/contracts";
import {
  encodeComposerContextClipboardHtml,
  encodeComposerContextFragment,
} from "@lecturn/shared/composerContextClipboard";
import { scopedThreadKey } from "@lecturn/client-runtime/environment";
import { formatComposerContextReference } from "@lecturn/shared/composerContextReferences";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import { AsyncResult, Atom } from "effect/reactivity";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

const ENVIRONMENT_ID = EnvironmentId.make("environment-local");
const THREAD_ID = ThreadId.make("thread-home");
const PROJECT_ID = ProjectId.make("project-home");
const INSTANCE_ID = ProviderInstanceId.make("codex");
const RUN_ID = RunId.make("run-1");

const fixture = vi.hoisted(() => ({
  shell: null as unknown,
  projection: null as unknown,
  items: [] as unknown[],
  // Stable like the real hooks: a fresh empty array per render loops ChatView's memoized rows.
  noItems: [] as unknown[],
  summaries: [] as unknown[],
  project: null as unknown,
  environments: [] as unknown[],
  providers: new Map<string, unknown>(),
  respondToApproval: (async () => undefined) as unknown,
  forkAtLatestTurn: (async () => true) as unknown,
  previewRevert: (async () => undefined) as unknown,
  contextual: false,
  threadStatus: "live" as string,
  contextualStatusReads: new Map<string, unknown>(),
  operate: true,
  /** The host has not answered yet, or is offline: no right is confirmed, none refused. */
  unconfirmed: false,
  // Each replaces what the thread's own rows would give; undefined keeps that.
  runtime: undefined as unknown,
  userInputs: undefined as unknown,
  worktreeSetup: undefined as unknown,
  branchMismatch: undefined as unknown,
  annotation: {
    id: "annotation-1",
    pageUrl: "http://localhost:5173/",
    pageTitle: null,
    comment: "tighten this",
    elements: [],
    regions: [],
    strokes: [],
    styleChanges: [],
    screenshot: null,
    createdAt: "2026-10-16T00:00:00.000Z",
  },
}));

vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useQuietThreadShell: ((ref: unknown) => (ref === null ? null : fixture.shell)) as never,
  useThreadShell: ((ref: unknown) => (ref === null ? null : fixture.shell)) as never,
  useThreadProjection: ((ref: unknown) =>
    ref === null || fixture.projection === null
      ? null
      : { projection: fixture.projection }) as never,
  useQuietThreadProjection: ((ref: unknown) =>
    ref === null || fixture.projection === null
      ? null
      : { projection: fixture.projection }) as never,
  useThreadVisibleTurnItems: ((ref: unknown) =>
    ref === null ? fixture.noItems : fixture.items) as never,
  useQuietThreadVisibleTurnItems: ((ref: unknown) =>
    ref === null ? fixture.noItems : fixture.items) as never,
  useTimelineVisibleTurnItems: ((ref: unknown) =>
    ref === null ? fixture.noItems : fixture.items) as never,
  useThreadCheckpointSummaries: ((ref: unknown) =>
    ref === null ? [] : fixture.summaries) as never,
  useThreadStatus: (() => fixture.threadStatus) as never,
  useProject: ((ref: unknown) => (ref === null ? null : fixture.project)) as never,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: (() => ({
    isReady: true,
    networkStatus: "online",
    environments: fixture.environments,
    presentationById: new Map(),
  })) as never,
  useEnvironmentProviders: (() => fixture.providers) as never,
}));
vi.mock(import("../../state/squires"), async (original) => ({
  ...(await original()),
  useSquireEnvironmentState: (() => ({
    lead: null,
    rooms: [],
    squires: [
      {
        squire: {
          id: "squire-release",
          name: "Release",
          role: "squire",
          homeThreadId: "thread-home",
        },
      },
    ],
  })) as never,
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (() => fixture.operate && !fixture.unconfirmed) as never,
  readEnvironmentScope: (() => fixture.operate && !fixture.unconfirmed) as never,
  useEnvironmentScopeDenied: (() => !fixture.operate) as never,
}));
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const { answerSecretRequest } = actual.serverEnvironment;
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      answerSecretRequest: {
        ...answerSecretRequest,
        permissionAtom: () => Atom.make(() => fixture.operate),
      },
    } as never,
  };
});
vi.mock(import("@lecturn/client-runtime/state/thread-execution"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    deriveThreadStructureRuntime: ((
      projection: Parameters<typeof actual.deriveThreadStructureRuntime>[0],
    ) => fixture.runtime ?? actual.deriveThreadStructureRuntime(projection)) as never,
  };
});
vi.mock(import("../BranchToolbar.logic"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    resolveLocalCheckoutBranchMismatch: ((
      input: Parameters<typeof actual.resolveLocalCheckoutBranchMismatch>[0],
    ) => fixture.branchMismatch ?? actual.resolveLocalCheckoutBranchMismatch(input)) as never,
  };
});
vi.mock(import("./useWorktreeSetup"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useWorktreeSetup: ((input: Parameters<typeof actual.useWorktreeSetup>[0]) => {
      const setup = actual.useWorktreeSetup(input);
      return fixture.worktreeSetup === undefined
        ? setup
        : { ...setup, worktreeSetup: fixture.worktreeSetup, openSetupTerminal: () => undefined };
    }) as never,
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useAtomCommand: ((...args: Parameters<typeof actual.useAtomCommand>) => {
      const run = actual.useAtomCommand(...args);
      return args[0].label.endsWith(":preview-checkpoint-revert")
        ? (input: unknown) => (fixture.previewRevert as (input: unknown) => unknown)(input)
        : run;
    }) as never,
  };
});
// A sent draft's headline needs machine presentations this harness leaves out.
vi.mock(import("./DraftHeroHeadline"), () => ({ DraftHeroHeadline: (() => null) as never }));
vi.mock(import("../../state/contextual"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useContextualAvailable: (() => fixture.contextual) as never,
    contextualEnvironment: {
      ...actual.contextualEnvironment,
      status: ((target: { input: { threadId: string } }) =>
        contextualStatus(target.input.threadId)) as never,
    },
  };
});
vi.mock(import("../../hooks/useForkThread"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    readForkAtLatestTurn: (() => ({ point: { type: "run" }, blockReason: null })) as never,
    useForkThread: (() => ({
      ...actual.useForkThread(),
      forkThreadAtLatestTurn: fixture.forkAtLatestTurn,
    })) as never,
  };
});
vi.mock(import("./usePendingThreadRequests"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    usePendingThreadRequests: ((input: Parameters<typeof actual.usePendingThreadRequests>[0]) => ({
      ...actual.usePendingThreadRequests(input),
      onRespondToApproval: fixture.respondToApproval,
      ...(fixture.userInputs === undefined
        ? {}
        : {
            pendingUserInputs: fixture.userInputs,
            activePendingUserInput: (fixture.userInputs as unknown[])[0],
          }),
    })) as never,
  };
});
// The preview's own "send annotation" control, without a browser surface behind it.
vi.mock(import("./RightPanelSurfaceContent"), () => ({
  RightPanelSurfaceContent: ((props: {
    onSendAnnotation: (annotation: unknown, image: null) => void;
  }) => (
    <button type="button" onClick={() => props.onSendAnnotation(fixture.annotation, null)}>
      Send annotation
    </button>
  )) as never,
}));

import {
  DraftId,
  finalizePromotedDraftThreadByRef,
  useComposerDraftStore,
} from "../../composerDraftStore";
import {
  EmbedPresentationContext,
  type EmbedPresentation,
} from "../../embed/EmbedPresentationContext";
import { I18nProvider } from "../../i18n/I18nProvider";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { useRightPanelStore } from "../../rightPanelStore";
import { makeThreadFixture, makeThreadProjectionFixture } from "../../test-fixtures";
import ChatView from "../ChatView";
import { useAppRefChipStore } from "../embed/appRefChipStore";
import { toastManager } from "../ui/toast";
import { act, render } from "../../../test/render";
import {
  SQUIRE_THREAD_CONTROLS,
  type ChatViewControl,
  type ChatViewControls,
} from "./chatViewControls";
import { APP_TOOL_APPROVAL_SEND_BLOCK_REASON } from "./composerApprovalState";
import { resetHeldThreadTimeline } from "../ChatView.logic";

/** Like the query family, a thread's status keeps its first answer; not-found until the thread exists. */
function contextualStatus(threadId: string) {
  let read = fixture.contextualStatusReads.get(threadId);
  if (read === undefined) {
    read = Atom.make(
      fixture.shell === null
        ? AsyncResult.failure(Cause.fail(new Error("Thread unavailable.")))
        : AsyncResult.success({
            thread: { enabled: false, sourceIds: [], revision: 0 },
            project: { projectId: PROJECT_ID, sourceIds: [] },
            effective: { enabled: false, effective: false, reason: "off" },
            hostName: "Local",
            preparation: null,
          }),
    );
    fixture.contextualStatusReads.set(threadId, read);
  }
  return read;
}

const time = (second: number) => DateTime.makeUnsafe(Date.UTC(2026, 9, 1, 12, 0, second));

function turnItem(
  id: string,
  second: number,
  runId: RunId | null,
  fields: Record<string, unknown>,
) {
  return {
    id: TurnItemId.make(id),
    threadId: THREAD_ID,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: second,
    status: "completed",
    title: null,
    startedAt: time(second),
    completedAt: time(second),
    updatedAt: time(second),
    ...fields,
  } as unknown as OrchestrationV2TurnItem;
}

const RUN_2_ID = RunId.make("run-2");

function run(id: RunId, ordinal: number, userMessageId: string, second: number) {
  return {
    id,
    threadId: THREAD_ID,
    ordinal,
    providerInstanceId: INSTANCE_ID,
    modelSelection: { instanceId: INSTANCE_ID, model: "gpt-5.4" },
    providerThreadId: null,
    userMessageId: MessageId.make(userMessageId),
    rootNodeId: null,
    activeAttemptId: null,
    status: "completed",
    requestedAt: time(second),
    startedAt: time(second),
    completedAt: time(second + 2),
    checkpointId: null,
    contextHandoffId: null,
  };
}

function seedHomeThread() {
  const base = makeThreadFixture({
    environmentId: ENVIRONMENT_ID,
    id: THREAD_ID,
    projectId: PROJECT_ID,
    title: "Release",
  });
  fixture.shell = { ...base, squire: { squireId: "squire-release", role: "home" } };
  fixture.contextual = false;
  fixture.threadStatus = "live";
  fixture.contextualStatusReads.clear();
  fixture.operate = true;
  fixture.unconfirmed = false;
  fixture.runtime = undefined;
  fixture.userInputs = undefined;
  fixture.worktreeSetup = undefined;
  fixture.branchMismatch = undefined;
  const items = [
    turnItem("user-item", 1, RUN_ID, {
      type: "user_message",
      messageId: MessageId.make("user-1"),
      text: "What changed in the release branch?",
      attachments: [],
      inputIntent: "turn_start",
      createdBy: "user",
      creationSource: "web",
    }),
    turnItem("file-change-item", 2, RUN_ID, {
      type: "file_change",
      fileName: "/repo/src/release.ts",
      additions: 3,
      deletions: 1,
    }),
    turnItem("assistant-item", 3, RUN_ID, {
      type: "assistant_message",
      messageId: MessageId.make("assistant-1"),
      text: "Two PRs merged and CI is green. Run `vp test` to confirm.",
      streaming: false,
    }),
    turnItem("checkpoint-item", 4, RUN_ID, {
      type: "checkpoint",
      checkpointId: CheckpointId.make("checkpoint-1"),
      scopeId: CheckpointScopeId.make("scope-1"),
      files: [{ path: "src/release.ts", kind: "modified", additions: 3, deletions: 1 }],
    }),
    turnItem("notification-item", 5, null, {
      type: "notification",
      source: {
        kind: "squire",
        squireId: "squire-release",
        eventCount: 2,
        eventKinds: ["pull-request-changed", "turn-finished"],
      },
      outcome: "updated",
      summary: "2 Squire events: pull-request-changed, turn-finished",
    }),
    turnItem("user-item-2", 6, RUN_2_ID, {
      type: "user_message",
      messageId: MessageId.make("user-2"),
      text: "Which check failed?",
      attachments: [],
      inputIntent: "turn_start",
      createdBy: "user",
      creationSource: "web",
    }),
    turnItem("assistant-item-2", 7, RUN_2_ID, {
      type: "assistant_message",
      messageId: MessageId.make("assistant-2"),
      text: "The lint job on PR #12.",
      streaming: false,
    }),
  ];
  fixture.items = items.map((item, position): OrchestrationV2ProjectedTurnItem => ({
    position,
    visibility: "local",
    sourceThreadId: THREAD_ID,
    sourceItemId: item.id,
    item,
  }));
  const projection = makeThreadProjectionFixture();
  // Edit from here needs the live provider conversation to have reached the target run.
  const providerThreadId = "provider-thread-home";
  const attemptId = "attempt-1";
  fixture.projection = {
    ...projection,
    thread: {
      ...projection.thread,
      id: THREAD_ID,
      projectId: PROJECT_ID,
      activeProviderThreadId: providerThreadId,
    },
    providerThreads: [
      {
        id: providerThreadId,
        providerInstanceId: projection.thread.modelSelection.instanceId,
        providerSessionId: "provider-session-home",
      },
    ],
    attempts: [{ id: attemptId, runId: RUN_ID, providerTurnId: null }],
    providerTurns: [
      { id: "provider-turn-1", providerThreadId, runAttemptId: attemptId, ordinal: 1 },
    ],
    runs: [
      { ...run(RUN_ID, 1, "user-1", 1), activeAttemptId: attemptId },
      run(RUN_2_ID, 2, "user-2", 6),
    ],
    turnItems: items,
    visibleTurnItems: fixture.items,
    checkpoints: [
      {
        id: CheckpointId.make("checkpoint-1"),
        threadId: THREAD_ID,
        scopeId: CheckpointScopeId.make("scope-1"),
        runId: RUN_ID,
        nodeId: "node-1",
        parentCheckpointId: null,
        ordinalWithinScope: 1,
        appRunOrdinal: 1,
        ref: CheckpointRef.make("refs/lecturn/checkpoint-1"),
        status: "ready",
        files: [{ path: "src/release.ts", kind: "modified", additions: 3, deletions: 1 }],
        capturedAt: time(4),
      },
    ],
  };
  fixture.summaries = [
    {
      checkpointId: CheckpointId.make("checkpoint-1"),
      scopeId: CheckpointScopeId.make("scope-1"),
      runId: RUN_ID,
      checkpointTurnCount: 1,
      checkpointRef: CheckpointRef.make("refs/lecturn/checkpoint-1"),
      status: "ready",
      files: [{ path: "src/release.ts", kind: "modified", additions: 3, deletions: 1 }],
      assistantMessageId: MessageId.make("assistant-1"),
      completedAt: "2026-10-01T12:00:04.000Z",
    },
  ];
  fixture.project = {
    id: PROJECT_ID,
    environmentId: ENVIRONMENT_ID,
    title: "release-home",
    workspaceRoot: "/repo",
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-10-01T12:00:00.000Z",
    updatedAt: "2026-10-01T12:00:00.000Z",
  };
  fixture.environments = [
    {
      environmentId: ENVIRONMENT_ID,
      label: "Local",
      displayUrl: null,
      relayManaged: false,
      entry: { target: { label: "Local" } },
      connection: { phase: "connected", error: null, traceId: null },
      serverConfig: {
        environment: { capabilities: { threadForking: true } },
      },
    },
  ];
  fixture.providers = new Map([
    [
      ENVIRONMENT_ID,
      [
        {
          instanceId: INSTANCE_ID,
          driver: "codex",
          enabled: true,
          installed: true,
          version: "1.0.0",
          status: "ready",
          auth: { status: "authenticated" },
          checkedAt: "2026-10-01T12:00:00.000Z",
          conversationFork: "native",
          supportsConversationRollback: true,
          models: [{ slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: null }],
          slashCommands: [],
          skills: [],
        },
      ],
    ],
  ]);
}

/** Leaves a background command running after the last turn. */
function seedBackgroundCommand() {
  const projection = fixture.projection as { providerThreads: [object] };
  fixture.projection = {
    ...projection,
    providerThreads: [
      {
        ...projection.providerThreads[0],
        pendingBackgroundTasks: [
          {
            taskId: "background-command",
            kind: "command",
            description: "Watch the release",
            command: "gh run watch 42",
            awaited: true,
          },
        ],
      },
    ],
  };
}

const EMBED = { projectRef: { environmentId: ENVIRONMENT_ID, projectId: PROJECT_ID } };

async function mount(
  controls?: ChatViewControls,
  draftId?: DraftId,
  embed: EmbedPresentation | null = null,
) {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0;display:flex;";
  const router = createRouter({
    routeTree: createRootRoute({
      component: () =>
        draftId ? (
          <ChatView
            environmentId={ENVIRONMENT_ID}
            threadId={THREAD_ID}
            routeKind="draft"
            draftId={draftId}
          />
        ) : (
          <ChatView
            environmentId={ENVIRONMENT_ID}
            threadId={THREAD_ID}
            routeKind="server"
            {...(controls ? { controls } : {})}
          />
        ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  // As in AppRoot: without the provider useMessages() changes each render and ChatView loops.
  return render(
    <I18nProvider>
      <AppAtomRegistryProvider>
        <EmbedPresentationContext value={embed}>
          <RouterProvider router={router} />
        </EmbedPresentationContext>
      </AppAtomRegistryProvider>
    </I18nProvider>,
    { container: host, router: false },
  );
}

/** Every control a user can reach in the mounted view, by accessible name. */
function interactiveNames(): string[] {
  const elements = [
    ...document.querySelectorAll<HTMLElement>(
      'button, a[href], input, textarea, select, [role="button"], [role="menuitem"], [role="combobox"], [contenteditable="true"]',
    ),
  ].filter((element) => element.checkVisibility() && !element.closest("[inert]"));
  return elements.map(
    (element) =>
      element.getAttribute("aria-label") ??
      (element.textContent?.trim() || element.getAttribute("data-slot") || element.tagName),
  );
}

/** The controls the Squire allowlist names, as they render on this thread. */
function allowlistedControl(name: string): ChatViewControl | null {
  if (name === "Copy message" || name === "Copy prompt link") return "copy";
  if (name.startsWith("Worked for ")) return "turn-details";
  if (name.startsWith("Tool calls (")) return "expand";
  if (name === "Message" || name === "Expand composer") return "composer-text";
  if (name === "Send message") return "send";
  if (name === "Stop") return "stop";
  return null;
}

const DENIED_NAMES = new Set([
  "Fork from here",
  "Fork from this response",
  "Edit from here",
  "Details",
  "Expand all folders",
  "Permissions: Full access",
  "Attach files",
  "Toggle terminal drawer",
  "Toggle right panel",
  "Toggle thread details panel",
  "Thread actions for Release",
  "Previous turn",
  "Next turn",
]);

async function waitForTimeline() {
  await vi.waitFor(() => {
    const names = interactiveNames();
    expect(names).toContain("Send message");
    expect(names).toContain("Copy message");
  });
}

const SQUIRE_PLACEHOLDER = "Ask Release about anything it watches…";

describe("ChatView controls", () => {
  it("shows only the Squire allowlist on a home thread", async () => {
    seedHomeThread();
    await using _screen = await mount(SQUIRE_THREAD_CONTROLS);
    await waitForTimeline();

    const names = interactiveNames();
    // Unclassified means a control the allowlist does not name: an upstream addition lands here.
    expect(names.filter((name) => allowlistedControl(name) === null)).toEqual([]);
    const shown = new Set(names.map(allowlistedControl));
    expect([...shown].every((control) => SQUIRE_THREAD_CONTROLS.has(control!))).toBe(true);
    expect(shown).toEqual(new Set(["copy", "expand", "composer-text", "send"]));
    expect(names.filter((name) => DENIED_NAMES.has(name))).toEqual([]);
    // A wake that said nothing to the user leaves no row in the chat.
    expect(document.body.textContent).not.toContain("Squire update");
    expect(document.querySelector('[data-resting-block="mode"]')).toBeNull();
  });

  it("offers background work details only without the Squire allowlist", async () => {
    seedHomeThread();
    seedBackgroundCommand();
    {
      await using _screen = await mount(SQUIRE_THREAD_CONTROLS);
      await waitForTimeline();
      // The work itself and its Stop stay.
      await vi.waitFor(() => expect(interactiveNames()).toContain("Stop"));
      expect(document.body.textContent).toContain("Watch the release");
      expect(interactiveNames().filter((name) => allowlistedControl(name) === null)).toEqual([]);
    }
    await using _screen = await mount();
    await waitForTimeline();
    await vi.waitFor(() => expect(interactiveNames()).toContain("Details"));
  });

  it("keeps today's controls when no allowlist is given", async () => {
    seedHomeThread();
    await using _screen = await mount();
    await waitForTimeline();

    const names = interactiveNames();
    for (const name of [
      "Fork from here",
      "Fork from this response",
      "Edit from here",
      "Permissions: Full access",
      "Toggle terminal drawer",
      "Toggle right panel",
      "Thread actions for Release",
    ]) {
      expect(names).toContain(name);
    }
    expect(names.some((name) => name.startsWith("Worked for "))).toBe(true);
    expect(document.body.textContent).toContain(
      "2 Squire events: pull-request-changed, turn-finished",
    );
  });

  it.each([
    { view: "the person's own view", embed: null, shown: "Publishing needs the registry." },
    { view: "an embed", embed: EMBED, shown: "npm publish" },
  ])("shows $shown on an answered approval's row in $view", async ({ embed, shown }) => {
    seedHomeThread();
    const approval = turnItem("approval-item", 6, RUN_2_ID, {
      type: "approval_request",
      requestId: RuntimeRequestId.make("answered-approval"),
      requestKind: "command",
      prompt: "npm publish",
      reason: "Publishing needs the registry.",
    });
    const reply = fixture.items.at(-1);
    fixture.items = [
      ...fixture.items.slice(0, -1),
      {
        position: 6,
        visibility: "local",
        sourceThreadId: THREAD_ID,
        sourceItemId: approval.id,
        item: approval,
      },
      reply,
    ];
    resetHeldThreadTimeline();
    await using screen = await mount(undefined, undefined, embed);
    await userEvent.click(screen.getByRole("button", { name: /Worked for/ }).last());
    const row = () => document.querySelector('[data-v2-item-type="approval_request"]');
    await vi.waitFor(() => expect(row()?.textContent).toContain(shown));
    expect(
      ["npm publish", "Publishing needs the registry."].filter((text) =>
        row()!.textContent.includes(text),
      ),
    ).toEqual([shown]);
  });

  it("offers no fork and no edit in an embed, where the server refuses both", async () => {
    seedHomeThread();
    await using _screen = await mount(undefined, undefined, EMBED);
    // The same rows still draw their other actions.
    await vi.waitFor(() => expect(interactiveNames()).toContain("Copy message"));
    expect(interactiveNames().filter((name) => /^(Fork|Edit) from/.test(name))).toEqual([]);
  });

  function seedSecretRequest() {
    const secret = turnItem("secret-item", 8, RUN_2_ID, {
      type: "secret_request",
      label: "Stripe API key",
      reason: "Create it in the dashboard.",
      fields: [{ name: "key", label: "Restricted key" }],
      secretStatus: "pending",
    });
    fixture.items = [
      ...fixture.items,
      {
        position: fixture.items.length,
        visibility: "local",
        sourceThreadId: THREAD_ID,
        sourceItemId: secret.id,
        item: secret,
      },
    ];
    fixture.projection = { ...(fixture.projection as object), visibleTurnItems: fixture.items };
  }

  it("leaves the answers the server refuses out of an embed", async () => {
    seedHomeThread();
    fixture.shell = { ...(fixture.shell as object), squire: undefined };
    seedSecretRequest();
    const projection = fixture.projection as { thread: object };
    fixture.projection = {
      ...projection,
      thread: {
        ...projection.thread,
        guestShare: {
          id: "share-1",
          host: "host.example.test",
          createdAt: "2026-10-01T12:00:00.000Z",
          expiresAt: "2099-10-01T12:00:00.000Z",
          guestName: "Sam",
          messages: [
            {
              id: "guest-message-1",
              text: "Could you rename it?",
              status: "pending",
              submittedAt: "2026-10-01T12:00:10.000Z",
            },
          ],
        },
      },
    };
    {
      await using _screen = await mount();
      await vi.waitFor(() => expect(interactiveNames()).toContain("Save securely"));
      expect(document.body.textContent).toContain("Restricted key");
      expect(document.body.textContent).toContain("Could you rename it?");
    }
    await using _screen = await mount(undefined, undefined, EMBED);
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        "Stripe API key · Waiting for an answer in the original thread",
      ),
    );
    expect(interactiveNames()).not.toContain("Save securely");
    expect(interactiveNames()).not.toContain("Decline");
    expect(document.body.textContent).not.toContain("Restricted key");
    expect(document.body.textContent).not.toContain("Could you rename it?");
  });

  /** The views the server refuses a change of the thread's own settings, and a user's own. */
  const VIEWS = [
    { view: "own thread", operate: true, mounts: () => mount() },
    { view: "embed", operate: true, mounts: () => mount(undefined, undefined, EMBED) },
    { view: "Squire home", operate: true, mounts: () => mount(SQUIRE_THREAD_CONTROLS) },
    { view: "viewer", operate: false, mounts: () => mount() },
  ] as const;

  /** Seeds a thread in each view and checks which of `actions` it offers beside `ready`. */
  async function expectOffered(
    seed: () => void,
    ready: string,
    actions: ReadonlyArray<string>,
    expected: Partial<Record<(typeof VIEWS)[number]["view"], ReadonlyArray<string>>>,
  ) {
    for (const { view, operate, mounts } of VIEWS) {
      const offered = expected[view];
      if (offered === undefined) continue;
      seedHomeThread();
      if (view !== "Squire home") {
        fixture.shell = { ...(fixture.shell as object), squire: undefined };
      }
      fixture.operate = operate;
      seed();
      await using _screen = await mounts();
      await vi.waitFor(() => {
        expect(document.body.textContent).toContain(ready);
        const names = interactiveNames();
        expect(
          actions.filter((action) => names.includes(action)),
          view,
        ).toEqual(offered);
      });
    }
  }

  it("offers to dismiss a question only where the server takes it", async () => {
    const dismiss = "Dismiss question without answering";
    const seed = () => {
      fixture.userInputs = [
        {
          requestId: RuntimeRequestId.make("question-1"),
          createdAt: "2026-10-01T12:00:08.000Z",
          responseCapability: "live",
          dismissible: true,
          questions: [
            {
              id: "q1",
              header: "Target",
              question: "Which branch?",
              options: [],
              multiSelect: false,
            },
          ],
        },
      ];
    };
    await expectOffered(seed, "Which branch?", [dismiss], {
      "own thread": [dismiss],
      embed: [dismiss],
      "Squire home": [],
      viewer: [],
    });
  });

  it("takes a secret only from someone who may answer it", async () => {
    const actions = ["Save securely", "Decline"];
    await expectOffered(seedSecretRequest, "Create it in the dashboard.", actions, {
      "own thread": actions,
      viewer: [],
    });
    expect(document.querySelector("input[type=password]")).toBeNull();
  });

  it("offers a limit's resume and snooze only where thread settings can change", async () => {
    const actions = ["Resume at reset", "Snooze until reset"];
    const seed = () => {
      fixture.runtime = {
        status: "failed",
        activeRunId: null,
        lastError: "Usage limit reached",
        lastErrorClass: "usage_limit",
        lastErrorCode: null,
        usageLimitResetAt: "2099-10-01T12:00:00.000Z",
      };
      fixture.shell = {
        ...(fixture.shell as object),
        latestRun: {
          runId: RUN_2_ID,
          status: "failed",
          requestedAt: "2026-10-01T12:00:06.000Z",
          startedAt: "2026-10-01T12:00:06.000Z",
          completedAt: "2026-10-01T12:00:08.000Z",
        },
      };
    };
    await expectOffered(seed, "Usage limit reached", actions, {
      "own thread": actions,
      embed: [],
      "Squire home": [],
      viewer: [],
    });
  });

  it("states a snooze without a wake action where the server refuses one", async () => {
    const seed = () => {
      fixture.shell = {
        ...(fixture.shell as object),
        snoozedUntil: "2099-10-01T12:00:00.000Z",
        snoozedAt: "2026-10-01T12:00:09.000Z",
      };
    };
    const offered = { "own thread": ["Wake now"], embed: [], "Squire home": [] };
    await expectOffered(seed, "Snoozed,", ["Wake now"], { ...offered, viewer: [] });
    // Waking is queued, so it works before the host confirms who this is.
    const offline = () => {
      seed();
      fixture.unconfirmed = true;
    };
    await expectOffered(offline, "Snoozed,", ["Wake now"], offered);
  });

  it("offers to cancel a worktree's setup only where the server takes it", async () => {
    const seed = () => {
      fixture.worktreeSetup = {
        threadId: THREAD_ID,
        phase: "running",
        startedAt: "2026-10-01T12:00:08.000Z",
        endedAt: null,
        branch: "release",
        baseRef: "main",
        worktreePath: "/repo/worktree",
        setupScript: { name: "Setup", command: "vp install", terminalId: "setup-1" },
        stages: [
          {
            id: "setup-script",
            status: "running",
            startedAt: "2026-10-01T12:00:08.000Z",
            endedAt: null,
            detail: "Installing packages",
            percent: null,
            tail: ["Installing packages"],
          },
        ],
        error: null,
        sequence: 1,
      };
    };
    await expectOffered(seed, "Installing packages", ["Cancel", "Open terminal"], {
      "own thread": ["Cancel", "Open terminal"],
      embed: [],
      "Squire home": [],
      viewer: ["Open terminal"],
    });
  });

  it("offers to restore a thread's branch only where branches can change", async () => {
    const threadRef = { environmentId: ENVIRONMENT_ID, threadId: THREAD_ID };
    useComposerDraftStore.getState().setPrompt(threadRef, "Go on");
    using _prompt = {
      [Symbol.dispose]: () => useComposerDraftStore.getState().setPrompt(threadRef, ""),
    };
    const seed = () => {
      fixture.branchMismatch = { threadBranch: "release", currentBranch: "main" };
    };
    await expectOffered(seed, "Which check failed?", ["Restore branch"], {
      "own thread": ["Restore branch"],
      embed: [],
      "Squire home": [],
    });
  });

  it("shows a viewer the goal without its commands", async () => {
    const seed = () => {
      fixture.shell = {
        ...(fixture.shell as object),
        goal: { objective: "Ship the release", status: "paused" },
      };
    };
    await expectOffered(seed, "Ship the release", ["Resume", "Clear"], {
      "own thread": ["Resume", "Clear"],
      viewer: [],
    });
  });

  it("offers /feedback in the slash menu except in an embed", async () => {
    const threadRef = { environmentId: ENVIRONMENT_ID, threadId: THREAD_ID };
    using _prompt = {
      [Symbol.dispose]: () => useComposerDraftStore.getState().setPrompt(threadRef, ""),
    };
    const menuText = async (embed: EmbedPresentation | null) => {
      seedHomeThread();
      const [provider] = fixture.providers.get(ENVIRONMENT_ID) as [object];
      const slashCommands = ["feedback", "review"].map((name) => ({ name }));
      fixture.providers = new Map([[ENVIRONMENT_ID, [{ ...provider, slashCommands }]]]);
      useComposerDraftStore.getState().setPrompt(threadRef, "/");
      await using _screen = await mount(undefined, undefined, embed);
      await vi.waitFor(() => expect(document.body.textContent).toContain("/review"));
      return document.body.textContent;
    };
    expect(await menuText(null)).toContain("/feedback");
    expect(await menuText(EMBED)).not.toContain("/feedback");
  });

  it("reverts files only after the server has named what that deletes", async () => {
    seedHomeThread();
    fixture.shell = {
      ...(fixture.shell as object),
      squire: undefined,
      worktreePath: "/repo/worktree",
    };
    let answer = Promise.withResolvers<unknown>();
    fixture.previewRevert = () => answer.promise;
    await using screen = await mount();
    await waitForTimeline();
    const openDialog = () => screen.getByRole("button", { name: "Edit from here" }).last().click();
    const revertFiles = page.getByRole("button", { name: "Revert files too" });
    const revertChat = page.getByRole("button", { name: "Revert and keep changes" });

    await openDialog();
    await expect.element(revertFiles).toBeDisabled();
    await expect.element(revertChat).toBeEnabled();
    answer.resolve(AsyncResult.success({ removedPaths: ["notes.txt"], truncated: false }));
    await expect.element(page.getByText("notes.txt")).toBeVisible();
    await expect.element(revertFiles).toBeEnabled();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect.element(revertFiles).not.toBeInTheDocument();

    answer = Promise.withResolvers();
    answer.resolve(AsyncResult.failure(Cause.fail(new Error("The worktree is unreadable."))));
    await openDialog();
    await expect.element(page.getByText(/so only the chat can be rewound/)).toBeVisible();
    await expect.element(revertFiles).toBeDisabled();
    await expect.element(revertChat).toBeEnabled();
  });

  it("lists a reply's changed files in an embed, which has no diff panel", async () => {
    seedHomeThread();
    {
      await using _screen = await mount();
      await waitForTimeline();
      expect(document.querySelector('[data-testid="embed-changed-files"]')).toBeNull();
    }
    await using _screen = await mount(undefined, undefined, EMBED);
    const card = () =>
      document.querySelector<HTMLElement>('[data-testid="embed-changed-files"] button');
    await vi.waitFor(() => expect(card()?.textContent).toContain("1 changed file"));
    expect(card()!.getAttribute("aria-expanded")).toBe("false");
    await act(() => card()!.click());
    expect(card()!.getAttribute("aria-expanded")).toBe("true");
    expect(card()!.parentElement!.querySelector("li")!.textContent).toContain("src/release.ts");
  });

  it("forks on a typed /fork, except in an embed", async () => {
    const threadRef = { environmentId: ENVIRONMENT_ID, threadId: THREAD_ID };
    using _prompt = {
      [Symbol.dispose]: () => useComposerDraftStore.getState().setPrompt(threadRef, ""),
    };
    const send = async (embed: EmbedPresentation | null) => {
      seedHomeThread();
      fixture.shell = { ...(fixture.shell as object), squire: undefined };
      const fork = vi.fn(async () => true);
      fixture.forkAtLatestTurn = fork;
      useComposerDraftStore.getState().setPrompt(threadRef, "/fork");
      await using _screen = await mount(undefined, undefined, embed);
      await vi.waitFor(() => expect(interactiveNames()).toContain("Copy message"));
      // An embed's composer names its send control differently.
      const button = document.querySelector<HTMLButtonElement>(
        'button[aria-label="Send message"], button[aria-label="Submit message"]',
      )!;
      await vi.waitFor(() => expect(button.disabled).toBe(false));
      await act(() => button.click());
      return vi.waitFor(() => {
        if (fork.mock.calls.length > 0) return "forked";
        // No environment is connected here, so an ordinary message reports that.
        expect(document.querySelector('[role="alert"]')?.textContent).toContain("not registered");
        return "sent";
      });
    };
    expect(await send(null)).toBe("forked");
    expect(await send(EMBED)).toBe("sent");
  });

  it("leaves the provider's /clear and /compact out of a home thread's slash menu", async () => {
    seedHomeThread();
    const [provider] = fixture.providers.get(ENVIRONMENT_ID) as [object];
    fixture.providers = new Map([
      [
        ENVIRONMENT_ID,
        [
          {
            ...provider,
            slashCommands: ["clear", "compact", "review"].map((name) => ({ name })),
          },
        ],
      ],
    ]);
    const threadRef = { environmentId: ENVIRONMENT_ID, threadId: THREAD_ID };
    useComposerDraftStore.getState().setPrompt(threadRef, "/");
    using _prompt = {
      [Symbol.dispose]: () => useComposerDraftStore.getState().setPrompt(threadRef, ""),
    };
    await using _screen = await mount(SQUIRE_THREAD_CONTROLS);

    await vi.waitFor(() => expect(document.body.textContent).toContain("/review"));
    expect(document.body.textContent).not.toContain("/clear");
    expect(document.body.textContent).not.toContain("/compact");
  });

  it("offers models in the @ menu only where the model picker is allowed", async () => {
    seedHomeThread();
    const threadRef = { environmentId: ENVIRONMENT_ID, threadId: THREAD_ID };
    useComposerDraftStore.getState().setPrompt(threadRef, "@gpt");
    using _prompt = {
      [Symbol.dispose]: () => useComposerDraftStore.getState().setPrompt(threadRef, ""),
    };
    const modelRow = () => document.querySelector('[data-composer-item-id^="model:"]');
    {
      await using _screen = await mount();
      await vi.waitFor(() => expect(modelRow()).not.toBeNull());
    }
    {
      await using _screen = await mount(SQUIRE_THREAD_CONTROLS);
      await waitForTimeline();
      expect(modelRow()).toBeNull();
    }
  });

  it("takes a pasted snapshot only where files are allowed", async () => {
    seedHomeThread();
    const threadRef = { environmentId: ENVIRONMENT_ID, threadId: THREAD_ID };
    const record = {
      version: 1 as const,
      contextId: ComposerContextId.make("shot-1"),
      kind: "image" as const,
      label: "Shot",
      attachmentId: "shot",
      name: "shot.png",
      mimeType: "image/png",
      sizeBytes: 4,
    };
    const fragment = encodeComposerContextFragment({
      version: 1,
      source: { environmentId: ENVIRONMENT_ID },
      records: [record],
    });
    using _prompt = {
      [Symbol.dispose]: () => useComposerDraftStore.getState().clearComposerContent(threadRef),
    };
    const pasteSnapshot = async () => {
      const clipboardData = new DataTransfer();
      const reference = formatComposerContextReference(record);
      clipboardData.items.add(new File(["shot"], "shot.png", { type: "image/png" }));
      clipboardData.setData("text/plain", reference);
      clipboardData.setData("text/html", encodeComposerContextClipboardHtml(reference, fragment!));
      const editor = document.querySelector('[contenteditable="true"]')!;
      await act(() =>
        editor.dispatchEvent(
          new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }),
        ),
      );
      return useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt ?? "";
    };
    {
      await using _screen = await mount(SQUIRE_THREAD_CONTROLS);
      await waitForTimeline();
      expect(await pasteSnapshot()).toBe("");
    }
    {
      await using _screen = await mount();
      await waitForTimeline();
      expect(await pasteSnapshot()).toContain("Shot");
    }
  });

  it("prompts with the Squire's name on its home thread, with or without the allowlist", async () => {
    seedHomeThread();
    {
      await using _squireScreen = await mount(SQUIRE_THREAD_CONTROLS);
      await vi.waitFor(() => expect(document.body.innerHTML).toContain(SQUIRE_PLACEHOLDER));
    }

    seedHomeThread();
    fixture.shell = { ...(fixture.shell as object), squire: undefined };
    await using _screen = await mount();
    await waitForTimeline();
    expect(document.body.innerHTML).not.toContain(SQUIRE_PLACEHOLDER);
  });
});

describe("sends and pending approvals", () => {
  const THREAD_REF = { environmentId: ENVIRONMENT_ID, threadId: THREAD_ID };
  const PROVIDER = RuntimeRequestId.make("provider-approval");
  const APP_TOOL = RuntimeRequestId.make("app-tool-approval");
  const DOCS = RuntimeRequestId.make("docs-agent-approval");
  const TESTS = RuntimeRequestId.make("tests-agent-approval");
  const agentNames = new Map([
    [DOCS, "Update the docs"],
    [TESTS, "Fix the tests"],
  ]);
  const REDIRECT_PLACEHOLDER = "Send a message to decline and redirect the agent";
  const DRAFT = "Try the other migration";

  const approvalRequest = (id: RuntimeRequestId, second: number, supportsFeedback = false) => ({
    id,
    threadId: THREAD_ID,
    runId: RUN_2_ID,
    kind: "command",
    status: "pending",
    responseCapability: { type: "live", supportsFeedback },
    createdAt: time(second),
    ...(id === APP_TOOL
      ? {
          connectedAppTool: {
            appId: "dev.rocketwright",
            appName: "RocketWright",
            toolName: "rw_simulate",
            reason: null,
            source: "static",
          },
        }
      : {}),
    ...(agentNames.has(id) ? { background: { agentName: agentNames.get(id) } } : {}),
  });
  const approvalItem = (id: RuntimeRequestId, second: number, runId = RUN_2_ID) =>
    turnItem(`${id}-item`, second, runId, {
      type: "approval_request",
      status: "waiting",
      completedAt: null,
      requestId: id,
      requestKind: "command",
      prompt: `echo ${id}`,
    });

  /** A plain thread with these approvals pending, oldest first, and the right panel open. */
  async function mountWithApprovals(
    requests: ReadonlyArray<RuntimeRequestId>,
    supportsFeedback = false,
    embed: EmbedPresentation | null = null,
  ) {
    seedHomeThread();
    fixture.shell = { ...(fixture.shell as object), squire: undefined };
    const turnItems = requests.map((id, index) => approvalItem(id, 10 + index));
    fixture.items = [
      ...fixture.items,
      ...turnItems.map((item, index): OrchestrationV2ProjectedTurnItem => ({
        position: fixture.items.length + index,
        visibility: "local",
        sourceThreadId: THREAD_ID,
        sourceItemId: item.id,
        item,
      })),
    ];
    fixture.projection = {
      ...(fixture.projection as object),
      turnItems,
      visibleTurnItems: fixture.items,
      runtimeRequests: requests.map((id, index) =>
        approvalRequest(id, 10 + index, supportsFeedback),
      ),
    };
    const respondToApproval = vi.fn(async () => AsyncResult.success(undefined));
    fixture.respondToApproval = respondToApproval;
    useComposerDraftStore.getState().setPrompt(THREAD_REF, "");
    useRightPanelStore.setState(useRightPanelStore.getInitialState(), true);
    useRightPanelStore.getState().openFile(THREAD_REF, "src/release.ts");
    const screen = await mount(undefined, undefined, embed);
    if (!embed) await vi.waitFor(() => expect(sendAnnotationButton()).not.toBeNull());
    return { screen, respondToApproval };
  }

  function sendAnnotationButton() {
    return (
      [...document.querySelectorAll("button")].find(
        (candidate) => candidate.textContent === "Send annotation",
      ) ?? null
    );
  }

  /** The send control once the composer holds a draft, so only an approval can disable it. */
  async function sendButtonWithDraft() {
    useComposerDraftStore.getState().setPrompt(THREAD_REF, DRAFT);
    await vi.waitFor(() => expect(document.body.textContent).toContain(DRAFT));
    return document.querySelector<HTMLButtonElement>('button[aria-label="Send message"]')!;
  }

  const annotationKeptToast = expect.objectContaining({ title: "Annotation attached to draft" });

  it("keeps an annotation send from declining an app tool approval", async () => {
    const { screen, respondToApproval } = await mountWithApprovals([APP_TOOL]);
    await using _screen = screen;
    using add = vi.spyOn(toastManager, "add");

    sendAnnotationButton()!.click();

    await vi.waitFor(() => expect(add).toHaveBeenCalledWith(annotationKeptToast));
    expect(respondToApproval).not.toHaveBeenCalled();
  });

  it("blocks the send when an app tool waits behind a provider approval", async () => {
    const { screen, respondToApproval } = await mountWithApprovals([PROVIDER, APP_TOOL]);
    await using _screen = screen;
    using add = vi.spyOn(toastManager, "add");

    // The provider approval asks on its timeline row, so the card above is the app tool's.
    expect(document.body.innerHTML).toContain(APP_TOOL_APPROVAL_SEND_BLOCK_REASON);
    expect(document.body.innerHTML).not.toContain(REDIRECT_PLACEHOLDER);
    expect((await sendButtonWithDraft()).disabled).toBe(true);

    sendAnnotationButton()!.click();

    await vi.waitFor(() => expect(add).toHaveBeenCalledWith(annotationKeptToast));
    expect(respondToApproval).not.toHaveBeenCalled();
  });

  it("blocks the send the same way when the app tool arrived first", async () => {
    const { screen, respondToApproval } = await mountWithApprovals([APP_TOOL, PROVIDER]);
    await using _screen = screen;

    expect(document.body.innerHTML).not.toContain(REDIRECT_PLACEHOLDER);
    expect((await sendButtonWithDraft()).disabled).toBe(true);
    expect(respondToApproval).not.toHaveBeenCalled();
  });

  it("still declines and redirects when only provider approvals are pending", async () => {
    const { screen, respondToApproval } = await mountWithApprovals([PROVIDER]);
    await using _screen = screen;

    expect(document.body.innerHTML).toContain(REDIRECT_PLACEHOLDER);
    const send = await sendButtonWithDraft();
    expect(send.disabled).toBe(false);

    send.click();

    await vi.waitFor(() => expect(respondToApproval).toHaveBeenCalledWith(PROVIDER, "decline"));
  });

  it("sends the draft and the host's references once the approval is declined", async () => {
    const { screen, respondToApproval } = await mountWithApprovals([PROVIDER]);
    await using _screen = screen;
    using add = vi.spyOn(toastManager, "add");
    const target = scopedThreadKey(THREAD_REF);
    useAppRefChipStore.getState().add(target, { ref: "rw:c/fins", label: "Fins" });
    const send = await sendButtonWithDraft();

    send.click();

    await vi.waitFor(() => expect(respondToApproval).toHaveBeenCalledWith(PROVIDER, "decline"));
    // The send takes the draft and the references only when nothing changed since it was pressed.
    await vi.waitFor(() =>
      expect(useAppRefChipStore.getState().chipsByTarget[target]).toBeUndefined(),
    );
    expect(add).not.toHaveBeenCalledWith(
      expect.objectContaining({ description: "Send again when it's ready." }),
    );
    expect(document.body.textContent).toContain("rw:c/fins");
  });

  it("keeps the text of refused feedback, and sends it once the card takes no feedback", async () => {
    const { screen, respondToApproval } = await mountWithApprovals([PROVIDER], true);
    await using _screen = screen;
    const draft = () => useComposerDraftStore.getState().getComposerDraft(THREAD_REF)?.prompt;
    expect(document.body.innerHTML).toContain("Send feedback to decline this request");
    respondToApproval.mockResolvedValueOnce(
      AsyncResult.failure(Cause.fail(new Error("Feedback requires a live approval."))) as never,
    );
    const send = await sendButtonWithDraft();

    send.click();

    await vi.waitFor(() =>
      expect(respondToApproval.mock.calls).toEqual([[PROVIDER, "decline", DRAFT]]),
    );
    await vi.waitFor(() => expect(send.disabled).toBe(false));
    expect(draft()).toBe(DRAFT);

    // The turn failed, so the server stored the request without feedback.
    fixture.projection = {
      ...(fixture.projection as object),
      runtimeRequests: [approvalRequest(PROVIDER, 10)],
    };
    useRightPanelStore.getState().openFile(THREAD_REF, "src/other.ts");
    await vi.waitFor(() => expect(document.body.innerHTML).toContain(REDIRECT_PLACEHOLDER));
    expect(draft()).toBe(DRAFT);

    // No server takes the message here, so the box gets its text back right after the send took it.
    const drafts: Array<string | undefined> = [];
    const unsubscribe = useComposerDraftStore.subscribe(() => drafts.push(draft()));
    send.click();

    await vi.waitFor(() => expect(drafts.some((text) => !text)).toBe(true));
    unsubscribe();
    expect(respondToApproval.mock.calls.slice(1)).toEqual([[PROVIDER, "decline"]]);
  });

  it("still declines a provider approval for an annotation send", async () => {
    const { screen, respondToApproval } = await mountWithApprovals([PROVIDER]);
    await using _screen = screen;

    sendAnnotationButton()!.click();

    await vi.waitFor(() => expect(respondToApproval).toHaveBeenCalledWith(PROVIDER, "decline"));
  });

  const card = () =>
    document.querySelector<HTMLElement>("[data-chat-composer-top-drawer]")?.textContent ?? "";
  const rows = () =>
    [...document.querySelectorAll('[data-v2-item-type="approval_request"]')].map(
      (row) => row.textContent ?? "",
    );
  const typedQuestion = {
    requestId: RuntimeRequestId.make("typed-question"),
    createdAt: "2026-10-01T12:00:20.000Z",
    responseCapability: "live",
    dismissible: false,
    questions: [
      {
        id: "q",
        header: "Target",
        question: "Which branch?",
        options: [{ label: "main", description: "The default one" }],
        multiSelect: false,
      },
    ],
  } as const;
  const showNextRequest = () =>
    document.querySelector<HTMLButtonElement>('button[aria-label="Next request"]')!.click();
  /** Sends, and waits until the send took the text: no server takes it here, so it comes back. */
  async function sendTakesText(send: HTMLButtonElement) {
    const taken = Promise.withResolvers<void>();
    const unsubscribe = useComposerDraftStore.subscribe((state) => {
      if (!state.getComposerDraft(THREAD_REF)?.prompt) taken.resolve();
    });
    send.click();
    await taken.promise;
    unsubscribe();
  }
  /** Rerenders the open thread with what the server has now. */
  const serverStores = (
    requests: ReadonlyArray<RuntimeRequestId>,
    path: string,
    marked: RuntimeRequestId | null = null,
  ) => {
    fixture.projection = {
      ...(fixture.projection as object),
      runtimeRequests: requests.map((id, index) => ({
        ...approvalRequest(id, 10 + index),
        ...(id === marked ? { background: {} } : {}),
      })),
    };
    useRightPanelStore.getState().openFile(THREAD_REF, path);
  };

  it("keeps background agents' approvals in the card and sends the text as a message", async () => {
    const { screen, respondToApproval } = await mountWithApprovals([DOCS, TESTS]);
    await using _screen = screen;
    await vi.waitFor(() => expect(card()).toContain("echo docs-agent-approval"));
    expect(card()).toContain('Asked by background agent "Update the docs"');
    expect(card()).toContain("Messages you send leave this open");
    expect(card()).toContain("1/2");
    expect(rows()).toEqual([]);
    expect(document.body.innerHTML).not.toContain(REDIRECT_PLACEHOLDER);

    await sendTakesText(await sendButtonWithDraft());

    expect(respondToApproval).not.toHaveBeenCalled();
    expect(card()).toContain("echo docs-agent-approval");
  });

  it("declines only the request the turn waits for, whichever came first", async () => {
    const { screen, respondToApproval } = await mountWithApprovals([DOCS, PROVIDER]);
    await using _screen = screen;
    await vi.waitFor(() =>
      expect(document.body.innerHTML).toContain(
        "Send a message to decline the request the agent is waiting on",
      ),
    );
    expect(card()).toContain("echo docs-agent-approval");
    expect(rows()).toEqual([expect.stringContaining("echo provider-approval")]);

    await sendTakesText(await sendButtonWithDraft());

    expect(respondToApproval.mock.calls).toEqual([[PROVIDER, "decline"]]);
  });

  it("closes an open menu when another request takes the card", async () => {
    const { screen, respondToApproval } = await mountWithApprovals([DOCS, TESTS]);
    await using _screen = screen;
    await vi.waitFor(() => expect(card()).toContain("echo docs-agent-approval"));
    const allowForSession = () =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (item) => item.textContent === "Always allow this session",
      );
    document
      .querySelector<HTMLElement>('[data-chat-composer-top-drawer] button[aria-haspopup="menu"]')!
      .click();
    await vi.waitFor(() => expect(allowForSession()).toBeDefined());

    // Answered on another client.
    serverStores([TESTS], "src/answered.ts");
    await vi.waitFor(() => expect(card()).toContain("echo tests-agent-approval"));
    await vi.waitFor(() => expect(allowForSession()).toBeUndefined());
    expect(respondToApproval).not.toHaveBeenCalled();
  });

  it("asks on the row in a thread without a message box", async () => {
    const { screen } = await mountWithApprovals([DOCS]);
    await using _screen = screen;
    await vi.waitFor(() => expect(card()).toContain("echo docs-agent-approval"));
    const shell = fixture.shell as { readonly source: object };
    const lineage = {
      parentThreadId: ThreadId.make("thread-parent"),
      relationshipToParent: "subagent",
      rootThreadId: ThreadId.make("thread-parent"),
    };
    fixture.shell = { ...shell, source: { ...shell.source, lineage, creationSource: "provider" } };
    useRightPanelStore.getState().openFile(THREAD_REF, "src/subagent.ts");

    await vi.waitFor(() => expect(card()).toBe(""));
    expect(rows()).toEqual([expect.stringMatching(/echo docs-agent-approval.*Approve/)]);
  });

  it("pages through the card, and puts an app tool's approval first", async () => {
    const { screen } = await mountWithApprovals([DOCS, TESTS]);
    await using _screen = screen;
    await vi.waitFor(() => expect(card()).toContain("echo docs-agent-approval"));

    showNextRequest();
    await vi.waitFor(() => expect(card()).toContain("echo tests-agent-approval"));
    expect(card()).toContain("2/2");
    showNextRequest();
    await vi.waitFor(() => expect(card()).toContain("echo docs-agent-approval"));

    showNextRequest();
    serverStores([DOCS, TESTS, APP_TOOL], "src/app.ts");
    await vi.waitFor(() => expect(card()).toContain("Approve rw_simulate"));
    expect(card()).toContain("1/3");
    expect(document.querySelector('button[aria-label="Next request"]')).toBeNull();
    expect((await sendButtonWithDraft()).disabled).toBe(true);

    // Answered on another client.
    serverStores([TESTS], "src/answered.ts");
    await vi.waitFor(() => expect(card()).toContain("echo tests-agent-approval"));
    expect(card()).not.toContain("1/");
    serverStores([], "src/none.ts");
    await vi.waitFor(() => expect(card()).toBe(""));
  });

  it("stays on the shown request of an embed when that becomes a pinned one", async () => {
    const { screen } = await mountWithApprovals([DOCS, PROVIDER], false, EMBED);
    await using _screen = screen;
    await vi.waitFor(() => expect(card()).toContain("echo provider-approval"));
    expect(card()).toContain("1/2");

    serverStores([DOCS, PROVIDER], "src/turn-completed.ts", PROVIDER);
    await vi.waitFor(() => expect(card()).toContain("2/2"));
    expect(card()).toContain("echo provider-approval");
  });

  it("asks on a row with buttons beside a question when its finished run is folded", async () => {
    const { screen, respondToApproval } = await mountWithApprovals([DOCS]);
    await using _screen = screen;
    await vi.waitFor(() => expect(card()).toContain("echo docs-agent-approval"));

    // Asked in the first run, whose reply follows; the second one asks the question.
    const item = approvalItem(DOCS, 2, RUN_ID);
    const rowsNow = fixture.items as ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
    const others = rowsNow.filter((row) => row.item.type !== "approval_request");
    const reply = others.findIndex((row) => row.item.id === "assistant-item");
    const items = others
      .toSpliced(reply, 0, { ...others[reply]!, sourceItemId: item.id, item })
      .map((row, position) => ({ ...row, position }));
    fixture.items = items;
    fixture.projection = {
      ...(fixture.projection as object),
      turnItems: items.map((row) => row.item),
      visibleTurnItems: items,
    };
    fixture.userInputs = [typedQuestion];
    useRightPanelStore.getState().openFile(THREAD_REF, "src/question.ts");

    await vi.waitFor(() => expect(card()).toContain("Which branch?"));
    // The timeline remembers a run that an earlier test of this thread unfolded.
    const work = () => document.querySelector('[data-v2-item-type="file_change"]');
    const fold = document.querySelector(`[data-timeline-row-id="turn-fold:${RUN_ID}"] button`)!;
    if (work()) (fold as HTMLButtonElement).click();
    await vi.waitFor(() => expect(work()).toBeNull());
    const row = document.querySelector<HTMLElement>('[data-v2-item-type="approval_request"]')!;
    await expect.element(row).toBeVisible();
    expect(row.textContent).toContain("echo docs-agent-approval");
    const approve = [...row.querySelectorAll("button")].find(
      (button) => button.textContent === "Approve",
    )!;
    await expect.element(approve).toBeVisible();
    approve.click();
    await vi.waitFor(() => expect(respondToApproval).toHaveBeenCalledWith(DOCS, "accept"));
  });

  it("gives the card's place to a typed question and asks on the row meanwhile", async () => {
    const { screen } = await mountWithApprovals([DOCS]);
    await using _screen = screen;
    await vi.waitFor(() => expect(card()).toContain("echo docs-agent-approval"));

    fixture.userInputs = [typedQuestion];
    let now = 10_000;
    using _clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    useRightPanelStore.getState().openFile(THREAD_REF, "src/question.ts");

    await vi.waitFor(() => expect(card()).toContain("Which branch?"));
    const option = () =>
      document.querySelector<HTMLElement>("[data-chat-composer-top-drawer] [aria-pressed]")!;
    await act(async () => option().click());
    expect(option().getAttribute("aria-pressed")).toBe("false");
    now += 500;
    await act(async () => option().click());
    expect(option().getAttribute("aria-pressed")).toBe("true");
    expect(card()).not.toContain("echo docs-agent-approval");
    expect(rows()).toEqual([
      expect.stringMatching(
        /echo docs-agent-approval.*Asked by background agent "Update the docs"/,
      ),
    ]);
  });
});

describe("Contextual on a sent draft", () => {
  it("reads the thread's Contextual status once the server has the thread", async () => {
    seedHomeThread();
    const shell = { ...(fixture.shell as object), squire: undefined };
    const projection = fixture.projection;
    const threadRef = { environmentId: ENVIRONMENT_ID, threadId: THREAD_ID };
    const draftId = DraftId.make("draft-contextual");
    // The sent draft renders as its thread before the server has created it.
    fixture.contextual = true;
    fixture.shell = null;
    fixture.projection = null;
    const drafts = useComposerDraftStore.getState();
    drafts.setProjectDraftThreadId(
      { environmentId: ENVIRONMENT_ID, projectId: PROJECT_ID },
      draftId,
      { threadId: THREAD_ID },
    );
    drafts.markDraftThreadPromoting(draftId, threadRef);
    await using _screen = await mount();
    const control = () =>
      document.querySelector<HTMLButtonElement>('button[aria-label="Contextual off"]');
    await vi.waitFor(() => expect(control()).not.toBeNull());

    fixture.shell = shell;
    fixture.projection = projection;
    finalizePromotedDraftThreadByRef(threadRef);

    await vi.waitFor(() => expect(control()?.disabled).toBe(false));
  });
});

describe("chat surface background", () => {
  const TRANSPARENT = "rgba(0, 0, 0, 0)";
  // MessagesTimeline's empty-pane placeholder, not the loading conversation area around it.
  const timelinePlaceholder = () =>
    document.querySelector<HTMLElement>(
      '[data-timeline-loading="true"]:not(:has([data-timeline-loading]))',
    );
  const surface = () => document.querySelector<HTMLElement>(".lecturn-chat-surface")!;
  const isOpaque = (color: string) =>
    color !== TRANSPARENT && !/rgba\(.*,\s*0?\.\d+\)|\/\s*0?\.\d+\)/.test(color);

  it("shows the night sky behind a new thread's draft hero", async () => {
    seedHomeThread();
    fixture.shell = null;
    fixture.projection = null;
    fixture.items = [];
    const draftId = DraftId.make("draft-background");
    const drafts = useComposerDraftStore.getState();
    drafts.setProjectDraftThreadId(
      { environmentId: ENVIRONMENT_ID, projectId: PROJECT_ID },
      draftId,
      { threadId: THREAD_ID },
    );
    using _draft = { [Symbol.dispose]: () => drafts.clearDraftThread(draftId) };
    await using _screen = await mount(undefined, draftId);
    await vi.waitFor(() => expect(timelinePlaceholder()).not.toBeNull());

    expect(surface().dataset.chatHasMessages).toBeUndefined();
    expect(getComputedStyle(timelinePlaceholder()!).backgroundColor).toBe(TRANSPARENT);
    expect(getComputedStyle(surface()).backgroundImage).toContain("lecturn-night-sky");
  });

  it("keeps an opaque theme surface behind a huge thread that is still loading", async () => {
    seedHomeThread();
    fixture.shell = { ...(fixture.shell as object), squire: undefined };
    fixture.projection = null;
    fixture.items = [];
    fixture.threadStatus = "synchronizing";
    // Earlier tests opened this thread; a remembered timeline would stand in for the placeholder.
    resetHeldThreadTimeline();
    // A sync still running 400 ms after mount shows its status line, which replaces the
    // placeholder; a slow runner can pass that before the first check, so the clock holds still.
    using _now = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    await using _screen = await mount();
    const pane = () =>
      timelinePlaceholder()?.parentElement?.closest<HTMLElement>("[data-timeline-loading]");
    await vi.waitFor(() => expect(pane()).toBeTruthy());

    expect(timelinePlaceholder()!.getBoundingClientRect().height).toBe(
      pane()!.getBoundingClientRect().height,
    );
    expect(isOpaque(getComputedStyle(surface()).backgroundColor)).toBe(true);
  });
});
