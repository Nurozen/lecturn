/**
 * Archived Stave spaces keep their Lecturn project (rooted at the `.archive/` entry) and threads,
 * hidden from project lists and reached again through New project → Stave → Existing space.
 * Restoring reuses the hidden project when one survives, else the server creates one. Runners take
 * an injected client so each surface binds them to its own operation manager.
 */

import type {
  ProjectId,
  StaveDryRunPlan,
  StaveOperation,
  StaveOperationResult,
  StaveRestoreSpaceOperation,
  StaveSpaceListRow,
} from "@lecturn/contracts";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

import { thrownErrorMessage } from "../errors/translatable.ts";
import type { StaveOperationState } from "./staveOperation.ts";

type StaveStateLike = {
  readonly stave?: { readonly state?: string | undefined } | null | undefined;
};

/** Archived spaces are reached from New project → Stave, not from project lists. */
export function isArchivedStaveProject(project: StaveStateLike): boolean {
  return project.stave?.state === "archived";
}

export function withoutArchivedStaveProjects<Project extends StaveStateLike>(
  projects: ReadonlyArray<Project>,
): Project[] {
  return projects.filter((project) => !isArchivedStaveProject(project));
}

/**
 * Projects offered by lists and pickers. Returns the input unchanged when
 * nothing is archived, so memoized consumers keep identity.
 */
export function listedProjects<Project extends StaveStateLike>(
  projects: ReadonlyArray<Project>,
): ReadonlyArray<Project> {
  return projects.some(isArchivedStaveProject) ? withoutArchivedStaveProjects(projects) : projects;
}

