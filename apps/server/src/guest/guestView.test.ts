// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";

import { describe, expect, it } from "@effect/vitest";
import {
  OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  ThreadId,
} from "@lecturn/contracts";
import { usageLimitRunPresentedAsLatest } from "@lecturn/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";

import { undeliveredNoticeEvent } from "../orchestration-v2/UnconfirmedSteer.ts";
import { outsideProviderSession, outsideTurnItem } from "../orchestration-v2/outsideView.ts";

import {
  GUEST_THREAD_FIELDS,
  guestDomainEvent,
  guestThread,
  guestThreadModel,
  guestThreadProjection,
  guestTurnItem,
} from "./guestView.ts";

// Lecturn: what the fork adds to the thread record. Sharing one more needs a decision here.
// Upstream's link fields name the owner's other machines and link sessions, and tags are
// the owner's private labels, so guests do not get them either, nor the issues it is linked to.
const FORK_THREAD_FIELDS = [
  "appData",
  "appOrigin",
  "appSubtitle",
  "continuedIn",
  "copiedFrom",
  "delegatedFrom",
  "forkOrigin",
  "importedFrom",
  "issues",
  "lastTitleRegeneration",
  "linkOrigin",
  "opens",
  "rollbackUnrestored",
  "squire",
  "tags",
  "titleRenamed",
  "workflowRun",
];

describe("guestThread", () => {
  it("withholds every thread field outside the allowlist, and only those", () => {
    const allowed: ReadonlyArray<string> = GUEST_THREAD_FIELDS;
    expect(
      Object.keys(OrchestrationV2AppThread.fields)
        .filter((field) => !allowed.includes(field))
        .toSorted(),
    ).toEqual(FORK_THREAD_FIELDS);
  });

  it("strips a thread carrying every fork field down to upstream's record", () => {
    const thread = Object.fromEntries(
      Object.keys(OrchestrationV2AppThread.fields).map((field) => [field, `value:${field}`]),
    ) as unknown as OrchestrationV2AppThread;
    const shared = guestThread(thread);
    expect(Object.keys(shared).toSorted()).toEqual([...GUEST_THREAD_FIELDS].toSorted());
    for (const field of FORK_THREAD_FIELDS) expect(shared).not.toHaveProperty(field);
    expect(shared.title).toBe("value:title");

    const event = { type: "thread.visited", payload: thread } as OrchestrationV2DomainEvent;
    expect(Object.keys(guestDomainEvent(event)?.payload ?? {}).toSorted()).toEqual(
      [...GUEST_THREAD_FIELDS].toSorted(),
    );
    const visit = {
      type: "thread.visit-recorded",
      payload: {
        lastVisitedAt: "2026-12-28T00:00:00.000Z",
        opens: { openedAt: 1, score: 1, picks: [{ query: "secret plan", at: 1 }] },
      },
    } as unknown as OrchestrationV2DomainEvent;
    expect(guestDomainEvent(visit)?.payload).toEqual({ lastVisitedAt: "2026-12-28T00:00:00.000Z" });
    const other = { type: "run.updated", payload: { id: "run-1" } } as OrchestrationV2DomainEvent;
    expect(guestDomainEvent(other)).toBe(other);
  });
});

describe("guestTurnItem", () => {
  const shared = ThreadId.make("shared");

  it("withholds link requests and item types it does not know, and drops remote task targets", () => {
    const item = (fields: { readonly type: string } & Record<string, unknown>) => ({
      id: "item-1",
      ...fields,
    });
    expect(
      guestTurnItem(item({ type: "link_request", url: "https://vps.example" }), shared),
    ).toBeNull();
    expect(guestTurnItem(item({ type: "machine_from_the_future" }), shared)).toBeNull();
    const message = item({ type: "assistant_message", text: "Done" });
    expect(guestTurnItem(message, shared)).toBe(message);
    const remote = item({ type: "subagent", remoteChild: { label: "VPS" }, prompt: "Check" });
    expect(guestTurnItem(remote, shared)).toEqual(item({ type: "subagent", prompt: "Check" }));
  });

  it("shows that a file changed, never the text of the change", () => {
    const change = { id: "item-1", type: "file_change", fileName: "a.ts" };
    const diffs = { diffStr: "+secret", oldStr: "old", newStr: "secret" };
    for (const status of ["running", "completed", "failed"]) {
      expect(guestTurnItem({ ...change, ...diffs, status }, shared)).toEqual({ ...change, status });
    }
  });

  it("points an inherited fork row at the shared thread, not at the thread it came from", () => {
    const inherited = {
      id: "fork",
      type: "fork",
      threadId: "parent",
      targetThreadId: "elsewhere",
      source: { type: "run", threadId: "earlier", runId: "run-1" },
    };
    expect(guestTurnItem(inherited, shared)).toEqual({
      ...inherited,
      targetThreadId: "shared",
      source: { type: "run", threadId: "shared", runId: "run-1" },
    });
  });
});

