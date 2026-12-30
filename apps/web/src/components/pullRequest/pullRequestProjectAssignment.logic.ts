import { isHiddenInProjectsMode } from "@lecturn/client-runtime/state/app-projects";
import { sourceControlClients } from "@lecturn/client-runtime/source-control-clients";
import {
  resolveProjectGitTargets,
  resolveRepositoryPullRequestSelector,
} from "@lecturn/client-runtime/state/projectGit";
import {
  PULL_REQUEST_LIST_PROJECT_LIMIT,
  type EnvironmentId,
  type EnvironmentMachineKind,
  type OrchestrationProjectShell,
  type ProjectId,
  type PullRequestProviderSummary,
  type RepositoryIdentity,
  type SourceControlProviderKind,
} from "@lecturn/contracts";

export interface AssignableProject {
  readonly id: ProjectId;
  readonly environmentId: EnvironmentId;
  readonly repositoryIdentity?:
    | Partial<
        Pick<
          RepositoryIdentity,
          "canonicalKey" | "displayName" | "owner" | "name" | "provider" | "locator"
        >
      >
    | null
    | undefined;
  readonly stave?: OrchestrationProjectShell["stave"];
  readonly appBinding?: OrchestrationProjectShell["appBinding"];
}

export type PullRequestHostAvailability = ReadonlyMap<
  EnvironmentId,
  Pick<PullRequestHostRead, "hosts" | "projectHosts">
>;

export type PullRequestHostRead = {
  readonly observedAt: number;
  readonly resetAt?: number;
  readonly hosts: ReadonlyMap<
    string,
    { readonly configured: boolean; readonly observedAt: number }
  >;
  readonly projectHosts: ReadonlyMap<
    ProjectId,
    { readonly host: string; readonly observedAt: number }
  >;
};

export function resetPullRequestHosts(
  previous: ReadonlyMap<EnvironmentId, PullRequestHostRead>,
): ReadonlyMap<EnvironmentId, PullRequestHostRead> {
  return new Map(
    [...previous].map(([id, read]) => [
      id,
      { ...read, resetAt: read.observedAt, hosts: new Map(), projectHosts: new Map() },
    ]),
  );
}

export function rememberPullRequestHosts(
  previous: ReadonlyMap<EnvironmentId, PullRequestHostRead>,
  observations: ReadonlyArray<
    readonly [
      EnvironmentId,
      { readonly providers: ReadonlyArray<PullRequestProviderSummary> },
      number,
    ]
  >,
): ReadonlyMap<EnvironmentId, PullRequestHostRead> {
  const activeHosts = new Map<
    EnvironmentId,
    Map<string, { configured: boolean; observedAt: number }>
  >();
  for (const [environmentId, { providers }, observedAt] of observations) {
    if (observedAt <= (previous.get(environmentId)?.resetAt ?? -Infinity)) continue;
    let hosts = activeHosts.get(environmentId);
    if (hosts === undefined) {
      hosts = new Map();
      activeHosts.set(environmentId, hosts);
    }
    for (const provider of providers) {
      const host = provider.host.toLowerCase();
      const held = hosts.get(host);
      hosts.set(host, {
        configured: provider.configured || held?.configured === true,
        observedAt: Math.max(observedAt, held?.observedAt ?? -Infinity),
      });
    }
  }
  let next = previous;
  for (const [environmentId, { providers }, observedAt] of observations) {
    const before = next.get(environmentId);
    if (observedAt <= (before?.resetAt ?? -Infinity)) continue;
    const hosts = new Map(before?.hosts);
    const projectHosts = new Map(before?.projectHosts);
    let changed = false;
    let latestObservedAt = observedAt;
    for (const provider of providers) {
      const host = provider.host.toLowerCase();
      const active = activeHosts.get(environmentId)!.get(host)!;
      const held = hosts.get(host);
      if (
        active.observedAt > (held?.observedAt ?? -Infinity) ||
        (active.observedAt === held?.observedAt && active.configured && !held.configured)
      ) {
        hosts.set(host, active);
        latestObservedAt = Math.max(latestObservedAt, active.observedAt);
        changed = true;
      }
      for (const projectId of provider.projectIds ?? []) {
        if (observedAt > (projectHosts.get(projectId)?.observedAt ?? -Infinity)) {
          projectHosts.set(projectId, { host, observedAt });
          changed = true;
        }
      }
    }
    if (!changed) continue;
    next = new Map(next).set(environmentId, {
      ...before,
      observedAt: Math.max(before?.observedAt ?? -Infinity, latestObservedAt),
      hosts,
      projectHosts,
    });
  }
  return next;
}

