import { describe, expect, it } from "vite-plus/test";

import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import {
  projectScopeGroups,
  projectScopeMenuGroups,
  selectEnvironmentAxis,
  selectProjectAxis,
  settingsScopeCheckoutChoices,
  settingsScopeCheckoutLabel,
} from "./settingsScopeAxis";

const member = (environmentId: string, physicalProjectKey: string, workspaceRoot = "") =>
  ({
    environmentId,
    physicalProjectKey,
    workspaceRoot,
  }) as SidebarProjectSnapshot["memberProjects"][number];
const group = (...memberProjects: SidebarProjectSnapshot["memberProjects"]) =>
  ({ memberProjects }) as SidebarProjectSnapshot;

describe("settings scope axes", () => {
  it("drops a checkout narrowing from older links when either axis changes", () => {
    const checkout = { project: "app", checkout: "app@first", machine: "first" };
    expect(selectEnvironmentAxis(checkout, "second")).toEqual({
      project: "app",
      machine: "second",
    });
    expect(selectProjectAxis(checkout, "app")).toEqual({ project: "app", machine: "first" });
  });

  it("offers an archived Stave space or app project on the Projects page, not in the menu", () => {
    const named = (projectKey: string, extra: object) =>
      ({
        ...group({ ...member("laptop", projectKey), ...extra }),
        projectKey,
      }) as SidebarProjectSnapshot;
    const groups = [
      named("plain", {}),
      named("space", { stave: { state: "live" } }),
      named("archived", { stave: { state: "archived" } }),
      named("app", { appBinding: { appId: "rockets", workspaceRoot: "/work" } }),
    ];
    const keys = (search: Parameters<typeof projectScopeMenuGroups>[1]) =>
      projectScopeMenuGroups(groups, search).map((entry) => entry.projectKey);

    expect(keys({})).toEqual(["plain", "space"]);
    expect(keys({ machine: "laptop" })).toEqual(["plain", "space"]);
    expect(keys({ project: "archived" })).toEqual(["plain", "space", "archived"]);

    const listed = (search: Parameters<typeof projectScopeGroups>[1]) =>
      projectScopeGroups(groups, search).map((entry) => entry.projectKey);
    expect(listed({})).toEqual(["plain", "space", "archived", "app"]);
    expect(listed({ machine: "laptop" })).toEqual(["plain", "space", "archived", "app"]);
    expect(listed({ machine: "server" })).toEqual([]);
  });

  it("offers checkouts only where an environment cannot tell them apart", () => {
    const a = member("laptop", "a");
    const b = member("laptop", "b");
    const c = member("server", "c");

    expect(settingsScopeCheckoutChoices(group(a, b, c), { machine: "laptop" })).toEqual([a, b]);
    expect(settingsScopeCheckoutChoices(group(a, b), {})).toEqual([a, b]);
    expect(settingsScopeCheckoutChoices(group(a, b, c), { checkout: "b" })).toEqual([a, b]);
    expect(settingsScopeCheckoutChoices(group(a, b, c), {})).toEqual([]);
    expect(settingsScopeCheckoutChoices(group(a, b, c), { machine: "server" })).toEqual([]);
  });

  it("labels a checkout by its full path only when its folder name repeats", () => {
    const first = member("laptop", "a", "/work/one/app");
    const second = member("laptop", "b", "C:\\work\\two\\app");
    const other = member("laptop", "c", "/work/tools");

    expect(settingsScopeCheckoutLabel(second, [first, second, other])).toBe("C:\\work\\two\\app");
    expect(settingsScopeCheckoutLabel(other, [first, second, other])).toBe("tools");
  });
});
