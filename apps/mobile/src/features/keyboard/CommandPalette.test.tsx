import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@lecturn/client-runtime/state/shell";
import { scopedProjectKey, scopedThreadKey } from "@lecturn/client-runtime/environment";
import {
  AppId,
  AuthTerminalReadScope,
  EnvironmentId,
  ProjectId,
  SquireId,
  ThreadId,
} from "@lecturn/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { loadStubbedModule, renderStubbed, stubbed } from "../../lib/stubbedModules.test-support";
import * as ListedEntities from "../../state/listed-entities";
import { makeThreadShellFixture } from "../../test-fixtures";
import * as ThreadRouteControls from "../threads/threadRouteControls";
import type { CommandPaletteItem } from "./commandPaletteItems";
import type { HardwareKeyboardCommand } from "./hardwareKeyboardCommands";
import * as ThreadPageCommands from "./threadPageCommands";

const environmentId = EnvironmentId.make("mac");
const project = (id: string, fields: Partial<EnvironmentProject> = {}): EnvironmentProject => ({
  environmentId,
  id: ProjectId.make(id),
  title: id,
  workspaceRoot: `/work/${id}`,
  repositoryIdentity: null,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-06-01T00:00:00.000Z",
  updatedAt: "2026-06-01T00:00:00.000Z",
  ...fields,
});
const plain = project("plain");
const app = project("rocket", {
  appBinding: { appId: AppId.make("com.example.rocket"), workspaceRoot: "/work/rocket" },
});
const archivedSpace = project("space", {
  stave: { spaceId: "space", isSaga: false, state: "archived", repos: [], memories: [] },
});
const thread = (
  id: string,
  owner: EnvironmentProject,
  fields: Partial<EnvironmentThreadShell> = {},
) =>
  makeThreadShellFixture({
    environmentId,
    id: ThreadId.make(id),
    projectId: owner.id,
    title: id,
    ...fields,
  });

const state = {
  projects: [plain, app, archivedSpace],
  threads: [thread("t-plain", plain), thread("t-app", app), thread("t-space", archivedSpace)],
  active: null as EnvironmentThreadShell | null,
  scopes: new Set<string>([AuthTerminalReadScope]),
};
beforeEach(() => {
  state.active = null;
  state.scopes = new Set([AuthTerminalReadScope]);
});

const entities = stubbed({
  useProjects: () => state.projects,
  useSearchableThreadShells: () =>
    ListedEntities.searchableThreadShells(state.projects, state.threads),
  useVisibleThreadShells: () => state.threads,
  useDelegatedUnderParent: () => new Set(),
  useThreadShell: () => state.active,
  useServerConfigs: () => new Map(),
  useProject: () => null,
  useEnvironmentServerConfig: () => ({ environment: { capabilities: { squire: true } } }),
});
const { useThreadPageCommands } = loadStubbedModule({
  file: "src/features/keyboard/useThreadPageCommands.ts",
  modules: {
    "@lecturn/contracts": { AuthTerminalReadScope, AuthTerminalOperateScope: "terminal:operate" },
    "../../state/entities": entities,
    "../../state/session": {
      useEnvironmentScope: (_: unknown, scope: string) => state.scopes.has(scope),
    },
    "../threads/threadRouteControls": ThreadRouteControls,
    "./threadPageCommands": ThreadPageCommands,
  },
});
const shared = {
  "@lecturn/client-runtime/state/threads": { isShownUnderParent: () => false },
  "../../lib/scopedEntities": {
    scopedProjectKey: (environment: EnvironmentId, projectId: ProjectId) =>
      scopedProjectKey({ environmentId: environment, projectId }),
    scopedThreadKey: (environment: EnvironmentId, threadId: ThreadId) =>
      scopedThreadKey({ environmentId: environment, threadId }),
  },
  "../../state/entities": entities,
  "../../state/listed-entities": ListedEntities,
  "./useThreadPageCommands": { useThreadPageCommands },
  "./threadPageCommands": ThreadPageCommands,
};
const parseActiveThreadPath = () =>
  state.active && { environmentId: state.active.environmentId, threadId: state.active.id };

