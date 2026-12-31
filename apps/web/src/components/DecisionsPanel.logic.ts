import { msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import type {
  DecisionJobState,
  DecisionRelationship,
  DecisionReviewState,
  ThreadDecisionScanResult,
  ThreadDecisionListInput,
  ThreadDecisionSourceWindowResult,
} from "@lecturn/contracts";

export { decisionStatusLabel } from "@lecturn/client-runtime/state/threadDecisions";

/** Marked with `msg()`; resolve before showing. */
export const DECISION_REVIEW_STATE_LABELS: Record<DecisionReviewState, string> = {
  unreviewed: msg("unreviewed", { $context: "decision review state" }),
  confirmed: msg("confirmed", { $context: "decision review state" }),
  dismissed: msg("dismissed", { $context: "decision review state" }),
};
export const DECISION_WORK_STATE_LABELS: Record<
  DecisionJobState | ThreadDecisionScanResult["state"],
  string
> = {
  queued: msg("queued", { $context: "decision analysis state" }),
  detecting: msg("detecting", { $context: "decision analysis state" }),
  localizing: msg("localizing", { $context: "decision analysis state" }),
  writing: msg("writing", { $context: "decision analysis state" }),
  committed: msg("committed", { $context: "decision analysis state" }),
  waiting: msg("waiting", { $context: "decision analysis state" }),
  incomplete: msg("incomplete", { $context: "decision analysis state" }),
  failed: msg("failed", { $context: "decision analysis state" }),
  canceled: msg("canceled", { $context: "decision analysis state" }),
  preview: msg("preview", { $context: "decision analysis state" }),
  running: msg("running", { $context: "decision analysis state" }),
  completed: msg("completed", { $context: "decision analysis state" }),
  no_match: "no_match",
};

export function reconcileVisibleDecisions<A extends { readonly id: string }>(
  previous: readonly A[],
  incoming: readonly A[],
) {
  const ids = new Set(previous.map((note) => note.id));
  const byId = new Map(incoming.map((note) => [note.id, note]));
  const newCount = incoming.filter((note) => !ids.has(note.id)).length;
  return {
    // A new first-page row can push an existing card across the page boundary.
    // Keep its identity until the user accepts the refreshed result set.
    visible: previous
      .filter((note) => newCount > 0 || byId.has(note.id))
      .map((note) => byId.get(note.id) ?? note),
    newCount,
  };
}
export function decisionSourceHighlight(
  source: ThreadDecisionSourceWindowResult,
  messageId: string,
) {
  if (
    source.outcome !== "exact" ||
    source.messageId !== messageId ||
    source.start === null ||
    source.end === null
  )
    return null;
  const message = source.messages.find((message) => message.id === messageId);
  if (
    !message ||
    source.start < 0 ||
    source.end > message.text.length ||
    source.end <= source.start
  )
    return null;
  return {
    before: message.text.slice(0, source.start),
    quote: message.text.slice(source.start, source.end),
    after: message.text.slice(source.end),
  };
}
export function decisionFilterKey(input: ThreadDecisionListInput) {
  return JSON.stringify([
    input.projectId,
    input.threadId ?? null,
    input.search ?? "",
    input.reviewState ?? null,
    input.attribution ?? null,
    input.lifecycle ?? "current",
    input.cursor ?? null,
  ]);
}

/** The same relationship is attached to both cards; describe it from this endpoint. */
export function decisionRelationshipLabel(
  noteId: string,
  relation: Pick<DecisionRelationship, "predecessorId" | "successorId" | "state">,
  resolve: MessageResolver,
) {
  const predecessor = noteId === relation.predecessorId;
  if (relation.state === "proposed")
    return predecessor
      ? resolve(msg("A newer decision may replace this one. Approval is required."))
      : resolve(msg("May replace an earlier decision. Approval is required."));
  return predecessor
    ? resolve(msg("Replaced by a newer decision."))
    : resolve(msg("Replaces an earlier decision."));
}
