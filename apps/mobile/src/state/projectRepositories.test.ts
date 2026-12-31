import { expect, it } from "vite-plus/test";

import { offersProjectRepositories } from "./projectRepositories";

type Project = Parameters<typeof offersProjectRepositories>[0];
const project = (own: object) => ({ workspaceRoot: "/repo", ...own }) as Project;

it("offers extra repositories for ordinary projects only", () => {
  expect(offersProjectRepositories(project({}))).toBe(true);
  expect(offersProjectRepositories(project({ stave: { spaceId: "space" } }))).toBe(false);
  expect(offersProjectRepositories(project({ appBinding: { appId: "app" } }))).toBe(false);
  expect(offersProjectRepositories(null)).toBe(false);
});
