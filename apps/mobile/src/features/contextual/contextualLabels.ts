import type { ContextualEvidence, ThreadDecision } from "@lecturn/contracts";
import { msg } from "gt-react-native";

export const EVIDENCE_AVAILABILITY_LABELS: Readonly<
  Record<ContextualEvidence["availability"], string>
> = {
  available: msg("available", { $context: "evidence availability" }),
  "stored-only": msg("stored copy only", { $context: "evidence availability" }),
  changed: msg("changed", { $context: "evidence availability" }),
  missing: msg("missing", { $context: "evidence availability" }),
  forgotten: msg("forgotten", { $context: "evidence availability" }),
};

export const DECISION_ATTRIBUTION_LABELS: Readonly<Record<ThreadDecision["attribution"], string>> =
  {
    "user-directed": msg("user directed", { $context: "who made a saved decision" }),
    "user-accepted": msg("user accepted", { $context: "who made a saved decision" }),
    "agent-chosen": msg("agent chosen", { $context: "who made a saved decision" }),
  };

export const DECISION_REVIEW_STATE_LABELS: Readonly<Record<ThreadDecision["reviewState"], string>> =
  {
    unreviewed: msg("unreviewed", { $context: "review state of a saved decision" }),
    confirmed: msg("confirmed", { $context: "review state of a saved decision" }),
    dismissed: msg("dismissed", { $context: "review state of a saved decision" }),
  };

export const DECISION_LIFECYCLE_LABELS: Readonly<Record<ThreadDecision["lifecycle"], string>> = {
  current: msg("current", { $context: "whether a saved decision still applies" }),
  superseded: msg("superseded", { $context: "whether a saved decision still applies" }),
};

export const MESSAGE_ROLE_LABELS: Readonly<Record<"user" | "assistant", string>> = {
  user: msg("user", { $context: "who wrote a message" }),
  assistant: msg("assistant", { $context: "who wrote a message" }),
};
