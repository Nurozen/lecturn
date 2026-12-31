import { accountScopedKey } from "@lecturn/client-runtime/relay";
import { accountForEnvironment, type AccountSectionContext } from "./accountSections";
import { threadPullRequestSearchTerms } from "@lecturn/shared/threadPullRequests";
import {
  buildProjectGroups,
  derivePhysicalProjectKey,
  deriveProjectGroupLabel,
  pickableProjectGroups,
  resolveScratchProjectScopeKey,
  buildSagaProjectTree,
  type SagaProjectIndexEntry,
} from "@lecturn/client-runtime/state/project-grouping";
import { buildPhysicalSagaProjectGroups } from "@lecturn/client-runtime/state/sagaWorkbench";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@lecturn/client-runtime/state/shell";
import {
  getThreadSortTimestamp,
  sortThreads,
  toSortableTimestamp,
} from "@lecturn/client-runtime/state/thread-sort";
import { threadSearchMatchKey } from "@lecturn/client-runtime/state/thread-search";
import type {
  EnvironmentId,
  ScopedProjectRef,
  SidebarProjectGroupingMode,
  SidebarProjectSortOrder,
  SidebarThreadSortOrder,
} from "@lecturn/contracts";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import { msg } from "gt-react-native";
import { m, type MessageResolver } from "../../i18n/messages";

import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";

export type HomeProjectSortOrder = Exclude<SidebarProjectSortOrder, "manual">;

export interface HomeProjectScope {
  readonly key: string;
  readonly title: string;
  readonly representative: EnvironmentProject;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly projectRefs: ReadonlyArray<ScopedProjectRef>;
  readonly pinned: boolean;
  readonly archived: boolean;
}

function getProjectSortTimestamp(
  project: EnvironmentProject,
  sortOrder: HomeProjectSortOrder,
): number {
  return sortOrder === "created_at"
    ? (toSortableTimestamp(project.createdAt) ?? Number.NEGATIVE_INFINITY)
    : (toSortableTimestamp(project.updatedAt) ??
        toSortableTimestamp(project.createdAt) ??
        Number.NEGATIVE_INFINITY);
}

export function buildHomeProjectScopes(
  input: {
    readonly accountSections?: AccountSectionContext | undefined;
    readonly projects: ReadonlyArray<EnvironmentProject>;
    readonly environmentId: EnvironmentId | null;
    readonly projectGroupingMode: SidebarProjectGroupingMode;
    readonly physicalStaveGroups?: boolean;
  },
  resolve: MessageResolver = m,
): ReadonlyArray<HomeProjectScope> {
  if (input.accountSections) {
    const context = input.accountSections;
    return [...context.accounts.map((account) => account.accountId), null].flatMap((accountId) =>
      buildHomeProjectScopes(
        {
          ...input,
          accountSections: undefined,
          projects: input.projects.filter(
            (project) => accountForEnvironment(context, project.environmentId) === accountId,
          ),
        },
        resolve,
      ).map((scope) => ({ ...scope, key: accountScopedKey(scope.key, accountId) })),
    );
  }
  const projects = input.projects.filter(
    (project) => input.environmentId === null || project.environmentId === input.environmentId,
  );
  const groups = buildProjectGroups(
    {
      projects,
      groupScratchProjects: true,
      settings: {
        sidebarProjectGroupingMode: input.projectGroupingMode,
        sidebarProjectGroupingOverrides: {},
      },
    },
    resolve,
  );
  return (input.physicalStaveGroups ? buildPhysicalSagaProjectGroups(groups) : groups).map(
    (group) => {
      return {
        key: group.key,
        title: group.label,
        representative: group.representative,
        projects: group.members.map((member) => member.project),
        projectRefs: group.memberProjectRefs,
        pinned: group.pinned,
        archived: group.archived,
      };
    },
  );
}

