import {
  EnvironmentId,
  RunId,
  type SquireCard,
  SquireCardId,
  type SquireCardRow,
  SquireId,
  ThreadId,
} from "@lecturn/contracts";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({ card: null as unknown }));

vi.mock("react-native", () => ({
  Pressable: (props: { readonly children?: ReactNode }) => <div>{props.children}</div>,
  View: (props: { readonly children?: ReactNode }) => <div>{props.children}</div>,
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => new Set() }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: (props: { readonly children?: ReactNode }) => <p>{props.children}</p>,
}));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "uuid" }));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: { update: () => {} } }));
vi.mock("../../state/entities", () => ({
  useEnvironmentServerConfig: () => null,
  useProject: () => null,
  useQuietThreadShell: () => null,
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: { card: harness.card }, error: null }),
}));
vi.mock("../../state/squire", () => ({
  squireEnvironment: { item: () => ({}), ruleCreate: { permissionAtom: () => ({}) } },
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../../state/use-composer-drafts", () => ({
  getComposerDraftSnapshot: () => ({ text: "" }),
  setComposerDraftText: () => {},
}));
vi.mock("../threads/RequestActionButton", () => ({ RequestActionButton: () => null }));
vi.mock("../layout/workspace/useOpenThreadOverPage", () => ({
  useOpenThreadOverPage: () => vi.fn(),
}));
vi.mock("./SquireEvidence", () => ({
  SquireCiEvidence: () => null,
  SquireControlEvidence: () => null,
  SquireEvidenceMeta: () => null,
  SquireProposalEvidence: () => null,
  SquireSectionLabel: () => null,
}));
vi.mock("./squireApprovalState", () => ({
  squireSavedRuleCardsAtom: {},
  useSquireItemsAct: () => ({ canAct: true, run: vi.fn() }),
  useSquireMarkOpened: () => {},
}));
vi.mock("./SquireQuestionAnswer", () => ({ SquireQuestionAnswer: () => null }));

import { SquireApprovalRow } from "./SquireApprovalRow";

const base = {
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
  openedAt: null,
  createdAt: "2026-12-01T10:00:00.000Z",
  why: "",
  evidence: {},
  trigger: { runId: RunId.make("run-1"), requestId: "req-1" },
  timeline: [],
  resolution: null,
};

const shown = (reason?: string) => {
  harness.card = {
    ...base,
    payload: {
      type: "question",
      threadId: base.targetThreadId,
      requestKind: "runtime",
      requestId: "req-1",
      question: "npm publish\ncwd /work/api",
      options: [],
      request: { type: "approval", canRespond: true },
      ...(reason === undefined ? {} : { reason }),
    },
  } as unknown as SquireCard;
  return renderToStaticMarkup(
    <SquireApprovalRow
      environmentId={EnvironmentId.make("env-1")}
      entry={{ row: base as unknown as SquireCardRow, phase: "open", outcome: null } as never}
    />,
  );
};

describe("SquireApprovalRow", () => {
  it("shows an approval's operation and why the agent asks", () => {
    const markup = shown("Publishing needs the registry.");
    expect(markup).toContain("npm publish\ncwd /work/api");
    expect(markup).toContain("Publishing needs the registry.");
  });

  it("shows the operation alone when no reason came", () => {
    expect(shown()).toContain("npm publish\ncwd /work/api");
  });
});
