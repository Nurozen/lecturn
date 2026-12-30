import type {
  EnvironmentId,
  OrchestrationProjectShell,
  ProjectId,
  PullRequestRef,
  RepositoryIdentity,
} from "@lecturn/contracts";
import type { ChangeRequestLink } from "@lecturn/source-control-core/shared/definition";

import { isHiddenInProjectsMode } from "./state/appProjects.ts";
import { resolveProjectGitTargets } from "./state/projectGit.ts";
import { sourceControlClients } from "./sourceControlClients.ts";

type HideableProject = Parameters<typeof isHiddenInProjectsMode>[0];

interface ChangeRequestProject extends Pick<HideableProject, "appBinding"> {
  readonly id: ProjectId;
  readonly environmentId: EnvironmentId;
  readonly repositoryIdentity?: RepositoryIdentity | null | undefined;
  readonly workspaceRoot?: string;
  readonly stave?: OrchestrationProjectShell["stave"];
}

export interface ChangeRequestTarget<Project> {
  readonly project: Project;
  readonly repository: string;
  readonly host: string;
}

/** The host the panel and the page read the change request on; a Forgejo port stays on it. */
export function changeRequestLinkHost(link: ChangeRequestLink): string {
  return link.authority ?? link.host.toLowerCase();
}

/** Every editable checkout a project holds: a Stave workspace has one per repository. */
function changeRequestProjectRepositories(
  project: ChangeRequestProject,
): ReadonlyArray<RepositoryIdentity | null | undefined> {
  const { stave, workspaceRoot } = project;
  if (!stave || workspaceRoot === undefined) return [project.repositoryIdentity];
  return resolveProjectGitTargets({ project: { workspaceRoot, stave } }).map(
    (target) => target.repositoryIdentity,
  );
}

/** The project whose own checkout holds the change request, with that checkout's selector. */
export function findChangeRequestTarget<Project extends ChangeRequestProject>(
  projects: ReadonlyArray<Project>,
  link: ChangeRequestLink,
): ChangeRequestTarget<Project> | undefined {
  for (const project of projects) {
    const matches = changeRequestProjectRepositories(project).filter(
      (identity): identity is RepositoryIdentity =>
        identity?.provider !== undefined &&
        sourceControlClients.get(identity.provider).isChangeRequestInRepository(identity, link),
    );
    // Multiple checkouts of the same remote cannot identify the intended checkout.
    const [identity] = matches;
    if (identity !== undefined && matches.length === 1) {
      return {
        project,
        repository: sourceControlClients.repositorySelector(identity) ?? link.repository,
        host: changeRequestLinkHost(link),
      };
    }
  }
  return undefined;
}

/** The project whose own repository holds the change request, not just one on its host. */
export function findProjectForChangeRequest<Project extends ChangeRequestProject>(
  projects: ReadonlyArray<Project>,
  link: ChangeRequestLink,
): Project | undefined {
  return findChangeRequestTarget(projects, link)?.project;
}

/** Prefers the project checked out from the link's repository, else lends any project on its host. */
export function findProjectOnChangeRequestHost<Project extends ChangeRequestProject>(
  projects: ReadonlyArray<Project>,
  link: ChangeRequestLink,
): Project | undefined {
  return findChangeRequestHostTarget(projects, link)?.project;
}

/** {@link findProjectOnChangeRequestHost}, with the repository and host the panel is handed. */
function findChangeRequestHostTarget<Project extends ChangeRequestProject>(
  projects: ReadonlyArray<Project>,
  link: ChangeRequestLink,
): ChangeRequestTarget<Project> | undefined {
  const own = findChangeRequestTarget(projects, link);
  if (own !== undefined) return own;
  // Each host's definition decides whether a checkout lends its credentials host-wide; Azure's
  // reads stay scoped to the checkout's organization and project.
  const project = projects.find((candidate) =>
    changeRequestProjectRepositories(candidate).some(
      (identity) =>
        identity?.provider !== undefined &&
        sourceControlClients.get(identity.provider).canReadChangeRequestOnHost(identity, link),
    ),
  );
  return project === undefined
    ? undefined
    : { project, repository: link.repository, host: changeRequestLinkHost(link) };
}

/**
 * Where every client opens a change request link in the app, or null for the browser. A link
 * opened into a pull request view may borrow any project on its host, so a mirror's or a
 * sibling repository's link still opens in the app.
 */
