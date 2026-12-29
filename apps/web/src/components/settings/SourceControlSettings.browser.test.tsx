import { EnvironmentId } from "@lecturn/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({ issues: undefined as boolean | undefined }));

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
    data: null,
    error: null,
    isPending: false,
    refresh: () => {},
  })) as never,
}));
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

it.each([
  ["asks a server that has issues for its trackers", true, 1],
  ["does not ask an older server, which would answer with an error", undefined, 0],
])("%s", async (_, issues, count) => {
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
