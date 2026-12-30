import { EnvironmentId, MessageId, ProjectId, ThreadId, ThreadNoteId } from "@lecturn/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({ operate: true, notes: [] as unknown[] }));

vi.mock(import("../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (() => state.operate) as never,
}));
vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  useThreadShell: (() => ({ projectId: "project", title: "Thread" })) as never,
  useThreadProjection: (() => null) as never,
  useServerConfigs: (() =>
    new Map([["local", { environment: { capabilities: { threadNotes: true } } }]])) as never,
}));
vi.mock(import("../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: { notes: state.notes },
    error: null,
    isPending: false,
    refresh: () => {},
  })) as never,
}));

import { render } from "../../test/render";
import { NotesPanel } from "./NotesPanel";

const threadRef = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("thread") };

it("lets a viewer read and copy notes without changing them", async () => {
  state.notes = [
    {
      id: ThreadNoteId.make("note"),
      projectId: ProjectId.make("project"),
      threadId: threadRef.threadId,
      messageId: MessageId.make("message"),
      messageRole: "assistant",
      text: "The quoted text",
      comment: null,
      start: 0,
      end: 15,
      prefix: "",
      suffix: "",
      threadTitle: "Thread",
      anchorState: "ok",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
  ];
  const copy = page.getByRole("button", { name: "Copy note" });
  const changes = [
    page.getByRole("button", { name: "Edit comment" }),
    page.getByRole("button", { name: "Delete note" }),
  ];
  {
    await using _screen = await render(<NotesPanel threadRef={threadRef} />);
    for (const change of changes) await expect.element(change).toBeVisible();
  }
  state.operate = false;
  await using _screen = await render(<NotesPanel threadRef={threadRef} />);
  await expect.element(copy).toBeVisible();
  for (const change of changes) await expect.element(change).not.toBeInTheDocument();
});
