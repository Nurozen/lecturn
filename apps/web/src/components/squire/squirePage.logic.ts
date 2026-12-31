import {
  holdRemaining,
  squireCardOrigins,
  type SquireEnvironmentState,
  type SquireRuleNames,
  type SquireSnapshotEntry,
} from "@lecturn/client-runtime/state/squire";
import type {
  SquireActionLogEntry,
  SquireActionLogKind,
  SquireCardId,
  SquireCardKind,
  SquireId,
  SquireRule,
  SquireSnapshot,
  ThreadId,
} from "@lecturn/contracts";
import { msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

// ── Page state ────────────────────────────────────────────────

export type SquirePageState =
  | { readonly status: "loading" }
  | { readonly status: "unavailable" }
  | {
      readonly status: "ready";
      readonly entry: SquireSnapshotEntry;
      readonly isLead: boolean;
    };

/** `capable` is null until the server config arrives, so a slow config never reads as "off". */
export function squirePageState(
  capable: boolean | null,
  state: SquireEnvironmentState | null,
  squireId: SquireId,
): SquirePageState {
  if (capable === false) return { status: "unavailable" };
  if (capable === null || state === null) return { status: "loading" };
  const entry = state.squires.find((candidate) => candidate.squire.id === squireId);
  if (entry === undefined) return { status: "unavailable" };
  return { status: "ready", entry, isLead: entry.squire.role === "lead" };
}

// ── Layout ────────────────────────────────────────────────────

/** Main width from which the 340 px companion panel fits beside the chat. */
const SQUIRE_VIEW_WIDE_PX = 1100;
export const SQUIRE_COMPANION_PANEL_PX = 340;

/** The side of the panel breakpoint a width is on, so a resize re-renders only on a cross. */
export const squireViewWide = (mainWidthPx: number) => mainWidthPx >= SQUIRE_VIEW_WIDE_PX;

// ── Activity ──────────────────────────────────────────────────

/**
 * True for outcomes that happen outside a turn, which have no row in the home thread.
 * Every other kind is already a thread row or card state. Exhaustive, so a new log kind
 * fails typecheck until it is classified.
 */
const IN_ACTIVITY: Readonly<Record<Exclude<SquireActionLogKind, "unknown">, boolean>> = {
  "event.received": false,
  "tool.called": false,
  "decision.recorded": false,
  "card.created": false,
  "action.held": false,
  "action.executed": true,
  "action.undone": true,
  "action.cancelled": true,
  "action.accepted": false,
  "notification.pushed": false,
  "notification.delivery": true,
  "quiet.recorded": false,
  "control.reverted": false,
  "task.routed": false,
  "rule.created": false,
  "rule.removed": false,
  "rule.matched": false,
  "sweep.ran": false,
  "sweep.finding": false,
  "trigger.received": true,
  "trigger.rate-limited": true,
  "trigger.rejected": true,
  "automation.prompted": false,
  "automation.paused": false,
  "automation.resumed": false,
  "message.sent": false,
  "message.rejected": false,
  "room.proposed": true,
  "room.opened": true,
  "room.closed": true,
  "room.reopened": true,
  "room.routed": true,
  "room.rerouted": true,
  "room.routing-fallback": true,
};

export const SQUIRE_ACTIVITY_KINDS: ReadonlyArray<SquireActionLogKind> = (
  Object.keys(IN_ACTIVITY) as Array<keyof typeof IN_ACTIVITY>
).filter((kind) => IN_ACTIVITY[kind]);

const ACTIVITY_LABELS: Readonly<
  Record<
    Exclude<
      SquireActionLogKind,
      "action.executed" | "action.undone" | "action.cancelled" | "notification.delivery"
    >,
    string
  >
> = {
  "event.received": msg("Event received"),
  "tool.called": msg("Tool called"),
  "decision.recorded": msg("Decision recorded"),
  "card.created": msg("Card created"),
  "action.held": msg("Action held"),
  "action.accepted": msg("Action accepted"),
  "notification.pushed": msg("Notification pushed"),
  "quiet.recorded": msg("Quiet recorded"),
  "control.reverted": msg("Control reverted"),
  "task.routed": msg("Task routed"),
  "rule.created": msg("Rule created"),
  "rule.removed": msg("Rule removed"),
  "rule.matched": msg("Rule matched"),
  "sweep.ran": msg("Sweep ran"),
  "sweep.finding": msg("Sweep finding"),
  "trigger.received": msg("Trigger received"),
  "trigger.rate-limited": msg("Trigger rate-limited"),
  "trigger.rejected": msg("Trigger rejected"),
  "automation.prompted": msg("Automation prompted"),
  "automation.paused": msg("Automation paused"),
  "automation.resumed": msg("Automation resumed"),
  "message.sent": msg("Message sent"),
  "message.rejected": msg("Message rejected"),
  "room.proposed": msg("Room proposed"),
  "room.opened": msg("Room opened"),
  "room.closed": msg("Room closed"),
  "room.reopened": msg("Room reopened"),
  "room.routed": msg("Room routed"),
  "room.rerouted": msg("Room rerouted"),
  "room.routing-fallback": msg("Room post went to the Lead by default"),
  unknown: msg("unknown", { $context: "Squire activity" }),
};

/** The delivery outcomes the server logs; another one shows its own words. */
const NOTIFICATION_OUTCOME_LABELS: Readonly<Record<string, string>> = {
  alerted: msg("Notification: alerted"),
  coalesced: msg("Notification: coalesced"),
  no_transport: msg("Notification: no transport"),
};

export function squireActivityLabel(
  entry: Pick<SquireActionLogEntry, "kind" | "data">,
  resolve: MessageResolver,
): string {
  const data = entry.data;
  switch (entry.kind) {
    case "action.executed":
      if (data.action === "steer") return resolve(msg("Sent a steer"));
      if (data.action === "create_thread") return resolve(msg("Created a thread"));
      return resolve(msg("Ran an action"));
    case "action.undone":
      return resolve(msg("Undone before it ran"));
    case "action.cancelled":
      return data.to === "outdated"
        ? resolve(msg("Held action outdated"))
        : resolve(msg("Held action cancelled"));
    case "notification.delivery":
      if (typeof data.outcome !== "string") return resolve(msg("Notification delivered"));
      return resolve(
        NOTIFICATION_OUTCOME_LABELS[data.outcome] ??
          msg("Notification: {outcome}", { outcome: data.outcome.replaceAll(/[-_]/g, " ") }),
      );
    default:
      return resolve(ACTIVITY_LABELS[entry.kind]);
  }
}

/** How many rows the companion panel's "Recent" list shows. */
const SQUIRE_RECENT_ACTIVITY_LIMIT = 4;

/**
 * Log kinds that never get their own Recent row: each only accompanies a row that already says
 * what happened (a card's decision and push), or is delivery detail the Activity popover lists.
 */
const RECENT_HIDDEN: ReadonlySet<SquireActionLogKind> = new Set([
  "action.accepted",
  "decision.recorded",
  "notification.pushed",
  "notification.delivery",
  "unknown",
]);

/** The action-log kinds the companion panel reads for its Recent list. */
export const SQUIRE_RECENT_KINDS: ReadonlyArray<SquireActionLogKind> = (
  Object.keys(IN_ACTIVITY) as Array<keyof typeof IN_ACTIVITY>
).filter((kind) => !RECENT_HIDDEN.has(kind));

/** Enough log rows that the folded and hidden ones still leave a full Recent list. */
export const SQUIRE_RECENT_LOG_LIMIT = 24;

// Reads of one thread; the log row names it. Other lookups (lists, rooms) stay out of Recent.
const LOOK_TOOLS: ReadonlySet<string> = new Set(["squire_get_summary", "squire_get_detail"]);

const RAISED_BY_KIND: Readonly<Record<SquireCardKind, string>> = {
  steer: msg("Recommended a steer"),
  question: msg("Raised a question"),
  overlap: msg("Raised an overlap"),
  proposal: msg("Proposed a thread"),
  fyi: msg("Raised an FYI"),
};

const NO_DATA: Readonly<Record<string, unknown>> = {};

/** False for a row that never shows: see RECENT_HIDDEN, and tool calls whose outcome row says what they did. */
function showsInRecent(entry: Pick<SquireActionLogEntry, "kind" | "data">): boolean {
  if (RECENT_HIDDEN.has(entry.kind)) return false;
  return (
    entry.kind !== "tool.called" ||
    (typeof entry.data.tool === "string" && LOOK_TOOLS.has(entry.data.tool))
  );
}

/**
 * A Recent row's user-facing label, or null for a row that never shows. `names` are the thread
 * and card the row points at, when the client knows them.
 */
export function squireRecentLabel(
  entry: Pick<SquireActionLogEntry, "kind" | "data">,
  names: { readonly threadTitle: string | null; readonly cardTitle: string | null },
  resolve: MessageResolver,
): string | null {
  const data = entry.data;
  if (!showsInRecent(entry)) return null;
  switch (entry.kind) {
    case "event.received":
      return data.kind === "voice-note"
        ? resolve(msg("Heard a voice note"))
        : resolve(msg("Event batch received"));
    case "tool.called":
      return names.threadTitle === null
        ? resolve(msg("Looked at a thread"))
        : resolve(msg("Looked at {title}", { title: names.threadTitle }));
    case "card.created": {
      if (data.source === "notify") return resolve(msg("Notified you"));
      if (data.kind === "proposal") return squireProposedLabel(data, names.cardTitle, resolve);
      if (names.cardTitle !== null) {
        return resolve(msg("Raised: {title}", { title: names.cardTitle }));
      }
      return resolve(
        typeof data.kind === "string" && Object.hasOwn(RAISED_BY_KIND, data.kind)
          ? RAISED_BY_KIND[data.kind as SquireCardKind]
          : msg("Raised a card"),
      );
    }
    case "action.held":
      return names.cardTitle === null
        ? resolve(msg("Held an action"))
        : resolve(msg("Holding: {title}", { title: names.cardTitle }));
    case "action.executed":
      if (data.action === "steer") {
        return names.threadTitle === null
          ? resolve(msg("Sent a steer"))
          : resolve(msg("Sent a steer to {title}", { title: names.threadTitle }));
      }
      if (data.action === "create_thread") return resolve(msg("Started a thread"));
      if (data.action === "create_squire") return resolve(msg("Created a Squire"));
      if (data.action === "room-open") return resolve(msg("Opened a room"));
      return squireActivityLabel(entry, resolve);
    case "quiet.recorded":
      return resolve(msg("Stayed quiet"));
    case "message.sent":
      return data.roomId === undefined
        ? resolve(msg("Messaged a Squire"))
        : resolve(msg("Posted in a room"));
    case "task.routed":
      return resolve(msg("Routed a task"));
    default:
      return squireActivityLabel(entry, resolve);
  }
}

// Log rows written before they carried `name`: the stored card title is "New Squire: <name>".
const SQUIRE_PROPOSAL_TITLE_PREFIX = "New Squire:";

/** A proposal's Recent label: a Squire proposal names the Squire, a room proposal says so. */
function squireProposedLabel(
  data: Readonly<Record<string, unknown>>,
  cardTitle: string | null,
  resolve: MessageResolver,
): string {
  if (data.room !== undefined) return resolve(msg("Proposed a room"));
  if (data.proposal !== "squire") return resolve(msg("Proposed a thread"));
  const name =
    typeof data.name === "string"
      ? data.name.trim()
      : cardTitle?.startsWith(SQUIRE_PROPOSAL_TITLE_PREFIX)
        ? cardTitle.slice(SQUIRE_PROPOSAL_TITLE_PREFIX.length).trim()
        : (cardTitle?.trim() ?? "");
  return name === ""
    ? resolve(msg("Proposed a Squire"))
    : resolve(msg("Proposed a Squire: {name}", { name }));
}

export interface SquireRecentEntry {
  readonly key: string;
  readonly kind: SquireActionLogKind;
  readonly data: Readonly<Record<string, unknown>>;
  readonly threadId: ThreadId | null;
  readonly cardId: SquireCardId | null;
  readonly at: string;
  /** Identical consecutive actions fold into one row ("Sent a steer to X ×2"). */
  readonly count?: number;
}

/** What makes two Recent rows read the same: kind, the action or kind it names, and its target. */
const recentSignature = (entry: Pick<SquireRecentEntry, "kind" | "data" | "threadId" | "cardId">) =>
  JSON.stringify([
    entry.kind,
    entry.data.action ?? entry.data.kind ?? entry.data.tool ?? null,
    entry.threadId,
    entry.kind === "card.created" || entry.kind === "action.held" ? entry.cardId : null,
  ]);

/**
 * The companion panel's "Recent" list from the action log, newest first: rows that never show
 * are dropped, a delivery batch is one row, and a turn's thread reads are one row.
 */
export function squireRecentEntries(
  log: ReadonlyArray<
    Pick<
      SquireActionLogEntry,
      "id" | "kind" | "data" | "threadId" | "cardId" | "runId" | "createdAt"
    >
  >,
  limit: number = SQUIRE_RECENT_ACTIVITY_LIMIT,
): ReadonlyArray<SquireRecentEntry> {
  const rows: SquireRecentEntry[] = [];
  const folded = new Set<string>();
  for (const entry of log.toSorted((a, b) => b.id - a.id)) {
    if (rows.length >= limit) break;
    if (!showsInRecent(entry)) continue;
    const fold =
      entry.kind === "event.received" && typeof entry.data.batchId === "string"
        ? `batch:${entry.data.batchId}`
        : entry.kind === "tool.called" && entry.runId !== null
          ? `look:${entry.runId}`
          : null;
    if (fold !== null) {
      if (folded.has(fold)) continue;
      folded.add(fold);
    }
    const row: SquireRecentEntry = {
      key: String(entry.id),
      kind: entry.kind,
      data: entry.data,
      threadId: entry.threadId,
      cardId: entry.cardId,
      at: entry.createdAt,
    };
    const previous = rows.at(-1);
    if (previous !== undefined && recentSignature(previous) === recentSignature(row)) {
      rows[rows.length - 1] = { ...previous, count: (previous.count ?? 1) + 1 };
      continue;
    }
    rows.push(row);
  }
  return rows;
}

/** A Recent row's text, with its fold count when it stands for several identical actions. */
export function squireRecentRowText(label: string, count: number | undefined): string {
  return count === undefined || count < 2 ? label : `${label} ×${count}`;
}

/**
 * Recent rows from the snapshot alone, while the log loads and for the hover card. It carries
 * only kinds, so labels are generic; a batch's later `event.received` rows have no gesture.
 */
export function squireRecentFromSnapshot(
  activity: ReadonlyArray<
    Pick<SquireSnapshot["recentActivity"][number], "sequence" | "kind" | "at" | "gesture">
  >,
  limit: number = SQUIRE_RECENT_ACTIVITY_LIMIT,
): ReadonlyArray<SquireRecentEntry> {
  return activity
    .filter(
      (entry) =>
        showsInRecent({ kind: entry.kind, data: NO_DATA }) &&
        (entry.kind !== "event.received" || entry.gesture !== undefined),
    )
    .toSorted((a, b) => b.sequence - a.sequence)
    .slice(0, limit)
    .map((entry) => ({
      key: String(entry.sequence),
      kind: entry.kind,
      data: NO_DATA,
      threadId: null,
      cardId: null,
      at: entry.at,
    }));
}

// ── Banners ───────────────────────────────────────────────────

/**
 * Whole seconds left on a hold, and when that number next changes, so the banner re-renders
 * once a second and stops once the hold runs out.
 */
export function squireHoldCountdown(
  receivedAt: number,
  executesInMs: number,
  now: number,
): { readonly seconds: number; readonly nextChangeInMs: number | null } {
  const remaining = holdRemaining(receivedAt, executesInMs, now);
  if (remaining <= 0) return { seconds: 0, nextChangeInMs: null };
  return { seconds: Math.ceil(remaining / 1000), nextChangeInMs: remaining % 1000 || 1000 };
}

export function squireHoldText(
  kind: SquireCardKind,
  targetTitle: string | null,
  seconds: number,
  resolve: MessageResolver,
): string {
  const waiting = seconds > 0;
  if (kind === "steer" && targetTitle !== null) {
    return waiting
      ? resolve(msg("Sending a steer to {title} in {seconds}s", { title: targetTitle, seconds }))
      : resolve(msg("Sending a steer to {title} now", { title: targetTitle }));
  }
  if (kind === "steer") {
    return waiting
      ? resolve(msg("Sending a steer in {seconds}s", { seconds }))
      : resolve(msg("Sending a steer now"));
  }
  if (kind === "proposal") {
    return waiting
      ? resolve(msg("Creating a thread in {seconds}s", { seconds }))
      : resolve(msg("Creating a thread now"));
  }
  return waiting ? resolve(msg("Acting in {seconds}s", { seconds })) : resolve(msg("Acting now"));
}

/**
 * A hold a saved rule started says so, as the notch does ("Auto by rule: <rule>").
 * Null while the card or its rules load, and for holds no rule started.
 */
export function squireHoldRuleLabel(
  card: Parameters<typeof squireCardOrigins>[0] | null,
  rules: ReadonlyArray<SquireRule>,
  names: SquireRuleNames,
  resolve: MessageResolver,
): string | null {
  if (card === null || card.ruleId === null) return null;
  const rule = rules.find((candidate) => candidate.id === card.ruleId);
  if (rule?.effect !== "allow") return null;
  // The rule's own label is always the last origin.
  return squireCardOrigins(card, rules, names, resolve).at(-1) ?? null;
}

/** Shown while any budget is spent, with `squireBudgetCaption`'s wording for the time. */
export function squireBudgetBanner(
  entry: Pick<SquireSnapshot, "budget"> & {
    readonly squire: { readonly budgets: { steersPerDay: number; threadsPerDay: number } };
  },
  formatTime: (iso: string) => string,
  resolve: MessageResolver,
): { readonly text: string; readonly detail: string | null } | null {
  const { budget } = entry;
  const { steersPerDay, threadsPerDay } = entry.squire.budgets;
  // A zero allowance is a choice, not an exhausted budget.
  const spent = [
    steersPerDay > 0 && budget.steersLeft === 0
      ? resolve(msg("{left} of {total} steers left today", { left: 0, total: steersPerDay }))
      : null,
    threadsPerDay > 0 && budget.threadsLeft === 0
      ? resolve(msg("{left} of {total} threads left today", { left: 0, total: threadsPerDay }))
      : null,
  ].filter((line) => line !== null);
  if (budget.recommendingUntil === undefined && spent.length === 0) return null;
  return {
    text:
      budget.recommendingUntil === undefined
        ? resolve(msg("Budget reached, recommending only"))
        : resolve(
            msg("Budget reached, recommending only until {time}", {
              time: formatTime(budget.recommendingUntil),
            }),
          ),
    detail: spent.length === 0 ? null : spent.join(" · "),
  };
}

// ── Conversation pane ─────────────────────────────────────────

export type SquireConversationPane =
  | { readonly kind: "thread"; readonly threadId: ThreadId }
  | { readonly kind: "needs_provider"; readonly title: string; readonly description: string }
  | { readonly kind: "pending" };

/** A Squire without a home thread shows its setup prompt where the conversation would be. */
export function squireConversationPane(
  squire: Pick<SquireSnapshot["squire"], "role" | "lifecycle" | "homeThreadId">,
  resolve: MessageResolver,
  hasSupportedProvider?: boolean,
): SquireConversationPane {
  if (squire.homeThreadId !== null) return { kind: "thread", threadId: squire.homeThreadId };
  if (squire.lifecycle !== "needs_provider") return { kind: "pending" };
  if (hasSupportedProvider === false) {
    return {
      kind: "needs_provider",
      title: resolve(msg("No supported provider")),
      description: resolve(msg("Set up a provider that can run Squires, then choose it here.")),
    };
  }
  return {
    kind: "needs_provider",
    title:
      squire.role === "lead"
        ? resolve(msg("Choose a provider for the Lead"))
        : resolve(msg("Choose a provider")),
    description: resolve(msg("The conversation starts once a supported provider is chosen.")),
  };
}

// ── Settings switch ───────────────────────────────────────────

/**
 * A server with `squireLiveSwitch` applies the saved switch at once, so the two differ only for
 * a moment. Older servers read it at start, so they differ until a restart, and for good when
 * `LECTURN_SQUIRE` overrides it.
 */
export function squireSwitchDescription(
  input: { readonly saved: boolean; readonly running: boolean; readonly live: boolean },
  resolve: MessageResolver,
): string {
  if (input.saved && input.running) {
    return resolve(
      msg("On. Each Squire watches the threads you give it and acts within the rules you set."),
    );
  }
  if (input.live) {
    if (input.saved) return resolve(msg("Turning on…"));
    if (input.running) return resolve(msg("Turning off…"));
    return resolve(msg("Off. Turn on to set up a Lead and Squires."));
  }
  if (input.saved) {
    return resolve(
      msg(
        "Saved as on. Squires start when this environment's server restarts. If they still don't, its LECTURN_SQUIRE variable is overriding this switch.",
      ),
    );
  }
  if (input.running) {
    return resolve(
      msg(
        "Saved as off. Squires keep running until this environment's server restarts. If they still don't stop, its LECTURN_SQUIRE variable is overriding this switch.",
      ),
    );
  }
  return resolve(
    msg("Off. Turn on, then restart this environment's server, to set up a Lead and Squires."),
  );
}
