import type {
  PullRequestCheckStatus,
  PullRequestState,
  PullRequestWatch,
  PullRequestWatchObservation,
} from "@lecturn/contracts";
import { msg } from "gt-react";

export const PULL_REQUEST_STATE_LABELS: Readonly<Record<PullRequestState, string>> = {
  open: msg("open", { $context: "pull request state" }),
  closed: msg("closed", { $context: "pull request state" }),
  merged: msg("merged", { $context: "pull request state" }),
};

export const CHECK_STATUS_LABELS: Readonly<Record<PullRequestCheckStatus, string>> = {
  pending: msg("pending", { $context: "CI check status" }),
  "action-required": msg("action required", { $context: "CI check status" }),
  success: msg("success", { $context: "CI check status" }),
  failure: msg("failure", { $context: "CI check status" }),
  skipped: msg("skipped", { $context: "CI check status" }),
  neutral: msg("neutral", { $context: "CI check status" }),
  cancelled: msg("cancelled", { $context: "CI check status" }),
};

export const REQUIRED_CHECKS_LABELS: Readonly<
  Record<PullRequestWatchObservation["checksState"], string>
> = {
  passing: msg("Required checks: passing"),
  failing: msg("Required checks: failing"),
  pending: msg("Required checks: pending"),
  none: msg("Required checks: none"),
  unknown: msg("Required checks: unknown"),
};

export const WATCH_MANAGER_LABELS: Readonly<Record<PullRequestWatch["managerStatus"], string>> = {
  working: msg("working", { $context: "status of the thread that manages a pull request" }),
  monitoring: msg("monitoring", { $context: "status of the thread that manages a pull request" }),
  idle: msg("idle", { $context: "status of the thread that manages a pull request" }),
  offline: msg("offline", { $context: "status of the thread that manages a pull request" }),
  unassigned: msg("unassigned", { $context: "status of the thread that manages a pull request" }),
};
