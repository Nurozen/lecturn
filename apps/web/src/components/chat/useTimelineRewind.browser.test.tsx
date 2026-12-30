import { scopedThreadKey, scopeThreadRef } from "@lecturn/client-runtime/environment";
import { EnvironmentId, MessageId, ThreadId } from "@lecturn/contracts";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  requests: [] as unknown[],
  answer: { removedPaths: [], truncated: false } as Record<string, unknown>,
}));

vi.mock(import("../../localApi"), async (importOriginal) => ({
  ...(await importOriginal()),
  readLocalApi: (() => ({})) as never,
}));
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  readEnvironmentScope: (() => true) as never,
}));
vi.mock(import("../../state/query"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentQuery: (() => ({ data: null })) as never,
}));
vi.mock(import("../../hooks/useForkThread"), async (importOriginal) => ({
  ...(await importOriginal()),
  useForkThread: (() => ({})) as never,
}));
vi.mock(import("../../state/use-atom-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAtomCommand: (() => async (request: unknown) => {
    state.requests.push(request);
    return AsyncResult.success(state.answer);
  }) as never,
}));

import { render } from "../../../test/render";
import { useTimelineRewind } from "./useTimelineRewind";

const environmentId = EnvironmentId.make("environment:test");
const threadRef = scopeThreadRef(environmentId, ThreadId.make("thread-1"));
const messageId = MessageId.make("message-1");

const checkpoint = (input: Record<string, unknown>) => ({
  runId: null,
  appRunOrdinal: null,
  ordinalWithinScope: 0,
  status: "ready",
  ...input,
});

// A task folder with two repositories that share a folder name.
const projection = (own: Record<string, unknown> | null) => ({
  runs: [],
  checkpointScopes: [
    { id: "own", cwd: "/work/task" },
    { id: "api", cwd: "/work/task/api", repositoryPath: "/src/api" },
    { id: "other-api", cwd: "/work/other/api", repositoryPath: "/src/other/api" },
  ],
  checkpoints: [
    ...(own === null ? [] : [checkpoint({ id: "own-0", scopeId: "own", ...own })]),
    checkpoint({ id: "api-0", scopeId: "api" }),
    checkpoint({ id: "other-api-0", scopeId: "other-api" }),
  ],
});

function Harness(props: { readonly serverProjection: unknown }) {
  const { onRevertTimelineTurnStable, pendingRevert } = useTimelineRewind({
    environmentId,
    routeThreadRef: threadRef,
    routeThreadKey: scopedThreadKey(threadRef),
    serverProjection: props.serverProjection,
    activeThread: { id: threadRef.threadId, environmentId, worktreePath: "/work/task" },
    activeThreadRef: threadRef,
    timelineMessages: [{ id: messageId, role: "user", text: "Try again" }],
    phase: "ready",
    supportsConversationRollback: true,
    setThreadError: () => {},
  } as never);
  return (
    <>
      <button type="button" onClick={() => onRevertTimelineTurnStable(0, messageId)}>
        Edit
      </button>
      <output>{JSON.stringify(pendingRevert)}</output>
    </>
  );
}

async function openDialog(serverProjection: unknown, answer: Record<string, unknown>) {
  state.requests = [];
  state.answer = answer;
  const screen = await render(<Harness serverProjection={serverProjection} />);
  const shown = () => JSON.parse(screen.container.querySelector("output")!.textContent!);
  await screen.getByRole("button", { name: "Edit" }).click();
  await vi.waitFor(() => expect(shown()).not.toBeNull());
  return { shown, [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose]() };
}

// Lecturn: the server answers for every folder at once; asking per repository names files twice.
it.each(["ready", "missing"])(
  "asks once for the files a rewind deletes and shows them as sent (%s snapshot)",
  async (status) => {
    const answer = {
      removedPaths: ["new.txt", "api/new.txt", "../other/api/new.txt"],
      keptPaths: ["api/.env"],
      truncated: true,
    };
    await using dialog = await openDialog(projection({ status }), answer);
    await vi.waitFor(() =>
      expect(dialog.shown()).toMatchObject({
        removedPaths: answer.removedPaths,
        keptPaths: answer.keptPaths,
        removedTruncated: true,
      }),
    );
    expect(state.requests).toEqual([
      {
        environmentId,
        input: { threadId: threadRef.threadId, scopeId: "own", checkpointId: "own-0" },
      },
    ]);
  },
);

it("asks nothing when the thread has no snapshot to rewind to", async () => {
  await using dialog = await openDialog(projection(null), {
    removedPaths: ["api/new.txt"],
    truncated: false,
  });
  expect(dialog.shown()).toMatchObject({ removedPaths: [] });
  expect(state.requests).toEqual([]);
});