/** The scope the thread list's project filter shows; an archived or unknown key shows all projects. */
export function resolveHomeProjectFilterScope(
  scopes: ReadonlyArray<HomeProjectScope>,
  projects: ReadonlyArray<EnvironmentProject>,
  options: {
    readonly selectedProjectKey: string | null;
    readonly projectGroupingMode: SidebarProjectGroupingMode;
  },
): HomeProjectScope | null {
  // A legacy per-environment scratch key resolves here; the stored value is only
  // rewritten when the user picks a filter.
  const key = resolveScratchProjectScopeKey(options.selectedProjectKey, projects, {
    sidebarProjectGroupingMode: options.projectGroupingMode,
    sidebarProjectGroupingOverrides: {},
  });
  return pickableProjectGroups(scopes).find((scope) => scope.key === key) ?? null;
}

export function findHomeProjectScope(
  scopes: ReadonlyArray<HomeProjectScope>,
  key: string | null,
): HomeProjectScope | null {
  if (key === null) {
    return null;
  }
  return (
    scopes.find((scope) => scope.key === key) ??
    scopes.find((scope) =>
      scope.projectRefs.some(
        (projectRef) => scopedProjectKey(projectRef.environmentId, projectRef.projectId) === key,
      ),
    ) ??
    null
  );
}

export function sortHomeProjectScopes(input: {
  readonly scopes: ReadonlyArray<HomeProjectScope>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly pendingTasks: ReadonlyArray<PendingNewTask>;
  readonly projectSortOrder: HomeProjectSortOrder;
}): ReadonlyArray<HomeProjectScope> {
  const scopeKeyByProjectRef = new Map(
    input.scopes.flatMap((scope) =>
      scope.projectRefs.map(
        (projectRef) =>
          [scopedProjectKey(projectRef.environmentId, projectRef.projectId), scope.key] as const,
      ),
    ),
  );
  const latestActivityByScope = new Map<string, number>();
  const recordActivity = (scopeKey: string | undefined, timestamp: number) => {
    if (!scopeKey || !Number.isFinite(timestamp)) return;
    latestActivityByScope.set(
      scopeKey,
      Math.max(latestActivityByScope.get(scopeKey) ?? Number.NEGATIVE_INFINITY, timestamp),
    );
  };

  for (const thread of input.threads) {
    if (thread.archivedAt !== null) continue;
    recordActivity(
      scopeKeyByProjectRef.get(scopedProjectKey(thread.environmentId, thread.projectId)),
      getThreadSortTimestamp(thread, input.projectSortOrder),
    );
  }
  for (const pendingTask of input.pendingTasks) {
    recordActivity(
      scopeKeyByProjectRef.get(scopedProjectKey(pendingTask.environmentId, pendingTask.projectId)),
      Date.parse(pendingTask.createdAt),
    );
  }

  return Arr.sort(
    input.scopes,
    Order.mapInput(
      Order.Struct({
        timestamp: Order.flip(Order.Number),
        title: Order.String,
        key: Order.String,
      }),
      (scope: HomeProjectScope) => ({
        timestamp:
          latestActivityByScope.get(scope.key) ??
          Math.max(
            ...scope.projects.map((project) =>
              getProjectSortTimestamp(project, input.projectSortOrder),
            ),
          ),
        title: scope.title,
        key: scope.key,
      }),
    ),
  );
}

/**
 * Default home view only surfaces threads active within this window, to keep the
 * screen compact while keeping recent work visible.
 */
const RECENT_THREAD_WINDOW_MS = 5 * 24 * 60 * 60 * 1000;
/** Fallback when a project has no threads inside the recency window. */
const RECENT_THREAD_FALLBACK_COUNT = 3;

