import { msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import type {
  StaveSpaceStatus,
  StaveSagaReview,
  StaveSagaTeardownAuthorization,
} from "@lecturn/contracts";

export function staveMembershipDeletionWarning(
  status: Pick<StaveSpaceStatus, "sagaMembership" | "membershipUnknown">,
  resolve: MessageResolver,
) {
  if (status.membershipUnknown || status.sagaMembership === undefined) {
    return {
      confirmed: false,
      message: resolve(
        msg(
          "Saga membership could not be verified. Automatic cleanup will be refused if membership is uncertain; review pending cleanups in Stave settings.",
        ),
      ),
    };
  }
  if (status.sagaMembership === null) return { confirmed: false, message: null };
  const { sagaId, dependentEdges } = status.sagaMembership;
  return {
    confirmed: true,
    message: resolve(
      msg(
        "This space is a member of saga {sagaId}. {count, plural, one {Deleting it also removes it from the saga and drops {count} dependent ordering edge.} other {Deleting it also removes it from the saga and drops {count} dependent ordering edges.}} If cleanup fails, repair the membership manually using the reported edges.",
        { sagaId, count: dependentEdges.length },
      ),
    ),
  };
}

/** This scope is rendered in both project deletion and explicit saga confirmation. */
export function staveSagaReviewLines(
  review: StaveSagaReview,
  resolve: MessageResolver,
  coordinatorProjectConfirmed = false,
): string[] {
  const projects = review.participants.filter(
    (participant) =>
      participant.projectId !== undefined &&
      (!coordinatorProjectConfirmed || participant.workspaceRoot !== review.sagaRoot),
  );
  const threads = projects.reduce((count, participant) => count + participant.threadIds.length, 0);
  return [
    review.target === "archive"
      ? resolve(msg("Stave will archive the saga and the following spaces:"))
      : resolve(msg("Stave will destroy the saga and the following spaces:")),
    ...review.participants.map((participant) =>
      participant.projectId
        ? resolve(
            msg(
              '• {spaceId}: {path} (project "{project}", {count, plural, one {{count} thread} other {{count} threads}})',
              {
                spaceId: participant.spaceId,
                path: participant.workspaceRoot,
                project: participant.projectTitle ?? participant.projectId,
                count: participant.threadIds.length,
              },
            ),
          )
        : `• ${participant.spaceId}: ${participant.workspaceRoot}`,
    ),
    ...(review.target === "destroy" && projects.length > 0
      ? [
          coordinatorProjectConfirmed
            ? resolve(
                msg(
                  "This also deletes {projects, plural, one {{projects} member project} other {{projects} member projects}} and permanently clears their {threads, plural, one {{threads} thread} other {{threads} threads}}, including archived conversation history.",
                  { projects: projects.length, threads },
                ),
              )
            : resolve(
                msg(
                  "This also deletes {projects, plural, one {{projects} imported project} other {{projects} imported projects}} and permanently clears their {threads, plural, one {{threads} thread} other {{threads} threads}}, including archived conversation history.",
                  { projects: projects.length, threads },
                ),
              ),
        ]
      : []),
    resolve(
      msg(
        "If saga membership or the affected projects change, cleanup will wait for another review.",
      ),
    ),
  ];
}

export function staveSagaTeardownAuthorization(
  review: StaveSagaReview,
): StaveSagaTeardownAuthorization | undefined {
  if (!review.projectDeletionFingerprint) return undefined;
  return {
    expectedSagaReview: review.projectDeletionFingerprint,
    target: review.target,
    force: review.force,
    memory: review.memory,
  };
}
