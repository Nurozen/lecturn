import type {
  ContextualDataJobReceipt,
  ContextualEvidence,
  DecisionLifecycle,
} from "@lecturn/contracts";
import { msg } from "gt-react";

/** Product names, the same in every language. */
export const CONTEXTUAL_NAME = "Contextual";
export const SLACK_NAME = "Slack";

/** `msg()` labels; resolve them where they render. */
export const EVIDENCE_AVAILABILITY_LABELS: Record<ContextualEvidence["availability"], string> = {
  available: msg("available", { $context: "availability of the source of a quote" }),
  "stored-only": msg("stored copy only", { $context: "availability of the source of a quote" }),
  changed: msg("changed", { $context: "availability of the source of a quote" }),
  missing: msg("missing", { $context: "availability of the source of a quote" }),
  forgotten: msg("forgotten", { $context: "availability of the source of a quote" }),
};
export const DECISION_LIFECYCLE_LABELS: Record<DecisionLifecycle, string> = {
  current: msg("current", { $context: "decision lifecycle" }),
  superseded: msg("superseded", { $context: "decision lifecycle" }),
};
export const DATA_JOB_LABELS: Record<
  ContextualDataJobReceipt["operation"],
  Record<ContextualDataJobReceipt["state"], string>
> = {
  export: {
    accepted: msg("Export accepted"),
    running: msg("Export running"),
    completed: msg("Export completed"),
    failed: msg("Export failed"),
    canceled: msg("Export canceled"),
  },
  forget: {
    accepted: msg("Forget request accepted"),
    running: msg("Forget request running"),
    completed: msg("Forget request completed"),
    failed: msg("Forget request failed"),
    canceled: msg("Forget request canceled"),
  },
};