/** Stamps from `.stave.yaml` and `space list` differ only in trailing fraction digits. */
function sameStaveIncarnation(left: string, right: string): boolean {
  const key = (value: string) => {
    const match = /^(.*T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
    if (match === null) return null;
    const seconds = Date.parse(`${match[1]}${match[3]}`);
    return Number.isFinite(seconds) ? `${seconds}.${(match[2] ?? "").padEnd(9, "0")}` : null;
  };
  const first = key(left);
  return first !== null && first === key(right);
}

export interface StaveProjectRef {
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly stave?:
    | {
        readonly spaceId: string;
        readonly createdAt?: string | undefined;
        readonly state?: string | undefined;
      }
    | null
    | undefined;
}

export interface ExistingStaveSpace {
  /** The `space list` path; unique across live spaces and archive entries. */
  readonly key: string;
  readonly spaceId: string;
  readonly path: string;
  readonly isSaga: boolean;
  readonly archived: boolean;
  readonly archiveBasename: string | null;
  readonly archivedAt: string | null;
  readonly manifestCreatedAt: string | null;
  readonly repoNames: ReadonlyArray<string>;
  /** The hidden project a restore brings back, with its threads; null when none survives. */
  readonly project: { readonly id: ProjectId; readonly title: string } | null;
  readonly row: StaveSpaceListRow;
}

export type ExistingStaveSpaceKind = "space" | "saga";

function rowSpaceId(row: StaveSpaceListRow): string {
  return row.logicalId ?? row.id;
}

function ownsRow(project: StaveProjectRef, row: StaveSpaceListRow): boolean {
  if (project.workspaceRoot === row.path) return true;
  const stave = project.stave;
  return (
    stave != null &&
    stave.spaceId === rowSpaceId(row) &&
    stave.createdAt !== undefined &&
    row.manifestCreatedAt !== undefined &&
    sameStaveIncarnation(stave.createdAt, row.manifestCreatedAt) &&
    // A live space's project sits on the live root; an archive's is hidden on its entry.
    (stave.state === "archived") === row.archived
  );
}

/**
 * The rows the Existing space/saga picker offers: spaces of `kind` that are
 * not visible projects (active but never added, or archived), archives only
 * when `showArchived`. Active rows come first by id, archives newest first.
 * `archivedCount` counts archives whether shown or not, for the toggle label.
 */
export function existingStaveSpaces(input: {
  readonly rows: ReadonlyArray<StaveSpaceListRow>;
  readonly projects: ReadonlyArray<StaveProjectRef>;
  readonly kind: ExistingStaveSpaceKind;
  readonly showArchived: boolean;
}): { readonly entries: ReadonlyArray<ExistingStaveSpace>; readonly archivedCount: number } {
  const active: ExistingStaveSpace[] = [];
  const archived: ExistingStaveSpace[] = [];
  for (const row of input.rows) {
    if (row.error !== undefined || row.isSaga !== (input.kind === "saga")) continue;
    const owner = input.projects.find((project) => ownsRow(project, row)) ?? null;
    if (!row.archived && owner !== null && !isArchivedStaveProject(owner)) continue;
    const entry: ExistingStaveSpace = {
      key: row.path,
      spaceId: rowSpaceId(row),
      path: row.path,
      isSaga: row.isSaga,
      archived: row.archived,
      archiveBasename: row.archiveBasename ?? null,
      archivedAt: row.archivedAt ?? null,
      manifestCreatedAt: row.manifestCreatedAt ?? null,
      repoNames: row.repos.map((repo) => repo.name),
      project: owner === null ? null : { id: owner.id, title: owner.title },
      row,
    };
    (row.archived ? archived : active).push(entry);
  }
  active.sort((left, right) => left.spaceId.localeCompare(right.spaceId));
  archived.sort(
    (left, right) =>
      (right.archivedAt ?? "").localeCompare(left.archivedAt ?? "") ||
      left.key.localeCompare(right.key),
  );
  return {
    entries: input.showArchived ? [...active, ...archived] : active,
    archivedCount: archived.length,
  };
}

const ARCHIVE_DATE_FORMAT = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

/**
 * The secondary line of a picker row. An archive shows when it was archived
 * and its `.archive/` entry, since one id can be archived many times.
 */
export function existingStaveSpaceDetail(
  entry: ExistingStaveSpace,
  resolve: MFunctionType,
  formatDate: (iso: string) => string = (iso) => ARCHIVE_DATE_FORMAT.format(Date.parse(iso)),
): string {
  if (!entry.archived) {
    return entry.repoNames.length > 0 ? entry.repoNames.join(", ") : resolve(msg("No repos"));
  }
  const parts = [
    entry.archivedAt === null
      ? resolve(msg("Archived", { $context: "state of a Stave space" }))
      : resolve(msg("Archived {date}", { date: formatDate(entry.archivedAt) })),
  ];
  if (entry.archiveBasename !== null) parts.push(entry.archiveBasename);
  return parts.join(" · ");
}

// ── Restore, undo and delete ─────────────────────────────────

export interface StaveRestoreStep {
  readonly spaceId: string;
  readonly operation: StaveRestoreSpaceOperation;
}

function restoreStep(row: StaveSpaceListRow): StaveRestoreStep | null {
  if (!row.archived || row.archiveBasename === undefined) return null;
  return {
    spaceId: rowSpaceId(row),
    operation: {
      kind: "restoreSpace",
      workspaceRoot: row.path,
      from: row.archiveBasename,
      ...(row.manifestCreatedAt === undefined
        ? {}
        : { expectedManifestCreatedAt: row.manifestCreatedAt }),
    },
  };
}

/**
 * The restores that bring an archive back: the entry itself, then for a saga
 * each rostered member that is still archived (the newest matching archive),
 * in roster order.
 */
export function staveRestoreSteps(
  row: StaveSpaceListRow,
  rows: ReadonlyArray<StaveSpaceListRow>,
): ReadonlyArray<StaveRestoreStep> {
  const own = restoreStep(row);
  if (own === null) return [];
  const members = (row.isSaga ? (row.sagaMembers ?? []) : []).flatMap((member) => {
    const archives = rows
      .filter(
        (candidate) =>
          candidate.archived &&
          !candidate.isSaga &&
          candidate.error === undefined &&
          rowSpaceId(candidate) === member.id &&
          (member.createdAt === undefined ||
            (candidate.manifestCreatedAt !== undefined &&
              sameStaveIncarnation(candidate.manifestCreatedAt, member.createdAt))),
      )
      .sort((left, right) => (right.archivedAt ?? "").localeCompare(left.archivedAt ?? ""));
    const step = archives[0] === undefined ? null : restoreStep(archives[0]);
    return step === null ? [] : [step];
  });
  return [own, ...members];
}

export interface StaveArchiveUndo {
  readonly kind: "space" | "saga";
  readonly title: string;
  readonly description: string;
  /** Archive entries to restore, saga space first, members in dependency order. */
  readonly paths: ReadonlyArray<string>;
}

const STAVE_ARCHIVE_RESTORE_HINT = msg("Restore it any time from New project → Stave.");

/** The undo toast an archive's result earns; null for anything else. */
export function staveArchiveUndo(
  result: StaveOperationResult,
  resolve: MFunctionType,
): StaveArchiveUndo | null {
  if (result.kind === "archiveSpace") {
    return {
      kind: "space",
      title: resolve(msg("Space archived")),
      description: resolve(STAVE_ARCHIVE_RESTORE_HINT),
      paths: [result.result.archivedPath],
    };
  }
  if (result.kind === "sagaArchive" && result.result.action === "archived") {
    const members = result.result.members
      .filter((member) => member.action === "archived" && member.archivedPath !== undefined)
      .map((member) => member.archivedPath!)
      // Teardown ran in reverse dependency order; restore runs forward.
      .reverse();
    return {
      kind: "saga",
      title: resolve(msg("Saga archived")),
      description: resolve(STAVE_ARCHIVE_RESTORE_HINT),
      paths: [
        ...(result.result.sagaArchivedPath === undefined ? [] : [result.result.sagaArchivedPath]),
        ...members,
      ],
    };
  }
  return null;
}

export interface StaveArchiveClient {
  /** Runs one Stave operation to its settled state (the surface's operation manager). */
  readonly run: (operationId: string, operation: StaveOperation) => Promise<StaveOperationState>;
  /** A fresh `stave.listSpaces({ includeArchived: true })`. */
  readonly listSpaces: () => Promise<ReadonlyArray<StaveSpaceListRow>>;
  /** `stave.dryRun`, used to bind a saga teardown to its reviewed scope. */
  readonly dryRun: (operation: StaveOperation) => Promise<StaveDryRunPlan>;
  readonly newOperationId: () => string;
}

export type StaveArchiveTaskState =
  | {
      readonly status: "running";
      readonly label: string;
      readonly step: number;
      readonly total: number;
      /** The Stave operation in flight, for a progress view; null between operations. */
      readonly operationId: string | null;
    }
  | {
      readonly status: "finished";
      /** The restored space's project, opened once the shell reaches `sequence`. */
      readonly projectId: ProjectId | null;
      readonly sequence: number | null;
      /** The restored space's live root and manifest stamp (a saga adopting it needs both). */
      readonly restored: { readonly spacePath: string; readonly createdAt: string } | null;
    }
  | { readonly status: "failed"; readonly message: string };

type OnState = (state: StaveArchiveTaskState) => void;

class StaveArchiveTaskError extends Schema.TaggedError<StaveArchiveTaskError>()(
  "StaveArchiveTaskError",
  { message: Schema.String },
) {}

/** The failure's own text, or null when it has none. */
function describe(error: unknown, resolve: MFunctionType): string | null {
  const message = thrownErrorMessage(error, resolve);
  return message === null || message.trim() === "" ? null : message;
}

/** One entry's restore or permanent deletion, as the progress line names it. */
interface StepProgress {
  readonly action: "restore" | "delete";
  readonly spaceId: string;
  readonly step: number;
  readonly total: number;
}

function stepLabel({ action, spaceId }: StepProgress, resolve: MFunctionType): string {
  return action === "restore"
    ? resolve(msg("Restore {spaceId}", { spaceId }))
    : resolve(msg("Delete {spaceId}", { spaceId }));
}

function runningState(
  progress: StepProgress,
  operationId: string | null,
  resolve: MFunctionType,
): StaveArchiveTaskState {
  const { step, total } = progress;
  return { status: "running", label: stepLabel(progress, resolve), step, total, operationId };
}

async function runStep(
  client: StaveArchiveClient,
  operation: StaveOperation,
  progress: StepProgress,
  resolve: MFunctionType,
  onState: OnState,
): Promise<StaveOperationResult> {
  const operationId = client.newOperationId();
  onState(runningState(progress, operationId, resolve));
  const state = await client.run(operationId, operation);
  if (state.status === "finished" && state.result !== undefined) return state.result;
  const { action, spaceId } = progress;
  if (state.status === "failed") {
    throw new StaveArchiveTaskError({
      message:
        state.error?.message ??
        (action === "restore"
          ? resolve(msg("Restore {spaceId} failed.", { spaceId }))
          : resolve(msg("Delete {spaceId} failed.", { spaceId }))),
    });
  }
  throw new StaveArchiveTaskError({
    message:
      action === "restore"
        ? resolve(
            msg(
              'Lost the connection during "Restore {spaceId}". It may still finish on the server; reopen the list to check.',
              { spaceId },
            ),
          )
        : resolve(
            msg(
              'Lost the connection during "Delete {spaceId}". It may still finish on the server; reopen the list to check.',
              { spaceId },
            ),
          ),
  });
}

async function settle(
  resolve: MFunctionType,
  onState: OnState,
  body: () => Promise<StaveArchiveTaskState>,
): Promise<StaveArchiveTaskState> {
  let final: StaveArchiveTaskState;
  try {
    final = await body();
  } catch (error) {
    final = {
      status: "failed",
      message: describe(error, resolve) ?? resolve(msg("The Stave operation failed.")),
    };
  }
  onState(final);
  return final;
}

async function runRestoreSteps(
  client: StaveArchiveClient,
  steps: ReadonlyArray<StaveRestoreStep>,
  resolve: MFunctionType,
  onState: OnState,
): Promise<StaveArchiveTaskState> {
  if (steps.length === 0)
    throw new StaveArchiveTaskError({
      message: resolve(msg("This archive can no longer be restored.")),
    });
  let opened: {
    projectId: ProjectId | null;
    sequence: number | null;
    spacePath: string;
    createdAt: string;
  } | null = null;
  for (const [index, step] of steps.entries()) {
    const result = await runStep(
      client,
      step.operation,
      { action: "restore", spaceId: step.spaceId, step: index + 1, total: steps.length },
      resolve,
      onState,
    ).catch((error: unknown) => {
      if (index === 0) throw error;
      // Earlier entries stay restored; the failure must not read as "nothing changed".
      const names = {
        done: steps
          .slice(0, index)
          .map((earlier) => earlier.spaceId)
          .join(", "),
        spaceId: step.spaceId,
      };
      const reason = describe(error, resolve);
      throw new StaveArchiveTaskError({
        message:
          reason === null
            ? resolve(
                msg(
                  "Restored {done}, but restoring {spaceId} failed: the Stave operation failed.",
                  names,
                ),
              )
            : resolve(
                msg("Restored {done}, but restoring {spaceId} failed: {reason}", {
                  ...names,
                  reason,
                }),
              ),
      });
    });
    if (opened === null && result.kind === "restoreSpace") {
      opened = {
        // Servers before project reuse report neither.
        projectId: result.result.projectId ?? null,
        sequence: result.result.sequence ?? null,
        spacePath: result.result.spacePath,
        createdAt: result.result.manifest.createdAt,
      };
    }
  }
  return {
    status: "finished",
    projectId: opened?.projectId ?? null,
    sequence: opened?.sequence ?? null,
    restored: opened === null ? null : { spacePath: opened.spacePath, createdAt: opened.createdAt },
  };
}

/** Restores a picked archive (a saga with its archived members) into its project. */
export function restoreStaveArchive(
  client: StaveArchiveClient,
  target: { readonly row: StaveSpaceListRow; readonly rows: ReadonlyArray<StaveSpaceListRow> },
  resolve: MFunctionType,
  onState: OnState = () => {},
): Promise<StaveArchiveTaskState> {
  return settle(resolve, onState, () =>
    runRestoreSteps(client, staveRestoreSteps(target.row, target.rows), resolve, onState),
  );
}

/** Undo for an archive toast: re-reads the archive list and restores the entries it produced. */
export function undoStaveArchive(
  client: StaveArchiveClient,
  undo: StaveArchiveUndo,
  resolve: MFunctionType,
  onState: OnState = () => {},
): Promise<StaveArchiveTaskState> {
  return settle(resolve, onState, async () => {
    onState({
      status: "running",
      label: resolve(msg("Reading archives")),
      step: 0,
      total: 0,
      operationId: null,
    });
    const rows = await client.listSpaces();
    const steps = undo.paths.map((path) => {
      const row = rows.find((candidate) => candidate.archived && candidate.path === path);
      const step = row === undefined ? null : restoreStep(row);
      if (step === null)
        throw new StaveArchiveTaskError({
          message: resolve(msg("The archive at {path} is gone.", { path })),
        });
      return step;
    });
    return runRestoreSteps(client, steps, resolve, onState);
  });
}

/**
 * Permanently deletes an archive. Stave only destroys live spaces, so the entry is restored first
 * and then destroyed normally (owned memory kept, never forced), taking its project and threads. A
 * saga's archived members stay archived; a saga with live members is refused before any destroy.
 */
export function deleteStaveArchive(
  client: StaveArchiveClient,
  row: StaveSpaceListRow,
  resolve: MFunctionType,
  onState: OnState = () => {},
): Promise<StaveArchiveTaskState> {
  return settle(resolve, onState, async () => {
    const step = restoreStep(row);
    if (step === null)
      throw new StaveArchiveTaskError({
        message: resolve(msg("This archive can no longer be restored.")),
      });
    const restored = await runStep(
      client,
      step.operation,
      { action: "restore", spaceId: step.spaceId, step: 1, total: 2 },
      resolve,
      onState,
    );
    if (restored.kind !== "restoreSpace")
      throw new StaveArchiveTaskError({ message: resolve(msg("Restore did not finish.")) });
    const { spacePath, manifest } = restored.result;
    const progress: StepProgress = { action: "delete", spaceId: step.spaceId, step: 2, total: 2 };
    // Past the restore the entry is live again, so a failure must say so.
    const destroyed = <A>(run: Promise<A>) =>
      run.catch((error: unknown) => {
        const reason = describe(error, resolve);
        throw new StaveArchiveTaskError({
          message:
            reason === null
              ? resolve(
                  msg(
                    "{spaceId} was restored and is active again, but deleting it failed: the Stave operation failed.",
                    { spaceId: step.spaceId },
                  ),
                )
              : resolve(
                  msg(
                    "{spaceId} was restored and is active again, but deleting it failed: {reason}",
                    { spaceId: step.spaceId, reason },
                  ),
                ),
        });
      });
    if (row.isSaga) {
      const teardown = {
        kind: "sagaDestroy",
        sagaRoot: spacePath,
        expectedManifestCreatedAt: manifest.createdAt,
        force: false,
        memory: "keep",
      } as const;
      onState(runningState(progress, null, resolve));
      const review = (await destroyed(client.dryRun(teardown))).sagaReview;
      if (review === undefined)
        throw new StaveArchiveTaskError({
          message: resolve(
            msg("The saga space was restored, but its teardown scope could not be reviewed."),
          ),
        });
      const live = review.participants.filter(
        (participant) => participant.state === "live" && participant.workspaceRoot !== spacePath,
      );
      if (live.length > 0)
        throw new StaveArchiveTaskError({
          message: resolve(
            msg(
              "The saga space was restored, but members {members} are still live. Archive or remove them, then delete the saga from its settings.",
              { members: live.map((member) => member.spaceId).join(", ") },
            ),
          ),
        });
      await destroyed(
        runStep(
          client,
          { ...teardown, expectedSagaReview: review.fingerprint },
          progress,
          resolve,
          onState,
        ),
      );
    } else {
      await destroyed(
        runStep(
          client,
          {
            kind: "destroySpace",
            workspaceRoot: spacePath,
            expectedManifestCreatedAt: manifest.createdAt,
            force: false,
            memory: "keep",
            sagaRemoveConfirmed: true,
          },
          progress,
          resolve,
          onState,
        ),
      );
    }
    return { status: "finished", projectId: null, sequence: null, restored: null };
  });
}