export function resolveChangeRequestLinkTarget<Project extends ChangeRequestProject>({
  url,
  projects,
  configLoaded,
  environmentId,
  projectId,
  primaryEnvironmentId,
  lendHostProject,
}: {
  url: string;
  projects: ReadonlyArray<Project>;
  configLoaded: (environmentId: EnvironmentId) => boolean;
  /** The link's own environment; without one, any environment that reads change requests. */
  environmentId?: EnvironmentId | undefined;
  /** The project the link came from, tried first. */
  projectId?: ProjectId | undefined;
  primaryEnvironmentId?: EnvironmentId | null | undefined;
  lendHostProject: boolean;
}): {
  readonly project: Project;
  readonly repository: string;
  readonly number: number;
  readonly host?: string;
} | null {
  const link = sourceControlClients.parseChangeRequestUrl(url)?.link;
  if (link === undefined) return null;
  // Matching remotes do not make project ids usable outside the link's environment.
  const candidates = (
    environmentId === undefined
      ? projects.filter((project) => configLoaded(project.environmentId))
      : projects.filter((project) => project.environmentId === environmentId)
  ).sort(
    (left, right) =>
      Number(right.id === projectId) - Number(left.id === projectId) ||
      // What the panel starts from here belongs in a project the user's lists show.
      Number(isHiddenInProjectsMode(left)) - Number(isHiddenInProjectsMode(right)) ||
      Number(right.environmentId === primaryEnvironmentId) -
        Number(left.environmentId === primaryEnvironmentId),
  );
  const target =
    findChangeRequestTarget(candidates, link) ??
    (lendHostProject ? findChangeRequestHostTarget(candidates, link) : undefined);
  if (target === undefined || !configLoaded(target.project.environmentId)) return null;
  // The server resolves the URL's own spelling; the host is the one the matched checkout reads.
  return {
    project: target.project,
    repository: link.repository,
    number: link.number,
    host: target.host,
  };
}

export function resolvePullRequestPreviewTarget({
  environmentId,
  projects,
  pullRequestsEnabled,
  url,
}: {
  environmentId: EnvironmentId | null;
  projects: ReadonlyArray<ChangeRequestProject>;
  pullRequestsEnabled: boolean;
  url: string;
}): { environmentId: EnvironmentId; input: PullRequestRef } | null {
  if (!pullRequestsEnabled || environmentId === null) return null;
  const parsed = sourceControlClients.parseChangeRequestUrl(url)?.link;
  if (parsed === undefined) return null;
  // The matched checkout carries the repository selector, so a Stave workspace with several
  // repositories previews the one the link points at.
  const target = findChangeRequestTarget(
    projects.filter((candidate) => candidate.environmentId === environmentId),
    parsed,
  );
  if (target === undefined) return null;
  return {
    environmentId,
    input: {
      projectId: target.project.id,
      host: target.host,
      repository: target.repository,
      number: parsed.number,
    },
  };
}

/** The project host's browser URL for one of its change requests, before its detail loads. */
export function projectChangeRequestUrl(
  identity: RepositoryIdentity | null | undefined,
  repository: string,
  number: number,
): string | null {
  if (identity?.provider === undefined) return null;
  const [host, ...path] = identity.canonicalKey.split("/");
  if (!host) return null;
  // The RPC selector can be shorter than the browser path (Azure's `web` for
  // `org/project/_git/web`), so the project's own repository uses its full key.
  const ownRepository = sourceControlClients.repositorySelector(identity) === repository;
  return sourceControlClients.get(identity.provider).changeRequestUrl({
    host,
    repository: ownRepository ? path.join("/") : repository,
    number,
    remoteUrl: identity.locator.remoteUrl.trim(),
    ...(ownRepository && identity.webUrl !== undefined ? { webUrl: identity.webUrl } : {}),
  });
}

export function projectCommitUrl(
  identity: RepositoryIdentity | null | undefined,
  sha: string,
): string | null {
  if (identity?.provider === undefined) return null;
  const [host, ...path] = identity.canonicalKey.split("/");
  if (!host) return null;
  return (
    sourceControlClients.get(identity.provider).commitUrl?.({
      host,
      repository: path.join("/"),
      sha,
      remoteUrl: identity.locator.remoteUrl.trim(),
      ...(identity.webUrl !== undefined ? { webUrl: identity.webUrl } : {}),
    }) ?? null
  );
}
