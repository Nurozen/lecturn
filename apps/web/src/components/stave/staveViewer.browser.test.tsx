import { EnvironmentId, ProjectId, type StaveProjectInfo } from "@lecturn/contracts";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({ operate: true, snapshot: null as unknown }));

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (() => state.operate) as never,
}));
const query = vi.hoisted(() => {
  const refresh = () => {};
  return (data: unknown) => ({ data, error: null, isPending: false, refresh });
});
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((atom: unknown) =>
    query(atom === "snapshot" ? state.snapshot : null)) as never,
}));
vi.mock(import("../../state/stave"), async (original) => ({
  ...(await original()),
  useStaveFeatureAvailable: (() => ({
    supported: true,
    available: true,
    status: query({
      pendingCleanups: [
        {
          projectId: "alpha",
          workspaceRoot: "/alpha",
          spaceId: "alpha",
          manifestCreatedAt: "2026-12-01T00:00:00.000Z",
          disposition: "refused",
          refusalCode: "dirty_worktrees",
          refusalMessage: null,
        },
      ],
    }),
  })) as never,
  useStaveStatus: (() => ({ ...query(null), supported: true })) as never,
  useStaveSagaStatus: (() => query({ members: [], notes: [] })) as never,
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  usePrimarySettings: (() => ({
    stave: { lifecycle: { onProjectDelete: "archive", deleteMemory: "keep" } },
  })) as never,
}));
vi.mock(import("../../state/sagaWorkbench"), async (original) => ({
  ...(await original()),
  sagaWorkbenchSnapshot: (() => "snapshot") as never,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: (() => "local") as never,
  useEnvironment: (() => ({ connection: { phase: "connected" } })) as never,
}));

import { render } from "../../../test/render";
import { StavePendingCleanups } from "../settings/StavePendingCleanups";
import { SagaWorkbenchPage } from "./SagaWorkbenchPage";
import { StaveSagaActions } from "./StaveSagaActions";
import { StaveSpaceActions } from "./StaveSpaceActions";

const environmentId = EnvironmentId.make("local");
const createdAt = "2026-12-01T00:00:00.000Z";
const space = (fields: object = {}) =>
  ({
    kind: "space",
    spaceId: "alpha",
    state: "live",
    createdAt,
    repos: [{ name: "repo", mode: "edit", path: "repo" }],
    memories: [],
    ...fields,
  }) as unknown as StaveProjectInfo;
const saga = (state = "live") => space({ kind: "saga", isSaga: true, spaceId: "saga", state });
const workflow = (id: string) => ({
  identity: { projectId: ProjectId.make(id), workspaceRoot: `/${id}`, spaceId: id, createdAt },
  revision: 1,
  stage: "accept",
  accepted: { at: createdAt, subject: "Ada", requirements: [] },
  completedAt: null,
  summary: null,
});

/** The commands on screen that can be clicked, by name. */
const enabled = () =>
  [...document.querySelectorAll<HTMLButtonElement>("button:enabled, input:enabled")].map(
    (element) =>
      element.getAttribute("aria-label") ??
      element.closest("label")?.textContent ??
      element.textContent,
  );

function setup() {
  state.operate = true;
  const own = workflow("saga");
  const member = workflow("alpha");
  state.snapshot = {
    identity: own.identity,
    workflow: own,
    members: [
      { id: "alpha", after: [], state: "live", identity: member.identity, workflow: member },
    ],
  };
}

const views = [
  {
    name: "a space's settings",
    ui: () => (
      <StaveSpaceActions
        environmentId={environmentId}
        workspaceRoot="/alpha"
        stave={space()}
        onFinished={() => {}}
      />
    ),
    commands: ["Add repo", "Sync", "Retarget", "Archive space", "Destroy space"],
  },
  {
    name: "a saga's settings",
    ui: () => <StaveSagaActions environmentId={environmentId} sagaRoot="/saga" stave={saga()} />,
    commands: [
      "Create member",
      "Adopt existing space",
      "Sync saga",
      "Archive saga",
      "Destroy saga",
    ],
  },
  {
    name: "an archived saga's settings",
    ui: () => (
      <StaveSagaActions environmentId={environmentId} sagaRoot="/saga" stave={saga("archived")} />
    ),
    commands: ["Restore saga"],
  },
  {
    name: "the pending cleanups",
    ui: () => <StavePendingCleanups />,
    commands: ["Retry cleanup", "Review forced cleanup", "Dismiss"],
  },
  {
    name: "the saga board",
    ui: () => (
      <SagaWorkbenchPage
        environmentId={environmentId}
        projectId={ProjectId.make("saga")}
        search={{ view: "board", member: "alpha" }}
      />
    ),
    commands: [
      "Pin alpha stage",
      "Update summary & inferred stage",
      "Automatically infer stage",
      "Pin this stage",
      "Verify CI & merge; complete",
    ],
  },
];

it.each(views)("offers a viewer none of the commands of $name", async ({ ui, commands }) => {
  setup();
  {
    await using _screen = await render(ui());
    await expect.poll(enabled).toEqual(expect.arrayContaining(commands));
  }
  state.operate = false;
  await using _screen = await render(ui());
  expect(enabled().filter((command) => commands.includes(command ?? ""))).toEqual([]);
});
