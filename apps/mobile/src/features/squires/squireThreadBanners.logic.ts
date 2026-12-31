import { msg } from "gt-react-native";
import { holdRemaining, type SquireSnapshotEntry } from "@lecturn/client-runtime/state/squire";
import type { SquireCardId, SquireCardKind, SquireCardRow, ThreadId } from "@lecturn/contracts";

import type { MessageResolver } from "../../i18n/messages";

export interface SquireHoldBannerState {
  readonly cardId: SquireCardId;
  readonly kind: SquireCardKind;
  readonly targetThreadId: ThreadId | null;
  /** Whole seconds left; 0 once the hold has run out and the action is executing. */
  readonly seconds: number;
}

export type SquireComposerBannerState =
  | { readonly kind: "none" }
  | {
      readonly kind: "banners";
      readonly holds: ReadonlyArray<SquireHoldBannerState>;
      readonly budget: { readonly text: string; readonly detail: string | null } | null;
    };

/** Shown while a budget is spent; a zero allowance is a choice, not an exhausted budget. */
function squireBudgetLine(
  entry: Pick<SquireSnapshotEntry, "budget" | "squire">,
  formatTime: (iso: string) => string,
  resolve: MessageResolver,
): { readonly text: string; readonly detail: string | null } | null {
  const { budget } = entry;
  const { steersPerDay, threadsPerDay } = entry.squire.budgets;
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

/** Holds and the budget notice above the home thread's composer. */
export function squireComposerBannerState(
  entry: Pick<SquireSnapshotEntry, "budget" | "squire" | "held" | "receivedAt"> | null,
  now: number,
  formatTime: (iso: string) => string,
  resolve: MessageResolver,
): SquireComposerBannerState {
  if (entry === null) return { kind: "none" };
  const budget = squireBudgetLine(entry, formatTime, resolve);
  if (entry.held.length === 0 && budget === null) return { kind: "none" };
  return {
    kind: "banners",
    holds: entry.held.map((hold) => ({
      cardId: hold.cardId,
      kind: hold.kind,
      targetThreadId: hold.targetThreadId,
      seconds: Math.ceil(holdRemaining(entry.receivedAt, hold.executesInMs, now) / 1000),
    })),
    budget,
  };
}

export function squireHoldText(
  kind: SquireCardKind,
  targetTitle: string | null,
  seconds: number,
  resolve: MessageResolver,
): string {
  if (kind === "steer") {
    if (targetTitle === null)
      return seconds > 0
        ? resolve(msg("Sending a steer in {seconds}s", { seconds }))
        : resolve(msg("Sending a steer now"));
    return seconds > 0
      ? resolve(msg("Sending a steer to {title} in {seconds}s", { title: targetTitle, seconds }))
      : resolve(msg("Sending a steer to {title} now", { title: targetTitle }));
  }
  if (kind === "proposal")
    return seconds > 0
      ? resolve(msg("Creating a thread in {seconds}s", { seconds }))
      : resolve(msg("Creating a thread now"));
  return seconds > 0
    ? resolve(msg("Acting in {seconds}s", { seconds }))
    : resolve(msg("Acting now"));
}

export interface TrackedThreadBannerState {
  readonly text: string;
}

/** "Release · 1 needs a decision" for a tracking Squire's open decisions on this thread. */
export function trackedThreadBanner(
  rows: ReadonlyArray<Pick<SquireCardRow, "status" | "targetThreadId">>,
  threadId: string,
  squireName: string,
  resolve: MessageResolver,
): TrackedThreadBannerState | null {
  const open = rows.filter((row) => row.status === "open" && row.targetThreadId === threadId);
  if (open.length === 0) return null;
  return {
    text: resolve(
      msg(
        "{count, plural, one {{name} · {count} needs a decision} other {{name} · {count} need a decision}}",
        { name: squireName, count: open.length },
      ),
    ),
  };
}
