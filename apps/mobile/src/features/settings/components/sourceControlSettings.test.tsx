import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import * as Option from "effect/Option";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const { Children, mocks } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => children,
  mocks: { discovery: null as unknown },
}));

vi.mock("react-native", () => ({
  Linking: {},
  Platform: { OS: "ios" },
  Pressable: Children,
  View: Children,
}));
vi.mock("react-native-svg", () => ({ default: () => null, Path: () => null }));
vi.mock("uniwind", () => ({ withUniwind: (component: unknown) => component }));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({}) }));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => true }));
vi.mock("../../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../../components/ui/AppText", () => ({ AppText: Children }));
vi.mock("../../../components/ui/Button", () => ({ Button: () => null }));
vi.mock("../../../components/ui/Menu", () => ({ Menu: Children }));
vi.mock("../../../components/ui/SecretTextInput", () => ({ SecretTextInput: () => null }));
vi.mock("../../connection/ConnectionFormField", () => ({ ConnectionFormField: () => null }));
vi.mock("../../projects/SourceControlIcon", () => ({ SourceControlIcon: () => null }));
vi.mock("./SettingsSection", () => ({ SettingsSection: Children }));
vi.mock("./SettingsRow", () => ({
  SettingsRow: (props: { label: string }) => <p>{props.label}</p>,
}));
vi.mock("./SettingsProviderRow", () => ({
  SettingsProviderRow: (props: { label: string; toggle?: { value: boolean } }) => (
    <button role="switch" aria-label={props.label} aria-checked={props.toggle?.value} />
  ),
}));
vi.mock("../../../state/entities", () => ({
  useProjects: () => [
    { id: "listed", title: "Listed project", environmentId: "local" },
    { id: "archived", title: "Archived space", environmentId: "local" },
  ],
  useListedProjects: () => [{ id: "listed", title: "Listed project", environmentId: "local" }],
}));
vi.mock("../../../state/issueTrackers", () => ({ issueTrackerEnvironment: {} }));
vi.mock("../../../state/server", () => ({
  serverEnvironment: { updateSettings: { permissionAtom: () => null } },
}));
vi.mock("../../../state/sourceControl", () => ({
  sourceControlEnvironment: { discovery: () => null },
}));
vi.mock("../../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: mocks.discovery, error: null, refresh: () => {} }),
}));
vi.mock("../../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));

import { IssueTrackerProjectRows } from "./IssueTrackerSection";
import { SourceControlProvidersSection } from "./SourceControlProvidersSection";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

const provider = (kind: string, label: string, auth: string) => ({
  kind,
  label,
  status: "available",
  installHint: "",
  version: Option.none(),
  auth: { status: auth, account: Option.none(), detail: Option.none() },
});

it("shows a host whose sign-in is unknown as offered, like the project pickers", () => {
  mocks.discovery = {
    sourceControlProviders: [
      provider("gitlab", "GitLab", "unknown"),
      provider("bitbucket", "Bitbucket", "unauthenticated"),
    ],
  };
  const environment = { environmentId: "local", serverConfig: { settings: {} } };
  act(() =>
    root.render(
      <SourceControlProvidersSection environments={[environment as never]} canWrite={() => true} />,
    ),
  );
  const checked = (label: string) =>
    container.querySelector(`[aria-label="${label}"]`)?.getAttribute("aria-checked");
  expect(checked("GitLab")).toBe("true");
  expect(checked("Bitbucket")).toBe("false");
});

it("binds a tracker to listed projects only", () => {
  act(() =>
    root.render(
      <IssueTrackerProjectRows
        environmentId={"local" as never}
        tracker={
          { tracker: "linear", displayName: "Linear", scopeNoun: "team", scopes: [] } as never
        }
        bindings={{}}
        refreshing={false}
        refreshFailed={false}
        disabled={false}
      />,
    ),
  );
  expect(container.textContent).toContain("Listed project");
  expect(container.textContent).not.toContain("Archived space");
});
