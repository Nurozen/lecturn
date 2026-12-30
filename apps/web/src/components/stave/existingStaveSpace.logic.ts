import type {
  ExistingStaveSpaceKind,
  StaveArchiveTaskState,
} from "@lecturn/client-runtime/state/stave-archive";
import type { StaveSpaceListRow } from "@lecturn/contracts";
import { msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

/** "Restore <id> (i/n)"; a step without a count (reading archives, a review) shows its label alone. */
export function staveArchiveTaskLabel(
  state: Extract<StaveArchiveTaskState, { status: "running" }>,
): string {
  return state.total > 0 ? `${state.label} (${state.step}/${state.total})` : state.label;
}

export function showArchivedLabel(archivedCount: number, resolve: MessageResolver): string {
  return resolve(msg("Show archived ({count})", { count: archivedCount }));
}

/** The picker's empty state; hidden archives are counted so the switch is discoverable. */
export function existingStaveSpaceEmptyMessage(
  input: {
    readonly kind: ExistingStaveSpaceKind;
    readonly showArchived: boolean;
    readonly archivedCount: number;
  },
  resolve: MessageResolver,
): string {
  if (input.showArchived || input.archivedCount === 0) {
    return input.kind === "saga"
      ? resolve(msg("No sagas to add."))
      : resolve(msg("No spaces to add."));
  }
  const count = input.archivedCount;
  return input.kind === "saga"
    ? resolve(
        msg(
          "{count, plural, one {No sagas to add. {count} archived hidden.} other {No sagas to add. {count} archived hidden.}}",
          { count },
        ),
      )
    : resolve(
        msg(
          "{count, plural, one {No spaces to add. {count} archived hidden.} other {No spaces to add. {count} archived hidden.}}",
          { count },
        ),
      );
}

export function deleteStaveArchiveCopy(
  entry: {
    readonly spaceId: string;
    readonly isSaga: boolean;
    readonly memberOf?: string | undefined;
  },
  resolve: MessageResolver,
): { readonly title: string; readonly paragraphs: ReadonlyArray<string> } {
  const paragraphs = [
    resolve(
      msg(
        "The archive's worktrees are restored briefly, then the space is destroyed: its spec and notes are removed, committed branches survive, and owned memory is kept.",
      ),
    ),
    resolve(msg("Its Lecturn project and threads are deleted. This cannot be undone.")),
  ];
  if (entry.isSaga) {
    paragraphs.push(
      resolve(
        msg(
          "Archived members stay archived. A saga that still has live members is restored but not deleted.",
        ),
      ),
    );
  } else if (entry.memberOf !== undefined) {
    paragraphs.push(
      resolve(
        msg(
          "If saga {saga} still lists it, it leaves that saga first, dropping other members' ordering edges to it.",
          { saga: entry.memberOf },
        ),
      ),
    );
  }
  return {
    title: resolve(msg("Delete {space} permanently?", { space: entry.spaceId })),
    paragraphs,
  };
}

/** The `.archive/` row an archived saga project is rooted at. */
export function archivedSagaRow(
  rows: ReadonlyArray<StaveSpaceListRow>,
  sagaRoot: string,
): StaveSpaceListRow | null {
  return rows.find((row) => row.archived && row.isSaga && row.path === sagaRoot) ?? null;
}

/**
 * Spaces a saga can adopt: live non-saga spaces with a stamp that are free or
 * already its members, plus (when `showArchived`) archives of such spaces,
 * which are restored before the adopt. `archivedCount` counts archives either way.
 */
export function sagaAdoptCandidates(
  rows: ReadonlyArray<StaveSpaceListRow>,
  sagaId: string,
  showArchived: boolean,
): { readonly candidates: ReadonlyArray<StaveSpaceListRow>; readonly archivedCount: number } {
  const eligible = rows.filter(
    (row) =>
      !row.isSaga &&
      row.error === undefined &&
      row.manifestCreatedAt !== undefined &&
      (row.memberOf === undefined || row.memberOf === sagaId) &&
      (!row.archived || row.archiveBasename !== undefined),
  );
  const archivedCount = eligible.filter((row) => row.archived).length;
  return {
    candidates: showArchived ? eligible : eligible.filter((row) => !row.archived),
    archivedCount,
  };
}
