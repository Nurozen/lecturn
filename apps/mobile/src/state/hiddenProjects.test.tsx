import { buildProjectGroups } from "@lecturn/client-runtime/state/project-grouping";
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
