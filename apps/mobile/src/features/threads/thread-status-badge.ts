import type { EnvironmentThreadShell } from "@lecturn/client-runtime/state/shell";

import { msg } from "gt-react-native";

import type { AppSymbolName } from "../../components/ui/AppSymbol";
import { m, type MessageResolver } from "../../i18n/messages";
import {
  resolveThreadListV2RowStatus,
  threadHasUnseenCompletion,
  type ThreadListV2Status,
} from "./threadListV2";

export interface ThreadStatusLabel {
  readonly label: string;
  readonly icon: AppSymbolName;
  readonly className: string;
  readonly iconTintClassName: string;
}

const STATUS_LABEL_BY_STATUS: Partial<Record<ThreadListV2Status, ThreadStatusLabel>> = {
  approval: {
    label: msg("Approval", { $context: "thread status, waiting for approval" }),
    icon: "exclamationmark.shield",
    className: "text-warning-foreground",
    iconTintClassName: "accent-warning-foreground",
  },
  input: {
    label: msg("Input", { $context: "thread status, waiting for user input" }),
    icon: "questionmark.bubble",
    className: "text-adaptive-indigo-600-300",
    iconTintClassName: "accent-adaptive-indigo-600-300",
  },
  request: {
    label: msg("Request", { $context: "thread status, a guest request is waiting" }),
    icon: "person.crop.circle",
    className: "text-adaptive-fuchsia-600-300",
    iconTintClassName: "accent-adaptive-fuchsia-600-300",
  },
  working: {
    label: msg("Working", { $context: "thread status" }),
    icon: "circle.dashed",
    className: "text-adaptive-sky-600-400",
    iconTintClassName: "accent-adaptive-sky-600-400",
  },
  waiting: {
    label: msg("Waiting", { $context: "thread status" }),
    icon: "circle.dashed.inset.filled",
    className: "text-foreground-muted",
    iconTintClassName: "accent-foreground-muted",
  },
  failed: {
    label: msg("Failed", { $context: "thread status" }),
    icon: "exclamationmark.circle",
    className: "text-danger-foreground",
    iconTintClassName: "accent-danger-foreground",
  },
  limited: {
    label: msg("Limited", { $context: "thread status, usage limit reached" }),
    icon: "exclamationmark.circle",
    className: "text-warning-foreground",
    iconTintClassName: "accent-warning-foreground",
  },
};

const DONE_STATUS_LABEL: ThreadStatusLabel = {
  label: msg("Done", { $context: "thread status, turn finished" }),
  icon: "checkmark.circle",
  className: "text-adaptive-emerald-700-300",
  iconTintClassName: "accent-adaptive-emerald-700-300",
};

/** What a thread row announces about its thread; a finished run counts until the user opens it. */
export function resolveThreadStatusLabel(
  thread: EnvironmentThreadShell,
  resolve: MessageResolver = m,
): ThreadStatusLabel | undefined {
  const status = resolveThreadListV2RowStatus(thread);
  const label =
    STATUS_LABEL_BY_STATUS[status] ??
    (status === "ready" && threadHasUnseenCompletion(thread) ? DONE_STATUS_LABEL : undefined);
  if (label === undefined) return undefined;
  return {
    ...label,
    label: resolve(
      status === "working" && thread.goal?.status === "active"
        ? msg("Goal", { $context: "thread status, working toward a goal" })
        : label.label,
    ),
  };
}

/**
 * The badge a thread row draws in place of its age. Working rows carry no badge: their activity
 * already shows, as the active border in the thread list and the gold dot in the Apps tab.
 */
export function resolveThreadStatusBadge(
  thread: EnvironmentThreadShell,
  resolve: MessageResolver = m,
): ThreadStatusLabel | undefined {
  return resolveThreadListV2RowStatus(thread) === "working"
    ? undefined
    : resolveThreadStatusLabel(thread, resolve);
}
