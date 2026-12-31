import { EnvironmentId } from "@lecturn/contracts";
import * as Option from "effect/Option";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  issues: undefined as boolean | undefined,
  discovery: null as unknown,
  canUpdateSettings: true,
}));

vi.mock(import("./SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useSettingsScope: (() => ({
    scope: { kind: "environment", environmentIds: ["local"] },
    environment: {
      environmentId: "local",
      label: "Local",
      connection: { phase: "connected" },
      serverConfig: { settings: {}, environment: { capabilities: { issues: state.issues } } },
    },
    connectedEnvironments: [],
  })) as never,
}));
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: state.discovery,
    error: null,
    isPending: false,
    refresh: () => {},
  })) as never,
}));
vi.mock(import("../../state/server"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const { serverEnvironment, ...rest } = await original();
  const permissionAtom = Atom.make(() => state.canUpdateSettings);
  return {
    ...rest,
    serverEnvironment: {
      ...serverEnvironment,
      updateSettings: { ...serverEnvironment.updateSettings, permissionAtom: () => permissionAtom },
    },
  };
});
vi.mock(import("./ProjectDefaultsSettings"), async (original) => ({
  ...(await original()),
  ProjectDefaultsSettings: () => <p>Project defaults</p>,
}));
vi.mock(import("./SourceControlWritingSettings"), async (original) => ({
  ...(await original()),
  SourceControlWritingSettingsSection: () => <p>Writing style</p>,
}));
vi.mock(import("./IssueTrackerSettings"), () => ({
  IssueTrackerSettings: ({ environmentId }) => <p>Issue trackers of {environmentId}</p>,
}));

import { render } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { SourceControlSettingsPanel } from "./SourceControlSettings";

function setup() {
  state.issues = undefined;
  state.discovery = null;
  state.canUpdateSettings = true;
}

it("shows a viewer the host's credential forms without accepting input", async () => {
  setup();
  state.discovery = {
    versionControlSystems: [],
    sourceControlProviders: [
      {
        kind: "github",
        label: "GitHub",
        status: "missing",
        version: Option.none(),
        installHint: "Install it",
        detail: Option.none(),
        auth: {
          status: "unauthenticated",
          account: Option.none(),
          host: Option.none(),
          detail: Option.none(),
        },
      },
    ],
  };
  const host = page.getByRole("textbox", { name: "Host" });
  const settings = (
    <AppAtomRegistryProvider>
      <SourceControlSettingsPanel />
    </AppAtomRegistryProvider>
  );
  {
    await using _screen = await render(settings);
    await page.getByRole("button", { name: /GitHub/ }).click();
    await expect.element(host).toBeEnabled();
  }
  state.canUpdateSettings = false;
  await using _screen = await render(settings);
  await page.getByRole("button", { name: /GitHub/ }).click();
  await expect.element(host).toBeDisabled();
});

it.each([
  ["asks a server that has issues for its trackers", true, 1],
  ["does not ask an older server, which would answer with an error", undefined, 0],
])("%s", async (_, issues, count) => {
  setup();
  state.issues = issues;
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <SourceControlSettingsPanel />
    </AppAtomRegistryProvider>,
  );
  await expect.element(page.getByText("Writing style")).toBeVisible();
  expect(
    page.getByText(`Issue trackers of ${EnvironmentId.make("local")}`).elements(),
  ).toHaveLength(count);
});
