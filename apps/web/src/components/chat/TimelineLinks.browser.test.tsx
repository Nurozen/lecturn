import "~/index.css";

import { scopeProjectRef } from "@lecturn/client-runtime/environment";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ScheduledTaskId,
  ThreadId,
} from "@lecturn/contracts";
import { formatThreadLink } from "@lecturn/shared/threadLinks";
import type { LegendListRef } from "@legendapp/list/react";
import { createRef, type ComponentProps, type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";

// "sibling" is in the embedded project, "elsewhere" is not.
vi.mock(import("~/state/entities"), async (original) => {
  const thread = (id: string, projectId: string, title: string) => ({
    environmentId: "environment-local",
    id,
    projectId,
    title,
    archivedAt: null,
    deletedAt: null,
    lineage: {},
  });
  const shells: Record<string, object> = {
    sibling: thread("sibling", "project-1", "Sibling thread"),
    elsewhere: thread("elsewhere", "project-2", "Elsewhere thread"),
  };
  const shellOf = ((ref: { threadId: string } | null) =>
    (ref && shells[ref.threadId]) ?? null) as never;
  return { ...(await original()), useThreadShell: shellOf, useQuietThreadShell: shellOf };
});

import { EmbedPresentationContext } from "../../embed/EmbedPresentationContext";
import { MessagesTimeline } from "./MessagesTimeline";

type Entry = ComponentProps<typeof MessagesTimeline>["timelineEntries"][number];

const environmentId = EnvironmentId.make("environment-local");
const runId = RunId.make("run-1");
const at = (seconds: number) => new Date(Date.UTC(2026, 11, 1, 10, 0, seconds)).toISOString();

const message = (id: string, seconds: number, fields: object) =>
  ({
    id: `entry-${id}`,
    kind: "message",
    createdAt: at(seconds),
    message: {
      id: MessageId.make(id),
      runId,
      createdAt: at(seconds),
      updatedAt: at(seconds),
      streaming: false,
      ...fields,
    },
  }) as Entry;

const threadRead = (threadId: string, seconds: number) =>
  ({
    id: `read-${threadId}`,
    kind: "work",
    createdAt: at(seconds),
    entry: {
      id: `read-${threadId}`,
      createdAt: at(seconds),
      runId,
      label: "Read a Lecturn thread",
      toolTitle: "Read a Lecturn thread",
      tone: "tool",
      itemType: "dynamic_tool",
      toolLifecycleStatus: "completed",
      structuredPayload: {
        type: "dynamic_tool",
        toolName: "mcp__lecturn__lecturn_thread_read",
        input: { threadId },
      },
    },
  }) as Entry;

const link = (threadId: string, label: string) =>
  formatThreadLink({ environmentId, threadId: ThreadId.make(threadId) }, label);

const entries = [
  message("automation", 0, {
    role: "user",
    text: "Nightly check.\nFollow the runbook.",
    createdBy: "agent",
    scheduledTaskId: ScheduledTaskId.make("task-1"),
  }),
  threadRead("sibling", 2),
  threadRead("elsewhere", 4),
  message("reply", 9, {
    role: "assistant",
    text: `See ${link("sibling", "one")} and ${link("elsewhere", "two")}.`,
  }),
];

// Each view gets its own thread, since the timeline remembers which folds a thread has open.
const timeline = (threadId: string, timelineEntries = entries) => (
  <MessagesTimeline
    isWorking={false}
    emptyPlaceholderInset={0}
    listRef={createRef<LegendListRef | null>()}
    latestRun={{ runId, status: "completed", startedAt: at(0), completedAt: at(9) }}
    turnDiffSummaries={[]}
    runs={[]}
    routeThreadKey={`environment-local:${threadId}`}
    onOpenThread={() => {}}
    supportsConversationRollback={false}
    onRevertToTurnCount={() => {}}
    isRevertingCheckpoint={false}
    onImageExpand={() => {}}
    activeThreadEnvironmentId={environmentId}
    markdownCwd={undefined}
    resolvedTheme="light"
    timestampFormat="locale"
    workspaceRoot={undefined}
    anchorMessageId={null}
    onAnchorReady={() => {}}
    onAnchorSizeChanged={() => {}}
    contentInsetEndAdjustment={0}
    liveFollowEnabled
    onIsAtEndChange={() => {}}
    timelineEntries={timelineEntries}
  />
);

// The automation's text, a finished turn's work, then the two reads grouped inside it.
const FOLDS = [/Nightly check/, "Worked for 9s", /^Read 2 threads/];

/** Every link of the timeline with `folds` open, and the text a reader sees. */
async function linksIn(ui: ReactNode, folds: ReadonlyArray<string | RegExp> = FOLDS) {
  const container = document.createElement("div");
  container.style.cssText = "height: 900px; width: 900px; display: flex; flex-direction: column;";
  await using _screen = await render(ui, { container });
  await expect.element(page.getByText("Elsewhere thread").first()).toBeVisible();
  for (const name of folds) await page.getByRole("button", { name }).click();
  await expect.element(page.getByText(/Follow the runbook/)).toBeVisible();
  await expect.element(page.getByText("Elsewhere thread").nth(1)).toBeVisible();
  return {
    links: [...container.querySelectorAll("a")].map((a) => a.getAttribute("href")?.split("?")[0]),
    text: container.textContent ?? "",
  };
}

const APP_LINKS = [
  "/settings/scheduled-tasks",
  "/environment-local/sibling",
  "/environment-local/elsewhere",
  "/environment-local/sibling",
  "/environment-local/elsewhere",
];

it("links the timeline's threads and automation in the app", async () => {
  expect((await linksIn(timeline("in-app"))).links).toEqual(APP_LINKS);
});

it("keeps the timeline's links inside the embedded project", async () => {
  const projectRef = scopeProjectRef(environmentId, ProjectId.make("project-1"));
  const { links, text } = await linksIn(
    <EmbedPresentationContext value={{ projectRef }}>
      {timeline("in-embed")}
    </EmbedPresentationContext>,
    // The embed keeps the latest turn\'s work open.
    [/Nightly check/],
  );
  const inside = "/embed/environment-local/project-1/sibling";
  expect(links).toEqual([inside, inside]);
  expect(text.match(/Elsewhere thread/g)).toHaveLength(2);
});

function visitGuestPage() {
  const previous = `${window.location.pathname}${window.location.search}`;
  window.history.replaceState(window.history.state, "", "/guest?share=share-1");
  return {
    [Symbol.dispose]: () => window.history.replaceState(window.history.state, "", previous),
  };
}

it("shows the timeline's threads as plain text to a guest", async () => {
  using _page = visitGuestPage();
  const { links, text } = await linksIn(timeline("for-guest"));
  expect(links).toEqual([]);
  expect(text.match(/(Sibling|Elsewhere) thread/g)).toHaveLength(4);
});

/** How many of two agents' messages, from a thread in the project and one outside, offer it. */
async function openThreadButtons(view: string, wrap = (ui: ReactNode) => ui) {
  const sent = ["sibling", "elsewhere"].map((sender, index) =>
    message(`from-${sender}`, index, {
      role: "user",
      text: `Report\nFrom ${sender}.`,
      createdBy: "agent",
      senderThreadId: ThreadId.make(sender),
    }),
  );
  const container = document.createElement("div");
  container.style.cssText = "height: 900px; width: 900px; display: flex; flex-direction: column;";
  await using _screen = await render(wrap(timeline(view, sent)), { container });
  await page.getByRole("button", { name: /Sibling thread/ }).click();
  await page.getByRole("button", { name: /Elsewhere thread/ }).click();
  await expect.element(page.getByText(/From sibling/)).toBeVisible();
  await expect.element(page.getByText(/From elsewhere/)).toBeVisible();
  return page.getByRole("button", { name: "Open thread" }).elements().length;
}

it("offers to open a message's sender only where that thread opens", async () => {
  const projectRef = scopeProjectRef(environmentId, ProjectId.make("project-1"));
  expect(await openThreadButtons("senders-app")).toBe(2);
  expect(
    await openThreadButtons("senders-embed", (ui) => (
      <EmbedPresentationContext value={{ projectRef }}>{ui}</EmbedPresentationContext>
    )),
  ).toBe(1);
  using _page = visitGuestPage();
  expect(await openThreadButtons("senders-guest")).toBe(0);
});
