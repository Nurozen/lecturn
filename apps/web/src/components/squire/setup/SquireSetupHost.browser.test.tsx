import {
  DEFAULT_SQUIRE_BUDGETS,
  DEFAULT_SQUIRE_COMPANION,
  DEFAULT_SQUIRE_PERMISSIONS,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  SquireId,
  ThreadId,
  type Squire,
} from "@lecturn/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent, type Locator } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../../test/render";

const mocks = vi.hoisted(() => ({
  environmentId: "environment-1",
  squire: null as unknown,
  update: vi.fn(),
}));

vi.mock(import("../../../state/squires"), async (original) => {
  const actual = await original();
  const { Atom, AsyncResult } = await import("effect/reactivity");
  const allowed = Atom.make(true);
  const value = (read: () => unknown) => {
    const atom = Atom.make(read);
    return () => atom;
  };
  const entry = () => ({
    squire: mocks.squire,
    openDecisionCount: 0,
    held: [],
    conflicts: [],
    budget: { steersLeft: 1, threadsLeft: 1 },
    recentActivity: [],
    containerNames: [],
    trackedCount: 0,
  });
  const state = () => ({ lead: null, squires: [entry()], rooms: [] });
  const command = (key: string) => ({ key, permissionAtom: () => allowed });
  return {
    ...actual,
    squireCapableAtom: value(() => true),
    useSquireEnvironments: () => [{ environmentId: mocks.environmentId, state: state() }],
    useSquireEnvironmentState: () => null,
    squireEnvironment: {
      ...actual.squireEnvironment,
      state: value(state),
      entry: value(entry),
      detail: value(() => AsyncResult.success({ squire: mocks.squire })),
      providerSupport: value(() => AsyncResult.initial()),
      rules: value(() => AsyncResult.success({ rules: [] })),
      triggers: value(() => AsyncResult.success({ triggers: [] })),
      create: command("create"),
      update: command("update"),
    },
  } as never;
});
vi.mock(import("../../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((atom: { key?: string }) =>
    atom.key === "update" ? mocks.update : vi.fn()) as never,
}));
vi.mock(import("../../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const config = Atom.make({
    environment: { capabilities: { squire: true } },
    providers: [{ instanceId: "claude", driver: "claudeAgent", enabled: true, models: [] }],
  });
  return {
    ...actual,
    serverEnvironment: { ...actual.serverEnvironment, configValueAtom: () => config },
  } as never;
});
vi.mock(import("../../../state/projects"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const projects = Atom.make([{ id: "project-1", title: "Workspace" }]);
  return {
    ...actual,
    environmentProjects: {
      ...actual.environmentProjects,
      environmentProjectsAtom: () => projects,
    },
  } as never;
});

import { AppRouteModal } from "../../AppRouteModal";
import { SquiresSettings } from "../SquiresSettings";
import { squireSetupDraftForCreate } from "./squireSetup.logic";
import { SquireSetupHost } from "./SquireSetupHost";
import { closeSquireSetup, openSquireSetup } from "./squireSetupStore";

const environmentId = EnvironmentId.make(mocks.environmentId);
const squire: Squire = {
  id: SquireId.make("squire-release"),
  role: "squire",
  name: "Release",
  lifecycle: "ready",
  status: "active",
  homeProjectId: ProjectId.make("project-1"),
  homeThreadId: ThreadId.make("thread-home"),
  providerInstanceId: ProviderInstanceId.make("claude"),
  modelSelection: null,
  summaryModelSelection: null,
  brief: "Watch the release.",
  grants: [],
  events: squireSetupDraftForCreate({ homeProjectId: null, providerInstanceId: null }).events,
  permissions: DEFAULT_SQUIRE_PERMISSIONS,
  budgets: DEFAULT_SQUIRE_BUDGETS,
  undoWindowSeconds: 10,
  companion: DEFAULT_SQUIRE_COMPANION,
  digest: null,
  sweep: null,
  onboardedAt: null,
  automationPausedAt: null,
  revision: 1,
  createdAt: "2026-11-01T09:00:00.000Z",
  updatedAt: "2026-11-01T09:00:00.000Z",
};

async function setup(options: { readonly settings: boolean }): Promise<AsyncDisposable> {
  mocks.squire = squire;
  mocks.update.mockReset().mockResolvedValue({ _tag: "Success", value: {} });
  closeSquireSetup();
  await page.viewport(1280, 800);
  // The host mounts first, as in AppShell.
  return render(
    <>
      <SquireSetupHost />
      {options.settings ? (
        <AppRouteModal label="Settings">
          <SquiresSettings />
        </AppRouteModal>
      ) : null}
    </>,
    { router: "/settings/squires" },
  );
}

const settings = () => page.getByRole("dialog", { name: "Settings", exact: true });
const sheet = (name: string) => page.getByRole("dialog", { name, exact: true });
const save = (name: string) => sheet(name).getByRole("button", { name: "Save", exact: true });

/** A click at the control's centre reaches it, so nothing covers it. */
const expectClickable = (control: Locator) =>
  vi.waitFor(() => {
    const element = control.element();
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    expect(element.contains(hit)).toBe(true);
  });

describe("SquireSetupHost", () => {
  it("opens New Squire over Settings, and Escape closes only the sheet", async () => {
    await using _screen = await setup({ settings: true });

    await page.getByRole("button", { name: "New Squire" }).click();
    await sheet("New Squire").getByRole("textbox", { name: "Name" }).fill("Docs");
    await expect.element(save("New Squire")).toBeEnabled();
    await expectClickable(save("New Squire"));

    await userEvent.keyboard("{Escape}");
    await expect.element(sheet("New Squire")).not.toBeInTheDocument();
    await expect.element(settings()).toHaveAttribute("data-open");
    await expectClickable(page.getByRole("button", { name: "New Squire" }));
  });

  it("opens Edit over Settings, and Save returns there", async () => {
    await using _screen = await setup({ settings: true });

    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await sheet("Release settings").getByRole("textbox", { name: "Name" }).fill("Releases");
    await expectClickable(save("Release settings"));

    await save("Release settings").click();
    expect(mocks.update).toHaveBeenCalledOnce();
    await expect.element(sheet("Release settings")).not.toBeInTheDocument();
    await expect.element(settings()).toHaveAttribute("data-open");
    await expectClickable(page.getByRole("button", { name: "Edit", exact: true }));
  });

  it("opens without Settings, as from the sidebar", async () => {
    await using _screen = await setup({ settings: false });

    await act(() => openSquireSetup({ kind: "create", environmentId }));
    await sheet("New Squire").getByRole("textbox", { name: "Name" }).fill("Docs");
    await expectClickable(save("New Squire"));

    await userEvent.keyboard("{Escape}");
    await expect.element(sheet("New Squire")).not.toBeInTheDocument();
  });
});