export interface HomeThreadGroup {
  readonly projectRefs?: ReadonlyArray<ScopedProjectRef>;
  readonly key: string;
  readonly title: string;
  readonly representative: EnvironmentProject;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly pendingTasks: ReadonlyArray<PendingNewTask>;
  /** Full sorted thread history for the group (revealed when expanded / searching). */
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  /** Subset shown by default: threads from the last few days, or the most recent few. */
  readonly recentThreads: ReadonlyArray<EnvironmentThreadShell>;
  /**
   * For aggregated groups, the member owning the most recent thread (the machine last
   * worked on), not the first member. Null only for synthetic pending-project groups,
   * whose "project" is a placeholder built from queued-task metadata.
   */
  readonly newThreadTarget: EnvironmentProject | null;
}

interface MutableHomeThreadGroup {
  readonly projectRefs?: ReadonlyArray<ScopedProjectRef>;
  readonly key: string;
  readonly projects: EnvironmentProject[];
  readonly pendingTasks: PendingNewTask[];
  readonly threads: EnvironmentThreadShell[];
}

function groupSortTimestamp(group: HomeThreadGroup, sortOrder: HomeProjectSortOrder): number {
  const latestThread = group.threads.reduce(
    (latest, thread) => Math.max(latest, getThreadSortTimestamp(thread, sortOrder)),
    Number.NEGATIVE_INFINITY,
  );
  return group.pendingTasks.reduce((latest, pendingTask) => {
    const timestamp = Date.parse(pendingTask.createdAt);
    return Number.isNaN(timestamp) ? latest : Math.max(latest, timestamp);
  }, latestThread);
}

/**
 * Trims a group's threads to recent activity for the default home view.
 * `sortedThreads` must already be ordered newest-first for `threadSortOrder`.
 * Keeps threads within {@link RECENT_THREAD_WINDOW_MS}; when none qualify, keeps
 * the most recent {@link RECENT_THREAD_FALLBACK_COUNT} so a project never vanishes.
 */
function selectRecentThreads(
  sortedThreads: ReadonlyArray<EnvironmentThreadShell>,
  threadSortOrder: SidebarThreadSortOrder,
  now: number,
  queuedThreadKeys: ReadonlySet<string> | undefined,
): ReadonlyArray<EnvironmentThreadShell> {
  const cutoff = now - RECENT_THREAD_WINDOW_MS;
  const recent = sortedThreads.filter(
    (thread) => getThreadSortTimestamp(thread, threadSortOrder) >= cutoff,
  );
  const baseline =
    recent.length > 0 ? recent : sortedThreads.slice(0, RECENT_THREAD_FALLBACK_COUNT);
  if (!queuedThreadKeys?.size) return baseline;
  const baselineKeys = new Set(
    baseline.map((thread) => scopedThreadKey(thread.environmentId, thread.id)),
  );
  // Queue admission must not replace the fallback for an otherwise stale project.
  return sortedThreads.filter((thread) => {
    const key = scopedThreadKey(thread.environmentId, thread.id);
    return baselineKeys.has(key) || queuedThreadKeys.has(key);
  });
}