describe("other threads and host folders", () => {
  const see = (budget: string, box: string) =>
    `See [Budget](t3-context://v1/thread/${budget}) on [Box](t3-context://v1/environment/${box})`;
  const mention = { kind: "thread", contextId: "thread_other-mention", label: "Budget" };
  const box = { kind: "environment", contextId: "environment_other-env", label: "Box" };
  const withheld = (id: string) =>
    `withheld-${NodeCrypto.createHash("sha256").update(id).digest("hex").slice(0, 32)}`;
  const budgetShown = withheld(mention.contextId);
  const boxShown = withheld(box.contextId);
  const ask = {
    id: "ask",
    type: "user_message",
    threadId: "shared",
    text: see(mention.contextId, box.contextId),
    senderThreadId: "other-sender",
    context: {
      version: 1,
      records: [
        { ...mention, environmentId: "other-env", threadId: "other-mention" },
        { ...box, environmentId: "other-env" },
        { kind: "file", label: "notes.md" },
      ],
    },
  };
  const question = {
    id: "question",
    threadId: "shared",
    text: "The task asks something. Read it with threadId other-child.",
    notification: {
      source: { kind: "delegated_task", taskIds: ["task"], childThreadId: "other-child" },
      outcome: "updated",
      summary: "Delegated task has a question",
    },
  };
  const items = [
    ask,
    { id: "task", type: "subagent", threadId: "shared", childThreadId: "other-child" },
    {
      id: "done",
      type: "notification",
      threadId: "shared",
      source: { kind: "subagent", childThreadId: "other-child" },
    },
    {
      id: "wake",
      type: "notification",
      threadId: "shared",
      source: {
        kind: "monitor",
        pullRequest: { number: 1, section: { text: "Read thread other-pr" } },
        otherPullRequests: [{ number: 2, section: { text: "Read thread other-pr" } }],
      },
    },
    {
      id: "fork",
      type: "fork",
      threadId: "shared",
      targetThreadId: "other-fork",
      source: { type: "run", threadId: "other-source", runId: "run-1" },
    },
    { id: "new", type: "thread_created", threadId: "shared", targetThreadId: "other-new" },
  ];
  const projection = {
    thread: {
      id: "shared",
      worktreePath: "/Users/me/wt",
      lineage: {
        parentThreadId: "other-parent",
        rootThreadId: "other-root",
        relationshipToParent: "fork",
      },
      forkedFrom: { type: "run", threadId: "other-parent", runId: "run-0" },
      issues: [{ title: "other-issue" }],
    },
    runs: [
      {
        id: "run-1",
        sourcePlanRef: { threadId: "other-plan", planId: "plan" },
        workspacePreparation: { type: "existing_worktree", worktreePath: "/Users/me/wt" },
      },
    ],
    messages: [ask, question],
    subagents: [
      {
        id: "task",
        childThreadId: "other-child",
        workflow: {
          runHandles: { transcriptDir: "/Users/me/.claude" },
          phases: [],
          agents: [{ index: 0, label: "Reviewer", childThreadId: "other-agent" }],
        },
      },
    ],
    providerThreads: [
      {
        id: "own",
        appThreadId: "shared",
        pendingBackgroundTasks: [
          {
            kind: "subagent",
            taskId: "t",
            sourceThreadId: "other-src",
            childThreadId: "other-child",
          },
        ],
      },
      {
        id: "child",
        appThreadId: "other-child",
        nativeMetadata: { title: "T", cursorStoreCwd: "/Users/me/store" },
      },
    ],
    providerTurns: [{ id: "turn", nativeThreadRef: { nativeId: "other-session" } }],
    providerSessions: [{ id: "session", status: "ready", cwd: "/Users/me/wt" }],
    checkpointScopes: [{ id: "scope", cwd: "/Users/me/wt" }],
    contextHandoffs: [{ id: "handoff", threadId: "other-parent" }],
    contextTransfers: [{ id: "transfer", sourceThreadId: "other-parent" }],
    turnItems: items,
    visibleTurnItems: items.map((item) => ({ visibility: "local", item })),
  } as unknown as OrchestrationV2ThreadProjection;

  it("stay out of the guest's snapshot, which keeps what the page draws", () => {
    const shared = guestThreadProjection(projection);
    expect(JSON.stringify(shared)).not.toMatch(/other-|Users/);
    expect(shared.visibleTurnItems.map((row) => row.item.id)).toEqual(items.map(({ id }) => id));
    expect(shared.turnItems[0]).toEqual({
      id: "ask",
      type: "user_message",
      threadId: "shared",
      text: see(budgetShown, boxShown),
      context: {
        version: 1,
        records: [
          {
            ...mention,
            contextId: budgetShown,
            environmentId: "withheld",
            threadId: "withheld",
          },
          { ...box, contextId: boxShown, environmentId: "withheld" },
          { kind: "file", label: "notes.md" },
        ],
      },
    });
    expect(shared.messages[1]).toMatchObject({
      text: "Delegated task has a question",
      notification: {
        source: { kind: "delegated_task", taskIds: ["task"] },
        outcome: "updated",
        summary: "Delegated task has a question",
      },
    });
    expect(shared.thread.lineage).toEqual({
      parentThreadId: null,
      rootThreadId: "shared",
      relationshipToParent: "fork",
    });
    expect(shared.providerThreads.map((thread) => thread.appThreadId)).toEqual(["shared", null]);
    expect(shared.providerSessions[0]?.status).toBe("ready");
    expect(shared.subagents[0]?.workflow?.agents[0]?.label).toBe("Reviewer");
  });

  it("stay out of a notice that quotes a message", () => {
    const quote = (message: object) => {
      const event = undeliveredNoticeEvent({
        idAllocator: { derive: { runSignalTurnItem: () => "notice" } },
        run: { id: "run", threadId: "shared", rootNodeId: "node", providerThreadId: null },
        message,
        ordinal: 1,
        now: DateTime.makeUnsafe(0),
      } as unknown as Parameters<typeof undeliveredNoticeEvent>[0]);
      const views = [
        outsideTurnItem(event.payload, null),
        guestTurnItem(event.payload, ThreadId.make("shared")),
      ];
      return views.map((item) => (item?.type === "system_notice" ? item.message : undefined));
    };
    const start = "The agent may not have received this notice:";
    const summary = `${start} "Delegated task has a question"`;
    expect(quote(question)).toEqual([summary, summary]);
    const chips = `${start} "${see(budgetShown, boxShown)}"`;
    expect(quote(ask)).toEqual([chips, chips]);
  });

  it("leaves a reply as the agent wrote it, in the message and its row alike", () => {
    const text = see(mention.contextId, box.contextId);
    const reply = { id: "reply", role: "assistant", text };
    const message = { type: "message.updated", threadId: "shared", payload: reply };
    expect(guestDomainEvent(message as unknown as OrchestrationV2DomainEvent)).toBe(message);
    const row = { id: "reply", type: "assistant_message", text };
    expect(guestTurnItem(row, ThreadId.make("shared"))).toBe(row);
  });

  it("stay out of every live event", () => {
    const records: ReadonlyArray<readonly [string, ReadonlyArray<unknown>]> = [
      ["thread.metadata-updated", [projection.thread]],
      ["thread.issue-synced", [projection.thread]],
      ["run.created", projection.runs],
      ["run.updated", projection.runs],
      ["message.updated", projection.messages],
      ["subagent.updated", projection.subagents],
      ["provider-thread.updated", projection.providerThreads],
      ["provider-turn.updated", projection.providerTurns],
      ["provider-session.attached", projection.providerSessions],
      ["provider-session.updated", projection.providerSessions],
      ["checkpoint-scope.created", projection.checkpointScopes],
      ["context-handoff.updated", projection.contextHandoffs],
      ["context-transfer.created", projection.contextTransfers],
      ["context-transfer.updated", projection.contextTransfers],
      ["turn-item.updated", items],
    ];
    for (const [type, payloads] of records) {
      for (const payload of payloads) {
        const event = { type, threadId: "shared", payload } as OrchestrationV2DomainEvent;
        expect(JSON.stringify(guestDomainEvent(event)), type).not.toMatch(/other-|Users/);
      }
    }
  });

  it("drops the linked sender of a message, which names a thread on another machine", () => {
    const linkedSender = { environmentId: "vps", threadId: "thread-2", title: "Private" };
    const sent = { id: "item-1", type: "user_message", text: "Hi" };
    expect(guestTurnItem({ ...sent, linkedSender }, ThreadId.make("shared"))).toEqual(sent);

    const message = { id: "message-1", text: "Hi" };
    const event = {
      type: "message.updated",
      payload: { ...message, linkedSender },
    } as unknown as OrchestrationV2DomainEvent;
    expect(guestDomainEvent(event)?.payload).toEqual(message);
  });

  it("drops the subagents a reply names, in messages, their items and their events", () => {
    const mention = { version: 1, kind: "mention", contextId: "file", label: "a.ts", path: "a.ts" };
    const own = ThreadId.make("shared");
    const citation = { environmentId: "env", threadId: "t", messageId: "reply", text: "Done" };
    const response = { version: 1, kind: "response", contextId: "reply", label: "Done", citation };
    // The page draws a plain card, so it gets the quoted text and no id.
    const card = {
      ...response,
      contextId: expect.stringMatching(/^withheld-/),
      itemId: "withheld",
      citation: {
        environmentId: "withheld",
        threadId: "withheld",
        messageId: "withheld",
        text: "Done",
      },
    };
    const subagents = [{ threadId: "thread-2", title: "Private", environmentId: "vps" }];
    const withRecords = (...records: ReadonlyArray<object>) => ({
      id: "message-1",
      type: "user_message",
      text: "Hi",
      context: { version: 1, records },
    });
    const sent = withRecords(mention, { ...response, subagents });
    const shown = withRecords(mention, card);
    const plain = withRecords(mention);
    const messageEvent = (payload: object) =>
      ({ type: "message.updated", payload }) as unknown as OrchestrationV2DomainEvent;

    expect(guestTurnItem(sent, own)).toEqual(shown);
    expect(guestTurnItem(plain, own)).toBe(plain);
    expect(guestDomainEvent(messageEvent(sent))?.payload).toEqual(shown);
    const unchanged = messageEvent(plain);
    expect(guestDomainEvent(unchanged)).toBe(unchanged);
    const projection = guestThreadProjection({
      thread: {},
      runs: [],
      messages: [sent, plain],
      subagents: [],
      providerThreads: [],
      providerTurns: [],
      providerSessions: [],
      checkpointScopes: [],
      turnItems: [sent],
      visibleTurnItems: [{ item: sent }],
    } as unknown as OrchestrationV2ThreadProjection);
    expect(projection.messages).toEqual([shown, plain]);
    expect(projection.messages[1]).toBe(plain);
    expect(projection.turnItems).toEqual([shown]);
    expect(projection.visibleTurnItems[0]?.item).toBe(projection.turnItems[0]);
  });
});

