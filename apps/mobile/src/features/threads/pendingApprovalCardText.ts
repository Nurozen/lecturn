import { appToolApprovalLabel } from "@lecturn/shared/appToolPresentation";
import { msg } from "gt-react-native";

import { m, type MessageResolver } from "../../i18n/messages";
import type { PendingApproval } from "../../lib/threadActivity";

export interface PendingApprovalCardText {
  readonly eyebrow: string;
  readonly title: string;
  readonly detail: string | null;
  /** An app's reason is prose for the user, kept to a short note under the title. */
  readonly detailMaxLines: number | undefined;
}

/**
 * A connected app's gated tool waits on this answer, not the provider, so the
 * card names the app and the tool, and gives the app's reason in place of the
 * generic prompt.
 */
export function pendingApprovalCardText(
  approval: Pick<PendingApproval, "appName" | "requestKind" | "detail" | "connectedAppTool">,
  resolve: MessageResolver = m,
): PendingApprovalCardText {
  const appTool = approval.connectedAppTool;
  if (appTool === undefined) {
    return {
      eyebrow: resolve(msg("Approval needed")),
      title: approval.appName ?? approval.requestKind,
      detail: approval.detail ?? null,
      detailMaxLines: undefined,
    };
  }
  return {
    eyebrow: `${appTool.appName} · ${resolve(msg("Approval needed"))}`,
    title: appToolApprovalLabel(appTool),
    detail: appTool.reason?.trim() || null,
    detailMaxLines: 2,
  };
}