export function buildHomeThreadGroups(input: {
  readonly accountSections?: AccountSectionContext | undefined;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly pendingTasks?: ReadonlyArray<PendingNewTask>;
  /** Thread keys with a message waiting in the outbox; kept in the default view. */
  readonly queuedThreadKeys?: ReadonlySet<string>;
  readonly environmentId: EnvironmentId | null;
  readonly searchQuery: string;
  readonly matchedThreadKeys?: ReadonlySet<string>;
  readonly projectSortOrder: HomeProjectSortOrder;
  readonly threadSortOrder: SidebarThreadSortOrder;
  readonly projectGroupingMode: SidebarProjectGroupingMode;
  /** Current time used for the recency window; defaults to now. Injectable for tests. */
  readonly now?: number;
  readonly includeStaveProjects?: boolean;
  readonly sagaIndex?: ReadonlyArray<SagaProjectIndexEntry>;
  readonly resolve?: MessageResolver;
}): ReadonlyArray<HomeThreadGroup> {
  if (input.accountSections) {
    const context = input.accountSections;
    return [...context.accounts.map((account) => account.accountId), null].flatMap((accountId) =>
      buildHomeThreadGroups({
        ...input,
        accountSections: undefined,
        projects: input.projects.filter(
          (project) => accountForEnvironment(context, project.environmentId) === accountId,
        ),
        threads: input.threads.filter(
          (thread) => accountForEnvironment(context, thread.environmentId) === accountId,
        ),
        pendingTasks: input.pendingTasks?.filter(
          (task) => accountForEnvironment(context, task.environmentId) === accountId,
        ),
      }).map((group) => ({ ...group, key: accountScopedKey(group.key, accountId) })),
    );
  }
  const now = input.now ?? Date.now();
  const groups = new Map<string, MutableHomeThreadGroup>();
  const groupTitleByKey = new Map<string, string>();
  const groupKeyByProjectKey = new Map<string, string>();

  // Search, empty-space visibility, and saga ancestry must see the same physical
  // groups as the rendered hierarchy. Filter-menu scopes remain logical.
  const scopes = buildHomeProjectScopes({ ...input, physicalStaveGroups: true }, input.resolve);
  for (const scope of scopes) {
    groupTitleByKey.set(scope.key, scope.title);
    groups.set(scope.key, {
      key: scope.key,
      projects: [...scope.projects],
      projectRefs: scope.projectRefs,
      pendingTasks: [],
      threads: [],
    });
    for (const projectRef of scope.projectRefs) {
      groupKeyByProjectKey.set(
        scopedProjectKey(projectRef.environmentId, projectRef.projectId),
        scope.key,
      );
    }
  }

  for (const pendingTask of input.pendingTasks ?? []) {
    if (input.environmentId !== null && pendingTask.environmentId !== input.environmentId) {
      continue;
    }

    const physicalKey = scopedProjectKey(pendingTask.environmentId, pendingTask.projectId);
    let groupKey = groupKeyByProjectKey.get(physicalKey);
    if (!groupKey) {
      // The project shell is not loaded (environment offline / project gone).
      // A queued task must stay visible and deletable regardless, so build a
      // standalone group from the metadata snapshotted at enqueue time.
      groupKey = `pending-project:${physicalKey}`;
      groupKeyByProjectKey.set(physicalKey, groupKey);
      groups.set(groupKey, {
        key: groupKey,
        projects: [
          {
            environmentId: pendingTask.environmentId,
            id: pendingTask.projectId,
            title: pendingTask.projectTitle ?? (input.resolve ?? m)(msg("Unknown project")),
            workspaceRoot: pendingTask.projectCwd ?? String(pendingTask.projectId),
            repositoryIdentity: null,
            defaultModelSelection: null,
            scripts: [],
            createdAt: pendingTask.createdAt,
            updatedAt: pendingTask.createdAt,
          },
        ],
        pendingTasks: [],
        threads: [],
      });
    }
    groups.get(groupKey)?.pendingTasks.push(pendingTask);
  }

  for (const thread of input.threads) {
    if (thread.archivedAt !== null) {
      continue;
    }
    if (input.environmentId !== null && thread.environmentId !== input.environmentId) {
      continue;
    }

    const physicalKey = scopedProjectKey(thread.environmentId, thread.projectId);
    const groupKey = groupKeyByProjectKey.get(physicalKey);
    if (!groupKey) {
      continue;
    }
    groups.get(groupKey)?.threads.push(thread);
  }

  const query = input.searchQuery.trim().toLocaleLowerCase();
  const result: HomeThreadGroup[] = [];
  const ancestorCandidates = new Set<string>();

  for (const group of groups.values()) {
    const representative = group.projects[0];
    if (
      !representative ||
      (group.threads.length === 0 &&
        group.pendingTasks.length === 0 &&
        !(input.includeStaveProjects && representative.stave))
    ) {
      continue;
    }

    const title =
      groupTitleByKey.get(group.key) ??
      deriveProjectGroupLabel({
        groupKey: group.key,
        representative,
        members: group.projects,
      });
    const groupMatches =
      query.length === 0 ||
      title.toLocaleLowerCase().includes(query) ||
      group.projects.some((project) => project.title.toLocaleLowerCase().includes(query));
    const matchingThreads = groupMatches
      ? group.threads
      : group.threads.filter(
          (thread) =>
            thread.title.toLocaleLowerCase().includes(query) ||
            threadPullRequestSearchTerms(thread).some((term) =>
              term.toLocaleLowerCase().includes(query),
            ) ||
            input.matchedThreadKeys?.has(
              threadSearchMatchKey({
                environmentId: thread.environmentId,
                threadId: thread.id,
              }),
            ) === true,
        );
    const matchingPendingTasks = groupMatches
      ? group.pendingTasks
      : group.pendingTasks.filter((pendingTask) =>
          pendingTask.title.toLocaleLowerCase().includes(query),
        );

    if (
      matchingThreads.length === 0 &&
      matchingPendingTasks.length === 0 &&
      !(input.includeStaveProjects && representative.stave && groupMatches)
    ) {
      if (input.includeStaveProjects && group.projects.some((project) => project.stave?.isSaga)) {
        ancestorCandidates.add(group.key);
      } else continue;
    }

    const sortedThreads = sortThreads(matchingThreads, input.threadSortOrder);
    // An active search should reach the full history, so the recency window
    // only trims the default (no-query) view.
    const recentThreads =
      query.length === 0
        ? selectRecentThreads(sortedThreads, input.threadSortOrder, now, input.queuedThreadKeys)
        : sortedThreads;

    // A stale project id still resolves to the canonical member with the same
    // environment/path, so quick creation follows the machine with the newest activity.
    const lastActiveProject = Arr.head(sortedThreads).pipe(
      Option.flatMap((thread) =>
        Arr.findFirst(
          input.projects,
          (project) =>
            project.environmentId === thread.environmentId && project.id === thread.projectId,
        ),
      ),
      Option.flatMap((threadProject) =>
        Arr.findFirst(
          group.projects,
          (project) =>
            derivePhysicalProjectKey(project) === derivePhysicalProjectKey(threadProject),
        ),
      ),
      Option.getOrNull,
    );

    result.push({
      key: group.key,
      title,
      representative,
      projects: group.projects,
      projectRefs: group.projectRefs,
      pendingTasks: matchingPendingTasks,
      threads: sortedThreads,
      recentThreads,
      newThreadTarget: group.key.startsWith("pending-project:")
        ? null
        : (lastActiveProject ?? representative),
    });
  }

  // A matching member keeps its real saga heading during search, even when the
  // coordinator itself has no matching thread. Unrelated empty sagas stay hidden.
  const retainedAncestors = new Set<string>();
  if (ancestorCandidates.size > 0) {
    const tree = buildSagaProjectTree(
      result.map((group) => ({
        key: group.key,
        label: group.title,
        representative: group.representative,
        members: group.projects.map((project) => ({
          project,
          physicalProjectKey: derivePhysicalProjectKey(project),
        })),
        memberProjectRefs:
          group.projectRefs ??
          group.projects.map((project) => ({
            environmentId: project.environmentId,
            projectId: project.id,
          })),
        pinned: group.projects.some((project) => project.pinnedAt != null),
        archived: group.projects.every((project) => project.archivedAt != null),
      })),
      input.sagaIndex ?? [],
    );
    for (const node of tree) {
      if (node.children.some((child) => !ancestorCandidates.has(child.group.key)))
        retainedAncestors.add(node.group.key);
    }
  }
  return Arr.sort(
    result.filter(
      (group) => !ancestorCandidates.has(group.key) || retainedAncestors.has(group.key),
    ),
    Order.mapInput(
      Order.Struct({
        timestamp: Order.flip(Order.Number),
        title: Order.String,
        key: Order.String,
      }),
      (group: HomeThreadGroup) => ({
        timestamp: groupSortTimestamp(group, input.projectSortOrder),
        title: group.title,
        key: group.key,
      }),
    ),
  );
}
