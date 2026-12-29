/**
 * Lecturn: never remove a worktree another thread still works in.
 *
 * Clients remove a worktree only after deleting its owning thread, so that
 * thread is already soft-deleted and does not count. Any remaining thread
 * (archived ones included) that works in the worktree keeps it alive.
 */
import { ThreadId } from "@lecturn/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

import { STAVE_MANIFEST_FILE_NAME } from "../../stave/staveManifest.ts";
import { isWithinRoot } from "../../workspace/KnownWorkspaces.ts";
import * as ProjectionStore from "../ProjectionStore.ts";
import * as ProjectStore from "../ProjectStore.ts";

export class WorktreeStillInUseError extends Schema.TaggedError<WorktreeStillInUseError>()(
  "WorktreeStillInUseError",
  {
    worktreePath: Schema.String,
    threadIds: Schema.Array(ThreadId),
    owner: Schema.NullOr(Schema.Literals(["project", "stave-space"])),
  },
) {
  override get message(): string {
    const reason =
      this.owner === "stave-space"
        ? "it belongs to a Stave space"
        : this.owner === "project"
          ? "a project is rooted in it"
          : `${this.threadIds.length} thread(s) still reference it`;
    return `Refused to remove worktree ${this.worktreePath}: ${reason}.`;
  }
}

const readWorktreeUse = Effect.fn("orchestrationV2.readWorktreeUse")(function* (
  worktreePath: string,
  excludeThreadId: ThreadId | undefined,
) {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // One checkout can be stored through different symlinked spellings.
  const canonical = (target: string) =>
    fs.realPath(target).pipe(Effect.orElseSucceed(() => path.resolve(target)));
  const target = yield* canonical(worktreePath);

  // Threads of a Stave space run in its root and name no worktree, so the space holds every
  // checkout inside it. A failed look keeps the worktree.
  let spaceRoot: string | null = null;
  for (let folder = path.dirname(target); ; folder = path.dirname(folder)) {
    if (yield* fs.exists(path.join(folder, STAVE_MANIFEST_FILE_NAME))) {
      spaceRoot = folder;
      break;
    }
    if (path.dirname(folder) === folder) break;
  }

  const threadIds = new Set<ThreadId>();
  const bindings = yield* projections.getThreadWorktreePaths({ includeArchived: true });
  const users = Map.groupBy(bindings, (binding) => binding.worktreePath);
  yield* Effect.forEach(
    users,
    ([stored, threads]) =>
      canonical(stored).pipe(
        Effect.map((folder) => {
          if (isWithinRoot(path, folder, target))
            for (const { threadId } of threads) threadIds.add(threadId);
        }),
      ),
    { concurrency: 16, discard: true },
  );

  let owner: WorktreeStillInUseError["owner"] = spaceRoot === null ? null : "stave-space";
  for (const project of yield* projectStore.listShells()) {
    const root = yield* canonical(project.workspaceRoot);
    const rootedInside = isWithinRoot(path, root, target);
    if (!rootedInside && root !== spaceRoot) continue;
    if (rootedInside) owner ??= "project";
    const { threads, archivedThreads } = yield* projections.getShellSnapshot({
      projectId: project.id,
    });
    for (const thread of [...threads, ...archivedThreads])
      if (thread.worktreePath === null) threadIds.add(thread.id);
  }

  if (excludeThreadId !== undefined) threadIds.delete(excludeThreadId);
  return { threadIds: [...threadIds], owner };
});

/** Active and archived, non-deleted threads that work in `worktreePath`. */
export const listThreadIdsUsingWorktree = (
  worktreePath: string,
  options?: { readonly excludeThreadId?: ThreadId },
) =>
  readWorktreeUse(worktreePath, options?.excludeThreadId).pipe(
    Effect.map(({ threadIds }) => threadIds),
  );

/**
 * Runs `remove` only when nothing else uses the worktree; fails with
 * WorktreeStillInUseError otherwise. s-surface wraps vcsRemoveWorktree in it.
 */
export const guardWorktreeRemoval = <A, E, R>(
  worktreePath: string,
  remove: Effect.Effect<A, E, R>,
  options?: { readonly excludeThreadId?: ThreadId },
): Effect.Effect<
  A,
  | E
  | WorktreeStillInUseError
  | ProjectionStore.ProjectionStoreV2Error
  | ProjectStore.ProjectStoreV2Error
  | PlatformError.PlatformError,
  | R
  | ProjectionStore.ProjectionStoreV2
  | ProjectStore.ProjectStoreV2
  | FileSystem.FileSystem
  | Path.Path
> =>
  readWorktreeUse(worktreePath, options?.excludeThreadId).pipe(
    Effect.flatMap(({ threadIds, owner }): Effect.Effect<A, E | WorktreeStillInUseError, R> =>
      threadIds.length === 0 && owner === null
        ? remove
        : Effect.fail(new WorktreeStillInUseError({ worktreePath, threadIds, owner })),
    ),
  );
