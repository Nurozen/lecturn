import { msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import type {
  ExternalSessionImportFailure,
  ExternalSessionOrigin,
  ExternalSessionSummary,
  ModelSelection,
  ProviderInstanceId,
  ServerProvider,
} from "@lecturn/contracts";

import { isHiddenInProjectsMode } from "@lecturn/client-runtime/state/app-projects";
import { normalizeProjectPathForComparison } from "@lecturn/client-runtime/state/projects";
import { getDefaultProviderInstanceModel } from "../providerInstances";

/** Marks the palette view whose groups are swapped for the live session list. */
export const IMPORT_SESSION_VIEW_VALUE = "import-session";
/** Marks the add-project view whose groups are swapped for the live folder list. */
export const IMPORT_FOLDER_VIEW_VALUE = "import-folder";
/** Per-instance page size: the contract's maximum, fetched once and filtered client-side. */
export const IMPORT_SESSION_LIST_LIMIT = 100;

// The notes and reasons below are marked with `msg()`; resolve them before showing.
export const IMPORT_SESSION_COST_NOTE = msg(
  "The first message re-reads the whole session, so large sessions use more of your plan.",
);
export const IMPORT_SESSION_TRUNCATED_NOTE = msg(
  "Showing the {count} most recent sessions per provider.",
  { count: IMPORT_SESSION_LIST_LIMIT },
);
export const IMPORT_FOLDERS_TRUNCATED_NOTE = msg(
  "Showing folders from the {count} most recent sessions per provider.",
  { count: IMPORT_SESSION_LIST_LIMIT },
);
export const IMPORT_SESSION_UNMATCHED_FOLDER_REASON = msg("Add this folder as a project to import");
/** A project's list also holds sessions from its git worktrees, which Lecturn may not manage. */
export const IMPORT_SESSION_OTHER_FOLDER_REASON = msg("This session ran in a different folder");

/**
 * Provider instances whose sessions can be imported in an environment. Imports
 * run on a fork, so the environment's `threadForking` capability gates every
 * instance; unknown `externalSessions` values read as unsupported.
 */
export function listImportCapableProviders(input: {
  readonly supportsForking: boolean;
  readonly providers: ReadonlyArray<ServerProvider>;
}): ReadonlyArray<ServerProvider> {
  if (!input.supportsForking) return [];
  return input.providers.filter(
    (provider) =>
      provider.externalSessions === "supported" &&
      provider.enabled &&
      provider.availability !== "unavailable",
  );
}

export type ExternalSessionsInstanceResult =
  | {
      readonly providerInstanceId: ProviderInstanceId;
      readonly ok: true;
      readonly sessions: ReadonlyArray<ExternalSessionSummary>;
      readonly truncated: boolean;
    }
  | { readonly providerInstanceId: ProviderInstanceId; readonly ok: false };

/** One list across instances, newest first. A failed instance never hides the rest. */
export function mergeExternalSessionResults(
  results: ReadonlyArray<ExternalSessionsInstanceResult>,
): {
  readonly sessions: ReadonlyArray<ExternalSessionSummary>;
  readonly truncated: boolean;
  readonly failedInstanceIds: ReadonlyArray<ProviderInstanceId>;
} {
  const sessions = results
    .flatMap((result) => (result.ok ? result.sessions : []))
    .toSorted(
      (left, right) =>
        Date.parse(right.updatedAt) - Date.parse(left.updatedAt) ||
        left.sessionId.localeCompare(right.sessionId),
    );
  return {
    sessions,
    truncated: results.some((result) => result.ok && result.truncated),
    failedInstanceIds: results.flatMap((result) => (result.ok ? [] : [result.providerInstanceId])),
  };
}

interface ImportTargetProject {
  readonly id: string;
  readonly workspaceRoot: string;
}

export type ImportTarget<TProject extends ImportTargetProject> =
  | {
      readonly kind: "importable";
      readonly project: TProject;
      readonly worktreePath: string | null;
      readonly branch: string | null;
    }
  | { readonly kind: "blocked"; readonly reason: string };

/**
 * A cwd that is a project root or a known thread worktree imports there; any other cwd
 * blocks with `unmatchedReason`, since a thread never runs outside the session's folder or
 * in one Lecturn does not manage. `projects` and `threads` must belong to the environment
 * the sessions were listed from.
 */
export function createImportTargetResolver<TProject extends ImportTargetProject>(input: {
  readonly projects: ReadonlyArray<TProject>;
  readonly threads: ReadonlyArray<{
    readonly projectId: string;
    readonly worktreePath: string | null;
    readonly branch: string | null;
  }>;
  readonly unmatchedReason: string;
}): (sessionCwd: string) => ImportTarget<TProject> {
  const projectById = new Map(input.projects.map((project) => [project.id, project] as const));
  const targetByPath = new Map<string, ImportTarget<TProject>>();
  // Worktrees first so a project root registered at the same path wins.
  for (const thread of input.threads) {
    const project = projectById.get(thread.projectId);
    if (thread.worktreePath === null || project === undefined) continue;
    targetByPath.set(normalizeProjectPathForComparison(thread.worktreePath), {
      kind: "importable",
      project,
      worktreePath: thread.worktreePath,
      branch: thread.branch,
    });
  }
  for (const project of input.projects) {
    targetByPath.set(normalizeProjectPathForComparison(project.workspaceRoot), {
      kind: "importable",
      project,
      worktreePath: null,
      branch: null,
    });
  }
  const blocked: ImportTarget<TProject> = { kind: "blocked", reason: input.unmatchedReason };
  return (sessionCwd) => targetByPath.get(normalizeProjectPathForComparison(sessionCwd)) ?? blocked;
}

/**
 * The projects a session can be imported into: none that Projects mode hides, except the
 * current one, which comes last so that it wins over another project on the same folder.
 */
export function importTargetProjects<
  TProject extends ImportTargetProject & Parameters<typeof isHiddenInProjectsMode>[0],
>(projects: ReadonlyArray<TProject>, currentProjectId: string): ReadonlyArray<TProject> {
  return [
    ...projects.filter(
      (project) => project.id !== currentProjectId && !isHiddenInProjectsMode(project),
    ),
    ...projects.filter((project) => project.id === currentProjectId),
  ];
}

/** Whether a row should name its folder: the session ran somewhere other than the scoped project's root. */
export function sessionRanOutsideFolder(sessionCwd: string, folder: string): boolean {
  return (
    normalizeProjectPathForComparison(sessionCwd) !== normalizeProjectPathForComparison(folder)
  );
}

/** Session ids that already back a thread. Re-importing stays allowed: each import is its own fork. */
export function collectImportedSessionIds(
  threads: ReadonlyArray<{
    readonly importedFrom?: { readonly sessionId: string } | null | undefined;
  }>,
): ReadonlySet<string> {
  return new Set(
    threads.flatMap((thread) => (thread.importedFrom ? [thread.importedFrom.sessionId] : [])),
  );
}

export function externalSessionTitle(
  session: Pick<ExternalSessionSummary, "title" | "firstPrompt">,
  resolve: MessageResolver,
): string {
  return session.title || session.firstPrompt || resolve(msg("Untitled session"));
}

export function externalSessionSearchTerms(
  session: Pick<ExternalSessionSummary, "title" | "firstPrompt" | "gitBranch">,
): ReadonlyArray<string> {
  return [session.title, session.firstPrompt ?? "", session.gitBranch ?? ""];
}

function externalSessionOriginLabel(
  origin: ExternalSessionOrigin | undefined,
  resolve: MessageResolver,
): string | null {
  switch (origin) {
    case "cli":
      return "CLI";
    case "desktop":
      return resolve(msg("Desktop app"));
    case "ide":
      return "IDE";
    default:
      return null;
  }
}

export function formatSessionSize(sizeBytes: number): string {
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 ** 2) return `${Math.round(sizeBytes / 1024)} KB`;
  if (sizeBytes < 1024 ** 3) return `${(sizeBytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(sizeBytes / 1024 ** 3).toFixed(1)} GB`;
}

