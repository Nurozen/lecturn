import {
  SQUIRE_MAX_TRIGGERS,
  type SquireActionLogEntry,
  type SquireId,
  type SquireRole,
  type SquireTrigger,
  type SquireTriggerRun,
  type SquireTriggerSchedule,
  type SquireWebhookSecret,
} from "@lecturn/contracts";
import { mFallback, msg } from "gt-react";

import type { MessageResolver } from "../../../i18n/messages";

// ── Schedules and intent sentences ────────────────────────────

/** `HH:MM` as the client's clock reads it: "9:00" on 24 h, "9:00 AM" on 12 h. */
function squireLocalTimeLabel(time: string, hour12: boolean, resolve: MessageResolver): string {
  const [hourText = "0", minute = "00"] = time.split(":");
  const hour = Number(hourText);
  if (!hour12) return `${hour}:${minute}`;
  const clock = `${hour % 12 === 0 ? 12 : hour % 12}:${minute}`;
  return hour < 12
    ? resolve(msg("{time} AM", { time: clock }))
    : resolve(msg("{time} PM", { time: clock }));
}

export function squireScheduleSentence(
  schedule: SquireTriggerSchedule,
  resolve: MessageResolver,
  hour12 = false,
): string {
  if (schedule.kind === "interval") {
    return schedule.hours === 1
      ? resolve(msg("Every hour"))
      : resolve(
          msg("{count, plural, one {Every {count} hour} other {Every {count} hours}}", {
            count: schedule.hours,
          }),
        );
  }
  const time = squireLocalTimeLabel(schedule.time, hour12, resolve);
  return schedule.weekdaysOnly
    ? resolve(msg("Weekdays at {time}", { time }))
    : resolve(msg("Daily at {time}", { time }));
}

/** A schedule reads as its slots; a webhook as the "When ..." sentence the user wrote. */
export function squireTriggerSentence(
  trigger: Pick<SquireTrigger, "kind" | "name" | "schedule">,
  resolve: MessageResolver,
  hour12 = false,
): string {
  return trigger.kind === "schedule" && trigger.schedule !== null
    ? squireScheduleSentence(trigger.schedule, resolve, hour12)
    : trigger.name;
}

// ── Visible controls and the custom-webhook disclosure ────────

export type SquireTriggerControl =
  | "pause"
  | "resume"
  | "runs"
  | "advanced"
  | "url"
  | "secret"
  | "rotate"
  | "revoke"
  | "test";

/**
 * A webhook's URL, secret, Rotate, Revoke, and Test now sit behind the collapsed
 * "Advanced: custom webhook" disclosure, never in the default view; a schedule's Test now is.
 */
export function squireTriggerControls(
  trigger: Pick<SquireTrigger, "kind" | "status">,
  advancedOpen: boolean,
): ReadonlyArray<SquireTriggerControl> {
  if (trigger.status === "revoked") return ["runs"];
  const status: SquireTriggerControl = trigger.status === "paused" ? "resume" : "pause";
  if (trigger.kind === "schedule") return [status, "test", "runs"];
  return advancedOpen
    ? [status, "runs", "advanced", "url", "secret", "rotate", "revoke", "test"]
    : [status, "runs", "advanced"];
}

/** Revoked triggers free their slot; the Lead has the sweep instead of triggers. */
export function squireCanAddTrigger(
  role: SquireRole,
  triggers: ReadonlyArray<Pick<SquireTrigger, "status">>,
): boolean {
  return (
    role !== "lead" &&
    triggers.filter((trigger) => trigger.status !== "revoked").length < SQUIRE_MAX_TRIGGERS
  );
}

/** Mirrors the server's hook route; the client joins it with the environment's origin. */
export function squireWebhookPath(triggerId: SquireTrigger["id"]): string {
  return `/api/squire/hooks/${triggerId}`;
}

// ── The one-time secret ───────────────────────────────────────

export interface SquireSecretReveal {
  readonly triggerId: SquireTrigger["id"];
  readonly triggerName: string;
  readonly reason: "created" | "rotated";
  readonly webhook: SquireWebhookSecret;
}

