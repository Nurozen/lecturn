import { msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import { hasAppToolApproval } from "@lecturn/client-runtime/state/thread-requests";

import type { PendingApproval } from "../../session-logic";

export const APP_TOOL_APPROVAL_SEND_BLOCK_REASON = msg(
  "Approve or decline the app tool above to send.",
);
/** The card on top is another approval, so "above" would point at the wrong one. */
export const QUEUED_APP_TOOL_APPROVAL_SEND_BLOCK_REASON = msg(
  "Answer this approval and the app tool waiting behind it to send.",
);

/**
 * Provider approvals take over the composer; an app tool approval sits above
 * a live composer, so the draft, chips and model, effort and
 * access controls stay usable while the user decides.
 */
export function approvalReplacesComposer(approval: PendingApproval | null): boolean {
  return approval !== null && approval.connectedAppTool === undefined;
}

/**
 * What the card above the message box asks, in order. Provider approvals ask on their timeline row,
 * an app tool approval keeps its card above a live composer, and the embed's narrow pane asks every
 * approval in the card. Those of background agents stay pinned behind them, but give way to a typed
 * question, which the message box itself answers.
 */
export function composerCardApprovals(input: {
  readonly activeApproval: PendingApproval | null;
  readonly shownApprovals: ReadonlyArray<PendingApproval>;
  readonly embedded: boolean;
  readonly answeringQuestion: boolean;
}): ReadonlyArray<PendingApproval> {
  const { activeApproval, shownApprovals, embedded, answeringQuestion } = input;
  const asking = shownApprovals.filter((approval) =>
    embedded
      ? activeApproval !== null && approval.background === undefined
      : approval.connectedAppTool !== undefined,
  );
  const pinned = shownApprovals.filter((approval) => approval.background !== undefined);
  return answeringQuestion ? asking : [...asking, ...pinned];
}

/**
 * A send declines every shown approval, so any app tool among them blocks it, whatever order they
 * arrived in. `shownApprovals` leaves out what the typing guard holds, which a send leaves pending.
 */
export function approvalSendBlockReason(
  activeApproval: PendingApproval | null,
  shownApprovals: ReadonlyArray<PendingApproval>,
  resolve: MessageResolver,
): string | null {
  if (activeApproval?.connectedAppTool) return resolve(APP_TOOL_APPROVAL_SEND_BLOCK_REASON);
  return hasAppToolApproval(shownApprovals)
    ? resolve(QUEUED_APP_TOOL_APPROVAL_SEND_BLOCK_REASON)
    : null;
}

export type AppApprovalPart = "card" | "icon" | "more";

/** Test ids for the app approval card's parts; provider approvals get none. */
export function appApprovalTestId(
  approval: PendingApproval | null,
  part: AppApprovalPart,
): `app-approval-${AppApprovalPart}` | undefined {
  return approval?.connectedAppTool ? `app-approval-${part}` : undefined;
}

/**
 * The reason line under "Approve <tool>". Static gates carry no reason, so they
 * get no line rather than a filler.
 */
export function appApprovalReasonLine(approval: PendingApproval): string | null {
  return approval.connectedAppTool?.reason?.trim() || null;
}
