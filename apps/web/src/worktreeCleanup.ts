import type { TaskFolder } from "@lecturn/contracts";
import { normalizeProjectPathForComparison } from "@lecturn/shared/path";
import { msg } from "gt-react";

import { m } from "./i18n/messages";
import type { ThreadShell } from "./types";

export function getOrphanedWorktreePathForThread(
  threads: ReadonlyArray<Pick<ThreadShell, "id" | "worktreePath">>,
  threadId: ThreadShell["id"],
): string | null {
  const targetThread = threads.find((thread) => thread.id === threadId);
  if (!targetThread) {
    return null;
  }

  const targetWorktreePath = targetThread.worktreePath?.trim();
  if (!targetWorktreePath) {
    return null;
  }

  // Threads can store one worktree as `/repo/wt` and `/repo/wt/`, and
  // confirming deletion force-removes the checkout for every thread on it.
  const targetKey = normalizeProjectPathForComparison(targetWorktreePath);
  const isShared = threads.some(
    (thread) =>
      thread.id !== threadId &&
      thread.worktreePath !== null &&
      normalizeProjectPathForComparison(thread.worktreePath) === targetKey,
  );

  return isShared ? null : targetWorktreePath;
}

export function formatWorktreePathForDisplay(worktreePath: string): string {
  const trimmed = worktreePath.trim();
  if (!trimmed) {
    return worktreePath;
  }

  const normalized = trimmed.replace(/\\/g, "/").replace(/\/+$/, "");
  const parts = normalized.split("/");
  const lastPart = parts[parts.length - 1]?.trim() ?? "";
  return lastPart.length > 0 ? lastPart : trimmed;
}

interface WorktreeCheckout {
  /** The repository it belongs to; null for a thread's single worktree, which its path names. */
  readonly repository: string | null;
  readonly path: string;
}

/** The checkouts that go when the worktree at `worktreePath` is removed. */
export function checkoutsRemovedWithWorktree(
  worktreePath: string,
  taskFolder: TaskFolder | null,
): ReadonlyArray<WorktreeCheckout> {
  const removed = normalizeProjectPathForComparison(worktreePath);
  const checkouts =
    taskFolder !== null &&
    [taskFolder.root, taskFolder.projectPath].some(
      (path) => normalizeProjectPathForComparison(path) === removed,
    )
      ? [
          ...(taskFolder.projectIsWorktree
            ? [
                {
                  repository: formatWorktreePathForDisplay(taskFolder.projectRoot),
                  path: taskFolder.projectPath,
                },
              ]
            : []),
          ...taskFolder.repositories.map(({ name, worktreePath: path }) => ({
            repository: name,
            path,
          })),
        ]
      : [];
  return checkouts.length > 0 ? checkouts : [{ repository: null, path: worktreePath }];
}

/** The dialog shows the one line that ends in a question mark as its title. */
export function worktreeDeleteQuestion(input: {
  readonly worktreePath: string;
  /** `uncommitted` is null when the checkout's Git status could not be read. */
  readonly checkouts: ReadonlyArray<WorktreeCheckout & { readonly uncommitted: boolean | null }>;
  /** False when the server did not say whether the worktree holds several repositories. */
  readonly checkoutsKnown: boolean;
}): string {
  const count = input.checkouts.length;
  const lines = [
    m(msg("This thread is the only one linked to this worktree:")),
    formatWorktreePathForDisplay(input.worktreePath),
    "",
  ];
  if (input.checkouts.some(({ repository }) => repository !== null)) {
    lines.push(
      m(
        msg(
          "{count, plural, one {It holds a worktree of this repository:} other {It holds worktrees of these {count} repositories:}}",
          { count },
        ),
      ),
    );
  }
  // A long list scrolls, so what may be lost comes first.
  for (const { repository, uncommitted } of [
    ...input.checkouts.filter((checkout) => checkout.uncommitted !== false),
    ...input.checkouts.filter((checkout) => checkout.uncommitted === false),
  ]) {
    if (repository === null) {
      if (uncommitted === true) lines.push(m(msg("It has uncommitted changes.")));
      if (uncommitted === null)
        lines.push(m(msg("Lecturn could not check it for uncommitted changes.")));
    } else if (uncommitted === null) {
      lines.push(
        m(msg("• {repository} (could not check for uncommitted changes)", { repository })),
      );
    } else {
      lines.push(
        uncommitted
          ? m(msg("• {repository} (uncommitted changes)", { repository }))
          : `• ${repository}`,
      );
    }
  }
  if (!input.checkoutsKnown) {
    lines.push(m(msg("Lecturn could not check whether it holds more repositories.")));
  }
  if (lines.at(-1) !== "") lines.push("");
  lines.push(
    m(msg("Files in it that are not committed are deleted with it.")),
    count > 1
      ? m(msg("Delete all {count} worktrees too?", { count }))
      : m(msg("Delete the worktree too?")),
  );
  return lines.join("\n");
}
