import { EnvironmentId, ProjectId, SourceControlProviderKind } from "@lecturn/contracts";
import { describe, expect, it } from "vite-plus/test";

import { projectShowsIssues, resolveIssueLinkTarget } from "./issueLinks.ts";

const project = (id: string, repository: string) =>
  ({
    id: ProjectId.make(id),
    environmentId: EnvironmentId.make("env"),
    repositoryIdentity: {
      canonicalKey: `github.com/${repository}`,
      provider: SourceControlProviderKind.make("github"),
      displayName: repository,
      owner: repository.split("/")[0],
      name: repository.split("/")[1],
    },
  }) as never;

describe("resolveIssueLinkTarget", () => {
  const projects = [project("p1", "acme/api"), project("p2", "acme/web")];

  it.each([
    {
      name: "reads an issue through the project bound to its repository",
      url: "https://github.com/acme/web/issues/7",
      expected: { projectId: "p2", scope: "acme/web", key: "7" },
    },
    {
      name: "lends a project on the same host to a repository no project is bound to",
      url: "https://github.com/other/repo/issues/9",
      expected: { projectId: "p1", scope: "other/repo", key: "9" },
    },
  ])("$name", ({ url, expected }) => {
    const target = resolveIssueLinkTarget({ url, projects });
    expect(target?.ref).toMatchObject({ tracker: "github", host: "github.com", ...expected });
  });

  it("prefers the project bound to the link's own port over one on the bare hostname", () => {
    const enterprise = (id: string, host: string) =>
      ({
        id: ProjectId.make(id),
        environmentId: EnvironmentId.make("env"),
        repositoryIdentity: {
          canonicalKey: `${host}/acme/web`,
          provider: SourceControlProviderKind.make("github"),
          displayName: "acme/web",
          owner: "acme",
          name: "web",
        },
      }) as never;
    const target = resolveIssueLinkTarget({
      url: "https://github.example.com:8443/acme/web/issues/7",
      projects: [
        enterprise("bare", "github.example.com"),
        enterprise("ported", "github.example.com:8443"),
      ],
    });
    expect(target?.ref.projectId).toBe("ported");

    // An Enterprise Server's hostname need not say "github"; its project vouches for it.
    const custom = resolveIssueLinkTarget({
      url: "https://code.acme.test/acme/web/issues/7",
      projects: [enterprise("custom", "code.acme.test")],
    });
    expect(custom?.ref).toMatchObject({ projectId: "custom", host: "code.acme.test", key: "7" });
  });

  it("never reads an issue through a connected app's project", () => {
    const app = { ...(project("app", "acme/web") as object), appBinding: {} } as never;
    const url = "https://github.com/acme/web/issues/7";
    expect(resolveIssueLinkTarget({ url, projects: [app] })).toBeNull();
    // Not even as the preferred one, while a listed project is on the same host.
    const target = resolveIssueLinkTarget({
      url,
      projects: [app, project("p1", "acme/api")],
      preferredProjectId: "app",
    });
    expect(target?.ref.projectId).toBe("p1");
  });

  it.each([
    "https://github.com.evil.example/acme/web/issues/7",
    "https://github.com/acme/web/pull/7",
  ])("leaves %s an ordinary link", (url) => {
    expect(resolveIssueLinkTarget({ url, projects })).toBeNull();
  });
});

it("shows issues only on a capable environment, and never for a connected app's project", () => {
  const app = { appBinding: {} } as never;
  expect(projectShowsIssues({ issues: true }, {})).toBe(true);
  expect(projectShowsIssues({ issues: true }, null)).toBe(true);
  expect(projectShowsIssues({ issues: true }, app)).toBe(false);
  expect(projectShowsIssues({}, {})).toBe(false);
  expect(projectShowsIssues(undefined, {})).toBe(false);
});
