import * as ProjectGrouping from "@lecturn/client-runtime/state/project-grouping";
import { buildProjectGroups } from "@lecturn/client-runtime/state/project-grouping";
import { planProjectRemoval } from "@lecturn/client-runtime/state/projects";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@lecturn/client-runtime/state/shell";
import { AppId, EnvironmentId, ProjectId, ThreadId } from "@lecturn/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { loadStubbedModule, renderStubbed, stubbed } from "../lib/stubbedModules.test-support";
import { makeThreadShellFixture } from "../test-fixtures";
import { settingsScopeProjectGroups } from "../features/settings/settings-environment-filter.logic";
import * as ListedEntities from "./listed-entities";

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
// The hidden ones come first, where taking the first project of an environment finds them.
const app = project("rocket", {
  appBinding: { appId: AppId.make("com.example.rocket"), workspaceRoot: "/work/rocket" },
});
const space = project("space", {
  stave: { spaceId: "space", isSaga: false, state: "archived", repos: [], memories: [] },
});
const plain = project("plain");
const projects = [app, space, plain];
const threads: ReadonlyArray<EnvironmentThreadShell> = projects.map((owner) =>
  makeThreadShellFixture({
    environmentId,
    id: ThreadId.make(`t-${owner.id}`),
    projectId: owner.id,
    title: owner.id,
  }),
);
const entities = stubbed({
  useProjects: () => projects,
  useListedProjects: () => ListedEntities.listedProjects(projects),
  useVisibleThreadShells: () => threads,
});

/** What the code under test was handed, by the function it handed it to. */
let handed: unknown = null;
beforeEach(() => {
  handed = null;
});