function repositoryKey(project: AssignableProject): string | undefined {
  // Listing accepts project IDs, so a mixed space cannot be dropped on the strength of
  // only its primary repository. Deduplicate only complete, known repository sets.
  if (project.stave) {
    const identities = project.stave.repos
      .filter((repo) => repo.mode === "edit")
      .map((repo) => repo.repositoryIdentity?.canonicalKey?.toLowerCase());
    if (identities.length === 0 || identities.some((key) => !key)) return undefined;
    return JSON.stringify([...new Set(identities)].sort());
  }
  const key = project.repositoryIdentity?.canonicalKey?.toLowerCase();
  return key ? JSON.stringify([key]) : undefined;
}

export function assignProjectsToEnvironments(
  projects: ReadonlyArray<AssignableProject>,
  environmentIds: ReadonlyArray<EnvironmentId>,
  preferredEnvironmentId?: EnvironmentId | null,
  hostAvailability?: PullRequestHostAvailability,
  unreachableEnvironmentIds: ReadonlySet<EnvironmentId> = new Set(),
): Map<EnvironmentId, ProjectId[]> {
  const rank = new Map(environmentIds.map((id, index) => [id, index] as const));
  const owner = new Map<string, AssignableProject>();
  const unreadable = (project: AssignableProject) => {
    const availability = hostAvailability?.get(project.environmentId);
    if (availability === undefined) return false;
    const isUnconfigured = (identity: AssignableProject["repositoryIdentity"], host?: string) =>
      availability.hosts.get(
        host ??
          sourceControlClients.changeRequestHost(
            identity,
            (identity?.provider ?? "unknown") as SourceControlProviderKind,
          ),
      )?.configured === false;
    // A Stave space reads several repositories, so no single recorded host speaks for it.
    return project.stave
      ? project.stave.repos.some(
          (repo) => repo.mode === "edit" && isUnconfigured(repo.repositoryIdentity),
        )
      : isUnconfigured(project.repositoryIdentity, availability.projectHosts.get(project.id)?.host);
  };
  const cost = (project: AssignableProject) =>
    (unreachableEnvironmentIds.has(project.environmentId) ? 2 : 0) + (unreadable(project) ? 1 : 0);
  for (const project of projects) {
    const key = repositoryKey(project);
    if (!key) continue;
    const environmentRank = rank.get(project.environmentId);
    if (environmentRank === undefined) continue;
    const current = owner.get(key);
    if (current === undefined) {
      owner.set(key, project);
      continue;
    }
    const currentCost = cost(current);
    const candidateCost = cost(project);
    if (currentCost !== candidateCost) {
      if (candidateCost < currentCost) owner.set(key, project);
      continue;
    }
    if (current.environmentId === preferredEnvironmentId) continue;
    if (
      project.environmentId === preferredEnvironmentId ||
      environmentRank < (rank.get(current.environmentId) ?? Number.MAX_SAFE_INTEGER)
    ) {
      owner.set(key, project);
    }
  }
  const assignment = new Map<EnvironmentId, ProjectId[]>();
  for (const project of projects) {
    if (!rank.has(project.environmentId)) continue;
    const key = repositoryKey(project);
    if (key && owner.get(key)?.environmentId !== project.environmentId) continue;
    const listed = assignment.get(project.environmentId);
    if (listed === undefined) assignment.set(project.environmentId, [project.id]);
    else listed.push(project.id);
  }
  return assignment;
}

/** Match the selected repository, including its host, against every editable checkout. */
export function projectPullRequestRepository(
  project: AssignableProject & { readonly workspaceRoot: string },
  reference: { readonly repository: string; readonly host?: string | undefined },
) {
  const candidates = project.stave
    ? resolveProjectGitTargets({
        project: { workspaceRoot: project.workspaceRoot, stave: project.stave },
      }).map((target) => ({ identity: target.repositoryIdentity, workspaceRoot: target.cwd }))
    : [{ identity: project.repositoryIdentity, workspaceRoot: project.workspaceRoot }];
  const matches = candidates.filter(({ identity }) => {
    if (!identity) return false;
    if (
      resolveRepositoryPullRequestSelector(identity)?.toLowerCase() !==
      reference.repository.toLowerCase()
    )
      return false;
    return (
      reference.host === undefined ||
      sourceControlClients.changeRequestHost(
        identity,
        identity.provider as SourceControlProviderKind,
      ) === reference.host.toLowerCase()
    );
  });
  return matches.length === 1 ? matches[0] : undefined;
}

