/**
 * Lecturn: what a checkpoint rollback with file restore would delete for good: the untracked,
 * non-ignored files with no repository object that `git clean` removes, in every folder the
 * rollback restores. Advisory: when the scope, checkpoint or ref cannot be resolved the rollback
 * itself fails precisely, so this reports nothing.
 */
import {
  ORCHESTRATION_REVERT_PREVIEW_MAX_PATHS,
  OrchestrationPreviewCheckpointRevertError,
  type OrchestrationPreviewCheckpointRevertInput,
  type OrchestrationPreviewCheckpointRevertResult,
  type OrchestrationV2Checkpoint,
  type OrchestrationV2CheckpointScope,
  repositoryRewindCheckpoint,
} from "@lecturn/contracts";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import * as CheckpointStore from "../../checkpointing/CheckpointStore.ts";
import * as TaskFolders from "../../workspace/TaskFolders.ts";
import * as CheckpointService from "../CheckpointService.ts";
import * as ProjectionStore from "../ProjectionStore.ts";

const NOTHING_AT_RISK: OrchestrationPreviewCheckpointRevertResult = {
  removedPaths: [],
  truncated: false,
};

export const previewCheckpointRevert = Effect.fn("orchestrationV2.previewCheckpointRevert")(
  function* (input: OrchestrationPreviewCheckpointRevertInput) {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const checkpointStore = yield* CheckpointStore.CheckpointStore;
    const checkpoints = yield* CheckpointService.CheckpointServiceV2;
    const taskFolders = yield* TaskFolders.TaskFolders;
    const path = yield* Path.Path;
    const previewError = (message: string, cause?: unknown) =>
      new OrchestrationPreviewCheckpointRevertError({
        message,
        ...(cause === undefined ? {} : { cause }),
      });
    const records = yield* projections
      .getThreadRecords(input.threadId, ["checkpointScopes", "checkpoints"])
      .pipe(Effect.mapError((cause) => previewError("Failed to load the thread.", cause)));
    const { thread } = records;
    if (thread.deletedAt !== null) {
      return yield* previewError("The thread no longer exists.");
    }
    const scope = records.checkpointScopes.find((candidate) => candidate.id === input.scopeId);
    const checkpoint = records.checkpoints.find(
      (candidate) => candidate.id === input.checkpointId && candidate.scopeId === input.scopeId,
    );
    if (scope === undefined || checkpoint === undefined) return NOTHING_AT_RISK;

    // The same targets as CheckpointRollbackService: the thread's own folder, and in a task folder
    // every repository with a snapshot from before the discarded turns.
    const taskFolder =
      thread.worktreePath === null
        ? null
        : yield* taskFolders
            .find(thread.worktreePath)
            .pipe(Effect.mapError((cause) => previewError("Failed to read the worktree.", cause)));
    // A linked project folder has no snapshot, by design; its repositories are still restored.
    if (
      checkpoint.status !== "ready" &&
      !(checkpoint.status === "missing" && taskFolder?.projectIsWorktree === false)
    ) {
      return NOTHING_AT_RISK;
    }
    const repositories =
      taskFolder === null || typeof scope.repositoryPath === "string"
        ? []
        : yield* checkpoints.repositoryScopesIfReadable({
            rootScope: scope,
            projectId: thread.projectId,
            worktreePath: thread.worktreePath,
          });
    if (repositories === null) {
      return yield* previewError("The thread's repositories could not be read.");
    }
    const targets: Array<{
      readonly scope: OrchestrationV2CheckpointScope;
      readonly checkpoint: OrchestrationV2Checkpoint;
    }> = checkpoint.status === "ready" ? [{ scope, checkpoint }] : [];
    for (const repository of repositories) {
      const target = repositoryRewindCheckpoint(
        records.checkpoints.filter((candidate) => candidate.scopeId === repository.id),
        checkpoint.appRunOrdinal ?? 0,
      );
      if (target !== null) targets.push({ scope: repository, checkpoint: target });
    }

    const nested = yield* checkpoints.nestedScopePaths([scope, ...repositories]);
    const folders = yield* Effect.forEach(targets, (target) => {
      const excludePaths = nested.get(target.scope.id);
      // From the thread's folder (`../web/a.txt` beside it), so equal names stay apart.
      const folder = path.relative(scope.cwd, target.scope.cwd).split(path.sep).join("/");
      const fromThread = (file: string) => (folder === "" ? file : `${folder}/${file}`);
      return checkpointStore
        .listRestoreDeletions({
          cwd: target.scope.cwd,
          checkpointRef: target.checkpoint.ref,
          fallbackToHead: false,
          ...(excludePaths === undefined ? {} : { excludePaths }),
        })
        .pipe(
          Effect.map((deletions) => ({
            removed: deletions.paths.map(fromThread),
            kept: (deletions.keptPaths ?? []).map(fromThread),
            truncated: deletions.truncated,
          })),
        );
    }).pipe(
      Effect.mapError((cause) =>
        previewError("Failed to inspect the workspace for files a revert would delete.", cause),
      ),
    );
    // A submodule is restored with the repository that holds it and as a folder of its own.
    const removed = new Set(folders.flatMap((folder) => folder.removed));
    const removedPaths = [...removed];
    const keptPaths = [...new Set(folders.flatMap((folder) => folder.kept))].filter(
      (file) => !removed.has(file),
    );
    return {
      removedPaths: removedPaths.slice(0, ORCHESTRATION_REVERT_PREVIEW_MAX_PATHS),
      truncated:
        folders.some((folder) => folder.truncated) ||
        removedPaths.length > ORCHESTRATION_REVERT_PREVIEW_MAX_PATHS,
      ...(keptPaths.length === 0
        ? {}
        : { keptPaths: keptPaths.slice(0, ORCHESTRATION_REVERT_PREVIEW_MAX_PATHS) }),
    } satisfies OrchestrationPreviewCheckpointRevertResult;
  },
);