describe("projects and threads the lists hide", () => {
  it("are never where a thread that cannot load starts its new task", () => {
    const { UnavailableThreadDraftRedirect } = loadStubbedModule({
      file: "src/features/threads/ThreadRouteScreen.tsx",
      expose: ["UnavailableThreadDraftRedirect"],
      runEffects: true,
      modules: {
        "../../state/entities": entities,
        "@react-navigation/native": stubbed({
          useNavigation: () => ({ dispatch: () => {} }),
          StackActions: {
            replace: (_name: string, params: unknown) => {
              handed = params;
            },
          },
        }),
      },
    });
    renderStubbed(UnavailableThreadDraftRedirect, { environmentId });
    expect(handed).toMatchObject({ draft: { projectId: "plain" } });
  });

  it("are not offered as a Settings scope, unless one is selected or the Projects page asks", () => {
    const groups = buildProjectGroups({
      projects,
      settings: { sidebarProjectGroupingMode: "separate", sidebarProjectGroupingOverrides: {} },
    });
    const offered = (selectedProjectKey: string | null, withHidden?: boolean) =>
      settingsScopeProjectGroups(groups, [{ environmentId }], selectedProjectKey, withHidden).map(
        (group) => group.representative.id,
      );
    expect(offered(null)).toEqual(["plain"]);
    const selected = groups.find((group) => group.representative.id === space.id)!;
    expect(offered(selected.key)).toEqual(expect.arrayContaining(["space", "plain"]));
    expect(offered(selected.key)).toHaveLength(2);
    expect(offered(null, true)).toEqual(expect.arrayContaining(["rocket", "space", "plain"]));
    expect(offered(null, true)).toHaveLength(3);
  });

  it("can be chosen on the Projects page, which then hands them to its name and removal form", () => {
    const groups = buildProjectGroups({
      projects,
      settings: { sidebarProjectGroupingMode: "separate", sidebarProjectGroupingOverrides: {} },
    });
    const hidden = groups.find((group) => group.representative.id === app.id)!;
    const target = stubbed({ environmentId, label: "Mac" });
    const targets = [target];
    let managed: unknown = null;
    const { SettingsProjectOverviewRouteScreen } = loadStubbedModule({
      file: "src/features/settings/SettingsProjectOverviewRouteScreen.tsx",
      modules: {
        "./settings-environment-filter": {
          useSettingsEnvironmentFilter: () => ({
            availableTargets: targets,
            selectedTargets: targets,
            projectGroups: groups,
            selectedProjectKey: hidden.key,
          }),
        },
        "./components/SettingsEnvironmentFilterHeader": {
          useSettingsEnvironmentMenu: (withHidden?: boolean) => {
            handed = withHidden;
            return { title: "Filter", items: [] };
          },
        },
        "@lecturn/client-runtime/state/project-grouping": stubbed({
          deriveProjectGroupLabel: (input: { readonly members: unknown }) => {
            managed = input.members;
            return "Rocket";
          },
        }),
      },
    });
    try {
      renderStubbed(SettingsProjectOverviewRouteScreen);
    } catch {
      // The rest of the form needs a whole host; the project to manage is chosen before it.
    }
    expect(handed).toBe(true);
    expect(managed).toEqual([app]);
  });

  it.each([
    { kind: "an app project", removed: app, left: ["space", "plain"] },
    { kind: "an archived Stave space", removed: space, left: ["rocket", "plain"] },
    { kind: "an ordinary project", removed: plain, left: ["rocket", "space"] },
  ])("$kind can be removed on the Projects page and leaves its list", async ({ removed, left }) => {
    let remaining = projects;
    const groups = () =>
      buildProjectGroups({
        projects: remaining,
        settings: { sidebarProjectGroupingMode: "separate", sidebarProjectGroupingOverrides: {} },
      });
    const targets = [stubbed({ environmentId, label: "Mac" })];
    const requests: unknown[] = [];
    const confirm = vi.fn((dialog: { readonly onConfirm: () => void }) => dialog.onConfirm());
    let selectedKey = groups().find((group) => group.representative.id === removed.id)?.key ?? null;
    let pressRemove: (() => void) | undefined;
    const { SettingsProjectOverviewRouteScreen } = loadStubbedModule({
      file: "src/features/settings/SettingsProjectOverviewRouteScreen.tsx",
      modules: {
        "@lecturn/client-runtime/state/project-grouping": ProjectGrouping,
        "@lecturn/client-runtime/state/projects": { planProjectRemoval },
        "./settings-environment-filter": {
          useSettingsEnvironmentFilter: () => ({
            availableTargets: targets,
            selectedTargets: targets,
            projectGroups: groups(),
            selectedProjectKey: selectedKey,
            getSelectedProjectKey: () => selectedKey,
            selectProject: (key: string | null) => {
              selectedKey = key;
            },
          }),
        },
        "../../state/entities": { useThreadShells: () => threads },
        "../../state/olderSettledShelf": { readUnloadedThreadCount: () => 0 },
        "../../state/projectRepositories": { offersProjectRepositories: () => false },
        "../../state/projects": { projectEnvironment: { delete: "delete", update: "update" } },
        "../../state/session": {
          readEnvironmentScope: () => true,
          useEnvironmentsWithScope: () => new Set([environmentId]),
        },
        "../../state/use-atom-command": {
          useAtomCommand:
            (command: string) =>
            async (request: { readonly input: { readonly projectId: ProjectId } }) => {
              requests.push([command, request]);
              remaining = remaining.filter((entry) => entry.id !== request.input.projectId);
              return { _tag: "Success" };
            },
        },
        "../../state/use-composer-drafts": stubbed({
          findNewTaskDraftKeys: () => [],
          waitForComposerDraftsLoaded: async () => {},
        }),
        "../../components/ui/Dialog": { confirm },
        "../../components/ui/ListActionRow": {
          ListActionRow: (row: {
            readonly label: string;
            readonly disabled: boolean;
            readonly onPress: () => void;
          }) => {
            if (row.label === "Remove project" && !row.disabled) pressRemove = row.onPress;
            return null;
          },
        },
      },
    });
    renderStubbed(SettingsProjectOverviewRouteScreen);
    pressRemove?.();

    await vi.waitFor(() => expect(selectedKey).toBeNull());
    expect(confirm).toHaveBeenCalledOnce();
    expect(requests).toEqual([
      ["delete", { environmentId, input: { projectId: removed.id, force: true } }],
    ]);
    const listed = settingsScopeProjectGroups(groups(), [{ environmentId }], selectedKey, true);
    expect(listed.map((group) => group.representative.id).toSorted()).toEqual(left.toSorted());
  });

  it("are never the thread a pull request link opens", () => {
    const { resolveLink } = loadStubbedModule({
      file: "src/features/prompt-links/newTaskPromptLink.ts",
      expose: ["resolveLink"],
      modules: {
        "../../state/atom-registry": {
          appAtomRegistry: {
            get: (atom: unknown) =>
              atom === "projects" ? projects : atom === "threads" ? threads : new Map(),
          },
        },
        "../../state/listed-entities": ListedEntities,
        "../../state/projects": stubbed({ environmentProjects: { projectsAtom: "projects" } }),
        "../../state/threads": {
          environmentThreadShells: {
            threadShellsAtom: "threads",
            visibleThreadShellsAtom: "threads",
          },
        },
        "@lecturn/shared/promptLinksCopy": {
          parseNewThreadLink: () => ({ ok: true, value: { kind: "pull-request" } }),
        },
        "@lecturn/client-runtime/prompt-links": stubbed({
          findPromptLinkPullRequestThread: (candidates: unknown) => {
            handed = candidates;
          },
        }),
      },
    });
    (resolveLink as (search: string) => void)("");
    expect(handed).toEqual([threads[2]]);
  });

  it("never manage a pull request watch", () => {
    const eligible = vi.fn((_input: { readonly thread: EnvironmentThreadShell }) => true);
    const { PullRequestWatchControls } = loadStubbedModule({
      file: "src/features/pull-request-watch/PullRequestWatchRouteScreen.tsx",
      expose: ["PullRequestWatchControls"],
      modules: {
        "../../state/entities": entities,
        "../../state/listed-entities": ListedEntities,
        "../../state/query": {
          useEnvironmentQuery: () => ({ data: { watches: [{ id: "watch" }] } }),
        },
        "@lecturn/client-runtime/state/repositoryScope": {
          isRepositoryWatchManagerEligible: eligible,
        },
      },
    });
    try {
      renderStubbed(PullRequestWatchControls, { environmentId, watchId: "watch" });
    } catch {
      // The rest of the page needs a whole watch; the candidates are chosen before it.
    }
    expect(eligible.mock.calls.map(([input]) => input.thread.id)).toEqual(["t-plain"]);
  });
});