/** One query per environment, split where a project list is longer than a request may carry. */
export function batchPullRequestProjects(
  environmentId: EnvironmentId,
  projectIds: ReadonlyArray<ProjectId>,
): ReadonlyArray<{
  readonly environmentId: EnvironmentId;
  readonly projectIds: ReadonlyArray<ProjectId>;
}> {
  const queries = [
    { environmentId, projectIds: projectIds.slice(0, PULL_REQUEST_LIST_PROJECT_LIMIT) },
  ];
  for (
    let offset = PULL_REQUEST_LIST_PROJECT_LIMIT;
    offset < projectIds.length;
    offset += PULL_REQUEST_LIST_PROJECT_LIMIT
  ) {
    queries.push({
      environmentId,
      projectIds: projectIds.slice(offset, offset + PULL_REQUEST_LIST_PROJECT_LIMIT),
    });
  }
  return queries;
}

export interface PullRequestProjectQuery {
  readonly environmentId: EnvironmentId;
  readonly projectIds?: ReadonlyArray<ProjectId>;
}

export function pullRequestProjectQueries(
  projects: ReadonlyArray<AssignableProject>,
  environmentIds: ReadonlyArray<EnvironmentId>,
  hostAvailability?: PullRequestHostAvailability,
  unreachableEnvironmentIds?: ReadonlySet<EnvironmentId>,
): ReadonlyArray<PullRequestProjectQuery> {
  const assignment = assignProjectsToEnvironments(
    projects,
    environmentIds,
    environmentIds[0],
    hostAvailability,
    unreachableEnvironmentIds,
  );
  const totals = new Map<EnvironmentId, number>();
  for (const project of projects)
    totals.set(project.environmentId, (totals.get(project.environmentId) ?? 0) + 1);
  return environmentIds.flatMap((environmentId): ReadonlyArray<PullRequestProjectQuery> => {
    const projectIds = assignment.get(environmentId);
    if (projectIds === undefined) return [];
    if (projectIds.length === totals.get(environmentId)) return [{ environmentId }];
    return batchPullRequestProjects(environmentId, projectIds);
  });
}

export interface PickableEnvironment {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
  readonly label: string;
  readonly machine?: EnvironmentMachineKind;
}

export function resolvePickableEnvironments(
  current: {
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
    readonly repository?: string;
    readonly host?: string | undefined;
  },
  projects: ReadonlyArray<AssignableProject & { readonly workspaceRoot: string }>,
  environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly machine?: EnvironmentMachineKind;
  }>,
): ReadonlyArray<PickableEnvironment> {
  const own = projects.find(
    (project) =>
      project.environmentId === current.environmentId && project.id === current.projectId,
  );
  const selected =
    own && current.repository
      ? projectPullRequestRepository(own, {
          repository: current.repository,
          ...(current.host ? { host: current.host } : {}),
        })
      : undefined;
  const key =
    selected?.identity?.canonicalKey?.toLowerCase() ??
    (current.repository ? undefined : own === undefined ? undefined : repositoryKey(own));
  const ownEnvironment = environments.find(
    (environment) => environment.environmentId === current.environmentId,
  );
  if (own === undefined || !key || ownEnvironment === undefined) return [];
  const others = environments.flatMap((environment) => {
    if (environment.environmentId === current.environmentId) return [];
    const copy = projects.find(
      (project) =>
        !isHiddenInProjectsMode(project) &&
        project.environmentId === environment.environmentId &&
        (current.repository
          ? projectPullRequestRepository(project, {
              repository: current.repository,
              ...(current.host ? { host: current.host } : {}),
            })?.identity?.canonicalKey?.toLowerCase() === key
          : repositoryKey(project) === key),
    );
    return copy === undefined
      ? []
      : [
          {
            environmentId: environment.environmentId,
            projectId: copy.id,
            workspaceRoot: current.repository
              ? projectPullRequestRepository(copy, {
                  repository: current.repository,
                  ...(current.host ? { host: current.host } : {}),
                })!.workspaceRoot
              : copy.workspaceRoot,
            label: environment.label,
            ...(environment.machine === undefined ? {} : { machine: environment.machine }),
          },
        ];
  });
  if (others.length === 0) return [];
  return [
    {
      environmentId: current.environmentId,
      projectId: own.id,
      workspaceRoot: selected?.workspaceRoot ?? own.workspaceRoot,
      label: ownEnvironment.label,
      ...(ownEnvironment.machine === undefined ? {} : { machine: ownEnvironment.machine }),
    },
    ...others,
  ];
}
