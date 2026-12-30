import type { RelayAgentActivityAggregateState } from "@lecturn/contracts/relay";
import { msg } from "gt-react-native";

import { m, type MessageResolver } from "../i18n/messages";

import type { AgentActivityProps, AgentActivityText } from "./AgentActivity";

// The widget only refreshes while the app is open, so after this long it stops
// claiming an agent is still working. Matches the Live Activity's stale date.
export const AGENT_ACTIVITY_WIDGET_STALE_AFTER_MS = 10 * 60_000;

export type AgentActivityWidgetSource =
  | { readonly kind: "signed-out" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "loading" }
  | {
      readonly kind: "snapshot";
      readonly aggregate: RelayAgentActivityAggregateState | null;
      /** The Lecturn Connect account the rows belong to; taps open the thread in that account. */
      readonly accountId?: string;
    };

/**
 * One widget serves every signed-in account, so it lists the agents of all of them.
 * With no agents, an account that is still loading or unreachable outranks "No active agents".
 */
export function combineAgentActivityWidgetSources(
  sources: ReadonlyArray<AgentActivityWidgetSource>,
): AgentActivityWidgetSource {
  const aggregates = sources.flatMap((source) =>
    source.kind === "snapshot" && source.aggregate
      ? [withAccountLinks(source.aggregate, source.accountId)]
      : [],
  );
  const [first] = aggregates;
  if (first) {
    return {
      kind: "snapshot",
      aggregate: {
        ...first,
        activeCount: aggregates.reduce((total, aggregate) => total + aggregate.activeCount, 0),
        updatedAt: aggregates.reduce(
          (latest, aggregate) => (aggregate.updatedAt > latest ? aggregate.updatedAt : latest),
          first.updatedAt,
        ),
        activities: aggregates.flatMap((aggregate) => aggregate.activities),
      },
    };
  }
  return (
    sources.find((source) => source.kind === "loading") ??
    sources.find((source) => source.kind === "unavailable") ??
    sources.find((source) => source.kind === "snapshot") ?? { kind: "signed-out" }
  );
}

function withAccountLinks(
  aggregate: RelayAgentActivityAggregateState,
  accountId: string | undefined,
): RelayAgentActivityAggregateState {
  if (!accountId) return aggregate;
  const query = `?accountId=${encodeURIComponent(accountId)}`;
  return {
    ...aggregate,
    activities: aggregate.activities.map((row) => ({
      ...row,
      deepLink: `${row.deepLink}${query}`,
    })),
  };
}

function countTable(maxCount: number, format: (count: number) => string) {
  return Object.fromEntries(
    Array.from({ length: maxCount }, (_, index) => [String(index + 1), format(index + 1)]),
  );
}

/** Translated widget copy, with count tables for counts up to `maxCount`. */
export function agentActivityText(
  maxCount: number,
  resolve: MessageResolver = m,
): AgentActivityText {
  return {
    outOfDate: resolve(msg("Out of date")),
    failed: resolve(msg("Failed", { $context: "agent work status" })),
    done: resolve(msg("Done", { $context: "agent work status" })),
    workFailed: resolve(msg("Agent work failed")),
    workCompleted: resolve(msg("Agent work completed")),
    activityNeedsAttention: resolve(msg("Activity needs attention")),
    activityCompleted: resolve(msg("Activity completed")),
    statusOutOfDate: resolve(msg("Agent status out of date")),
    approval: resolve(msg("Approval", { $context: "agent waits for an approval" })),
    input: resolve(msg("Input", { $context: "agent waits for user input" })),
    noActiveAgents: resolve(msg("No active agents")),
    activeAgents: countTable(maxCount, (count) =>
      resolve(
        msg("{count, plural, one {{count} active agent} other {{count} active agents}}", {
          count,
        }),
      ),
    ),
    activeActivities: countTable(maxCount, (count) =>
      resolve(
        msg("{count, plural, one {{count} active activity} other {{count} active activities}}", {
          count,
        }),
      ),
    ),
    active: countTable(maxCount, (count) =>
      resolve(
        msg("{count, plural, one {{count} active} other {{count} active}}", {
          count,
          $context: "number of agents working",
        }),
      ),
    ),
    needAttention: countTable(maxCount, (count) =>
      resolve(
        msg("{count, plural, one {{count} needs attention} other {{count} need attention}}", {
          count,
        }),
      ),
    ),
    needYou: countTable(maxCount, (count) =>
      resolve(msg("{count, plural, one {{count} needs you} other {{count} need you}}", { count })),
    ),
  };
}