describe("a shared session and a link", () => {
  const session = { id: "session", status: "error", cwd: "/work", lastError: "Limit reached" };
  const link = (user: string) => ({ url: `https://${user}git.example/team/app/pull/1` });
  const thread = (user: string) => ({
    id: "shared",
    lineage: { parentThreadId: null, rootThreadId: "shared", relationshipToParent: null },
    pullRequests: [link(user)],
    linkedPullRequest: link(user),
    branchPullRequest: link(user),
  });

  it("are sent in their plain form", () => {
    const shownSession = { ...session, cwd: "withheld", lastError: null };
    const shown = guestThreadProjection({
      thread: thread("a:b@"),
      runs: [],
      messages: [],
      subagents: [],
      providerThreads: [],
      providerTurns: [],
      providerSessions: [session],
      checkpointScopes: [],
      turnItems: [],
      visibleTurnItems: [],
    } as unknown as OrchestrationV2ThreadProjection);
    expect(shown.thread).toMatchObject(thread(""));
    expect(shown.providerSessions).toEqual([shownSession]);
    const event = (type: string, payload: unknown) =>
      guestDomainEvent({ type, threadId: "shared", payload } as OrchestrationV2DomainEvent)
        ?.payload;
    expect(event("provider-session.updated", session)).toEqual(shownSession);
    expect(event("thread.pull-request-link-updated", link("a:b@"))).toEqual(link(""));
  });

  it("show an attached page without its user part and its text as written", () => {
    const text = "curl https://a:b@git.example";
    const ask = (...pageUrls: ReadonlyArray<string>) => ({
      id: "ask",
      type: "user_message",
      text,
      context: {
        version: 1,
        records: pageUrls.map((pageUrl) => ({
          kind: "element",
          contextId: "element-1",
          pageUrl,
          htmlPreview: text,
        })),
      },
    });
    const kept = [
      "https://git.example/@team/app?c=d#e",
      "http://localhost:3000/",
      "",
      "about:blank",
    ];
    const whole = ask(...kept);
    expect(guestTurnItem(whole, ThreadId.make("shared"))).toBe(whole);
    const shown = guestTurnItem(
      ask(
        "https://a:b@git.example/app?c=d",
        "https://a/b@git.example/app",
        "https://a?b@git.example/app",
        "https://a%3Ab%40git.example/app",
      ),
      ThreadId.make("shared"),
    );
    expect(shown).toEqual(ask("https://git.example/app?c=d", "withheld", "withheld", "withheld"));
  });

  it("show the pull request of a wake in plain form, in the message and its row alike", () => {
    const source = (host: string) => ({
      kind: "monitor",
      pullRequest: { host, repository: "team/app", number: 1 },
      otherPullRequests: [{ host, repository: "team/app", number: 2 }],
    });
    const row = (host: string) => ({ id: "wake", type: "notification", source: source(host) });
    expect(guestTurnItem(row("a:b@git.example"), ThreadId.make("shared"))).toEqual(
      row("git.example"),
    );
    const plain = row("git.example");
    expect(outsideTurnItem(plain, null)).toBe(plain);
    const wake = (host: string) =>
      ({
        type: "message.updated",
        threadId: "shared",
        payload: {
          id: "wake",
          text: "Checks passed",
          notification: { summary: "Checks passed", source: source(host) },
        },
      }) as unknown as OrchestrationV2DomainEvent;
    expect(guestDomainEvent(wake("a:b@git.example"))).toEqual(wake("git.example"));
  });

  it("leaves the notice of a usage limit, which the run's own failure carries", () => {
    const failure = { class: "usage_limit", message: "Limit reached", code: null, resetAt: null };
    const at = DateTime.makeUnsafe(0);
    const runs = [
      { id: "run-1", ordinal: 1, status: "failed", rootNodeId: "node", completedAt: at },
      { id: "run-2", ordinal: 2, status: "queued", rootNodeId: null, completedAt: null },
    ] as unknown as ReadonlyArray<OrchestrationV2Run>;
    const item = { id: "e", type: "error", status: "failed", runId: "run-1", nodeId: "node" };
    const items = [
      { ...item, ordinal: 1, updatedAt: at, failure },
    ] as unknown as ReadonlyArray<OrchestrationV2TurnItem>;
    const { lastError } = outsideProviderSession(
      session as unknown as OrchestrationV2ProviderSession,
    );
    expect(usageLimitRunPresentedAsLatest(runs, items, lastError)?.id).toBe("run-1");
  });
});

describe("guestThreadModel", () => {
  const providers = [
    {
      instanceId: "claude-work",
      driver: "claudeAgent",
      models: [
        {
          slug: "claude-opus",
          name: "Claude Opus",
          shortName: "Opus",
          isCustom: false,
          capabilities: null,
        },
      ],
    },
  ] as unknown as Parameters<typeof guestThreadModel>[1];

  it("names the model as the owner's picker does, or by its id when it is not listed", () => {
    const selection = (instanceId: string, model: string) =>
      ({ instanceId, model }) as Parameters<typeof guestThreadModel>[0];
    expect(guestThreadModel(selection("claude-work", "claude-opus"), providers)).toEqual({
      driver: "claudeAgent",
      name: "Claude Opus",
      shortName: "Opus",
    });
    expect(guestThreadModel(selection("removed", "gpt-5"), providers)).toEqual({
      driver: null,
      name: "gpt-5",
    });
  });
});