let offered: ReadonlyArray<CommandPaletteItem> = [];
const { CommandPalette } = loadStubbedModule({
  file: "src/features/keyboard/CommandPalette.tsx",
  modules: {
    ...shared,
    "@effect/atom-react": { useAtomValue: () => false },
    "@lecturn/client-runtime/state/thread-search": stubbed({
      threadSearchSubject: () => undefined,
      nextShownOrder: (shown: unknown) => shown ?? { keys: [], shown: 0 },
    }),
    "@lecturn/shared/paletteSearch": stubbed({ rankMessageMatches: () => [] }),
    "react-native": stubbed({ useWindowDimensions: () => ({ width: 800, height: 600 }) }),
    "../../state/queries": { useThreadSearch: () => ({ matches: [], query: "" }) },
    "../../state/workspace": { useWorkspaceEnvironments: () => [] },
    "../../state/use-remote-environment-registry": {
      useSavedRemoteConnections: () => ({ savedConnectionsById: {} }),
    },
    "../threads/useCanShareWithGuest": { useCanShareWithGuest: () => false },
    "./hardwareKeyboardCommands": { parseActiveThreadPath },
    "./commandPaletteItems": stubbed({
      filterCommandPaletteItems: (items: ReadonlyArray<CommandPaletteItem>) => {
        offered = items;
        return [];
      },
    }),
  },
});
function paletteItems(kind: CommandPaletteItem["kind"]) {
  renderStubbed(CommandPalette, { pathname: "/", onClose: vi.fn(), onCommand: vi.fn() });
  return offered.filter((item) => item.kind === kind);
}
const pages = ["files", "terminal", "review"];
const palettePages = () =>
  paletteItems("action")
    .map((item) => item.key)
    .filter((key) => pages.includes(key));

let keys: {
  readonly enabledCommands: ReadonlyArray<HardwareKeyboardCommand>;
  readonly onCommand: (command: HardwareKeyboardCommand) => void;
} | null = null;
const navigate = vi.fn();
const dispatch = vi.fn(() => false);
const { HardwareKeyboardCommandProvider } = loadStubbedModule({
  file: "src/features/keyboard/HardwareKeyboardCommandProvider.tsx",
  modules: {
    ...shared,
    "@react-navigation/native": stubbed({
      useNavigation: () => ({ navigate, canGoBack: () => true }),
    }),
    "../../native/LecturnKeyboardCommands": {
      LecturnKeyboardCommands: (props: NonNullable<typeof keys>) => {
        keys = props;
        return null;
      },
    },
    "./hardwareKeyboardCommands": {
      parseActiveThreadPath,
      dispatchHardwareKeyboardCommand: dispatch,
      getHardwareKeyboardCommandRegistrationVersion: () => 0,
      // The workspace layout registers "files" for every page.
      getRegisteredHardwareKeyboardCommands: () => new Set(["files", "toggleSidebar"]),
      subscribeToHardwareKeyboardCommandRegistrations: () => () => {},
    },
  },
});
function keyPages() {
  navigate.mockClear();
  dispatch.mockClear();
  renderStubbed(HardwareKeyboardCommandProvider, { pathname: "/threads/mac/open", children: null });
  return keys!.enabledCommands.filter((command) => pages.includes(command));
}

describe("CommandPalette", () => {
  it("offers no project the lists hide", () => {
    expect(paletteItems("project").map((item) => item.title)).toEqual(["plain"]);
  });

  it("finds an app's threads but none of an archived Stave space", () => {
    expect(
      paletteItems("thread")
        .map((item) => item.title)
        .sort(),
    ).toEqual(["t-app", "t-plain"]);
  });

  it.each([
    ["an ordinary project", plain, true],
    ["an app workspace", app, true],
    ["an archived Stave space", archivedSpace, false],
  ])("starts a new thread from a thread of %s: %s", (_name, owner, starts) => {
    state.active = thread("open", owner);
    expect(paletteItems("action").some((item) => item.key === "newThread")).toBe(starts);
  });
});

describe("thread pages in the palette and on the hardware keys", () => {
  const home = { squireId: SquireId.make("release"), role: "home" } as const;

  it("are all offered on an ordinary thread", () => {
    state.active = thread("open", plain);
    expect(palettePages()).toEqual(pages);
    expect([...keyPages()].sort()).toEqual([...pages].sort());
    keys!.onCommand("review");
    expect(navigate).toHaveBeenCalledWith("ThreadReview", expect.anything());
  });

  it("are left out on a Squire's home thread, and its keys do nothing", () => {
    state.active = thread("open", plain, { squire: home });
    expect(palettePages()).toEqual([]);
    expect(keyPages()).toEqual([]);
    for (const page of ["files", "terminal", "review"] as const) keys!.onCommand(page);
    expect(dispatch).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("leave out the terminal for a viewer who may not see one", () => {
    state.active = thread("open", plain);
    state.scopes = new Set();
    expect(palettePages()).toEqual(["files", "review"]);
    expect([...keyPages()].sort()).toEqual(["files", "review"]);
  });
});