// ActivityKit refuses to start an activity whose state is over 4 KB.
const LIVE_ACTIVITY_STATE_MAX_BYTES = 4_000;

/**
 * Lecturn: a Live Activity's props with the translated copy they can show. The state is small, so
 * each count table keeps only its count, and rows that fill the state show the English fallback.
 */
export function withLiveActivityText(
  props: AgentActivityProps,
  resolve: MessageResolver = m,
): AgentActivityProps {
  const { activeCount, activities } = props;
  const attentionCount = activities.filter(
    (row) => row.phase === "waiting_for_approval" || row.phase === "waiting_for_input",
  ).length;
  const all = agentActivityText(Math.max(activeCount, attentionCount), resolve);
  const only = (table: Readonly<Record<string, string>>, count: number) => {
    const entry = table[String(count)];
    return entry === undefined ? {} : { [String(count)]: entry };
  };
  const translated: AgentActivityProps = {
    ...props,
    text: {
      ...all,
      activeAgents: only(all.activeAgents, activeCount),
      activeActivities: only(all.activeActivities, activeCount),
      active: only(all.active, activeCount),
      needAttention: only(all.needAttention, attentionCount),
      needYou: {},
    },
  };
  // expo-widgets stores the props as one JSON string inside the state.
  const state = JSON.stringify({ name: "AgentActivity", props: JSON.stringify(translated) });
  return new TextEncoder().encode(state).byteLength > LIVE_ACTIVITY_STATE_MAX_BYTES
    ? props
    : translated;
}

export function agentActivityWidgetTimeline(
  source: AgentActivityWidgetSource,
  now: number,
  resolve: MessageResolver = m,
) {
  const updatedAt = new Date(now).toISOString();
  if (source.kind !== "snapshot" || !source.aggregate) {
    const props: AgentActivityProps = {
      text: agentActivityText(0, resolve),
      title: "Lecturn",
      subtitle:
        source.kind === "signed-out"
          ? resolve(msg("Sign in to {product} to see agents", { product: "Lecturn Connect" }))
          : source.kind === "unavailable"
            ? resolve(msg("Couldn't reach {product}", { product: "Lecturn Connect" }))
            : source.kind === "loading"
              ? resolve(msg("Loading agents…"))
              : resolve(msg("No active agents")),
      activeCount: 0,
      updatedAt,
      activities: [],
    };
    return [{ date: new Date(now), props }];
  }

  const { aggregate } = source;
  const props: AgentActivityProps = {
    text: agentActivityText(Math.max(aggregate.activeCount, aggregate.activities.length), resolve),
    title: aggregate.title,
    subtitle: aggregate.subtitle,
    activeCount: aggregate.activeCount,
    updatedAt: aggregate.updatedAt,
    activities: aggregate.activities,
  };
  const hasInFlightRows = props.activities.some(
    (row) => row.phase !== "completed" && row.phase !== "failed",
  );
  if (!hasInFlightRows) {
    return [{ date: new Date(now), props }];
  }
  const staleProps: AgentActivityProps = {
    ...props,
    activities: props.activities.map((row) =>
      row.phase === "completed" || row.phase === "failed"
        ? row
        : { ...row, phase: "stale", status: resolve(msg("Out of date")) },
    ),
  };
  return [
    { date: new Date(now), props },
    { date: new Date(now + AGENT_ACTIVITY_WIDGET_STALE_AFTER_MS), props: staleProps },
  ];
}