export type SquireSecretRevealAction =
  | {
      readonly type: "created";
      readonly trigger: Pick<SquireTrigger, "id" | "name">;
      readonly webhook: SquireWebhookSecret | null;
    }
  | {
      readonly type: "rotated";
      readonly trigger: Pick<SquireTrigger, "id" | "name">;
      readonly webhook: SquireWebhookSecret;
    }
  | { readonly type: "closed" }
  | { readonly type: "triggers-updated" };

/**
 * The secret lives only here, and only while its dialog is open. A later trigger list never
 * carries it, so nothing but a create or rotate result can bring it back.
 */
export function squireSecretRevealReducer(
  state: SquireSecretReveal | null,
  action: SquireSecretRevealAction,
): SquireSecretReveal | null {
  switch (action.type) {
    case "created":
      return action.webhook === null
        ? state
        : {
            triggerId: action.trigger.id,
            triggerName: action.trigger.name,
            reason: "created",
            webhook: action.webhook,
          };
    case "rotated":
      return {
        triggerId: action.trigger.id,
        triggerName: action.trigger.name,
        reason: "rotated",
        webhook: action.webhook,
      };
    case "closed":
      return null;
    case "triggers-updated":
      return state;
  }
}

// ── Runs, limits, and test results ────────────────────────────

const RUN_ORIGIN_LABELS: Partial<Record<SquireTriggerRun["origin"], string>> = {
  event: msg("Scheduled", { $context: "what started a trigger run" }),
  webhook: msg("Webhook", { $context: "what started a trigger run" }),
  test: msg("Test", { $context: "what started a trigger run" }),
};

function runOutcomeLabel(
  run: Pick<SquireTriggerRun, "outcome" | "itemCount">,
  resolve: MessageResolver,
): string {
  switch (run.outcome) {
    case "items-raised":
      return resolve(
        msg("{count, plural, one {{count} item raised} other {{count} items raised}}", {
          count: run.itemCount,
        }),
      );
    case "quiet":
      return resolve(msg("Quiet", { $context: "trigger run result, nothing raised" }));
    case "rate-limited":
      return resolve(msg("Rate limited"));
    case "failed":
      return resolve(msg("Failed", { $context: "trigger run result" }));
    case "pending":
      return resolve(msg("Running", { $context: "trigger run result" }));
    default:
      return resolve(msg("Unknown outcome"));
  }
}

/** A run history row: time, origin, outcome, item count. */
export function squireTriggerRunLabel(
  run: SquireTriggerRun,
  formatTime: (iso: string) => string,
  resolve: MessageResolver,
): string {
  const known = RUN_ORIGIN_LABELS[run.origin];
  const origin = known === undefined ? run.origin : resolve(known);
  return `${formatTime(run.at)} · ${origin} · ${runOutcomeLabel(run, resolve)}`;
}

export function squireTriggerLimitText(
  trigger: Pick<SquireTrigger, "limitedUntil">,
  nowMs: number,
  formatTime: (iso: string) => string,
  resolve: MessageResolver,
): string | null {
  if (trigger.limitedUntil === null) return null;
  return Date.parse(trigger.limitedUntil) > nowMs
    ? resolve(msg("limit reached until {time}", { time: formatTime(trigger.limitedUntil) }))
    : null;
}

export function squireTriggerTestText(
  result: { readonly outcome: string; readonly retryAt: string | null },
  formatTime: (iso: string) => string,
  resolve: MessageResolver,
): string {
  if (result.outcome === "queued") return resolve(msg("Test queued"));
  if (result.outcome === "rate-limited") {
    return result.retryAt === null
      ? resolve(msg("limit reached"))
      : resolve(msg("limit reached until {time}", { time: formatTime(result.retryAt) }));
  }
  return resolve(msg("Test sent"));
}

// ── Add trigger ───────────────────────────────────────────────

export interface SquireTriggerDraft {
  readonly kind: "schedule" | "webhook";
  /** The webhook's "When ..." sentence; schedules read as their slots. */
  readonly name: string;
  readonly instruction: string;
  readonly scheduleKind: "interval" | "daily";
  readonly hours: number;
  readonly time: string;
  readonly weekdaysOnly: boolean;
}

export const EMPTY_SQUIRE_TRIGGER_DRAFT: SquireTriggerDraft = {
  kind: "schedule",
  name: "",
  instruction: "",
  scheduleKind: "daily",
  hours: 2,
  time: "09:00",
  weekdaysOnly: true,
};

