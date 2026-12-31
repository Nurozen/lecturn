import type { EnvironmentProject } from "@lecturn/client-runtime/state/shell";
import { AppId, EnvironmentId, ProjectId } from "@lecturn/contracts";
import { describe, expect, it } from "vite-plus/test";

import { logicalProjectCopies } from "./useLogicalProjectEnvironments";

const SETTINGS = {
  sidebarProjectGroupingMode: "repository",
  sidebarProjectGroupingOverrides: {},
} as const;

const project = (id: string, environmentId: string, extra: object = {}) =>
  ({
    id: ProjectId.make(id),
    environmentId: EnvironmentId.make(environmentId),
    workspaceRoot: `/work/${id}`,
    repositoryIdentity: { canonicalKey: "github.com/acme/app" },
    ...extra,
  }) as EnvironmentProject;

describe("logicalProjectCopies", () => {
  const active = project("active", "laptop");
  const app = project("app", "server", {
    appBinding: { appId: AppId.make("com.example.rockets"), workspaceRoot: "/work/app" },
  });
  const archivedSpace = project("space", "server", { stave: { state: "archived" } });
  const copy = project("copy", "server");
  const ids = (from: EnvironmentProject, projects: ReadonlyArray<EnvironmentProject>) =>
    logicalProjectCopies(from, projects, SETTINGS).map((entry) => entry.id);

  it("offers another machine's own copy, never an app project or archived Stave space", () => {
    expect(ids(active, [app, archivedSpace, active, copy])).toEqual(["active", "copy"]);
    expect(ids(active, [app, archivedSpace, active])).toEqual(["active"]);
  });

  it("offers an app project no other machine", () => {
    expect(ids(app, [active, app, copy])).toEqual(["app"]);
  });
});
