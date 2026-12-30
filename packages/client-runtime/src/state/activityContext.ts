// @effect-diagnostics globalDate:off -- UI activity timestamps use the device locale.
// Type-only: the sandboxed desktop activity preload bundles this module and cannot require Effect.
import type { PullRequestWatch } from "@lecturn/contracts";
import type * as DateTime from "effect/DateTime";

import { msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

import type { EnvironmentThreadShell } from "./models.ts";

/** Plan step progress, when a caller has it (V2 shells do not carry it). */
export interface ActivityPlanProgress {
  readonly step: string;
  readonly completedSteps: number;
  readonly totalSteps: number;
}

export type ActivityThreadContext = Pick<
  EnvironmentThreadShell,
  "title" | "runtime" | "hasPendingApprovals" | "hasPendingUserInput"
> &
  Partial<Pick<EnvironmentThreadShell, "latestUserMessageAt">> & {
    readonly planProgress?: ActivityPlanProgress | null;
  };

/** V2 projection messages carry DateTime stamps; cached/test messages may carry ISO strings. */
type ActivityTimestamp = string | DateTime.DateTime;

export interface ActivityMessage {
  readonly role: "user" | "assistant" | "system";
  readonly text: string;
  readonly createdAt: ActivityTimestamp;
  readonly updatedAt: ActivityTimestamp;
}

function timestampMs(value: ActivityTimestamp): number {
  return typeof value === "string" ? Date.parse(value) : value.epochMilliseconds;
}

function latestCurrentTurnResponse(
  thread: ActivityThreadContext,
  messages: readonly ActivityMessage[],
): ActivityMessage | undefined {
  const turnStartedAt = thread.latestUserMessageAt ? Date.parse(thread.latestUserMessageAt) : null;
  return messages.findLast(
    (message) =>
      message.role === "assistant" &&
      message.text.trim().length > 0 &&
      (turnStartedAt === null || timestampMs(message.createdAt) >= turnStartedAt),
  );
}

/** Report evidence of progress/blocking; elapsed time alone never means stuck. */
export function describeThreadActivity(
  thread: ActivityThreadContext,
  resolve: MFunctionType,
  messages: readonly ActivityMessage[] = [],
): string {
  const latest = latestCurrentTurnResponse(thread, messages);
  const runtime = thread.runtime;
  const blocker = thread.hasPendingApprovals
    ? resolve(msg("Waiting for your approval."))
    : thread.hasPendingUserInput
      ? resolve(msg("Waiting for your answer."))
      : runtime?.status === "failed"
        ? runtime.lastError == null
          ? resolve(msg("Agent error: Open the thread for details."))
          : resolve(msg("Agent error: {error}", { error: runtime.lastError }))
        : runtime?.status === "interrupted"
          ? resolve(msg("Agent interrupted."))
          : null;
  const plan = thread.planProgress
    ? resolve(
        msg("Current step: {step} ({completed}/{total} complete)", {
          step: thread.planProgress.step,
          completed: thread.planProgress.completedSteps,
          total: thread.planProgress.totalSteps,
        }),
      )
    : null;
  const progress = latest?.text.trim().replace(/\s+/g, " ").slice(0, 650);
  const observedAtMs =
    latest !== undefined
      ? timestampMs(latest.updatedAt)
      : runtime
        ? Date.parse(runtime.updatedAt)
        : null;
  return [
    blocker,
    plan,
    progress
      ? resolve(msg("Latest response: {response}", { response: progress }))
      : !plan
        ? resolve(msg("Task: {title}. No progress update yet.", { title: thread.title }))
        : null,
    observedAtMs !== null && Number.isFinite(observedAtMs)
      ? resolve(msg("Last update {time}", { time: new Date(observedAtMs).toLocaleString() }))
      : null,
  ]
    .filter(Boolean)
    .join("\n");
}

export type ActivityVisualState =
  | "active"
  | "attention"
  | "failed"
  | "complete"
  | "idle"
  | "offline";

const ACTIVITY_STATE_URGENCY: Record<ActivityVisualState, number> = {
  offline: 5,
  attention: 4,
  failed: 3,
  complete: 2,
  active: 1,
  idle: 0,
};

const CHECK_ACTIVITY_STATE: Readonly<Record<string, ActivityVisualState>> = {
  "action-required": "attention",
  failure: "failed",
  pending: "active",
};

/**
 * Shared state language for native activity, web cards, and phone controls: the most urgent of
 * the given states. Callers name states; status text is translated, so it is never read here.
 */
export function activityVisualState(input: {
  states?: readonly (ActivityVisualState | null | undefined)[] | undefined;
  checks?: readonly { status: string }[] | undefined;
  settled?: boolean | undefined;
}): ActivityVisualState {
  return [
    ...(input.states ?? []),
    ...(input.checks ?? []).map((check) => CHECK_ACTIVITY_STATE[check.status]),
    input.settled ? ("complete" as const) : null,
  ].reduce<ActivityVisualState>(
    (most, state) =>
      state != null && ACTIVITY_STATE_URGENCY[state] > ACTIVITY_STATE_URGENCY[most] ? state : most,
    "idle",
  );
}

/** The state a thread's own run contributes. */
export function runActivityState(
  status: NonNullable<EnvironmentThreadShell["runtime"]>["status"],
): ActivityVisualState {
  switch (status) {
    case "starting":
    case "running":
      return "active";
    case "failed":
      return "failed";
    case "completed":
      return "complete";
    default:
      return "idle";
  }
}

/** The states a PR watch contributes besides its checks and its managing thread. */
export function watchActivityStates(
  watch: Pick<PullRequestWatch, "error" | "observation"> | null | undefined,
): readonly (ActivityVisualState | null)[] {
  return [
    watch?.error ? "failed" : null,
    watch?.observation?.state === "merged" ? "complete" : null,
    watch?.observation?.checksState === "failing" ? "failed" : null,
  ];
}

/** What the watch reports of its manager. `offline` means the manager stopped, not the PR monitor. */
export function watchManagerActivityState(
  status: PullRequestWatch["managerStatus"] | null | undefined,
): ActivityVisualState {
  switch (status) {
    case "working":
    case "monitoring":
      return "active";
    case "offline":
      return "offline";
    default:
      return "idle";
  }
}

/* oxlint-disable lecturn/no-untranslated-copy -- The desktop activity preload is sandboxed and has no catalogs. */
/** English labels for the desktop activity window; web and mobile show `activityStateLabel`. */
export const activityVisualPresentation = {
  active: { label: "In progress", color: "#e6bc63", glyph: "◌" },
  attention: { label: "Needs attention", color: "#f0b34d", glyph: "!" },
  failed: { label: "Failed", color: "#f07868", glyph: "×" },
  complete: { label: "Complete", color: "#56c5a1", glyph: "✓" },
  idle: { label: "Idle", color: "#a6adb6", glyph: "•" },
  offline: { label: "Offline", color: "#a6adb6", glyph: "⊘" },
} as const satisfies Record<ActivityVisualState, { label: string; color: string; glyph: string }>;
/* oxlint-enable lecturn/no-untranslated-copy */

export function activityStateLabel(state: ActivityVisualState, resolve: MFunctionType): string {
  switch (state) {
    case "active":
      return resolve(msg("In progress", { $context: "activity status" }));
    case "attention":
      return resolve(msg("Needs attention"));
    case "failed":
      return resolve(msg("Failed", { $context: "activity status" }));
    case "complete":
      return resolve(msg("Complete", { $context: "activity status" }));
    case "idle":
      return resolve(msg("Idle", { $context: "activity status" }));
    case "offline":
      return resolve(msg("Offline", { $context: "activity status" }));
  }
}

const lightActivityColors = {
  active: "#8a5b16",
  attention: "#925410",
  failed: "#b33f32",
  complete: "#24745b",
  idle: "#626873",
  offline: "#626873",
} as const satisfies Record<ActivityVisualState, string>;

/** Preserve state hues while keeping small indicators legible on light surfaces. */
export function activityVisualColor(
  state: ActivityVisualState,
  appearance: "light" | "dark",
): string {
  return appearance === "light"
    ? lightActivityColors[state]
    : activityVisualPresentation[state].color;
}

/** Short evidence-based copy: never infer that silence means a blocked agent. */
export function threadActivityExcerpt(
  thread: ActivityThreadContext,
  resolve: MFunctionType,
  messages: readonly ActivityMessage[] = [],
): string {
  if (thread.hasPendingApprovals) return resolve(msg("Waiting for your approval"));
  if (thread.hasPendingUserInput) return resolve(msg("Waiting for your answer"));
  const runtime = thread.runtime;
  if (runtime?.status === "failed")
    return (runtime.lastError ?? resolve(msg("Agent error"))).slice(0, 180);
  const latest = latestCurrentTurnResponse(thread, messages);
  const value =
    latest?.text ??
    thread.planProgress?.step ??
    (runtime?.status === "interrupted" || runtime?.status === "cancelled"
      ? resolve(msg("Stopped", { $context: "agent status" }))
      : resolve(msg("No task update yet")));
  return value.replace(/\s+/g, " ").trim().slice(0, 180);
}