const LOCAL_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export type SquireTriggerDraftInput =
  | {
      readonly kind: "schedule";
      readonly squireId: SquireId;
      readonly name: string;
      readonly instruction: string;
      readonly schedule: SquireTriggerSchedule;
    }
  | {
      readonly kind: "webhook";
      readonly squireId: SquireId;
      readonly name: string;
      readonly instruction: string;
    };

/** The create input without its request id, or why it cannot be saved yet. */
export function squireTriggerDraftInput(
  draft: SquireTriggerDraft,
  squireId: SquireId,
  resolve: MessageResolver,
): { readonly input: SquireTriggerDraftInput } | { readonly error: string } {
  const instruction = draft.instruction.trim();
  if (instruction === "") {
    return { error: resolve(msg("Write the instruction the Squire receives.")) };
  }
  if (instruction.length > 2000) {
    return { error: resolve(msg("Keep the instruction under 2,000 characters.")) };
  }
  if (draft.kind === "webhook") {
    const name = draft.name.trim();
    if (name === "") return { error: resolve(msg("Describe when this webhook fires.")) };
    if (name.length > 200) {
      return { error: resolve(msg("Keep the sentence under 200 characters.")) };
    }
    return { input: { kind: "webhook", squireId, name, instruction } };
  }
  let schedule: SquireTriggerSchedule;
  if (draft.scheduleKind === "interval") {
    if (!Number.isInteger(draft.hours) || draft.hours < 1) {
      return { error: resolve(msg("Run at most once an hour.")) };
    }
    schedule = { kind: "interval", hours: draft.hours };
  } else {
    if (!LOCAL_TIME.test(draft.time)) return { error: resolve(msg("Pick a time of day.")) };
    schedule = { kind: "daily", time: draft.time, weekdaysOnly: draft.weekdaysOnly };
  }
  return {
    input: {
      kind: "schedule",
      squireId,
      // Stored on the server, so it stays English.
      name: squireScheduleSentence(schedule, mFallback),
      instruction,
      schedule,
    },
  };
}

// ── Sweep ─────────────────────────────────────────────────────

const SQUIRE_SWEEP_ACCEPTANCE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/** Over the Lead's `sweep.finding` rows, each carrying `{ outcome, findingKey }`. */
export function squireSweepAcceptance(
  entries: ReadonlyArray<Pick<SquireActionLogEntry, "kind" | "data" | "createdAt">>,
  nowMs: number,
): { readonly accepted: number; readonly total: number } {
  const since = nowMs - SQUIRE_SWEEP_ACCEPTANCE_WINDOW_MS;
  let accepted = 0;
  let total = 0;
  for (const entry of entries) {
    if (entry.kind !== "sweep.finding" || Date.parse(entry.createdAt) < since) continue;
    const outcome = entry.data.outcome;
    if (outcome !== "accepted" && outcome !== "dismissed" && outcome !== "outdated") continue;
    total += 1;
    if (outcome === "accepted") accepted += 1;
  }
  return { accepted, total };
}

export function squireSweepAcceptanceText(
  rate: { readonly accepted: number; readonly total: number },
  resolve: MessageResolver,
): string {
  return rate.total === 0
    ? resolve(msg("No findings in the last 30 days"))
    : resolve(
        msg("Accepted {accepted} of {total} in the last 30 days", {
          accepted: rate.accepted,
          total: rate.total,
        }),
      );
}

export function squireLeadSweepOutcomeText(
  result: { readonly outcome: string; readonly retryAt: string | null },
  formatTime: (iso: string) => string,
  resolve: MessageResolver,
): string {
  switch (result.outcome) {
    case "queued":
      return resolve(msg("Sweep queued"));
    case "empty":
      return resolve(msg("Nothing to find"));
    case "budget-reached":
      return result.retryAt === null
        ? resolve(msg("Sweep budget reached"))
        : resolve(msg("Sweep budget reached until {time}", { time: formatTime(result.retryAt) }));
    case "paused":
      return resolve(msg("Paused: resume Squire automation to sweep"));
    default:
      return resolve(msg("Sweep requested"));
  }
}