/** Text parts of a row's metadata line, after the provider and before the branch. */
export function externalSessionMetadataParts(
  input: {
    readonly origin: ExternalSessionOrigin | undefined;
    readonly updatedLabel: string | null;
    readonly sizeBytes: number | undefined;
    readonly imported: boolean;
  },
  resolve: MessageResolver,
): ReadonlyArray<string> {
  const originLabel = externalSessionOriginLabel(input.origin, resolve);
  return [
    ...(originLabel ? [originLabel] : []),
    ...(input.updatedLabel ? [input.updatedLabel] : []),
    ...(input.sizeBytes === undefined ? [] : [formatSessionSize(input.sizeBytes)]),
    ...(input.imported ? [resolve(msg("Imported"))] : []),
  ];
}

export function threadImportFailureMessage(
  reason: ExternalSessionImportFailure,
  resolve: MessageResolver,
): string {
  switch (reason) {
    case "forking-disabled":
      return resolve(msg("Update the Lecturn server on this environment to import sessions."));
    case "provider-unsupported":
      return resolve(msg("This provider cannot import sessions created outside Lecturn."));
    case "provider-unavailable":
      return resolve(msg("That provider is disabled or no longer configured."));
    case "session-not-found":
      return resolve(msg("That session no longer exists."));
    case "unreadable":
      return resolve(msg("That session could not be read."));
    case "empty-session":
      return resolve(msg("That session has no messages to import."));
  }
}

/**
 * The model an imported thread starts on. The session fixes the instance, so
 * the usual new-thread sources apply only when they already target it: the
 * project's default, then the last model picked for that instance, then the
 * instance's own default.
 */
export function resolveImportModelSelection(input: {
  readonly instanceId: ProviderInstanceId;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly projectDefault: ModelSelection | null | undefined;
  readonly stickySelection: ModelSelection | null | undefined;
}): ModelSelection | null {
  for (const candidate of [input.projectDefault, input.stickySelection]) {
    if (candidate?.instanceId === input.instanceId) return candidate;
  }
  const model = getDefaultProviderInstanceModel(input.providers, input.instanceId);
  return model ? { instanceId: input.instanceId, model } : null;
}
