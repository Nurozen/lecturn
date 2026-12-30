import {
  EnvironmentId,
  RunId,
  type SquireCard,
  SquireCardId,
  type SquireCardRow,
  SquireId,
  ThreadId,
} from "@lecturn/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../../test/render";
import { SquireApprovalRow } from "./SquireApprovalRow";

const harness = vi.hoisted(() => ({ card: null as unknown }));

vi.mock("../../../state/query", async (original) => ({
  ...(await original<object>()),
  useEnvironmentQuery: () => ({ data: { card: harness.card }, error: null, isPending: false }),
}));

const row = {
  id: SquireCardId.make("card-1"),
  title: "npm publish",
  kind: "question",
  status: "open",
  squireId: SquireId.make("sq-1"),
  ownerSquireId: SquireId.make("sq-1"),
  targetThreadId: ThreadId.make("thread-1"),
  projectId: null,
  ruleId: null,
  steerKind: null,
  openedAt: "2026-12-01T10:01:00.000Z",
  createdAt: "2026-12-01T10:00:00.000Z",
};

const show = (reason?: string) => {
  harness.card = {
    ...row,
    why: "",
    evidence: {},
    trigger: { runId: RunId.make("run-1"), requestId: "req-1" },
    timeline: [],
    resolution: null,
    payload: {
      type: "question",
      threadId: row.targetThreadId,
      requestKind: "runtime",
      requestId: "req-1",
      question: "npm publish\ncwd /work/api",
      options: [],
      request: { type: "approval", canRespond: true },
      ...(reason === undefined ? {} : { reason }),
    },
  } as unknown as SquireCard;
  return render(
    <SquireApprovalRow
      environmentId={EnvironmentId.make("env-1")}
      viewSquireId={row.squireId}
      entry={{ row: row as unknown as SquireCardRow, phase: "open", outcome: null } as never}
    />,
  );
};

describe("SquireApprovalRow", () => {
  it("shows an approval's operation and why the agent asks", async () => {
    await using screen = await show("Publishing needs the registry.");
    await expect.element(screen.getByText("npm publish cwd /work/api")).toBeVisible();
    await expect.element(screen.getByText("Publishing needs the registry.")).toBeVisible();
  });

  it("shows the operation alone when no reason came", async () => {
    await using screen = await show();
    await expect.element(screen.getByText("npm publish cwd /work/api")).toBeVisible();
    expect(screen.container.querySelectorAll("p.whitespace-pre-wrap")).toHaveLength(1);
  });
});
